package com.ghostrip.downloader.ui.main

import android.app.Application
import android.content.Intent
import android.content.IntentSender
import android.net.Uri
import android.os.Build
import android.widget.Toast
import androidx.annotation.StringRes
import androidx.documentfile.provider.DocumentFile
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import com.ghostrip.downloader.BuildConfig
import com.ghostrip.downloader.R
import com.ghostrip.downloader.data.AppPrefs
import com.ghostrip.downloader.data.AppUpdate
import com.ghostrip.downloader.data.DeleteResult
import com.ghostrip.downloader.data.LibraryTrackItem
import com.ghostrip.downloader.data.LinkPreviews
import com.ghostrip.downloader.data.Lyrics
import com.ghostrip.downloader.data.TrackFiles
import com.ghostrip.downloader.data.isNewerVersion
import com.ghostrip.downloader.data.openInBrowser
import com.ghostrip.downloader.engine.AudioFormat
import com.ghostrip.downloader.engine.BeamAddress
import com.ghostrip.downloader.engine.BeamCancelSignal
import com.ghostrip.downloader.engine.BeamClient
import com.ghostrip.downloader.engine.BeamFile
import com.ghostrip.downloader.engine.BeamPinException
import com.ghostrip.downloader.engine.EngineVersion
import com.ghostrip.downloader.engine.LinkPreview
import com.ghostrip.downloader.engine.NotBeamException
import com.ghostrip.downloader.engine.UrlResolver
import com.ghostrip.downloader.service.DownloadCoordinator
import com.ghostrip.downloader.service.DownloadJobUi
import com.ghostrip.downloader.service.DownloadService
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONException
import java.io.IOException

private const val UPDATE_CHECK_EVERY_MS = 24 * 60 * 60 * 1_000L
private const val TYPING_PAUSE_MS = 300L
private const val UPDATE_CHECK_DELAY_MS = 1_800L // after the start animation

enum class AppTab { DOWNLOADER, LIBRARY, SETTINGS }

data class ClipboardSuggestion(
    val url: String,
    val sourceKey: String,
)

/** The "Receive from PC" dialog. */
data class BeamUiState(
    val address: String = "",
    val pin: String = "",
    val needsPin: Boolean = false,
    val loading: Boolean = false,
    @param:StringRes val error: Int? = null,
    /** The PC that sent [files]. */
    val source: BeamAddress? = null,
    /** What the PC offers; null until it has answered. */
    val files: List<BeamListItem>? = null,
    /** The picked files, by [BeamFile.downloadPath]. */
    val chosen: Set<String> = emptySet(),
) {
    val choosable: List<BeamListItem> get() = files.orEmpty().filter { it.canChoose }
}

data class BeamListItem(val file: BeamFile, val isOnPhone: Boolean) {
    val canChoose: Boolean get() = !isOnPhone && file.filename != null
}

data class MainUiState(
    val activeTab: AppTab = AppTab.DOWNLOADER,
    val urlInput: String = "",
    val selectedFormat: AudioFormat = AudioFormat.MP3,
    val defaultFormat: AudioFormat = AudioFormat.MP3,
    val filenameTemplate: String = AppPrefs.DEFAULT_FILENAME_TEMPLATE,
    val customFolderLabel: String? = null,
    val showLyrics: Boolean = false,
    val wifiOnly: Boolean = true,
    val clipboardSuggestion: ClipboardSuggestion? = null,
    /** What the link in the field points at. */
    val linkPreview: LinkPreview? = null,
    val isReadingLink: Boolean = false,
    val showEngineDialog: Boolean = false,
    val engineVersion: EngineVersion? = null,
    val beam: BeamUiState? = null,
    val appUpdate: AppUpdate? = null,
    val checkingAppUpdate: Boolean = false,
    val customFolderAvailable: Boolean = true,
    val engineReady: Boolean = false,
    val engineInitError: String? = null,
    val updatingYtDlp: Boolean = false,
    val statusBanner: String? = null,
    val jobs: List<DownloadJobUi> = emptyList(),
    val libraryTracks: List<LibraryTrackItem> = emptyList(),
)

class MainScreenViewModel(application: Application) : AndroidViewModel(application) {
    private val appContext = application.applicationContext
    private val prefs = AppPrefs(appContext)
    private var lastDismissedClipboardUrl: String? = null
    internal val player = InAppPlayer.get(appContext)

    /** The question to the PC that is waiting for an answer. */
    private var beamCheck: BeamCancelSignal? = null

    /** What the screen itself decides; the rest of the state comes from [DownloadCoordinator]. */
    private val localState = MutableStateFlow(
        MainUiState(
            selectedFormat = prefs.getDefaultFormat(),
            defaultFormat = prefs.getDefaultFormat(),
            filenameTemplate = prefs.getFilenameTemplate(),
            customFolderLabel = prefs.getCustomFolderLabel(),
            showLyrics = prefs.getShowLyrics(),
            wifiOnly = prefs.getWifiOnly(),
        ),
    )

    val uiState: StateFlow<MainUiState> = combine(
        combine(
            localState,
            DownloadCoordinator.engineReady,
            DownloadCoordinator.engineError,
            DownloadCoordinator.updatingYtDlp,
            DownloadCoordinator.engineVersion,
        ) { state, isReady, error, isUpdating, version ->
            state.copy(engineReady = isReady, engineInitError = error, updatingYtDlp = isUpdating, engineVersion = version)
        },
        DownloadCoordinator.statusBanner,
        DownloadCoordinator.jobs,
        DownloadCoordinator.libraryTracks,
        DownloadCoordinator.customFolderAvailable,
    ) { state, banner, jobs, tracks, isFolderAvailable ->
        state.copy(statusBanner = banner, jobs = jobs, libraryTracks = tracks, customFolderAvailable = isFolderAvailable)
    }.stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), localState.value)

    init {
        DownloadCoordinator.warmUp(appContext)
        checkAppUpdateQuietly()
        viewModelScope.launch { previewLinks() }
    }

    /** Asks for the title while the user still picks the format, so it is there when the download starts. */
    private suspend fun previewLinks() {
        var before = ""
        localState.map { it.urlInput.trim() }.distinctUntilChanged().collectLatest { url ->
            val wasTyped = before.isNotEmpty() && url.isNotEmpty()
            before = url
            val known = LinkPreviews.cached(url)
            val canAsk = known == null && BeamClient.parseAddress(url) == null && UrlResolver.detectSupportedSourceKey(url) != null
            localState.update { it.copy(linkPreview = known, isReadingLink = canAsk) }
            if (!canAsk) return@collectLatest
            if (wasTyped) delay(TYPING_PAUSE_MS)
            val preview = LinkPreviews.load(url)
            localState.update { it.copy(linkPreview = preview, isReadingLink = false) }
        }
    }

    /** At most once a day, and without a word when there is no connection or nothing new. */
    private fun checkAppUpdateQuietly() {
        // A clock that was set back must not stop the checks
        if (System.currentTimeMillis() - prefs.getUpdateCheckedAt() in 0 until UPDATE_CHECK_EVERY_MS) return
        viewModelScope.launch {
            delay(UPDATE_CHECK_DELAY_MS)
            val latest = fetchLatestRelease() ?: return@launch
            prefs.setUpdateCheckedAt(System.currentTimeMillis())
            if (latest.tag != prefs.getSkippedUpdate()) offerIfNewer(latest)
        }
    }

    /** The button in Settings: always answers, and shows a skipped version too. */
    fun checkAppUpdate() {
        if (localState.value.checkingAppUpdate) return
        localState.update { it.copy(checkingAppUpdate = true) }
        viewModelScope.launch {
            val latest = fetchLatestRelease()
            localState.update { it.copy(checkingAppUpdate = false) }
            when {
                latest == null -> toast(R.string.update_failed)
                !offerIfNewer(latest) -> toast(R.string.update_none)
            }
        }
    }

    private suspend fun fetchLatestRelease(): AppUpdate? = withContext(Dispatchers.IO) {
        try {
            AppUpdate.fetchLatest(isArm64 = "arm64-v8a" in Build.SUPPORTED_ABIS)
        } catch (_: IOException) {
            null
        } catch (_: JSONException) {
            null
        }
    }

    private fun offerIfNewer(latest: AppUpdate): Boolean {
        val isNewer = isNewerVersion(latest.tag, BuildConfig.VERSION_NAME)
        if (isNewer) localState.update { it.copy(appUpdate = latest) }
        return isNewer
    }

    fun closeAppUpdate() {
        localState.update { it.copy(appUpdate = null) }
    }

    fun skipAppUpdate() {
        localState.value.appUpdate?.let { prefs.setSkippedUpdate(it.tag) }
        closeAppUpdate()
    }

    /**
     * The browser downloads the APK and Android installs it. This way Phazmo does not need
     * the permission to install apps.
     */
    fun downloadAppUpdate() {
        val update = localState.value.appUpdate ?: return
        if (openInBrowser(appContext, update.url)) closeAppUpdate() else toast(R.string.update_no_browser)
    }

    fun onTabSelect(tab: AppTab) {
        DownloadCoordinator.clearBanner()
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

    fun onShowLyricsChange(show: Boolean) {
        prefs.setShowLyrics(show)
        localState.update { it.copy(showLyrics = show) }
    }

    fun onWifiOnlyChange(wifiOnly: Boolean) {
        prefs.setWifiOnly(wifiOnly)
        localState.update { it.copy(wifiOnly = wifiOnly) }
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
        // The answer to the last check belongs to the place where it was asked for
        DownloadCoordinator.clearBanner()
        localState.update { it.copy(showEngineDialog = visible) }
    }

    fun startDownload() {
        val current = uiState.value
        val raw = current.urlInput.trim()
        if (raw.isEmpty()) return

        localState.update { it.copy(urlInput = "", clipboardSuggestion = null) }
        if (BeamClient.parseAddress(raw) != null) {
            openBeam(raw)
            return
        }
        DownloadCoordinator.clearBanner()
        DownloadService.enqueue(appContext, raw, current.selectedFormat)
    }

    /** Plays a track; the other ones of the list it was picked from follow. */
    internal fun play(track: LibraryTrackItem, list: List<LibraryTrackItem>) {
        val items = list.map { PlayerItem(it.uri, it.displayName, it.mimeType, it.sizeBytes) }
        player.play(items, list.indexOf(track).coerceAtLeast(0), ::openInOtherApp)
    }

    /** Plays the file of a finished job, as a part of the library when it is there. */
    internal fun playSaved(uri: Uri, mimeType: String?) {
        val library = uiState.value.libraryTracks
        val track = library.firstOrNull { it.uri == uri }
        if (track != null) {
            play(track, library)
        } else {
            val name = uri.lastPathSegment?.substringAfterLast('/') ?: "Audio"
            player.play(listOf(PlayerItem(uri, name, mimeType, 0L)), 0, ::openInOtherApp)
        }
    }

    private fun openInOtherApp(item: PlayerItem) = openInOtherApp(item.uri, item.mimeType)

    internal fun openInOtherApp(uri: Uri, mimeType: String?) {
        viewModelScope.launch {
            if (!TrackFiles.openInOtherApp(appContext, uri, mimeType)) toast(R.string.no_audio_player)
        }
    }

    /** [askUser] shows the question Android asks before it lets the app delete a file it did not save itself. */
    internal fun deleteTrack(track: LibraryTrackItem, askUser: (IntentSender) -> Unit) {
        viewModelScope.launch {
            when (val result = TrackFiles.delete(appContext, track.uri)) {
                DeleteResult.Deleted -> onTrackDeleted(track)
                DeleteResult.Failed -> toast(R.string.delete_failed)
                is DeleteResult.NeedsConsent -> askUser(result.question)
            }
        }
    }

    /** The user said yes. From Android 11 on the system has then deleted the file by itself. */
    internal fun onDeleteAllowed(track: LibraryTrackItem) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) onTrackDeleted(track) else deleteTrack(track) { toast(R.string.delete_failed) }
    }

    private fun onTrackDeleted(track: LibraryTrackItem) {
        player.forget(track.uri)
        Lyrics.received(appContext).delete(track.uri.toString())
        refreshLibrary()
    }

    private fun toast(@StringRes text: Int) = Toast.makeText(appContext, text, Toast.LENGTH_SHORT).show()

    fun cancelJob(jobId: String) {
        DownloadService.cancel(appContext, jobId)
    }

    fun retryJob(job: DownloadJobUi, updateEngine: Boolean) {
        DownloadService.retry(appContext, job, updateEngine)
    }

    fun resumeAll() {
        DownloadService.resumeAll(appContext)
    }

    /** Opens the dialog and, when the text already has an address with a PIN, asks the PC right away. */
    fun openBeam(sharedText: String = "") {
        val address = BeamClient.parseAddress(sharedText)
        localState.update {
            it.copy(
                activeTab = AppTab.DOWNLOADER,
                beam = BeamUiState(address = address?.url.orEmpty(), needsPin = address != null && address.pin == null),
            )
        }
        if (address?.pin != null) checkBeam()
    }

    fun onBeamAddressChange(value: String) {
        cancelBeamCheck()
        updateBeam { BeamUiState(address = value, pin = it.pin, needsPin = it.needsPin) }
    }

    fun onBeamPinChange(value: String) {
        updateBeam { it.copy(pin = value.filter(Char::isDigit).take(6), error = null) }
    }

    fun onBeamScanStarted() {
        updateBeam { it.copy(error = null) }
    }

    /** The code could not be scanned, so the address has to be typed. */
    fun onBeamScanFailed(@StringRes reason: Int) {
        updateBeam { it.copy(error = reason) }
    }

    fun closeBeam() {
        cancelBeamCheck()
        localState.update { it.copy(beam = null) }
    }

    /** Reads the track list, so the user can pick from it before anything is saved. */
    fun checkBeam() {
        val beam = localState.value.beam ?: return
        if (beam.loading) return
        val address = beamAddress(beam)
        if (address == null) {
            updateBeam { it.copy(error = R.string.beam_error_address) }
            return
        }
        if (address.pin == null) {
            updateBeam { it.copy(needsPin = true, error = null) }
            return
        }
        val asked = beam.copy(loading = true, error = null)
        updateBeam { asked }
        val signal = BeamCancelSignal()
        beamCheck = signal
        viewModelScope.launch(Dispatchers.IO) {
            val answer = try {
                val files = BeamClient.fetchManifest(address, signal)
                val library = prefs.loadLibraryTracks()
                updateLyrics(address, files, library)
                val saved = BeamClient.namesBySize(library)
                val items = files.map { file ->
                    BeamListItem(file, isOnPhone = file.filename?.let { BeamClient.isAlreadySaved(it, file.sizeBytes, saved) } == true)
                }
                val answered = asked.copy(loading = false, source = address, files = items)
                answered.copy(chosen = answered.choosable.mapTo(mutableSetOf()) { it.file.downloadPath })
            } catch (_: BeamPinException) {
                asked.copy(loading = false, needsPin = true, pin = "", address = address.copy(pin = null).url, error = R.string.beam_error_pin)
            } catch (_: NotBeamException) {
                asked.copy(loading = false, error = R.string.beam_error_address)
            } catch (_: IOException) {
                asked.copy(loading = false, error = R.string.beam_error_unreachable)
            }
            // The user may have closed the dialog or changed the address in the meantime
            updateBeam { if (it == asked) answer else it }
        }
    }

    /** Songs that are on the phone already cannot be picked, but the PC may have new lyrics for them. */
    private fun updateLyrics(address: BeamAddress, files: List<BeamFile>, library: List<LibraryTrackItem>) {
        viewModelScope.launch(Dispatchers.IO) {
            try {
                for (file in files.filter { it.hasLyrics }) {
                    ensureActive()
                    val copies = BeamClient.savedCopies(file, library)
                    if (copies.isEmpty()) continue
                    val text = BeamClient.fetchLyrics(address, file) ?: continue
                    copies.forEach { Lyrics.received(appContext).save(it.uri.toString(), text) }
                }
            } catch (_: IOException) {
                // The PC is gone; the next Beam tries again
            }
        }
    }

    fun toggleBeamFile(path: String) {
        updateBeam { it.copy(chosen = if (path in it.chosen) it.chosen - path else it.chosen + path) }
    }

    /** Picks everything, or nothing when everything is picked already. */
    fun toggleAllBeamFiles() {
        updateBeam { beam ->
            val all = beam.choosable.mapTo(mutableSetOf()) { it.file.downloadPath }
            beam.copy(chosen = if (beam.chosen.size == all.size) emptySet() else all)
        }
    }

    fun acceptBeam() {
        val beam = localState.value.beam ?: return
        val address = beamAddress(beam) ?: return
        // In the order of the PC
        val paths = beam.choosable.map { it.file.downloadPath }.filter { it in beam.chosen }
        if (paths.isEmpty()) return
        closeBeam()
        DownloadService.enqueue(appContext, address.url, localState.value.selectedFormat, paths)
    }

    private fun cancelBeamCheck() {
        beamCheck?.cancel()
        beamCheck = null
    }

    override fun onCleared() {
        // Music that plays goes on without the screen; the notification controls it
        if (!player.isPlaying) player.stop()
        cancelBeamCheck()
    }

    private fun beamAddress(beam: BeamUiState): BeamAddress? {
        val address = BeamClient.parseAddress(beam.address) ?: return null
        return if (address.pin == null && BeamClient.isPin(beam.pin)) address.copy(pin = beam.pin) else address
    }

    private fun updateBeam(transform: (BeamUiState) -> BeamUiState) {
        localState.update { state -> state.copy(beam = state.beam?.let(transform)) }
    }

    fun removeJob(jobId: String) {
        DownloadCoordinator.removeJob(jobId)
    }

    /** Asks the site again now instead of at the time on the card. */
    fun skipWait(jobId: String) {
        DownloadCoordinator.skipWait(jobId)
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

    fun restoreBuiltInYtDlp() {
        DownloadCoordinator.restoreBuiltInYtDlp(appContext)
    }
}
