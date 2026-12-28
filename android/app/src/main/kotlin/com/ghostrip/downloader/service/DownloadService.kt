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
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import com.ghostrip.downloader.MainActivity
import com.ghostrip.downloader.R
import com.ghostrip.downloader.data.AppPrefs
import com.ghostrip.downloader.engine.AudioFormat
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.launch
import java.util.UUID
import java.util.concurrent.atomic.AtomicReference

private data class QueuedRequest(
    val jobId: String,
    val url: String,
    val format: AudioFormat,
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
    private var pendingCount = 0
    private var lastStartId = -1

    override fun onCreate() {
        super.onCreate()
        notifManager = getSystemService(NotificationManager::class.java)
        ensureNotificationChannels()
        startWorkerLoop()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_CANCEL -> {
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

                if (url.isNotEmpty()) {
                    val jobId = UUID.randomUUID().toString()
                    DownloadCoordinator.addJob(
                        DownloadJobUi(
                            id = jobId,
                            url = url,
                            title = url,
                            format = format,
                            stage = getString(R.string.stage_queued),
                            progress = 0f,
                            status = JobStatus.QUEUED,
                        ),
                    )
                    val wasIdle = synchronized(batchLock) {
                        lastStartId = startId
                        val idle = pendingCount == 0
                        if (idle) {
                            batchTotalJobs = 0
                            batchCompletedFiles = 0
                            lastSingleTitle = null
                            lastSingleUri = null
                            lastSingleMime = null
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
                    queue.trySend(QueuedRequest(jobId = jobId, url = url, format = format))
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

                var currentTitle = req.url
                var currentStage = getString(R.string.stage_downloading)
                var lastNotifMs = 0L

                fun pushProgress(pct: Int, force: Boolean = false) {
                    val now = System.currentTimeMillis()
                    if (!force && now - lastNotifMs < 400L) return
                    lastNotifMs = now
                    notifManager.notify(
                        NOTIF_ID_PROGRESS,
                        buildProgressNotification(currentTitle, currentStage, pct, req.jobId),
                    )
                }

                pushProgress(-1, force = true)

                try {
                    val outcome = engine.download(
                        processId = req.jobId,
                        rawUrl = req.url,
                        format = req.format,
                        onStage = { stage ->
                            currentStage = stage
                            DownloadCoordinator.updateActiveJob(req.jobId) { it.copy(stage = stage) }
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
                        isCancelled = { DownloadCoordinator.isCancelled(req.jobId) },
                    )

                    val first = outcome.savedTracks.firstOrNull()
                    val summary = if (outcome.savedTracks.size == 1 && first != null) {
                        getString(R.string.saved_single, first.displayName)
                    } else {
                        getString(R.string.saved_multiple, outcome.savedTracks.size)
                    }
                    DownloadCoordinator.updateActiveJob(req.jobId) {
                        it.copy(
                            stage = getString(R.string.stage_done),
                            progress = 1f,
                            status = JobStatus.DONE,
                            detail = summary,
                            savedUri = first?.uri,
                            savedMime = first?.mimeType,
                        )
                    }

                    synchronized(batchLock) {
                        batchCompletedFiles += outcome.savedTracks.size
                        if (outcome.savedTracks.size == 1 && first != null) {
                            lastSingleTitle = currentTitle
                            lastSingleUri = first.uri
                            lastSingleMime = first.mimeType
                        }
                    }
                    DownloadCoordinator.refreshLibrary(this@DownloadService)
                } catch (_: CancellationException) {
                    DownloadCoordinator.updateJob(req.jobId) {
                        it.copy(stage = getString(R.string.stage_cancelled), status = JobStatus.CANCELLED)
                    }
                } catch (e: Throwable) {
                    if (!DownloadCoordinator.isCancelled(req.jobId)) {
                        DownloadCoordinator.updateActiveJob(req.jobId) {
                            it.copy(
                                stage = getString(R.string.stage_error),
                                status = JobStatus.ERROR,
                                detail = e.message?.take(200) ?: getString(R.string.stage_error),
                            )
                        }
                    }
                } finally {
                    activeJobId.set(null)
                    finishOneFromBatch()
                }
            }
        }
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
                    stopStartId = lastStartId,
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
        val stopStartId: Int,
    )

    private fun postBatchCompletionNotification(snapshot: BatchSnapshot) {
        if (snapshot.completedFiles <= 0) return
        val folderName = AppPrefs(this).getFolderDisplayName()
        val isSingleTrack = snapshot.totalJobs == 1 && snapshot.completedFiles == 1

        val title = if (isSingleTrack) {
            getString(R.string.notif_done_single_title)
        } else {
            getString(R.string.notif_done_batch_title)
        }
        val text = if (isSingleTrack) {
            snapshot.singleTitle ?: folderName
        } else {
            getString(R.string.notif_done_batch_text, snapshot.completedFiles, folderName)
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

        fun enqueue(context: Context, url: String, format: AudioFormat) {
            val intent = Intent(context, DownloadService::class.java).apply {
                action = ACTION_ENQUEUE
                putExtra(EXTRA_URL, url)
                putExtra(EXTRA_FORMAT, format.name)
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
