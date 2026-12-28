package com.ghostrip.downloader.service

import android.content.Context
import android.net.Uri
import com.ghostrip.downloader.R
import com.ghostrip.downloader.data.AppPrefs
import com.ghostrip.downloader.data.LibraryTrackItem
import com.ghostrip.downloader.engine.AudioFormat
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

enum class JobStatus { QUEUED, RUNNING, DONE, ERROR, CANCELLED }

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
    /** yt-dlp archive ids of the tracks that are already saved, so Retry only gets the missing ones. */
    val savedIds: List<String> = emptyList(),
    val canRetry: Boolean = false,
    val offersEngineUpdate: Boolean = false,
    /** Set when no safe match was found: what to look for on YouTube by hand. */
    val searchQuery: String? = null,
    val isBeam: Boolean = false,
    /** The process ended before the job did; it stays on disk until the user retries or clears it. */
    val wasInterrupted: Boolean = false,
) {
    val isActive: Boolean get() = status == JobStatus.RUNNING || status == JobStatus.QUEUED
}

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

    /** Shows the jobs a killed process left behind as failed ones with Retry, and keeps the queue on disk from now on. */
    @Synchronized
    fun restoreUnfinishedJobs(context: Context) {
        if (unfinishedJobsRestored) return
        unfinishedJobsRestored = true
        val prefs = AppPrefs(context)
        val left = UnfinishedJob.decode(prefs.getUnfinishedJobs())
        _jobs.update { list -> list + left.map { it.toFailedJob(context.getString(R.string.stage_error)) } }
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
            if (_jobs.value.any { it.isActive }) {
                _statusBanner.value = appCtx.getString(R.string.ytdlp_update_waiting)
                _jobs.first { list -> list.none { it.isActive } }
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

    fun updateJob(jobId: String, transform: (DownloadJobUi) -> DownloadJobUi) {
        _jobs.update { list -> list.map { if (it.id == jobId) transform(it) else it } }
    }

    /** Progress updates from the worker; a job the user cancelled or Android stopped stays that way. */
    fun updateActiveJob(jobId: String, transform: (DownloadJobUi) -> DownloadJobUi) {
        updateJob(jobId) { if (it.isActive) transform(it) else it }
    }

    fun failActiveJobs(stage: String, detail: String) {
        _jobs.update { list ->
            list.map {
                if (it.isActive) it.copy(status = JobStatus.ERROR, stage = stage, detail = detail, canRetry = true) else it
            }
        }
    }

    fun clearFinishedJobs() {
        _jobs.update { list -> list.filter { it.isActive } }
    }

    fun findJob(jobId: String): DownloadJobUi? = _jobs.value.firstOrNull { it.id == jobId }

    /** A cancelled job may already be cleared from the list while its download is still stopping. */
    fun isCancelled(jobId: String): Boolean = findJob(jobId).let { it == null || it.status == JobStatus.CANCELLED }
}
