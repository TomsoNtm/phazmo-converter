package com.ghostrip.downloader.service

import android.content.Context
import android.net.Uri
import com.ghostrip.downloader.R
import com.ghostrip.downloader.data.AppPrefs
import com.ghostrip.downloader.data.LibraryTrackItem
import com.ghostrip.downloader.engine.AudioFormat
import com.ghostrip.downloader.engine.BeamClient
import com.ghostrip.downloader.engine.DownloaderEngine
import com.ghostrip.downloader.engine.EngineVersion
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import java.util.UUID

enum class JobStatus {
    QUEUED,
    RUNNING,
    /** The connection is gone; the job goes on by itself when it comes back. */
    WAITING_NETWORK,
    /** Stopped before it was finished; it goes on when the user resumes it. */
    PAUSED,
    DONE,
    ERROR,
    CANCELLED,
}

data class DownloadJobUi(
    val id: String,
    val url: String,
    val title: String,
    val format: AudioFormat,
    val stage: String,
    val progress: Float,
    val status: JobStatus,
    val detail: String? = null,
    val savedUri: Uri? = null,
    val savedMime: String? = null,
    /** Size of the file when the job has saved just one, otherwise 0. */
    val savedBytes: Long = 0L,
    /** yt-dlp archive ids of the tracks that are already saved, so Retry only gets the missing ones. */
    val savedIds: List<String> = emptyList(),
    val canRetry: Boolean = false,
    val offersEngineUpdate: Boolean = false,
    /** Set when no safe match was found: what to look for on YouTube by hand. */
    val searchQuery: String? = null,
    val isBeam: Boolean = false,
    /** The files picked from the list of the PC, see BeamFile.downloadPath; null means all of them. */
    val beamPaths: List<String>? = null,
) {
    val isActive: Boolean get() = status == JobStatus.RUNNING || status == JobStatus.QUEUED

    /** Still going to run without the user doing anything. */
    val isPending: Boolean get() = isActive || status == JobStatus.WAITING_NETWORK
}

/** Every job that would still run on its own, stopped so that the user can resume it. */
internal fun List<DownloadJobUi>.pausePending(stage: String, detail: String): List<DownloadJobUi> = map {
    if (it.isPending) {
        it.copy(status = JobStatus.PAUSED, stage = stage, detail = detail, progress = 0f, canRetry = true)
    } else {
        it
    }
}

/** The paused jobs in the order in which they were added; the list itself holds the newest first. */
internal fun List<DownloadJobUi>.paused(): List<DownloadJobUi> = filter { it.status == JobStatus.PAUSED }.asReversed()

/**
 * Process-wide reactive coordinator shared between MainScreenViewModel, ShareSheetActivity,
 * and DownloadService (ForegroundService).
 */
object DownloadCoordinator {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    @Volatile
    private var engineInstance: DownloaderEngine? = null

    private val _engineReady = MutableStateFlow(false)
    val engineReady: StateFlow<Boolean> = _engineReady.asStateFlow()

    private val _engineError = MutableStateFlow<String?>(null)
    val engineError: StateFlow<String?> = _engineError.asStateFlow()

    private val _updatingYtDlp = MutableStateFlow(false)
    val updatingYtDlp: StateFlow<Boolean> = _updatingYtDlp.asStateFlow()

    private val _engineVersion = MutableStateFlow<EngineVersion?>(null)
    val engineVersion: StateFlow<EngineVersion?> = _engineVersion.asStateFlow()

    private val _statusBanner = MutableStateFlow<String?>(null)
    val statusBanner: StateFlow<String?> = _statusBanner.asStateFlow()

    private val _jobs = MutableStateFlow<List<DownloadJobUi>>(emptyList())
    val jobs: StateFlow<List<DownloadJobUi>> = _jobs.asStateFlow()

    private var unfinishedJobsRestored = false

    private val _libraryTracks = MutableStateFlow<List<LibraryTrackItem>>(emptyList())
    val libraryTracks: StateFlow<List<LibraryTrackItem>> = _libraryTracks.asStateFlow()

    private val _customFolderAvailable = MutableStateFlow(true)
    val customFolderAvailable: StateFlow<Boolean> = _customFolderAvailable.asStateFlow()

    fun getEngine(context: Context): DownloaderEngine {
        return engineInstance ?: synchronized(this) {
            engineInstance ?: DownloaderEngine(context.applicationContext).also { engineInstance = it }
        }
    }

    /** Shows the jobs a killed process left behind as paused ones, and keeps the queue on disk from now on. */
    @Synchronized
    fun restoreUnfinishedJobs(context: Context) {
        if (unfinishedJobsRestored) return
        unfinishedJobsRestored = true
        val prefs = AppPrefs(context)
        val left = UnfinishedJob.decode(prefs.getUnfinishedJobs())
        val stage = context.getString(R.string.stage_paused)
        val detail = context.getString(R.string.paused_interrupted)
        _jobs.update { list -> list + left.map { it.toPausedJob(stage, detail) } }
        scope.launch {
            _jobs.map(UnfinishedJob::of).distinctUntilChanged().collect { prefs.setUnfinishedJobs(UnfinishedJob.encode(it)) }
        }
    }

    fun warmUp(context: Context) {
        val appCtx = context.applicationContext
        restoreUnfinishedJobs(appCtx)
        if (!_engineReady.value) {
            scope.launch {
                runCatching { getEngine(appCtx).ensureInitialized() }
                    .onSuccess {
                        _engineReady.value = true
                        _engineError.value = null
                        refreshEngineVersion(appCtx)
                    }
                    .onFailure { err ->
                        _engineError.value = err.message ?: "Engine init error"
                    }
            }
        }
        refreshLibrary(appCtx)
    }

    fun refreshLibrary(context: Context) {
        val appCtx = context.applicationContext
        scope.launch {
            val prefs = AppPrefs(appCtx)
            _customFolderAvailable.value = prefs.getCustomFolderUri() == null || prefs.isCustomFolderReadable()
            _libraryTracks.value = prefs.loadLibraryTracks()
        }
    }

    fun updateYtDlp(context: Context) = changeEngine(context) { it.updateYtDlp() }

    fun restoreBuiltInYtDlp(context: Context) = changeEngine(context) { it.restoreBuiltInYtDlp() }

    /** Replaces the yt-dlp file, but only after the queue is done with it. */
    private fun changeEngine(context: Context, change: suspend (DownloaderEngine) -> String) {
        if (!_updatingYtDlp.compareAndSet(expect = false, update = true)) return
        val appCtx = context.applicationContext
        scope.launch {
            if (_jobs.value.any { it.isPending }) {
                _statusBanner.value = appCtx.getString(R.string.ytdlp_update_waiting)
                _jobs.first { list -> list.none { it.isPending } }
            }
            val msg = runCatching { change(getEngine(appCtx)) }
                .getOrElse { it.message ?: appCtx.getString(R.string.ytdlp_update_failed) }
            refreshEngineVersion(appCtx)
            _updatingYtDlp.value = false
            _statusBanner.value = msg
        }
    }

    suspend fun refreshEngineVersion(context: Context) {
        _engineVersion.value = runCatching { getEngine(context).ytDlpVersion() }.getOrNull()
    }

    fun clearBanner() {
        _statusBanner.value = null
    }

    fun addJob(job: DownloadJobUi) {
        _jobs.update { listOf(job) + it }
    }

    /** A link that could not be started now stays in the list as a paused job, so it is not lost. */
    fun keepForLater(
        context: Context,
        url: String,
        format: AudioFormat,
        jobId: String?,
        beamPaths: List<String>?,
        reason: String,
    ) {
        restoreUnfinishedJobs(context.applicationContext)
        val stage = context.getString(R.string.stage_paused)
        val known = jobId?.let(::findJob)
        if (known?.isPending == true) return
        val job = known?.copy(status = JobStatus.PAUSED, stage = stage, detail = reason, progress = 0f, canRetry = true)
            ?: UnfinishedJob(UUID.randomUUID().toString(), url, url, format, emptyList(), BeamClient.parseAddress(url) != null, beamPaths)
                .toPausedJob(stage, reason)
        if (known != null) updateJob(known.id) { job } else addJob(job)
    }

    fun updateJob(jobId: String, transform: (DownloadJobUi) -> DownloadJobUi) {
        _jobs.update { list -> list.map { if (it.id == jobId) transform(it) else it } }
    }

    /** Progress updates from the worker; a job the user cancelled or Android stopped stays that way. */
    fun updateActiveJob(jobId: String, transform: (DownloadJobUi) -> DownloadJobUi) {
        updateJob(jobId) { if (it.isPending) transform(it) else it }
    }

    fun pausePendingJobs(stage: String, detail: String) {
        _jobs.update { it.pausePending(stage, detail) }
    }

    fun clearFinishedJobs() {
        _jobs.update { list -> list.filter { it.isPending } }
    }

    fun findJob(jobId: String): DownloadJobUi? = _jobs.value.firstOrNull { it.id == jobId }

    /** A cancelled job may already be cleared from the list while its download is still stopping. */
    fun isCancelled(jobId: String): Boolean = findJob(jobId).let { it == null || it.status == JobStatus.CANCELLED }
}
