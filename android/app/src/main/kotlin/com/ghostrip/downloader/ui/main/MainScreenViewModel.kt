package com.ghostrip.downloader.ui.main

import android.app.Application
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.widget.Toast
import androidx.annotation.StringRes
import androidx.documentfile.provider.DocumentFile
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import com.ghostrip.downloader.BuildConfig
import com.ghostrip.downloader.R
import com.ghostrip.downloader.car.CarHost
import com.ghostrip.downloader.car.withSignal
import com.ghostrip.downloader.data.AppPrefs
import com.ghostrip.downloader.data.AppUpdate
import com.ghostrip.downloader.data.LibraryTrackItem
import com.ghostrip.downloader.data.LinkPreviews
import com.ghostrip.downloader.data.Lyrics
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
import com.ghostrip.downloader.engine.MatchCandidate
import com.ghostrip.downloader.engine.NotBeamException
import com.ghostrip.downloader.engine.UrlResolver
import com.ghostrip.downloader.service.DownloadCoordinator
import com.ghostrip.downloader.service.DownloadJobUi
import com.ghostrip.downloader.service.DownloadService
import com.ghostrip.downloader.service.JobStatus
import com.ghostrip.downloader.service.paused
import com.ghostrip.downloader.ui.UiMessages
import java.io.IOException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONException

private const val UPDATE_CHECK_EVERY_MS = 24 * 60 * 60 * 1_000L
private const val TYPING_PAUSE_MS = 400L
private const val UPDATE_CHECK_DELAY_MS = 1_800L // after the start animation

enum class AppTab { LIBRARY, SEARCH, DOWNLOADER, SETTINGS }

data class ClipboardSuggestion(
    val url: String,
    val sourceKey: String,
)

/** A title or an artist; a link or an address would only be asked for as words. */
internal fun isSearchText(text: String): Boolean =
    text.trim().length >= 2 && UrlResolver.extractUrl(text) == null && !Regex("""^\S+\.\S+/\S*$""").matches(text.trim())

/** The picture of a video on YouTube. */
internal val MatchCandidate.coverUrl: String get() = "https://i.ytimg.com/vi/${url.substringAfter("v=").substringBefore('&')}/mqdefault.jpg"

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
    val activeTab: AppTab = AppTab.LIBRARY,
    val urlInput: String = "",
    val format: AudioFormat = AudioFormat.M4A,
    val filenameTemplate: String = AppPrefs.DEFAULT_FILENAME_TEMPLATE,
    val customFolderLabel: String? = null,
    val showLyrics: Boolean = false,
    val wifiOnly: Boolean = true,
    val clipboardSuggestion: ClipboardSuggestion? = null,
    /** What the link in the field points at. */
    val linkPreview: LinkPreview? = null,
    val isReadingLink: Boolean = false,
    /** The songs for a title in the field; null while nothing was looked for. */
    val found: List<MatchCandidate>? = null,
    val isSearching: Boolean = false,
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
    val isLibraryLoaded: Boolean = false,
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
            format = prefs.getDefaultFormat(),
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
        DownloadCoordinator.libraryLoaded,
        DownloadCoordinator.customFolderAvailable,
    ) { state, banner, jobs, isLoaded, isFolderAvailable ->
        state.copy(statusBanner = banner, jobs = jobs, isLibraryLoaded = isLoaded, customFolderAvailable = isFolderAvailable)
    }.stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), localState.value)

    init {
        DownloadCoordinator.warmUp(appContext)
        checkAppUpdateQuietly()
        viewModelScope.launch { previewLinks() }
        viewModelScope.launch { tellWhenDone() }
    }

    /** Reads the title of a link, or looks for songs when the text is no link. */
    private suspend fun previewLinks() {
        var before = ""
        localState.map { it.urlInput.trim() }.distinctUntilChanged().collectLatest { text ->
            val wasTyped = before.isNotEmpty() && text.isNotEmpty()
            before = text
            val isBeam = BeamClient.parseAddress(text) != null
            val known = LinkPreviews.cached(text)
            val canRead = known == null && !isBeam && UrlResolver.detectSupportedSourceKey(text) != null
            val canSearch = !isBeam && isSearchText(text)
            localState.update { it.copy(linkPreview = known, isReadingLink = canRead, isSearching = canSearch, found = if (canSearch) it.found else null) }
            if (canRead) {
                if (wasTyped) delay(TYPING_PAUSE_MS)
                val preview = LinkPreviews.load(text)
                localState.update { it.copy(linkPreview = preview, isReadingLink = false) }
            } else if (canSearch) {
                delay(TYPING_PAUSE_MS)
                val songs = withContext(Dispatchers.IO) { UrlResolver.searchYouTubeMusic(text) }.distinctBy { it.url }
                localState.update { it.copy(found = songs, isSearching = false) }
            }
        }
    }

    /** Finished songs leave the list of downloads, so somebody has to say where they are. */
    private suspend fun tellWhenDone() {
        var running = emptySet<String>()
        DownloadCoordinator.jobs.collect { jobs ->
            val pending = jobs.filter { it.isPending }.mapTo(mutableSetOf()) { it.id }
            if (running.isNotEmpty() && pending.isEmpty() && jobs.any { it.id in running && it.status == JobStatus.DONE && it.savedUri != null }) {
                UiMessages.show(appContext.getString(R.string.msg_downloads_done))
            }
            running = if (pending.isEmpty()) emptySet() else running + pending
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

    fun onFormatChange(format: AudioFormat) {
        prefs.setDefaultFormat(format)
        localState.update { it.copy(format = format) }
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
        DownloadService.enqueue(appContext, raw, current.format)
    }

    /** Downloads one of the songs that were found; the list stays for the next one. */
    fun download(song: MatchCandidate) {
        LinkPreviews.remember(song.url, LinkPreview(song.title, song.uploader.ifEmpty { null }, song.coverUrl))
        DownloadService.enqueue(appContext, song.url, localState.value.format)
    }

    /** From the Search tab: the same words, but on the internet. */
    fun searchOnline(text: String) {
        localState.update { it.copy(activeTab = AppTab.DOWNLOADER, urlInput = text, clipboardSuggestion = null) }
    }

    private fun toast(@StringRes text: Int) = Toast.makeText(appContext, text, Toast.LENGTH_SHORT).show()

    /** Stops [jobs] and takes them off the list, with a way back. */
    fun cancelJobs(jobs: List<DownloadJobUi>) {
        if (jobs.isEmpty()) return
        val (pending, resting) = jobs.partition { it.isPending }
        pending.forEach { DownloadService.cancel(appContext, it.id) }
        resting.forEach { DownloadCoordinator.removeJob(it.id) }
        val text = jobs.singleOrNull()?.let { appContext.getString(R.string.msg_download_cancelled, it.name ?: it.url) }
            ?: appContext.getString(R.string.msg_downloads_cancelled)
        UiMessages.show(text) {
            resting.asReversed().forEach(DownloadCoordinator::addJob)
            viewModelScope.launch {
                // The one that was running needs a moment to stop, and would take the new start for its own
                val ids = pending.mapTo(mutableSetOf()) { it.id }
                DownloadCoordinator.runningJob.first { it !in ids }
                pending.forEach { DownloadService.retry(appContext, it, updateEngine = false) }
            }
        }
    }

    /** Uses mobile data until the queue is empty, whatever the setting says. */
    fun downloadAnyway() {
        DownloadCoordinator.setMobileAllowed(true)
        DownloadCoordinator.jobs.value.paused().filter { it.waitsForWifi }.forEach { DownloadService.retry(appContext, it, updateEngine = false) }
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
                    val text = withSignal { BeamClient.fetchLyrics(address, file, it) } ?: continue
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
        DownloadService.enqueue(appContext, address.url, localState.value.format, paths)
    }

    private fun cancelBeamCheck() {
        beamCheck?.cancel()
        beamCheck = null
    }

    override fun onCleared() {
        cancelBeamCheck()
        // Music that plays goes on without the screen; the notification controls it
        // A car that is connected can start it again
        if (!player.isPlaying && CarHost.state.value.cars.isEmpty()) player.stop()
    }

    private fun beamAddress(beam: BeamUiState): BeamAddress? {
        val address = BeamClient.parseAddress(beam.address) ?: return null
        return if (address.pin == null && BeamClient.isPin(beam.pin)) address.copy(pin = beam.pin) else address
    }

    private fun updateBeam(transform: (BeamUiState) -> BeamUiState) {
        localState.update { state -> state.copy(beam = state.beam?.let(transform)) }
    }

    /** Asks the site again now instead of at the time on the card. */
    fun skipWait(jobId: String) {
        DownloadCoordinator.skipWait(jobId)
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
