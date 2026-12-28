package com.ghostrip.downloader.service

import android.content.Context
import android.net.Uri
import com.ghostrip.downloader.data.AppPrefs
import com.ghostrip.downloader.data.LibraryTrackItem
import com.ghostrip.downloader.engine.AudioFormat
import com.ghostrip.downloader.engine.DownloaderEngine
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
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
)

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

    private val _statusBanner = MutableStateFlow<String?>(null)
    val statusBanner: StateFlow<String?> = _statusBanner.asStateFlow()

    private val _jobs = MutableStateFlow<List<DownloadJobUi>>(emptyList())
    val jobs: StateFlow<List<DownloadJobUi>> = _jobs.asStateFlow()

    private val _libraryTracks = MutableStateFlow<List<LibraryTrackItem>>(emptyList())
    val libraryTracks: StateFlow<List<LibraryTrackItem>> = _libraryTracks.asStateFlow()

    fun getEngine(context: Context): DownloaderEngine {
        return engineInstance ?: synchronized(this) {
            engineInstance ?: DownloaderEngine(context.applicationContext).also { engineInstance = it }
        }
    }

    fun warmUp(context: Context) {
        val appCtx = context.applicationContext
        if (!_engineReady.value) {
            scope.launch {
                runCatching { getEngine(appCtx).ensureInitialized() }
                    .onSuccess {
                        _engineReady.value = true
                        _engineError.value = null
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
            _libraryTracks.value = AppPrefs(appCtx).loadLibraryTracks()
        }
    }

    fun updateYtDlp(context: Context) {
        if (_updatingYtDlp.value) return
        val appCtx = context.applicationContext
        _updatingYtDlp.value = true
        scope.launch {
            val msg = runCatching { getEngine(appCtx).updateYtDlp() }
                .getOrElse { it.message ?: "Update failed" }
            _updatingYtDlp.value = false
            _statusBanner.value = msg
        }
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

    /** Progress updates from the worker; a job the user cancelled stays cancelled. */
    fun updateActiveJob(jobId: String, transform: (DownloadJobUi) -> DownloadJobUi) {
        updateJob(jobId) { if (it.status == JobStatus.CANCELLED) it else transform(it) }
    }

    fun clearFinishedJobs() {
        _jobs.update { list -> list.filter { it.status == JobStatus.RUNNING || it.status == JobStatus.QUEUED } }
    }

    fun isCancelled(jobId: String): Boolean =
        _jobs.value.firstOrNull { it.id == jobId }?.status == JobStatus.CANCELLED
}
