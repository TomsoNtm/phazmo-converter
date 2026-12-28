package com.ghostrip.downloader.service

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.net.Uri
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import com.ghostrip.downloader.MainActivity
import com.ghostrip.downloader.R
import com.ghostrip.downloader.data.AppPrefs
import com.ghostrip.downloader.engine.AudioFormat
import com.ghostrip.downloader.engine.BeamClient
import com.ghostrip.downloader.engine.BeamPinException
import com.ghostrip.downloader.engine.DownloadOutcome
import com.ghostrip.downloader.engine.ErrorKind
import com.ghostrip.downloader.engine.NoSafeMatchException
import com.ghostrip.downloader.engine.NotBeamException
import com.ghostrip.downloader.engine.YtDlpErrors
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.launch
import java.util.UUID
import java.util.concurrent.atomic.AtomicReference
import kotlin.concurrent.thread

private data class QueuedRequest(
    val jobId: String,
    val url: String,
    val format: AudioFormat,
    val updateEngineFirst: Boolean,
)

class DownloadService : Service() {
    private val serviceScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val queue = Channel<QueuedRequest>(Channel.UNLIMITED)

    private lateinit var notifManager: NotificationManager
    private val activeJobId = AtomicReference<String?>(null)
    private val batchLock = Any()
    private var batchTotalJobs = 0
    private var batchCompletedFiles = 0
    private var lastSingleTitle: String? = null
    private var lastSingleUri: Uri? = null
    private var lastSingleMime: String? = null
    private var lastFolderName: String? = null
    private var folderUnavailable = false
    private var pendingCount = 0
    private var lastStartId = -1
    private lateinit var wakeLock: PowerManager.WakeLock

    @Volatile
    private var stoppedByTimeLimit = false

    override fun onCreate() {
        super.onCreate()
        notifManager = getSystemService(NotificationManager::class.java)
        wakeLock = getSystemService(PowerManager::class.java)
            .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "phazmo:download")
            .apply { setReferenceCounted(false) }
        ensureNotificationChannels()
        startWorkerLoop()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_CANCEL -> {
                synchronized(batchLock) { lastStartId = startId }
                val targetId = intent.getStringExtra(EXTRA_JOB_ID) ?: activeJobId.get()
                if (targetId != null) {
                    DownloadCoordinator.updateJob(targetId) {
                        it.copy(stage = getString(R.string.stage_cancelled), status = JobStatus.CANCELLED)
                    }
                    DownloadCoordinator.getEngine(this).cancel(targetId)
                }
                return START_NOT_STICKY
            }
            ACTION_ENQUEUE -> {
                val url = intent.getStringExtra(EXTRA_URL)?.trim().orEmpty()
                val fmtName = intent.getStringExtra(EXTRA_FORMAT)
                val format = AudioFormat.entries.firstOrNull { it.name == fmtName }
                    ?: AppPrefs(this).getDefaultFormat()

                val retried = intent.getStringExtra(EXTRA_JOB_ID)?.let(DownloadCoordinator::findJob)
                // A second tap on Retry
                if (retried?.isActive == true) {
                    synchronized(batchLock) { lastStartId = startId }
                    return START_NOT_STICKY
                }
                if (url.isNotEmpty()) {
                    val isBeam = BeamClient.parseAddress(url) != null
                    val jobId = retried?.id ?: UUID.randomUUID().toString()
                    val job = DownloadJobUi(
                        id = jobId,
                        url = url,
                        title = retried?.title ?: if (isBeam) getString(R.string.beam_title) else url,
                        format = format,
                        stage = getString(R.string.stage_queued),
                        progress = 0f,
                        status = JobStatus.QUEUED,
                        savedIds = retried?.savedIds.orEmpty(),
                        isBeam = isBeam,
                    )
                    if (retried != null) DownloadCoordinator.updateJob(jobId) { job } else DownloadCoordinator.addJob(job)
                    val wasIdle = synchronized(batchLock) {
                        lastStartId = startId
                        val idle = pendingCount == 0
                        if (idle) {
                            batchTotalJobs = 0
                            batchCompletedFiles = 0
                            lastSingleTitle = null
                            lastSingleUri = null
                            lastSingleMime = null
                            lastFolderName = null
                            folderUnavailable = false
                        }
                        batchTotalJobs++
                        pendingCount++
                        idle
                    }
                    // Promote to foreground only when starting from idle so subsequent ACTION_ENQUEUE
                    // calls never overwrite the active job's progress notification or Cancel jobId.
                    if (wasIdle) {
                        promoteToForeground(
                            title = getString(R.string.notif_downloading_title),
                            text = getString(R.string.stage_queued),
                            progress = -1,
                            jobId = jobId,
                        )
                    }
                    queue.trySend(
                        QueuedRequest(
                            jobId = jobId,
                            url = url,
                            format = format,
                            updateEngineFirst = intent.getBooleanExtra(EXTRA_UPDATE_ENGINE, false),
                        ),
                    )
                }
            }
        }
        return START_NOT_STICKY
    }

    private fun startWorkerLoop() {
        serviceScope.launch {
            val engine = DownloadCoordinator.getEngine(this@DownloadService)
            for (req in queue) {
                activeJobId.set(req.jobId)
                if (DownloadCoordinator.isCancelled(req.jobId)) {
                    activeJobId.set(null)
                    finishOneFromBatch()
                    continue
                }

                DownloadCoordinator.updateActiveJob(req.jobId) {
                    it.copy(status = JobStatus.RUNNING, stage = getString(R.string.stage_downloading))
                }

                val beamAddress = BeamClient.parseAddress(req.url)
                var currentTitle = if (beamAddress != null) getString(R.string.beam_title) else req.url
                var currentStage = getString(R.string.stage_downloading)
                var lastNotifMs = 0L

                fun pushProgress(pct: Int, force: Boolean = false) {
                    if (stoppedByTimeLimit) return
                    val now = System.currentTimeMillis()
                    if (!force && now - lastNotifMs < 400L) return
                    lastNotifMs = now
                    // Every sign of progress starts the time limit again
                    wakeLock.acquire(WAKE_LOCK_LIMIT_MS)
                    notifManager.notify(
                        NOTIF_ID_PROGRESS,
                        buildProgressNotification(currentTitle, currentStage, pct, req.jobId),
                    )
                }

                pushProgress(-1, force = true)

                fun showStage(stage: String) {
                    currentStage = stage
                    DownloadCoordinator.updateActiveJob(req.jobId) { it.copy(stage = stage) }
                }

                val isCancelled = { stoppedByTimeLimit || DownloadCoordinator.isCancelled(req.jobId) }

                try {
                    val outcome = if (beamAddress != null) {
                        engine.receiveFromPc(
                            jobId = req.jobId,
                            address = beamAddress,
                            onProgress = { number, count, frac ->
                                showStage(getString(R.string.stage_receiving, number, count))
                                DownloadCoordinator.updateActiveJob(req.jobId) { it.copy(progress = frac) }
                                pushProgress((frac * 100).toInt())
                            },
                            isCancelled = isCancelled,
                        )
                    } else {
                        if (req.updateEngineFirst) {
                            showStage(getString(R.string.settings_updating))
                            pushProgress(-1, force = true)
                            // Without a new version the retry still makes sense
                            runCatching { engine.updateYtDlp() }
                            DownloadCoordinator.refreshEngineVersion(this@DownloadService)
                        }
                        engine.download(
                            processId = req.jobId,
                            rawUrl = req.url,
                            format = req.format,
                            alreadySaved = DownloadCoordinator.findJob(req.jobId)?.savedIds.orEmpty(),
                            onStage = { stage ->
                                showStage(stage)
                                pushProgress(-1, force = true)
                            },
                            onProgress = { frac ->
                                DownloadCoordinator.updateActiveJob(req.jobId) { it.copy(progress = frac) }
                                pushProgress((frac * 100).toInt())
                            },
                            onTitle = { title ->
                                currentTitle = title
                                DownloadCoordinator.updateActiveJob(req.jobId) { it.copy(title = title) }
                            },
                            onSaved = { archiveId ->
                                DownloadCoordinator.updateJob(req.jobId) { it.copy(savedIds = it.savedIds + archiveId) }
                            },
                            isCancelled = isCancelled,
                        )
                    }

                    val first = outcome.savedTracks.firstOrNull()
                    val summary = summarize(outcome, isBeam = beamAddress != null)
                    DownloadCoordinator.updateActiveJob(req.jobId) {
                        it.copy(
                            stage = getString(R.string.stage_done),
                            progress = 1f,
                            status = JobStatus.DONE,
                            detail = summary,
                            savedUri = first?.uri,
                            savedMime = first?.mimeType,
                            canRetry = outcome.failedCount > 0,
                        )
                    }
                    // Cancelled halfway: the finished tracks are kept
                    DownloadCoordinator.updateJob(req.jobId) {
                        if (it.status == JobStatus.CANCELLED) {
                            it.copy(
                                detail = getString(R.string.cancelled_saved, outcome.savedTracks.size),
                                savedUri = first?.uri,
                                savedMime = first?.mimeType,
                            )
                        } else {
                            it
                        }
                    }

                    synchronized(batchLock) {
                        batchCompletedFiles += outcome.savedTracks.size
                        outcome.savedTracks.lastOrNull()?.let { lastFolderName = it.folderName }
                        if (outcome.savedTracks.any { it.folderUnavailable }) folderUnavailable = true
                        if (outcome.savedTracks.size == 1 && first != null) {
                            lastSingleTitle = if (beamAddress != null) first.displayName else currentTitle
                            lastSingleUri = first.uri
                            lastSingleMime = first.mimeType
                        }
                    }
                    DownloadCoordinator.refreshLibrary(this@DownloadService)
                } catch (_: CancellationException) {
                    DownloadCoordinator.updateActiveJob(req.jobId) {
                        it.copy(stage = getString(R.string.stage_cancelled), status = JobStatus.CANCELLED)
                    }
                } catch (e: Throwable) {
                    DownloadCoordinator.updateActiveJob(req.jobId) {
                        it.copy(
                            stage = getString(R.string.stage_error),
                            status = JobStatus.ERROR,
                            detail = describeError(e, isBeam = beamAddress != null),
                            canRetry = e !is NoSafeMatchException,
                            // Offered once: after an update the same button would change nothing
                            offersEngineUpdate = !req.updateEngineFirst && YtDlpErrors.mayNeedUpdate(e.message.orEmpty()),
                            searchQuery = (e as? NoSafeMatchException)?.query,
                        )
                    }
                } finally {
                    if (wakeLock.isHeld) wakeLock.release()
                    activeJobId.set(null)
                    finishOneFromBatch()
                }
            }
        }
    }

    private fun summarize(outcome: DownloadOutcome, isBeam: Boolean): String {
        val saved = outcome.savedTracks
        val parts = mutableListOf<String>()
        parts += when {
            outcome.failedCount > 0 -> getString(R.string.saved_partly, saved.size, outcome.failedCount)
            saved.isEmpty() -> getString(R.string.saved_nothing_new)
            saved.size == 1 && outcome.skippedCount == 0 -> getString(R.string.saved_single, saved.first().displayName)
            else -> getString(R.string.saved_multiple, saved.size)
        }
        if (outcome.skippedCount > 0) parts += getString(R.string.saved_skipped, outcome.skippedCount)
        saved.firstOrNull { it.folderUnavailable }?.let { parts += getString(R.string.folder_unavailable, it.folderName) }
        outcome.error?.let { parts += describeError(it, isBeam) }
        return parts.joinToString(". ") { it.trimEnd('.') }
    }

    private fun describeError(error: Throwable, isBeam: Boolean): String {
        if (error is NoSafeMatchException) return getString(R.string.error_no_safe_match)
        if (error is BeamPinException) return getString(R.string.beam_error_pin)
        if (error is NotBeamException) return getString(R.string.beam_error_address)
        val message = error.message.orEmpty()
        return when (YtDlpErrors.classify(message)) {
            ErrorKind.NO_SPACE -> getString(R.string.error_no_space)
            ErrorKind.NETWORK -> getString(if (isBeam) R.string.beam_error_unreachable else R.string.error_network)
            ErrorKind.BOT_CHECK -> getString(R.string.error_bot_check)
            ErrorKind.RATE_LIMIT -> getString(R.string.error_rate_limit)
            ErrorKind.FORBIDDEN -> getString(R.string.error_forbidden)
            ErrorKind.PRIVATE -> getString(R.string.error_private)
            ErrorKind.AGE -> getString(R.string.error_age)
            ErrorKind.GEO -> getString(R.string.error_geo)
            ErrorKind.DRM -> getString(R.string.error_drm)
            ErrorKind.UNAVAILABLE -> getString(R.string.error_unavailable)
            ErrorKind.UNSUPPORTED -> getString(R.string.error_unsupported)
            ErrorKind.OUTDATED -> getString(R.string.error_outdated)
            ErrorKind.OTHER -> YtDlpErrors.readable(message).ifEmpty { getString(R.string.stage_error) }
        }
    }

    /** Android 15 allows 6 hours of this work per day and crashes the app when the service does not stop. */
    override fun onTimeout(startId: Int, fgsType: Int) {
        stoppedByTimeLimit = true
        DownloadCoordinator.failActiveJobs(getString(R.string.stage_error), getString(R.string.error_time_limit))
        val engine = DownloadCoordinator.getEngine(this)
        activeJobId.get()?.let { jobId -> thread { engine.cancel(jobId) } }
        stopForeground(STOP_FOREGROUND_REMOVE)
        stopSelf()
    }

    private fun finishOneFromBatch() {
        val snapshot = synchronized(batchLock) {
            pendingCount = (pendingCount - 1).coerceAtLeast(0)
            if (pendingCount == 0) {
                BatchSnapshot(
                    totalJobs = batchTotalJobs,
                    completedFiles = batchCompletedFiles,
                    singleTitle = lastSingleTitle,
                    singleUri = lastSingleUri,
                    singleMime = lastSingleMime,
                    folderName = lastFolderName ?: AppPrefs.DEFAULT_FOLDER,
                    folderUnavailable = folderUnavailable,
                )
            } else {
                null
            }
        }
        if (snapshot != null) {
            postBatchCompletionNotification(snapshot)
            // Re-check pendingCount under batchLock on Main so a concurrent ACTION_ENQUEUE is never killed
            serviceScope.launch(Dispatchers.Main) {
                val shouldStopId = synchronized(batchLock) {
                    if (pendingCount == 0) lastStartId else -1
                }
                if (shouldStopId >= 0) {
                    stopForeground(STOP_FOREGROUND_REMOVE)
                    stopSelf(shouldStopId)
                }
            }
        }
    }

    private data class BatchSnapshot(
        val totalJobs: Int,
        val completedFiles: Int,
        val singleTitle: String?,
        val singleUri: Uri?,
        val singleMime: String?,
        val folderName: String,
        val folderUnavailable: Boolean,
    )

    private fun postBatchCompletionNotification(snapshot: BatchSnapshot) {
        if (snapshot.completedFiles <= 0) return
        val isSingleTrack = snapshot.totalJobs == 1 && snapshot.completedFiles == 1

        val title = if (isSingleTrack) {
            getString(R.string.notif_done_single_title)
        } else {
            getString(R.string.notif_done_batch_title)
        }
        val text = when {
            snapshot.folderUnavailable -> getString(R.string.folder_unavailable, snapshot.folderName)
            isSingleTrack -> snapshot.singleTitle ?: snapshot.folderName
            else -> getString(R.string.notif_done_batch_text, snapshot.completedFiles, snapshot.folderName)
        }

        // Before Android 10 the saved file has a file:// URI, which must not leave the app
        val tapIntent = if (isSingleTrack && snapshot.singleUri?.scheme == "content") {
            Intent(Intent.ACTION_VIEW).apply {
                setDataAndType(snapshot.singleUri, snapshot.singleMime ?: "audio/*")
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
            }
        } else {
            Intent(this, MainActivity::class.java).apply {
                addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP)
            }
        }

        val pendingTap = PendingIntent.getActivity(
            this,
            NOTIF_ID_DONE,
            tapIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )

        val notif = NotificationCompat.Builder(this, CHANNEL_DONE)
            .setSmallIcon(R.drawable.ic_ghostrip)
            .setContentTitle(title)
            .setContentText(text)
            .setAutoCancel(true)
            .setContentIntent(pendingTap)
            .build()

        notifManager.notify(NOTIF_ID_DONE, notif)
    }

    private fun promoteToForeground(title: String, text: String, progress: Int, jobId: String) {
        val notif = buildProgressNotification(title, text, progress, jobId)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(NOTIF_ID_PROGRESS, notif, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC)
        } else {
            startForeground(NOTIF_ID_PROGRESS, notif)
        }
    }

    private fun buildProgressNotification(
        title: String,
        text: String,
        progress: Int,
        jobId: String,
    ): Notification {
        val openIntent = PendingIntent.getActivity(
            this,
            0,
            Intent(this, MainActivity::class.java).apply {
                addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP)
            },
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )

        val cancelIntent = PendingIntent.getService(
            this,
            jobId.hashCode(),
            Intent(this, DownloadService::class.java).apply {
                action = ACTION_CANCEL
                putExtra(EXTRA_JOB_ID, jobId)
            },
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )

        return NotificationCompat.Builder(this, CHANNEL_PROGRESS)
            .setSmallIcon(R.drawable.ic_ghostrip)
            .setContentTitle(title)
            .setContentText(text)
            .setOnlyAlertOnce(true)
            .setOngoing(true)
            .setContentIntent(openIntent)
            .setProgress(100, progress.coerceIn(0, 100), progress < 0)
            .addAction(0, getString(R.string.btn_cancel), cancelIntent)
            .build()
    }

    private fun ensureNotificationChannels() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val progressChannel = NotificationChannel(
                CHANNEL_PROGRESS,
                getString(R.string.notif_channel_progress),
                NotificationManager.IMPORTANCE_LOW,
            )
            val doneChannel = NotificationChannel(
                CHANNEL_DONE,
                getString(R.string.notif_channel_done),
                NotificationManager.IMPORTANCE_DEFAULT,
            )
            notifManager.createNotificationChannel(progressChannel)
            notifManager.createNotificationChannel(doneChannel)
        }
    }

    override fun onDestroy() {
        serviceScope.cancel()
        if (wakeLock.isHeld) wakeLock.release()
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null

    companion object {
        private const val CHANNEL_PROGRESS = "phazmo_progress"
        private const val CHANNEL_DONE = "phazmo_done"
        private const val NOTIF_ID_PROGRESS = 1001
        private const val NOTIF_ID_DONE = 1002

        const val ACTION_ENQUEUE = "com.phazmo.downloader.ACTION_ENQUEUE"
        const val ACTION_CANCEL = "com.phazmo.downloader.ACTION_CANCEL"
        const val EXTRA_URL = "extra_url"
        const val EXTRA_FORMAT = "extra_format"
        const val EXTRA_JOB_ID = "extra_job_id"
        const val EXTRA_UPDATE_ENGINE = "extra_update_engine"
        private const val WAKE_LOCK_LIMIT_MS = 60 * 60 * 1_000L

        fun enqueue(context: Context, url: String, format: AudioFormat) = enqueue(context, url, format, null, false)

        fun retry(context: Context, job: DownloadJobUi, updateEngine: Boolean) =
            enqueue(context, job.url, job.format, job.id, updateEngine)

        private fun enqueue(context: Context, url: String, format: AudioFormat, jobId: String?, updateEngine: Boolean) {
            val intent = Intent(context, DownloadService::class.java).apply {
                action = ACTION_ENQUEUE
                putExtra(EXTRA_URL, url)
                putExtra(EXTRA_FORMAT, format.name)
                putExtra(EXTRA_JOB_ID, jobId)
                putExtra(EXTRA_UPDATE_ENGINE, updateEngine)
            }
            ContextCompat.startForegroundService(context, intent)
        }

        fun cancel(context: Context, jobId: String) {
            val intent = Intent(context, DownloadService::class.java).apply {
                action = ACTION_CANCEL
                putExtra(EXTRA_JOB_ID, jobId)
            }
            context.startService(intent)
        }
    }
}
