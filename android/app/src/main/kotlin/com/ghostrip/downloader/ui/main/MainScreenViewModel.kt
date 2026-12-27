package com.ghostrip.downloader.ui.main

import android.app.Application
import android.content.Intent
import android.net.Uri
import androidx.documentfile.provider.DocumentFile
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import com.ghostrip.downloader.data.AppPrefs
import com.ghostrip.downloader.data.LibraryTrackItem
import com.ghostrip.downloader.engine.AudioFormat
import com.ghostrip.downloader.engine.UrlResolver
import com.ghostrip.downloader.service.DownloadCoordinator
import com.ghostrip.downloader.service.DownloadJobUi
import com.ghostrip.downloader.service.DownloadService
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.flow.update

enum class AppTab { DOWNLOADER, LIBRARY, SETTINGS }

data class ClipboardSuggestion(
    val url: String,
    val sourceKey: String,
)

data class MainUiState(
    val activeTab: AppTab = AppTab.DOWNLOADER,
    val urlInput: String = "",
    val selectedFormat: AudioFormat = AudioFormat.MP3,
    val defaultFormat: AudioFormat = AudioFormat.MP3,
    val filenameTemplate: String = AppPrefs.DEFAULT_FILENAME_TEMPLATE,
    val customFolderLabel: String? = null,
    val clipboardSuggestion: ClipboardSuggestion? = null,
    val showEngineDialog: Boolean = false,
    val engineReady: Boolean = false,
    val engineInitError: String? = null,
    val updatingYtDlp: Boolean = false,
    val statusBanner: String? = null,
    val jobs: List<DownloadJobUi> = emptyList(),
    val libraryTracks: List<LibraryTrackItem> = emptyList(),
)

private data class LocalScreenState(
    val activeTab: AppTab = AppTab.DOWNLOADER,
    val urlInput: String = "",
    val selectedFormat: AudioFormat = AudioFormat.MP3,
    val defaultFormat: AudioFormat = AudioFormat.MP3,
    val filenameTemplate: String = AppPrefs.DEFAULT_FILENAME_TEMPLATE,
    val customFolderLabel: String? = null,
    val clipboardSuggestion: ClipboardSuggestion? = null,
    val showEngineDialog: Boolean = false,
)

class MainScreenViewModel(application: Application) : AndroidViewModel(application) {
    private val appContext = application.applicationContext
    private val prefs = AppPrefs(appContext)
    private var lastDismissedClipboardUrl: String? = null

    private val localState = MutableStateFlow(
        LocalScreenState(
            selectedFormat = prefs.getDefaultFormat(),
            defaultFormat = prefs.getDefaultFormat(),
            filenameTemplate = prefs.getFilenameTemplate(),
            customFolderLabel = prefs.getCustomFolderLabel(),
        ),
    )

    val uiState: StateFlow<MainUiState> = combine(
        localState,
        DownloadCoordinator.engineReady,
        DownloadCoordinator.engineError,
        DownloadCoordinator.updatingYtDlp,
        DownloadCoordinator.statusBanner,
        DownloadCoordinator.jobs,
        DownloadCoordinator.libraryTracks,
    ) { values ->
        val local = values[0] as LocalScreenState
        val ready = values[1] as Boolean
        val err = values[2] as String?
        val updating = values[3] as Boolean
        val banner = values[4] as String?
        @Suppress("UNCHECKED_CAST")
        val jobs = values[5] as List<DownloadJobUi>
        @Suppress("UNCHECKED_CAST")
        val library = values[6] as List<LibraryTrackItem>

        MainUiState(
            activeTab = local.activeTab,
            urlInput = local.urlInput,
            selectedFormat = local.selectedFormat,
            defaultFormat = local.defaultFormat,
            filenameTemplate = local.filenameTemplate,
            customFolderLabel = local.customFolderLabel,
            clipboardSuggestion = local.clipboardSuggestion,
            showEngineDialog = local.showEngineDialog,
            engineReady = ready,
            engineInitError = err,
            updatingYtDlp = updating,
            statusBanner = banner,
            jobs = jobs,
            libraryTracks = library,
        )
    }.stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), MainUiState())

    init {
        DownloadCoordinator.warmUp(appContext)
    }

    fun onTabSelect(tab: AppTab) {
        localState.update { it.copy(activeTab = tab) }
        if (tab == AppTab.LIBRARY) {
            DownloadCoordinator.refreshLibrary(appContext)
        }
    }

    fun onUrlChange(value: String) {
        DownloadCoordinator.clearBanner()
        localState.update { it.copy(urlInput = value) }
    }

    fun onFormatSelect(format: AudioFormat) {
        localState.update { it.copy(selectedFormat = format) }
    }

    fun onDefaultFormatChange(format: AudioFormat) {
        prefs.setDefaultFormat(format)
        localState.update { it.copy(defaultFormat = format, selectedFormat = format) }
    }

    fun onFilenameTemplateChange(template: String) {
        localState.update { it.copy(filenameTemplate = template) }
        if (template.isNotBlank()) {
            prefs.setFilenameTemplate(template)
        }
    }

    fun onCustomFolderSelected(treeUri: Uri) {
        runCatching {
            val flags = Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION
            appContext.contentResolver.takePersistableUriPermission(treeUri, flags)
        }
        val docName = DocumentFile.fromTreeUri(appContext, treeUri)?.name ?: treeUri.lastPathSegment ?: "Custom"
        prefs.setCustomFolder(treeUri, docName)
        localState.update { it.copy(customFolderLabel = docName) }
        DownloadCoordinator.refreshLibrary(appContext)
    }

    fun onResetFolder() {
        prefs.setCustomFolder(null, null)
        localState.update { it.copy(customFolderLabel = null) }
        DownloadCoordinator.refreshLibrary(appContext)
    }

    fun checkClipboardText(raw: String?) {
        if (raw.isNullOrBlank()) return
        val url = UrlResolver.extractUrl(raw) ?: return
        val sourceKey = UrlResolver.detectSupportedSourceKey(url) ?: return
        val current = localState.value
        if (url == current.urlInput.trim() || url == lastDismissedClipboardUrl) return
        localState.update { it.copy(clipboardSuggestion = ClipboardSuggestion(url = url, sourceKey = sourceKey)) }
    }

    fun acceptClipboardSuggestion() {
        val suggestion = localState.value.clipboardSuggestion ?: return
        lastDismissedClipboardUrl = suggestion.url
        localState.update { it.copy(urlInput = suggestion.url, clipboardSuggestion = null) }
    }

    fun dismissClipboardSuggestion() {
        val suggestion = localState.value.clipboardSuggestion
        lastDismissedClipboardUrl = suggestion?.url
        localState.update { it.copy(clipboardSuggestion = null) }
    }

    fun setEngineDialogVisible(visible: Boolean) {
        localState.update { it.copy(showEngineDialog = visible) }
    }

    fun startDownload() {
        val current = uiState.value
        val raw = current.urlInput.trim()
        if (raw.isEmpty()) return

        localState.update { it.copy(urlInput = "", clipboardSuggestion = null) }
        DownloadCoordinator.clearBanner()
        DownloadService.enqueue(appContext, raw, current.selectedFormat)
    }

    fun cancelJob(jobId: String) {
        DownloadService.cancel(appContext, jobId)
    }

    fun clearFinishedJobs() {
        DownloadCoordinator.clearFinishedJobs()
    }

    fun refreshLibrary() {
        DownloadCoordinator.refreshLibrary(appContext)
    }

    fun updateYtDlp() {
        DownloadCoordinator.updateYtDlp(appContext)
    }
}
