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
import android.os.SystemClock
import android.text.format.DateFormat
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import com.ghostrip.downloader.AppLanguage
import com.ghostrip.downloader.MainActivity
import com.ghostrip.downloader.R
import com.ghostrip.downloader.data.AppPrefs
import com.ghostrip.downloader.engine.AudioFormat
import com.ghostrip.downloader.engine.BeamAddress
import com.ghostrip.downloader.engine.BeamClient
import com.ghostrip.downloader.engine.BeamPinException
import com.ghostrip.downloader.engine.DownloadEvents
import com.ghostrip.downloader.engine.DownloadOutcome
import com.ghostrip.downloader.engine.DownloaderEngine
import com.ghostrip.downloader.engine.ErrorKind
import com.ghostrip.downloader.engine.NoSafeMatchException
import com.ghostrip.downloader.engine.NotBeamException
import com.ghostrip.downloader.engine.UrlResolver
import com.ghostrip.downloader.engine.YtDlpErrors
import java.io.IOException
import java.util.Date
import java.util.UUID
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.concurrent.thread
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.emitAll
import kotlinx.coroutines.flow.filter
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.flatMapLatest
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.merge
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull

private data class QueuedRequest(
    val jobId: String,
    val url: String,
    val format: AudioFormat,
    val updateEngineFirst: Boolean,
)

/** Only mobile data is left, and the user wants to download over Wi-Fi. */
private class MobileDataException : IOException("Network is unreachable")

class DownloadService : Service() {
    private val serviceScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val queue = Channel<QueuedRequest>(Channel.UNLIMITED)

    private lateinit var notifManager: NotificationManager
    private lateinit var engine: DownloaderEngine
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
    private lateinit var network: NetworkMonitor
    private lateinit var prefs: AppPrefs

    /** Time that may still be spent waiting for a connection, shared by all jobs of one batch. */
    @Volatile
    private var networkWaitLeftMs = BATCH_NETWORK_WAIT_MS

    @Volatile
    private var stoppedByTimeLimit = false

    override fun attachBaseContext(newBase: Context) = super.attachBaseContext(AppLanguage.wrap(newBase))

    override fun onCreate() {
        super.onCreate()
        notifManager = getSystemService(NotificationManager::class.java)
        wakeLock = getSystemService(PowerManager::class.java)
            .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "phazmo:download")
            .apply { setReferenceCounted(false) }
        engine = DownloadCoordinator.getEngine(this)
        network = NetworkMonitor(this)
        prefs = AppPrefs(this)
        DownloadCoordinator.restoreUnfinishedJobs(this)
        ensureNotificationChannels(this)
        startWorkerLoop()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_CANCEL -> {
                val targetId = intent.getStringExtra(EXTRA_JOB_ID) ?: DownloadCoordinator.runningJob.value
                if (targetId != null) {
                    // A job that has just finished stays finished
                    DownloadCoordinator.updateActiveJob(targetId) {
                        // The rest of a list can still be had without starting it all over
                        it.copy(
                            stage = getString(R.string.stage_cancelled),
                            status = JobStatus.CANCELLED,
                            canSkipWait = false,
                            canRetry = it.total != null,
                        )
                    }
                    cancelProcess(targetId)
                }
                val isIdle = synchronized(batchLock) {
                    lastStartId = startId
                    pendingCount == 0
                }
                // The tap came after the last job, so nothing else would stop the service
                if (isIdle) stopSelf(startId)
                return START_NOT_STICKY
            }
            ACTION_ENQUEUE -> {
                val url = intent.getStringExtra(EXTRA_URL)?.trim().orEmpty()
                val fmtName = intent.getStringExtra(EXTRA_FORMAT)
                val format = AudioFormat.entries.firstOrNull { it.name == fmtName }
                    ?: prefs.getDefaultFormat()

                val retried = intent.getStringExtra(EXTRA_JOB_ID)?.let(DownloadCoordinator::findJob)
                val beamPaths = intent.getStringArrayListExtra(EXTRA_BEAM_PATHS)
                // A second tap on Retry, or a link that is shared while it is already in the queue
                if (retried?.isPending == true || (retried == null && DownloadCoordinator.jobs.value.hasActive(url, format, beamPaths))) {
                    ignoreStart(startId)
                    return START_NOT_STICKY
                }
                if (url.isEmpty()) {
                    ignoreStart(startId)
                } else {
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
                        beamPaths = beamPaths,
                        artist = retried?.artist,
                        coverUrl = retried?.coverUrl,
                        total = retried?.total,
                    )
                    if (retried?.status == JobStatus.PAUSED) notifManager.cancel(NOTIF_ID_PAUSED)
                    if (retried != null) DownloadCoordinator.updateJob(jobId) { job } else DownloadCoordinator.addJob(job)
                    DownloadCoordinator.loadPreview(job)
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
                            networkWaitLeftMs = BATCH_NETWORK_WAIT_MS
                        }
                        batchTotalJobs++
                        pendingCount++
                        idle
                    }
                    // Promote to foreground only when starting from idle so subsequent ACTION_ENQUEUE
                    // calls never overwrite the active job's progress notification or Cancel jobId.
                    if (wasIdle && !promoteToForeground(jobId)) {
                        synchronized(batchLock) {
                            batchTotalJobs--
                            pendingCount--
                        }
                        pauseQueue(R.string.paused_not_allowed)
                        // Spares a start that is already on its way
                        if (stopSelfResult(startId)) stopForeground(STOP_FOREGROUND_REMOVE)
                        return START_NOT_STICKY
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

    /** Nothing to do, but Android still wants a foreground service after every startForegroundService. */
    private fun ignoreStart(startId: Int) {
        val isIdle = synchronized(batchLock) {
            lastStartId = startId
            pendingCount == 0
        }
        if (!isIdle) return
        promoteToForeground(jobId = "")
        if (stopSelfResult(startId)) stopForeground(STOP_FOREGROUND_REMOVE)
    }

    private fun startWorkerLoop() {
        serviceScope.launch {
            for (req in queue) {
                DownloadCoordinator.setRunningJob(req.jobId)
                try {
                    // Cancelled and paused jobs are still in the channel
                    if (DownloadCoordinator.findJob(req.jobId)?.status == JobStatus.QUEUED) runJob(req)
                } finally {
                    if (wakeLock.isHeld) wakeLock.release()
                    DownloadCoordinator.setRunningJob(null)
                    // On the thread of onStartCommand, so that no new job can come between the last look at the queue and the stop
                    serviceScope.launch(Dispatchers.Main) { finishOneFromBatch() }
                }
            }
        }
    }

    private suspend fun runJob(req: QueuedRequest) {
        val beamAddress = BeamClient.parseAddress(req.url)
        val isBeam = beamAddress != null
        val progress = JobProgress(req.jobId)
        updateActive(req.jobId) { it.copy(status = JobStatus.RUNNING, stage = progress.stage, detail = null) }
        progress.notify(-1, force = true)
        try {
            var updatesEngine = req.updateEngineFirst
            var wasBlocked = false
            val result = downloadWithNetworkRetry(
                maxRetries = NETWORK_RETRY_PAUSES_MS.size,
                // Beam reports no ids, but the number of the file it has got to grows in the same way
                savedCount = { (DownloadCoordinator.findJob(req.jobId)?.savedIds?.size ?: 0) + progress.fileReached },
                isNetworkFailure = { isNetworkFailure(it, isBeam) },
                waitForNetwork = { retry -> waitForNetwork(req.jobId, retry, isBeam, progress) },
                maxBlockRetries = if (isBeam) 0 else BLOCK_PAUSES_MS.size,
                isBlock = { !isBeam && isBlock(it) },
                waitForBlock = { error, retry ->
                    wasBlocked = true
                    waitForBlock(req, error, BLOCK_PAUSES_MS[retry], progress)
                },
            ) {
                updateActive(req.jobId) { it.copy(status = JobStatus.RUNNING, stage = progress.stage, canSkipWait = false, waitsForWifi = false) }
                if (beamAddress != null) {
                    receive(req, beamAddress, progress)
                } else {
                    offMobileData(req.jobId) { hasLeftWifi ->
                        if (updatesEngine) updateEngine(progress)
                        updatesEngine = false
                        download(req, progress, wasBlocked, hasLeftWifi)
                    }
                }
            }
            if (result.isBlocked) {
                countSaved(result.outcome, isBeam, progress.title)
                if (!stoppedByTimeLimit) pauseQueue(R.string.paused_blocked)
            } else if (result.networkLost) {
                countSaved(result.outcome, isBeam, progress.title)
                if (!stoppedByTimeLimit) {
                    val waitsForWifi = !isBeam && isMobileForbidden()
                    pauseQueue(if (waitsForWifi) R.string.paused_no_wifi else R.string.paused_no_network, waitsForWifi)
                }
            } else {
                showOutcome(req.jobId, result.outcome, isBeam, progress.title)
            }
        } catch (_: CancellationException) {
            // Not the user's cancel when the service itself is going away
            currentCoroutineContext().ensureActive()
            updateActive(req.jobId) { it.copy(stage = getString(R.string.stage_cancelled), status = JobStatus.CANCELLED, current = null) }
        } catch (e: Throwable) {
            updateActive(req.jobId) {
                it.copy(
                    stage = getString(R.string.stage_error),
                    status = JobStatus.ERROR,
                    current = null,
                    detail = describeError(e, isBeam),
                    canRetry = e !is NoSafeMatchException,
                    // Offered once: after an update the same button would change nothing
                    offersEngineUpdate = !req.updateEngineFirst && YtDlpErrors.mayNeedUpdate(e.message.orEmpty()),
                    searchQuery = (e as? NoSafeMatchException)?.query,
                )
            }
        }
    }

    private suspend fun updateEngine(progress: JobProgress) {
        progress.showStage(getString(R.string.settings_updating))
        // Without a new version the retry still makes sense
        runCatching { engine.updateYtDlp() }
        DownloadCoordinator.refreshEngineVersion(this)
        progress.stage = getString(R.string.stage_downloading)
    }

    /** A failure that a new try can solve once the connection is back. */
    private fun isNetworkFailure(error: Throwable, isBeam: Boolean): Boolean {
        if (error is NoSafeMatchException || error is BeamPinException || error is NotBeamException) return false
        if (error is MobileDataException) return true
        val kind = YtDlpErrors.classify(error.message.orEmpty())
        return when {
            kind == ErrorKind.NO_SPACE -> false
            // With the Wi-Fi up it is the PC that does not answer, and BeamClient has already tried several times
            isBeam -> !network.isOnline(NetworkNeed.LAN)
            kind == ErrorKind.NETWORK -> true
            // Some messages do not say why, e.g. "Could not read this link"
            else -> kind == ErrorKind.OTHER && !network.isOnline(NetworkNeed.INTERNET)
        }
    }

    private fun isMobileForbidden() = prefs.getWifiOnly() && !DownloadCoordinator.mobileAllowed.value && network.isMobile()

    /** The setting, unless the user has allowed mobile data for this time. */
    private fun wifiOnly(): Flow<Boolean> = combine(prefs.wifiOnly(), DownloadCoordinator.mobileAllowed) { wifiOnly, isAllowed -> wifiOnly && !isAllowed }

    /**
     * Runs [work] only while the network is allowed. When the phone leaves the Wi-Fi halfway, the download stops
     * at once instead of going on over mobile data, and counts as one that lost its connection.
     */
    private suspend fun offMobileData(jobId: String, work: suspend (hasLeftWifi: () -> Boolean) -> DownloadOutcome): DownloadOutcome {
        if (isMobileForbidden()) throw MobileDataException()
        val hasLeft = AtomicBoolean(false)
        fun isInterrupted() = hasLeft.get() && !isStopped(jobId)
        return coroutineScope {
            val guard = launch {
                combine(wifiOnly(), network.mobile()) { wifiOnly, isMobile -> wifiOnly && isMobile }.first { it }
                hasLeft.set(true)
                engine.cancel(jobId)
            }
            try {
                val outcome = work(hasLeft::get)
                if (isInterrupted()) outcome.copy(error = MobileDataException()) else outcome
            } catch (e: Exception) {
                throw if (isInterrupted()) MobileDataException() else e
            } finally {
                guard.cancel()
            }
        }
    }

    /** The connection a job may use, also after the user changes the setting. */
    @OptIn(ExperimentalCoroutinesApi::class)
    private fun allowedNetwork(isBeam: Boolean): Flow<Boolean> =
        if (isBeam) {
            network.online(NetworkNeed.LAN)
        } else {
            wifiOnly().flatMapLatest { network.online(if (it) NetworkNeed.WIFI_INTERNET else NetworkNeed.INTERNET) }
        }

    /**
     * Waits for a usable connection, for a limited time: this service may only run 6 hours a day, and waiting
     * counts too. The job can be cancelled meanwhile.
     */
    private suspend fun waitForNetwork(jobId: String, retry: Int, isBeam: Boolean, progress: JobProgress): NetworkWait {
        if (isStopped(jobId)) return NetworkWait.CANCELLED
        val stage = progress.stage
        val waitsForWifi = !isBeam && isMobileForbidden()
        progress.stage = getString(if (waitsForWifi) R.string.stage_waiting_wifi else R.string.stage_waiting_network)
        updateActive(jobId) { it.copy(status = JobStatus.WAITING_NETWORK, stage = progress.stage, progress = 0f, waitsForWifi = waitsForWifi) }
        progress.notify(-1, force = true)

        // A moment first: the phone may still be changing networks, and a site may need a breath
        val pause = NETWORK_RETRY_PAUSES_MS[retry.coerceAtMost(NETWORK_RETRY_PAUSES_MS.lastIndex)]
        val limit = minOf(SINGLE_NETWORK_WAIT_MS, networkWaitLeftMs).coerceAtLeast(pause + MIN_NETWORK_WAIT_MS)
        // Without it the phone may sleep through the time limit
        wakeLock.acquire(limit + MIN_NETWORK_WAIT_MS)
        val started = SystemClock.elapsedRealtime()
        val result = withTimeoutOrNull(limit) {
            val online = flow {
                delay(pause)
                emitAll(allowedNetwork(isBeam).filter { it })
            }.map { NetworkWait.ONLINE }
            // Cancel, or a pause by the time limit of Android
            val stopped = DownloadCoordinator.jobs
                .filter { DownloadCoordinator.findJob(jobId)?.status != JobStatus.WAITING_NETWORK }
                .map { NetworkWait.CANCELLED }
            merge(online, stopped).first()
        } ?: NetworkWait.TIMED_OUT
        networkWaitLeftMs = (networkWaitLeftMs - (SystemClock.elapsedRealtime() - started)).coerceAtLeast(0L)
        progress.stage = stage
        return result
    }

    /** The site wants a break. Asking again right away would only make it longer. */
    private fun isBlock(error: Throwable): Boolean =
        error !is NoSafeMatchException &&
            YtDlpErrors.classify(error.message.orEmpty()) in setOf(ErrorKind.BOT_CHECK, ErrorKind.RATE_LIMIT)

    /** The whole queue waits, until the time is over or the user does not want to wait any longer. */
    private suspend fun waitForBlock(req: QueuedRequest, error: Throwable, pauseMs: Long, progress: JobProgress): NetworkWait {
        val jobId = req.jobId
        if (isStopped(jobId)) return NetworkWait.CANCELLED
        val isOtherSite = UrlResolver.detectSupportedSourceKey(req.url) in setOf("soundcloud", "bandcamp") &&
            YtDlpErrors.classify(error.message.orEmpty()) != ErrorKind.BOT_CHECK
        val time = DateFormat.getTimeFormat(this).format(Date(System.currentTimeMillis() + pauseMs))
        val stage = progress.stage
        progress.stage = getString(if (isOtherSite) R.string.stage_waiting_site else R.string.stage_waiting_youtube, time)
        updateActive(jobId) {
            it.copy(status = JobStatus.WAITING_NETWORK, stage = progress.stage, progress = 0f, current = null, canSkipWait = true)
        }
        progress.notify(-1, force = true)
        // Without it the phone may sleep through the end of the wait
        wakeLock.acquire(pauseMs + MIN_NETWORK_WAIT_MS)
        val result = withTimeoutOrNull(pauseMs) {
            val skipped = DownloadCoordinator.skippedWaits.filter { it == jobId }.map { NetworkWait.ONLINE }
            val stopped = DownloadCoordinator.jobs
                .filter { DownloadCoordinator.findJob(jobId)?.status != JobStatus.WAITING_NETWORK }
                .map { NetworkWait.CANCELLED }
            merge(skipped, stopped).first()
        } ?: NetworkWait.ONLINE
        progress.stage = stage
        return result
    }

    /** Stops everything that is still in the queue, with a way back: Resume all in the app. */
    private fun pauseQueue(reason: Int, waitsForWifi: Boolean = false) {
        DownloadCoordinator.pausePendingJobs(getString(R.string.stage_paused), getString(reason), waitsForWifi)
        postPausedNotification(this, getString(reason))
    }

    private suspend fun receive(req: QueuedRequest, address: BeamAddress, progress: JobProgress): DownloadOutcome =
        engine.receiveFromPc(
            jobId = req.jobId,
            address = address,
            chosen = DownloadCoordinator.findJob(req.jobId)?.beamPaths,
            onProgress = { number, count, fraction ->
                progress.fileReached = number
                progress.stage = getString(R.string.stage_receiving, number, count)
                progress.showFraction(fraction)
            },
            isCancelled = { isStopped(req.jobId) },
        )

    private suspend fun download(req: QueuedRequest, progress: JobProgress, wasBlocked: Boolean, hasLeftWifi: () -> Boolean): DownloadOutcome =
        engine.download(
            processId = req.jobId,
            rawUrl = req.url,
            format = req.format,
            alreadySaved = DownloadCoordinator.findJob(req.jobId)?.savedIds.orEmpty(),
            notFound = DownloadCoordinator.findJob(req.jobId)?.notFoundIds.orEmpty(),
            isCareful = wasBlocked,
            events = DownloadEvents(
                onStage = progress::showStage,
                onProgress = progress::showFraction,
                onTitle = progress::showTitle,
                onTotal = { total -> updateActive(req.jobId) { it.copy(total = total) } },
                onItem = { title -> updateActive(req.jobId) { it.copy(current = title) } },
                onSaved = { archiveId ->
                    DownloadCoordinator.updateJob(req.jobId) { it.copy(savedIds = it.savedIds + archiveId) }
                },
                onNotFound = { archiveId ->
                    DownloadCoordinator.updateJob(req.jobId) { it.copy(notFoundIds = it.notFoundIds + archiveId) }
                },
                isCancelled = { hasLeftWifi() || isStopped(req.jobId) },
            ),
        )

    private fun isStopped(jobId: String) = stoppedByTimeLimit || DownloadCoordinator.isCancelled(jobId)

    /** After the time limit the job may already run again in a new service, so this one leaves it alone. */
    private fun updateActive(jobId: String, transform: (DownloadJobUi) -> DownloadJobUi) {
        if (!stoppedByTimeLimit) DownloadCoordinator.updateActiveJob(jobId, transform)
    }

    /** Shows how far one job is, on the screen and in the notification. */
    private inner class JobProgress(private val jobId: String) {
        /** What the user knows the job by; never the bare address. */
        val title: String get() = DownloadCoordinator.findJob(jobId)?.fullName ?: getString(R.string.notif_downloading_title)
        var stage = getString(R.string.stage_downloading)
        /** The last Beam file that was worked on; stays 0 for other downloads. */
        var fileReached = 0
        private var lastNotifMs = 0L

        fun showStage(text: String) {
            stage = text
            updateActive(jobId) { it.copy(stage = text) }
            notify(-1, force = true)
        }

        /** Only when the link itself has not told a better one. */
        fun showTitle(text: String) {
            updateActive(jobId) { if (it.name == null) it.copy(title = text) else it }
        }

        fun showFraction(fraction: Float) {
            updateActive(jobId) { it.copy(stage = stage, progress = fraction) }
            notify((fraction * 100).toInt())
        }

        fun notify(percent: Int, force: Boolean = false) {
            if (stoppedByTimeLimit) return
            val now = System.currentTimeMillis()
            if (!force && now - lastNotifMs < 400L) return
            lastNotifMs = now
            // Every sign of progress starts the time limit again
            wakeLock.acquire(WAKE_LOCK_LIMIT_MS)
            notifManager.notify(NOTIF_ID_PROGRESS, buildProgressNotification(title, stage, percent, jobId))
        }
    }

    private fun showOutcome(jobId: String, outcome: DownloadOutcome, isBeam: Boolean, title: String) {
        val saved = outcome.savedTracks
        val first = saved.firstOrNull()
        val summary = summarize(outcome, isBeam)
        DownloadCoordinator.updateJob(jobId) {
            when {
                // Cancelled halfway: the finished tracks are kept
                it.status == JobStatus.CANCELLED -> it.copy(
                    current = null,
                    detail = getString(R.string.cancelled_saved, saved.size),
                    savedUri = first?.uri,
                    savedMime = first?.mimeType,
                )
                it.isPending && !stoppedByTimeLimit -> it.copy(
                    stage = getString(R.string.stage_done),
                    progress = 1f,
                    status = JobStatus.DONE,
                    current = null,
                    detail = summary,
                    savedUri = first?.uri,
                    savedMime = first?.mimeType,
                    savedBytes = saved.singleOrNull()?.sizeBytes ?: 0L,
                    canRetry = outcome.failedCount > 0 || outcome.notFoundCount > 0,
                    needsAttention = outcome.failedCount > 0 || outcome.notFoundCount > 0 || outcome.listLimit != null ||
                        outcome.error != null || saved.any { track -> track.folderUnavailable },
                )
                else -> it
            }
        }
        countSaved(outcome, isBeam, title)
    }

    /** Remembers what a job has saved for the notification at the end of the batch. */
    private fun countSaved(outcome: DownloadOutcome, isBeam: Boolean, title: String) {
        val saved = outcome.savedTracks
        val first = saved.firstOrNull()
        synchronized(batchLock) {
            batchCompletedFiles += saved.size
            saved.lastOrNull()?.let { lastFolderName = it.folderName }
            if (saved.any { it.folderUnavailable }) folderUnavailable = true
            if (saved.size == 1 && first != null) {
                lastSingleTitle = if (isBeam) first.displayName else title
                lastSingleUri = first.uri
                lastSingleMime = first.mimeType
            }
        }
        DownloadCoordinator.refreshLibrary(this)
    }

    private fun summarize(outcome: DownloadOutcome, isBeam: Boolean): String {
        val saved = outcome.savedTracks
        val parts = mutableListOf<String>()
        parts += when {
            outcome.failedCount > 0 -> getString(R.string.saved_partly, saved.size, outcome.failedCount)
            saved.isEmpty() -> getString(R.string.saved_nothing_new)
            // The title and the size are already on the card; a Beam job is named after the computer instead
            saved.size == 1 && outcome.skippedCount == 0 ->
                if (isBeam) getString(R.string.saved_single, saved.first().displayName) else getString(R.string.saved_one)
            else -> resources.getQuantityString(R.plurals.saved_multiple, saved.size, saved.size)
        }
        if (outcome.skippedCount > 0) parts += getString(R.string.saved_skipped, outcome.skippedCount)
        if (outcome.notFoundCount > 0) parts += getString(R.string.saved_not_found, outcome.notFoundCount)
        outcome.listLimit?.let {
            parts += if (it.total != null) {
                getString(R.string.list_cut, it.taken, it.total)
            } else {
                getString(R.string.list_maybe_cut, it.taken)
            }
        }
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
        pauseQueue(R.string.paused_time_limit)
        DownloadCoordinator.runningJob.value?.let(::cancelProcess)
        stopForeground(STOP_FOREGROUND_REMOVE)
        stopSelf()
    }

    /** Ending yt-dlp runs a shell command and waits for it, which must not hold up the main thread. */
    private fun cancelProcess(jobId: String) {
        thread { engine.cancel(jobId) }
    }

    /** For the main thread only. */
    private fun finishOneFromBatch() {
        val (snapshot, stopId) = synchronized(batchLock) {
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
                ) to lastStartId
            } else {
                return
            }
        }
        DownloadCoordinator.setMobileAllowed(false)
        // After the time limit the "paused" notification says what happened
        if (!stoppedByTimeLimit) postBatchCompletionNotification(snapshot)
        // A start that Android has not delivered yet keeps the service, and in the foreground
        if (stopSelfResult(stopId)) stopForeground(STOP_FOREGROUND_REMOVE)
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
            else -> resources.getQuantityString(
                R.plurals.notif_done_batch_text,
                snapshot.completedFiles,
                snapshot.completedFiles,
                snapshot.folderName,
            )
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

    /** False when Android does not let the service start, e.g. after the daily limit of Android 15. */
    private fun promoteToForeground(jobId: String): Boolean {
        val notif = buildProgressNotification(
            title = getString(R.string.notif_downloading_title),
            text = getString(R.string.stage_queued),
            progress = -1,
            jobId = jobId,
        )
        return try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                startForeground(NOTIF_ID_PROGRESS, notif, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC)
            } else {
                startForeground(NOTIF_ID_PROGRESS, notif)
            }
            true
        } catch (e: IllegalStateException) {
            // ForegroundServiceStartNotAllowedException, which only exists from Android 12
            Log.w(TAG, "Android refused the foreground service", e)
            false
        } catch (e: SecurityException) {
            Log.w(TAG, "Android refused the type of the foreground service", e)
            false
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

    override fun onDestroy() {
        DownloadCoordinator.setRunningJob(null)
        serviceScope.cancel()
        if (wakeLock.isHeld) wakeLock.release()
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null

    companion object {
        private const val TAG = "Phazmo"
        private const val CHANNEL_PROGRESS = "phazmo_progress"
        private const val CHANNEL_DONE = "phazmo_done"
        private const val NOTIF_ID_PROGRESS = 1001
        private const val NOTIF_ID_DONE = 1002
        private const val NOTIF_ID_PAUSED = 1003

        /** One try per pause; the length of the list is the number of tries. */
        private val NETWORK_RETRY_PAUSES_MS = longArrayOf(2_000L, 10_000L, 30_000L)
        /** How long the queue rests each time a site refuses. */
        private val BLOCK_PAUSES_MS = longArrayOf(5 * 60 * 1_000L, 15 * 60 * 1_000L, 30 * 60 * 1_000L)
        private const val SINGLE_NETWORK_WAIT_MS = 10 * 60 * 1_000L
        private const val BATCH_NETWORK_WAIT_MS = 20 * 60 * 1_000L
        private const val MIN_NETWORK_WAIT_MS = 30 * 1_000L

        const val ACTION_ENQUEUE = "com.phazmo.downloader.ACTION_ENQUEUE"
        const val ACTION_CANCEL = "com.phazmo.downloader.ACTION_CANCEL"
        const val EXTRA_URL = "extra_url"
        const val EXTRA_FORMAT = "extra_format"
        const val EXTRA_JOB_ID = "extra_job_id"
        const val EXTRA_UPDATE_ENGINE = "extra_update_engine"
        const val EXTRA_BEAM_PATHS = "extra_beam_paths"
        private const val WAKE_LOCK_LIMIT_MS = 60 * 60 * 1_000L

        /** [beamPaths] are the files picked from the list of the PC; null means all of them. */
        fun enqueue(context: Context, url: String, format: AudioFormat, beamPaths: List<String>? = null) =
            enqueue(context, url, format, null, false, beamPaths)

        fun retry(context: Context, job: DownloadJobUi, updateEngine: Boolean) =
            enqueue(context, job.url, job.format, job.id, updateEngine, job.beamPaths)

        fun resumeAll(context: Context) {
            DownloadCoordinator.jobs.value.paused().forEach { retry(context, it, updateEngine = false) }
        }

        private fun enqueue(
            context: Context,
            url: String,
            format: AudioFormat,
            jobId: String?,
            updateEngine: Boolean,
            beamPaths: List<String>?,
        ) {
            val intent = Intent(context, DownloadService::class.java).apply {
                action = ACTION_ENQUEUE
                putExtra(EXTRA_URL, url)
                putExtra(EXTRA_FORMAT, format.name)
                putExtra(EXTRA_JOB_ID, jobId)
                putExtra(EXTRA_UPDATE_ENGINE, updateEngine)
                putStringArrayListExtra(EXTRA_BEAM_PATHS, beamPaths?.let { ArrayList(it) })
            }
            try {
                ContextCompat.startForegroundService(context, intent)
            } catch (e: IllegalStateException) {
                // Android 12 and newer refuse this while the app is in the background
                Log.w(TAG, "Android refused to start the download service", e)
                val reason = context.getString(R.string.paused_not_allowed)
                DownloadCoordinator.keepForLater(context, url, format, jobId, beamPaths, reason)
                postPausedNotification(context, reason)
            }
        }

        private fun postPausedNotification(context: Context, reason: String) {
            ensureNotificationChannels(context)
            val openApp = PendingIntent.getActivity(
                context,
                NOTIF_ID_PAUSED,
                Intent(context, MainActivity::class.java).apply {
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
                },
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
            )
            val notif = NotificationCompat.Builder(context, CHANNEL_DONE)
                .setSmallIcon(R.drawable.ic_ghostrip)
                .setContentTitle(context.getString(R.string.notif_paused_title))
                .setContentText(reason)
                .setStyle(NotificationCompat.BigTextStyle().bigText(reason))
                .setAutoCancel(true)
                .setContentIntent(openApp)
                .build()
            context.getSystemService(NotificationManager::class.java).notify(NOTIF_ID_PAUSED, notif)
        }

        private fun ensureNotificationChannels(context: Context) {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                val progressChannel = NotificationChannel(
                    CHANNEL_PROGRESS,
                    context.getString(R.string.notif_channel_progress),
                    NotificationManager.IMPORTANCE_LOW,
                )
                val doneChannel = NotificationChannel(
                    CHANNEL_DONE,
                    context.getString(R.string.notif_channel_done),
                    NotificationManager.IMPORTANCE_DEFAULT,
                )
                val manager = context.getSystemService(NotificationManager::class.java)
                manager.createNotificationChannel(progressChannel)
                manager.createNotificationChannel(doneChannel)
            }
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
