package com.ghostrip.downloader.ui.main

import android.content.Intent
import android.graphics.BitmapFactory
import android.media.MediaMetadataRetriever
import android.net.Uri
import android.text.format.Formatter
import android.util.LruCache
import android.widget.Toast
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowForward
import androidx.compose.material.icons.rounded.Close
import androidx.compose.material.icons.rounded.PlayArrow
import androidx.compose.material.icons.rounded.Refresh
import androidx.compose.material.icons.rounded.Settings
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.layout.boundsInWindow
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.ghostrip.downloader.R
import com.ghostrip.downloader.data.AppPrefs
import com.ghostrip.downloader.data.LibraryTrackItem
import com.ghostrip.downloader.engine.AudioFormat
import com.ghostrip.downloader.engine.UrlResolver
import com.ghostrip.downloader.service.DownloadJobUi
import com.ghostrip.downloader.service.JobStatus
import com.ghostrip.downloader.ui.ContentPaste
import com.ghostrip.downloader.ui.Download
import com.ghostrip.downloader.ui.FolderOpen
import com.ghostrip.downloader.ui.FormatPicker
import com.ghostrip.downloader.ui.LibraryMusic
import com.ghostrip.downloader.ui.MusicNote
import com.ghostrip.downloader.ui.Panel
import com.ghostrip.downloader.ui.SectionLabel
import com.ghostrip.downloader.ui.theme.AccentOnOrange
import com.ghostrip.downloader.ui.theme.AccentOrange
import com.ghostrip.downloader.ui.theme.AccentOrangeSoft
import com.ghostrip.downloader.ui.theme.BgDark
import com.ghostrip.downloader.ui.theme.BorderHighlight
import com.ghostrip.downloader.ui.theme.BorderSubtle
import com.ghostrip.downloader.ui.theme.DangerRed
import com.ghostrip.downloader.ui.theme.FgBright
import com.ghostrip.downloader.ui.theme.FgMuted
import com.ghostrip.downloader.ui.theme.FgNormal
import com.ghostrip.downloader.ui.theme.OkGreen
import com.ghostrip.downloader.ui.theme.PanelDark
import com.ghostrip.downloader.ui.theme.RecessedDark
import com.ghostrip.downloader.ui.theme.TealSecondary
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

private val FILENAME_PRESETS = listOf("{artist} - {title}", "{title}", "{title} - {artist}")
private const val OLD_ENGINE_DAYS = 90 // yt-dlp itself warns after 90 days
private val COVER_CACHE = LruCache<String, ImageBitmap>(48)

@Composable
fun MainScreen(
    viewModel: MainScreenViewModel,
    onHeaderLogoBounds: (Rect) -> Unit = {},
) {
    val state by viewModel.uiState.collectAsStateWithLifecycle()
    val context = LocalContext.current

    val folderPicker = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.OpenDocumentTree(),
    ) { uri ->
        if (uri != null) viewModel.onCustomFolderSelected(uri)
    }

    val player = remember { InAppPlayer(context) }
    DisposableEffect(Unit) {
        onDispose { player.stop() }
    }

    fun openInOtherApp(item: PlayerItem) {
        val intent = Intent(Intent.ACTION_VIEW).apply {
            setDataAndType(item.uri, item.mimeType ?: "audio/*")
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
        runCatching {
            context.startActivity(Intent.createChooser(intent, context.getString(R.string.chooser_listen)))
        }.onFailure {
            Toast.makeText(context, context.getString(R.string.no_audio_player), Toast.LENGTH_SHORT).show()
        }
    }

    fun openAudio(uri: Uri, mimeType: String?) {
        // A track of the library is followed by the ones below it, any other file plays on its own
        val index = state.libraryTracks.indexOfFirst { it.uri == uri }
        val queue = if (index >= 0) {
            val items = state.libraryTracks.map { PlayerItem(it.uri, it.displayName.substringBeforeLast('.'), it.mimeType) }
            PlayQueue(items, index)
        } else {
            val label = uri.lastPathSegment?.substringAfterLast('/')?.substringBeforeLast('.') ?: "Audio"
            PlayQueue(listOf(PlayerItem(uri, label, mimeType)))
        }
        player.play(queue, ::openInOtherApp)
    }

    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(BgDark),
    ) {
        SubtleAsciiBackdrop(modifier = Modifier.fillMaxSize())

        Column(
            modifier = Modifier
                .fillMaxSize()
                .statusBarsPadding()
                .navigationBarsPadding(),
        ) {
            TopBar(
                engineReady = state.engineReady,
                updating = state.updatingYtDlp,
                hasError = state.engineInitError != null,
                onEngineClick = { viewModel.setEngineDialogVisible(true) },
                onHeaderLogoBounds = onHeaderLogoBounds,
            )

            // Tab content
            Box(
                modifier = Modifier
                    .weight(1f)
                    .fillMaxWidth()
                    .padding(horizontal = 16.dp),
            ) {
                when (state.activeTab) {
                    AppTab.DOWNLOADER -> DownloaderTab(
                        state = state,
                        viewModel = viewModel,
                        onOpenAudio = ::openAudio,
                    )
                    AppTab.LIBRARY -> LibraryTab(
                        tracks = state.libraryTracks,
                        folderLabel = state.customFolderLabel?.takeIf { state.customFolderAvailable } ?: AppPrefs.DEFAULT_FOLDER,
                        onRefresh = viewModel::refreshLibrary,
                        onOpenAudio = ::openAudio,
                    )
                    AppTab.SETTINGS -> SettingsTab(
                        state = state,
                        onPickFolder = { folderPicker.launch(null) },
                        onResetFolder = viewModel::onResetFolder,
                        onSelectDefaultFormat = viewModel::onDefaultFormatChange,
                        onFilenameTemplateChange = viewModel::onFilenameTemplateChange,
                        onUpdateYtDlp = viewModel::updateYtDlp,
                    )
                }
            }

            MiniPlayer(player)
            BottomNavigation(activeTab = state.activeTab, onSelect = viewModel::onTabSelect)
        }

        if (state.showEngineDialog) EngineDialog(state, viewModel)

        state.beam?.let { beam ->
            BeamDialog(
                beam = beam,
                onAddressChange = viewModel::onBeamAddressChange,
                onPinChange = viewModel::onBeamPinChange,
                onCheck = viewModel::checkBeam,
                onSaveAll = viewModel::acceptBeam,
                onClose = viewModel::closeBeam,
            )
        }
    }
}

@Composable
private fun TopBar(
    engineReady: Boolean,
    updating: Boolean,
    hasError: Boolean,
    onEngineClick: () -> Unit,
    onHeaderLogoBounds: (Rect) -> Unit,
) {
    // Mascot, brand and one status badge that opens the engine dialog
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 16.dp, vertical = 12.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.SpaceBetween,
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Image(
                painter = painterResource(id = R.drawable.ic_ghostrip),
                contentDescription = stringResource(R.string.app_name),
                modifier = Modifier
                    .size(28.dp)
                    .onGloballyPositioned { coords ->
                        val b = coords.boundsInWindow()
                        if (b.width > 0f && b.height > 0f) {
                            onHeaderLogoBounds(b)
                        }
                    }
                    .clip(RoundedCornerShape(7.dp)),
            )
            Spacer(Modifier.width(10.dp))
            Text(
                text = stringResource(R.string.brand_upper),
                color = FgBright,
                fontSize = 15.sp,
                fontWeight = FontWeight.ExtraBold,
                fontFamily = FontFamily.Monospace,
                letterSpacing = 2.sp,
            )
        }

        EngineStatusDot(
            ready = engineReady,
            updating = updating,
            hasError = hasError,
            onClick = onEngineClick,
        )
    }
}

@Composable
private fun BottomNavigation(activeTab: AppTab, onSelect: (AppTab) -> Unit) {
    HorizontalDivider(color = BorderSubtle, thickness = 1.dp)
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .background(Color(0xF0101014))
            .padding(horizontal = 12.dp, vertical = 6.dp),
        horizontalArrangement = Arrangement.SpaceEvenly,
        verticalAlignment = Alignment.CenterVertically,
    ) {
        BottomNavItem(
            icon = Icons.Rounded.Download,
            label = stringResource(R.string.tab_downloader),
            selected = activeTab == AppTab.DOWNLOADER,
            onClick = { onSelect(AppTab.DOWNLOADER) },
            modifier = Modifier.weight(1f),
        )
        BottomNavItem(
            icon = Icons.Rounded.LibraryMusic,
            label = stringResource(R.string.tab_library),
            selected = activeTab == AppTab.LIBRARY,
            onClick = { onSelect(AppTab.LIBRARY) },
            modifier = Modifier.weight(1f),
        )
        BottomNavItem(
            icon = Icons.Rounded.Settings,
            label = stringResource(R.string.tab_settings),
            selected = activeTab == AppTab.SETTINGS,
            onClick = { onSelect(AppTab.SETTINGS) },
            modifier = Modifier.weight(1f),
        )
    }
}

/** Engine status, version and the yt-dlp update. */
@Composable
private fun EngineDialog(state: MainUiState, viewModel: MainScreenViewModel) {
    AlertDialog(
        onDismissRequest = { viewModel.setEngineDialogVisible(false) },
        containerColor = Color(0xFF18181D),
        title = {
            Text(
                text = stringResource(R.string.engine_dialog_title),
                color = FgBright,
                fontWeight = FontWeight.Bold,
            )
        },
        text = {
            Column {
                Text(
                    text = when {
                        state.engineInitError != null -> state.engineInitError
                        state.engineReady -> stringResource(R.string.engine_dialog_ready)
                        else -> stringResource(R.string.engine_dialog_loading)
                    },
                    color = if (state.engineInitError != null) DangerRed else FgNormal,
                    fontSize = 13.sp,
                )
                state.engineVersion?.let { version ->
                    val age = version.ageDays
                    Spacer(Modifier.height(8.dp))
                    Text(
                        text = if (age != null) {
                            stringResource(R.string.engine_version_age, version.name, age)
                        } else {
                            stringResource(R.string.engine_version, version.name)
                        },
                        color = FgBright,
                        fontSize = 12.sp,
                        fontFamily = FontFamily.Monospace,
                    )
                    if (age != null && age > OLD_ENGINE_DAYS) {
                        Text(
                            text = stringResource(R.string.engine_version_old),
                            color = AccentOrange,
                            fontSize = 12.sp,
                        )
                    }
                    if (version.isUpdated) {
                        TextButton(
                            enabled = !state.updatingYtDlp,
                            onClick = viewModel::restoreBuiltInYtDlp,
                            contentPadding = PaddingValues(0.dp),
                        ) {
                            Text(stringResource(R.string.engine_restore), color = FgMuted, fontSize = 12.sp)
                        }
                    }
                }
                if (state.statusBanner != null) {
                    Spacer(Modifier.height(8.dp))
                    Text(
                        text = state.statusBanner,
                        color = AccentOrange,
                        fontSize = 12.sp,
                        fontFamily = FontFamily.Monospace,
                    )
                }
            }
        },
        confirmButton = {
            TextButton(
                enabled = state.engineReady && !state.updatingYtDlp,
                onClick = { viewModel.updateYtDlp() },
            ) {
                Text(
                    text = if (state.updatingYtDlp) {
                        stringResource(R.string.settings_updating)
                    } else {
                        stringResource(R.string.engine_dialog_update)
                    },
                    color = AccentOrange,
                )
            }
        },
        dismissButton = {
            TextButton(onClick = { viewModel.setEngineDialogVisible(false) }) {
                Text(stringResource(R.string.engine_dialog_close), color = FgMuted)
            }
        },
    )
}

@Composable
private fun BeamDialog(
    beam: BeamUiState,
    onAddressChange: (String) -> Unit,
    onPinChange: (String) -> Unit,
    onCheck: () -> Unit,
    onSaveAll: () -> Unit,
    onClose: () -> Unit,
) {
    val count = beam.trackCount
    AlertDialog(
        onDismissRequest = onClose,
        containerColor = Color(0xFF18181D),
        title = {
            Text(text = stringResource(R.string.beam_title), color = FgBright, fontWeight = FontWeight.Bold)
        },
        text = {
            Column {
                if (count != null) {
                    Text(
                        text = stringResource(
                            R.string.beam_summary,
                            count,
                            Formatter.formatShortFileSize(LocalContext.current, beam.totalBytes),
                        ),
                        color = FgBright,
                        fontSize = 15.sp,
                        fontWeight = FontWeight.SemiBold,
                    )
                    Spacer(Modifier.height(4.dp))
                    Text(stringResource(R.string.beam_skip_hint), color = FgNormal, fontSize = 13.sp)
                } else {
                    Text(stringResource(R.string.beam_hint), color = FgNormal, fontSize = 13.sp)
                    Spacer(Modifier.height(10.dp))
                    BeamTextField(beam.address, onAddressChange, stringResource(R.string.beam_address), KeyboardType.Uri)
                    if (beam.needsPin) {
                        Spacer(Modifier.height(8.dp))
                        BeamTextField(beam.pin, onPinChange, stringResource(R.string.beam_pin), KeyboardType.Number)
                    }
                }
                if (beam.error != null) {
                    Spacer(Modifier.height(8.dp))
                    Text(stringResource(beam.error), color = DangerRed, fontSize = 12.sp)
                }
            }
        },
        confirmButton = {
            TextButton(
                enabled = !beam.loading && count != 0 && beam.address.isNotBlank(),
                onClick = if (count != null) onSaveAll else onCheck,
            ) {
                Text(
                    text = stringResource(
                        when {
                            beam.loading -> R.string.beam_connecting
                            count != null -> R.string.beam_save_all
                            else -> R.string.beam_connect
                        },
                    ),
                    color = AccentOrange,
                )
            }
        },
        dismissButton = {
            TextButton(onClick = onClose) {
                Text(stringResource(R.string.btn_cancel), color = FgMuted)
            }
        },
    )
}

@Composable
private fun BeamTextField(value: String, onValueChange: (String) -> Unit, hint: String, keyboardType: KeyboardType) {
    Box(
        modifier = Modifier
            .fillMaxWidth()
            .height(42.dp)
            .clip(RoundedCornerShape(8.dp))
            .background(RecessedDark)
            .border(1.dp, BorderSubtle, RoundedCornerShape(8.dp))
            .padding(horizontal = 12.dp),
        contentAlignment = Alignment.CenterStart,
    ) {
        if (value.isEmpty()) {
            Text(text = hint, color = FgMuted, fontSize = 12.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
        BasicTextField(
            value = value,
            onValueChange = onValueChange,
            singleLine = true,
            textStyle = TextStyle(color = FgBright, fontSize = 12.sp, fontFamily = FontFamily.Monospace),
            cursorBrush = SolidColor(AccentOrange),
            keyboardOptions = KeyboardOptions(keyboardType = keyboardType),
            modifier = Modifier.fillMaxWidth(),
        )
    }
}

@Composable
private fun EngineStatusDot(
    ready: Boolean,
    updating: Boolean,
    hasError: Boolean,
    onClick: () -> Unit,
) {
    val dotColor = when {
        hasError -> DangerRed
        updating || !ready -> AccentOrange
        else -> OkGreen
    }

    Box(
        modifier = Modifier
            .size(34.dp)
            .clip(CircleShape)
            .clickable(onClick = onClick),
        contentAlignment = Alignment.Center,
    ) {
        if (updating) {
            CircularProgressIndicator(
                modifier = Modifier.size(13.dp),
                strokeWidth = 1.8.dp,
                color = AccentOrange,
            )
        } else {
            // Subtle halo + crisp status dot
            Box(
                modifier = Modifier
                    .size(18.dp)
                    .clip(CircleShape)
                    .background(dotColor.copy(alpha = 0.18f)),
                contentAlignment = Alignment.Center,
            ) {
                Box(
                    modifier = Modifier
                        .size(9.dp)
                        .clip(CircleShape)
                        .background(dotColor),
                )
            }
        }
    }
}

@Composable
private fun DownloaderTab(
    state: MainUiState,
    viewModel: MainScreenViewModel,
    onOpenAudio: (Uri, String?) -> Unit,
) {
    val clipboard = LocalClipboardManager.current

    Column(modifier = Modifier.fillMaxSize()) {
        state.clipboardSuggestion?.let { suggestion ->
            ClipboardBanner(
                sourceKey = suggestion.sourceKey,
                onAccept = viewModel::acceptClipboardSuggestion,
                onDismiss = viewModel::dismissClipboardSuggestion,
            )
        }

        if (state.statusBanner != null) {
            Text(
                text = state.statusBanner,
                color = AccentOrange,
                fontSize = 11.sp,
                fontFamily = FontFamily.Monospace,
                modifier = Modifier.padding(bottom = 6.dp),
            )
        }

        UrlBar(
            url = state.urlInput,
            onChange = viewModel::onUrlChange,
            onPaste = { clipboard.getText()?.text?.let { viewModel.onUrlChange(it) } },
        )
        Spacer(Modifier.height(10.dp))
        ExportPanel(
            selectedFormat = state.selectedFormat,
            canDownload = state.urlInput.isNotBlank(),
            onFormatSelect = viewModel::onFormatSelect,
            onDownload = viewModel::startDownload,
        )

        Spacer(Modifier.height(10.dp))

        OutlinedButton(
            onClick = { viewModel.openBeam() },
            shape = RoundedCornerShape(8.dp),
            border = BorderStroke(1.dp, BorderSubtle),
            modifier = Modifier
                .fillMaxWidth()
                .height(40.dp),
        ) {
            Text(
                text = stringResource(R.string.beam_title),
                color = FgNormal,
                fontSize = 12.sp,
                fontWeight = FontWeight.SemiBold,
            )
        }

        Spacer(Modifier.height(10.dp))

        // Bottom area: 1) Active queue -> 2) Recent downloads -> 3) 3D ASCII CD empty state
        when {
            state.jobs.isNotEmpty() -> {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.SpaceBetween,
                ) {
                    SectionLabel(stringResource(R.string.queue_header, state.jobs.size))
                    Row {
                        if (state.jobs.any { it.status == JobStatus.PAUSED }) {
                            TextButton(
                                onClick = viewModel::resumeAll,
                                contentPadding = PaddingValues(horizontal = 8.dp, vertical = 2.dp),
                            ) {
                                Text(
                                    text = stringResource(R.string.btn_resume_all),
                                    color = AccentOrange,
                                    fontSize = 11.sp,
                                    fontWeight = FontWeight.Bold,
                                )
                            }
                        }
                        if (state.jobs.any { !it.isPending }) {
                            TextButton(
                                onClick = viewModel::clearFinishedJobs,
                                contentPadding = PaddingValues(horizontal = 8.dp, vertical = 2.dp),
                            ) {
                                Text(stringResource(R.string.btn_clear), color = FgMuted, fontSize = 11.sp)
                            }
                        }
                    }
                }

                LazyColumn(
                    modifier = Modifier.weight(1f),
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                    contentPadding = PaddingValues(bottom = 10.dp),
                ) {
                    items(state.jobs, key = { it.id }) { job ->
                        DownloadJobCard(
                            job = job,
                            onCancel = { viewModel.cancelJob(job.id) },
                            onListen = { job.savedUri?.let { uri -> onOpenAudio(uri, job.savedMime) } },
                            onRetry = { updateEngine -> viewModel.retryJob(job, updateEngine) },
                        )
                    }
                }
            }

            state.libraryTracks.isNotEmpty() -> {
                SectionLabel(stringResource(R.string.recent_header), Modifier.padding(bottom = 6.dp))
                LazyColumn(
                    modifier = Modifier.weight(1f),
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                    contentPadding = PaddingValues(bottom = 10.dp),
                ) {
                    items(state.libraryTracks.take(6), key = { it.id }) { track ->
                        LibraryTrackCard(
                            track = track,
                            onListen = { onOpenAudio(track.uri, track.mimeType) },
                        )
                    }
                }
            }

            else -> {
                Panel(
                    modifier = Modifier
                        .weight(1f)
                        .padding(bottom = 10.dp),
                ) {
                    Column(
                        modifier = Modifier
                            .fillMaxSize()
                            .padding(14.dp),
                        verticalArrangement = Arrangement.Center,
                        horizontalAlignment = Alignment.CenterHorizontally,
                    ) {
                        SpinningAsciiCd(
                            modifier = Modifier
                                .fillMaxWidth()
                                .weight(1f),
                        )
                        Spacer(Modifier.height(8.dp))
                        Text(
                            text = stringResource(R.string.empty_title),
                            color = FgBright,
                            fontSize = 13.sp,
                            fontWeight = FontWeight.SemiBold,
                            textAlign = TextAlign.Center,
                        )
                        Spacer(Modifier.height(3.dp))
                        Text(
                            text = stringResource(R.string.empty_subtitle),
                            color = FgMuted,
                            fontSize = 10.sp,
                            fontFamily = FontFamily.Monospace,
                            textAlign = TextAlign.Center,
                        )
                    }
                }
            }
        }
    }
}

/** Offers a link that was copied in another app. */
@Composable
private fun ClipboardBanner(sourceKey: String, onAccept: () -> Unit, onDismiss: () -> Unit) {
    val sourceName = when (sourceKey) {
        "spotify" -> stringResource(R.string.source_spotify)
        "youtube" -> stringResource(R.string.source_youtube)
        "soundcloud" -> stringResource(R.string.source_soundcloud)
        "bandcamp" -> stringResource(R.string.source_bandcamp)
        else -> stringResource(R.string.source_music)
    }
    Surface(
        color = AccentOrangeSoft,
        shape = RoundedCornerShape(9.dp),
        border = BorderStroke(1.dp, AccentOrange.copy(alpha = 0.55f)),
        modifier = Modifier
            .fillMaxWidth()
            .padding(bottom = 8.dp),
    ) {
        Row(
            modifier = Modifier.padding(start = 12.dp, end = 4.dp, top = 4.dp, bottom = 4.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(
                text = stringResource(R.string.clipboard_detected, sourceName),
                color = FgBright,
                fontSize = 12.sp,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f),
            )
            TextButton(
                onClick = onAccept,
                contentPadding = PaddingValues(horizontal = 10.dp, vertical = 2.dp),
            ) {
                Text(
                    text = stringResource(R.string.clipboard_paste),
                    color = AccentOrange,
                    fontSize = 12.sp,
                    fontWeight = FontWeight.Bold,
                )
            }
            IconButton(
                onClick = onDismiss,
                modifier = Modifier.size(30.dp),
            ) {
                Icon(
                    imageVector = Icons.Rounded.Close,
                    contentDescription = stringResource(R.string.cd_clear),
                    tint = FgMuted,
                    modifier = Modifier.size(15.dp),
                )
            }
        }
    }
}

@Composable
private fun UrlBar(url: String, onChange: (String) -> Unit, onPaste: () -> Unit) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .height(48.dp)
            .clip(RoundedCornerShape(10.dp))
            .background(PanelDark)
            .border(
                width = 1.dp,
                color = if (url.isNotBlank()) AccentOrange.copy(alpha = 0.55f) else BorderSubtle,
                shape = RoundedCornerShape(10.dp),
            )
            .padding(start = 12.dp, end = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(
            text = stringResource(R.string.url_prefix),
            color = AccentOrange,
            fontSize = 11.sp,
            fontFamily = FontFamily.Monospace,
            fontWeight = FontWeight.Bold,
            letterSpacing = 1.sp,
        )
        Spacer(Modifier.width(10.dp))
        Box(modifier = Modifier.weight(1f), contentAlignment = Alignment.CenterStart) {
            if (url.isEmpty()) {
                Text(
                    text = stringResource(R.string.url_placeholder),
                    color = FgMuted,
                    fontSize = 13.sp,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
            BasicTextField(
                value = url,
                onValueChange = onChange,
                singleLine = true,
                textStyle = TextStyle(color = FgBright, fontSize = 13.sp),
                cursorBrush = SolidColor(AccentOrange),
                modifier = Modifier.fillMaxWidth(),
            )
        }
        if (url.isNotEmpty()) {
            IconButton(onClick = { onChange("") }, modifier = Modifier.size(38.dp)) {
                Icon(
                    imageVector = Icons.Rounded.Close,
                    contentDescription = stringResource(R.string.cd_clear),
                    tint = FgMuted,
                    modifier = Modifier.size(17.dp),
                )
            }
        } else {
            IconButton(
                onClick = onPaste,
                modifier = Modifier.size(38.dp),
            ) {
                Icon(
                    imageVector = Icons.Rounded.ContentPaste,
                    contentDescription = stringResource(R.string.cd_paste),
                    tint = AccentOrange,
                    modifier = Modifier.size(17.dp),
                )
            }
        }
    }
}

@Composable
private fun ExportPanel(
    selectedFormat: AudioFormat,
    canDownload: Boolean,
    onFormatSelect: (AudioFormat) -> Unit,
    onDownload: () -> Unit,
) {
    Panel {
        Column(modifier = Modifier.padding(12.dp)) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                SectionLabel(stringResource(R.string.export_target))
                Text(
                    text = stringResource(R.string.spotify_ready),
                    color = TealSecondary,
                    fontSize = 10.sp,
                    fontFamily = FontFamily.Monospace,
                    fontWeight = FontWeight.SemiBold,
                    letterSpacing = 1.sp,
                )
            }

            Spacer(Modifier.height(8.dp))

            FormatPicker(selected = selectedFormat, onSelect = onFormatSelect)

            Spacer(Modifier.height(10.dp))

            Button(
                onClick = onDownload,
                enabled = canDownload,
                modifier = Modifier
                    .fillMaxWidth()
                    .height(44.dp),
                shape = RoundedCornerShape(8.dp),
                colors = ButtonDefaults.buttonColors(
                    containerColor = AccentOrange,
                    contentColor = AccentOnOrange,
                    disabledContainerColor = RecessedDark,
                    disabledContentColor = FgMuted,
                ),
            ) {
                Text(
                    text = stringResource(R.string.btn_export_audio),
                    fontSize = 12.sp,
                    fontWeight = FontWeight.ExtraBold,
                    fontFamily = FontFamily.Monospace,
                    letterSpacing = 1.2.sp,
                )
                Spacer(Modifier.width(6.dp))
                Icon(
                    imageVector = Icons.AutoMirrored.Rounded.ArrowForward,
                    contentDescription = null,
                    modifier = Modifier.size(15.dp),
                )
            }
        }
    }
}

@Composable
private fun LibraryTab(
    tracks: List<LibraryTrackItem>,
    folderLabel: String,
    onRefresh: () -> Unit,
    onOpenAudio: (Uri, String?) -> Unit,
) {
    Column(modifier = Modifier.fillMaxSize()) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(bottom = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.SpaceBetween,
        ) {
            Text(
                text = stringResource(R.string.library_count, tracks.size, folderLabel),
                color = FgMuted,
                fontSize = 11.sp,
                fontFamily = FontFamily.Monospace,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f),
            )
            IconButton(onClick = onRefresh, modifier = Modifier.size(32.dp)) {
                Icon(
                    imageVector = Icons.Rounded.Refresh,
                    contentDescription = stringResource(R.string.library_refresh),
                    tint = FgNormal,
                    modifier = Modifier.size(17.dp),
                )
            }
        }

        if (tracks.isEmpty()) {
            Panel(
                modifier = Modifier
                    .weight(1f)
                    .padding(bottom = 10.dp),
            ) {
                Column(
                    modifier = Modifier.fillMaxSize(),
                    verticalArrangement = Arrangement.Center,
                    horizontalAlignment = Alignment.CenterHorizontally,
                ) {
                    Text(
                        text = stringResource(R.string.library_empty_title),
                        color = FgBright,
                        fontSize = 14.sp,
                        fontWeight = FontWeight.SemiBold,
                    )
                    Spacer(Modifier.height(4.dp))
                    Text(
                        text = stringResource(R.string.library_empty_subtitle, folderLabel),
                        color = FgMuted,
                        fontSize = 12.sp,
                        textAlign = TextAlign.Center,
                    )
                }
            }
        } else {
            LazyColumn(
                modifier = Modifier.weight(1f),
                verticalArrangement = Arrangement.spacedBy(8.dp),
                contentPadding = PaddingValues(bottom = 12.dp),
            ) {
                items(tracks, key = { it.id }) { track ->
                    LibraryTrackCard(
                        track = track,
                        onListen = { onOpenAudio(track.uri, track.mimeType) },
                    )
                }
            }
        }
    }
}

@Composable
private fun SettingsTab(
    state: MainUiState,
    onPickFolder: () -> Unit,
    onResetFolder: () -> Unit,
    onSelectDefaultFormat: (AudioFormat) -> Unit,
    onFilenameTemplateChange: (String) -> Unit,
    onUpdateYtDlp: () -> Unit,
) {
    Column(
        modifier = Modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState())
            .padding(bottom = 16.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        // SAF Folder picker section
        Panel {
            Column(modifier = Modifier.padding(14.dp)) {
                SectionLabel(stringResource(R.string.settings_folder_title))
                Spacer(Modifier.height(6.dp))
                Text(
                    text = state.customFolderLabel ?: stringResource(R.string.settings_folder_default),
                    color = FgBright,
                    fontSize = 13.sp,
                    fontWeight = FontWeight.Medium,
                )
                Spacer(Modifier.height(10.dp))
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Button(
                        onClick = onPickFolder,
                        shape = RoundedCornerShape(8.dp),
                        colors = ButtonDefaults.buttonColors(
                            containerColor = AccentOrange,
                            contentColor = AccentOnOrange,
                        ),
                    ) {
                        Icon(
                            imageVector = Icons.Rounded.FolderOpen,
                            contentDescription = null,
                            modifier = Modifier.size(16.dp),
                        )
                        Spacer(Modifier.width(6.dp))
                        Text(stringResource(R.string.settings_folder_choose), fontSize = 12.sp, fontWeight = FontWeight.Bold)
                    }
                    if (state.customFolderLabel != null) {
                        OutlinedButton(
                            onClick = onResetFolder,
                            shape = RoundedCornerShape(8.dp),
                            border = BorderStroke(1.dp, BorderSubtle),
                        ) {
                            Text(stringResource(R.string.settings_folder_reset), color = FgNormal, fontSize = 12.sp)
                        }
                    }
                }
            }
        }

        // Default format section
        Panel {
            Column(modifier = Modifier.padding(14.dp)) {
                SectionLabel(stringResource(R.string.settings_default_format))
                Spacer(Modifier.height(8.dp))
                FormatPicker(selected = state.defaultFormat, onSelect = onSelectDefaultFormat)
            }
        }

        // Filename template section
        Panel {
            Column(modifier = Modifier.padding(14.dp)) {
                SectionLabel(stringResource(R.string.settings_filename_title))
                Spacer(Modifier.height(8.dp))
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(42.dp)
                        .clip(RoundedCornerShape(8.dp))
                        .background(RecessedDark)
                        .border(1.dp, BorderSubtle, RoundedCornerShape(8.dp))
                        .padding(horizontal = 12.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    BasicTextField(
                        value = state.filenameTemplate,
                        onValueChange = onFilenameTemplateChange,
                        singleLine = true,
                        textStyle = TextStyle(
                            color = FgBright,
                            fontSize = 12.sp,
                            fontFamily = FontFamily.Monospace,
                        ),
                        cursorBrush = SolidColor(AccentOrange),
                        modifier = Modifier.fillMaxWidth(),
                    )
                }
                Spacer(Modifier.height(8.dp))
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    FILENAME_PRESETS.forEach { preset ->
                        val active = state.filenameTemplate.trim() == preset
                        Surface(
                            color = if (active) AccentOrangeSoft else RecessedDark,
                            shape = RoundedCornerShape(6.dp),
                            border = BorderStroke(1.dp, if (active) AccentOrange else BorderSubtle),
                            modifier = Modifier
                                .clip(RoundedCornerShape(6.dp))
                                .clickable { onFilenameTemplateChange(preset) },
                        ) {
                            Text(
                                text = preset,
                                color = if (active) AccentOrange else FgMuted,
                                fontSize = 10.sp,
                                fontFamily = FontFamily.Monospace,
                                modifier = Modifier.padding(horizontal = 8.dp, vertical = 5.dp),
                            )
                        }
                    }
                }
                Spacer(Modifier.height(6.dp))
                Text(
                    text = stringResource(R.string.settings_filename_hint),
                    color = FgMuted,
                    fontSize = 10.sp,
                    fontFamily = FontFamily.Monospace,
                )
            }
        }

        // Engine update section
        Panel {
            Column(modifier = Modifier.padding(14.dp)) {
                SectionLabel(stringResource(R.string.settings_engine_title))
                Spacer(Modifier.height(6.dp))
                Text(
                    text = state.statusBanner ?: if (state.engineReady) {
                        stringResource(R.string.engine_dialog_ready)
                    } else {
                        stringResource(R.string.engine_dialog_loading)
                    },
                    color = FgNormal,
                    fontSize = 12.sp,
                )
                Spacer(Modifier.height(10.dp))
                OutlinedButton(
                    onClick = onUpdateYtDlp,
                    enabled = state.engineReady && !state.updatingYtDlp,
                    shape = RoundedCornerShape(8.dp),
                    border = BorderStroke(1.dp, AccentOrange.copy(alpha = 0.6f)),
                ) {
                    Text(
                        text = if (state.updatingYtDlp) {
                            stringResource(R.string.settings_updating)
                        } else {
                            stringResource(R.string.settings_update_ytdlp)
                        },
                        color = AccentOrange,
                        fontSize = 12.sp,
                        fontWeight = FontWeight.SemiBold,
                    )
                }
            }
        }
    }
}

@Composable
private fun BottomNavItem(
    icon: ImageVector,
    label: String,
    selected: Boolean,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val tint = if (selected) AccentOrange else FgMuted
    Column(
        modifier = modifier
            .clip(RoundedCornerShape(8.dp))
            .clickable(onClick = onClick)
            .padding(vertical = 6.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Icon(
            imageVector = icon,
            contentDescription = label,
            tint = tint,
            modifier = Modifier.size(20.dp),
        )
        Spacer(Modifier.height(2.dp))
        Text(
            text = label,
            color = tint,
            fontSize = 10.sp,
            fontWeight = if (selected) FontWeight.Bold else FontWeight.Normal,
        )
    }
}

@Composable
private fun LibraryTrackCard(
    track: LibraryTrackItem,
    onListen: () -> Unit,
) {
    val ext = track.displayName.substringAfterLast('.', "").uppercase()
    val sizeMb = if (track.sizeBytes > 0) String.format("%.1f MB", track.sizeBytes / (1024f * 1024f)) else ""

    Panel {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 10.dp, vertical = 9.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            TrackCoverThumbnail(trackUri = track.uri)
            Spacer(Modifier.width(10.dp))
            Column(modifier = Modifier.weight(1f)) {
                Text(
                    text = track.displayName.substringBeforeLast('.', track.displayName),
                    color = FgBright,
                    fontSize = 13.sp,
                    fontWeight = FontWeight.Medium,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                Spacer(Modifier.height(2.dp))
                Text(
                    text = listOf(ext, sizeMb).filter { it.isNotEmpty() }.joinToString(" · "),
                    color = FgMuted,
                    fontSize = 10.sp,
                    fontFamily = FontFamily.Monospace,
                )
            }
            Spacer(Modifier.width(8.dp))
            ListenButton(onListen)
        }
    }
}

@Composable
private fun ListenButton(onListen: () -> Unit) {
    Button(
        onClick = onListen,
        shape = RoundedCornerShape(7.dp),
        contentPadding = PaddingValues(horizontal = 10.dp, vertical = 4.dp),
        colors = ButtonDefaults.buttonColors(
            containerColor = AccentOrangeSoft,
            contentColor = AccentOrange,
        ),
        border = BorderStroke(1.dp, AccentOrange.copy(alpha = 0.65f)),
        modifier = Modifier.height(32.dp),
    ) {
        Icon(
            imageVector = Icons.Rounded.PlayArrow,
            contentDescription = null,
            modifier = Modifier.size(15.dp),
        )
        Spacer(Modifier.width(4.dp))
        Text(
            text = stringResource(R.string.btn_listen),
            fontSize = 11.sp,
            fontWeight = FontWeight.SemiBold,
        )
    }
}

@Composable
private fun TrackCoverThumbnail(trackUri: Uri) {
    val context = LocalContext.current
    val key = trackUri.toString()
    val cover by produceState<ImageBitmap?>(initialValue = COVER_CACHE.get(key), key1 = key) {
        if (value != null) return@produceState
        value = withContext(Dispatchers.IO) {
            runCatching {
                val mmr = MediaMetadataRetriever()
                try {
                    mmr.setDataSource(context, trackUri)
                    val bytes = mmr.embeddedPicture ?: return@runCatching null
                    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
                    BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
                    val maxDim = maxOf(bounds.outWidth, bounds.outHeight).coerceAtLeast(1)
                    var sample = 1
                    while (maxDim / sample > 160) sample *= 2
                    val opts = BitmapFactory.Options().apply { inSampleSize = sample }
                    BitmapFactory.decodeByteArray(bytes, 0, bytes.size, opts)?.asImageBitmap()?.also {
                        COVER_CACHE.put(key, it)
                    }
                } finally {
                    mmr.release()
                }
            }.getOrNull()
        }
    }

    Box(
        modifier = Modifier
            .size(44.dp)
            .clip(RoundedCornerShape(8.dp))
            .background(RecessedDark)
            .border(1.dp, BorderSubtle, RoundedCornerShape(8.dp)),
        contentAlignment = Alignment.Center,
    ) {
        if (cover != null) {
            Image(
                bitmap = cover!!,
                contentDescription = null,
                contentScale = ContentScale.Crop,
                modifier = Modifier.fillMaxSize(),
            )
        } else {
            Icon(
                imageVector = Icons.Rounded.MusicNote,
                contentDescription = null,
                tint = AccentOrange.copy(alpha = 0.7f),
                modifier = Modifier.size(20.dp),
            )
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun DownloadJobCard(
    job: DownloadJobUi,
    onCancel: () -> Unit,
    onListen: () -> Unit,
    onRetry: (updateEngine: Boolean) -> Unit,
) {
    val context = LocalContext.current
    val isActive = job.isActive
    val statusColor = when (job.status) {
        JobStatus.RUNNING, JobStatus.QUEUED, JobStatus.WAITING_NETWORK -> AccentOrange
        JobStatus.PAUSED -> FgNormal
        JobStatus.DONE -> OkGreen
        JobStatus.ERROR -> DangerRed
        JobStatus.CANCELLED -> FgMuted
    }

    Panel(borderColor = if (isActive) BorderHighlight else BorderSubtle) {
        Column(modifier = Modifier.padding(12.dp)) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween,
            ) {
                Text(
                    text = job.title,
                    color = FgBright,
                    fontSize = 13.sp,
                    fontWeight = FontWeight.Medium,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f),
                )
                Spacer(Modifier.width(8.dp))
                Text(
                    text = if (job.isBeam) stringResource(R.string.beam_badge) else job.format.badge,
                    color = AccentOrange,
                    fontSize = 10.sp,
                    fontFamily = FontFamily.Monospace,
                    fontWeight = FontWeight.Bold,
                )
            }

            Spacer(Modifier.height(6.dp))

            if (isActive) {
                if (job.progress > 0f) {
                    LinearProgressIndicator(
                        progress = { job.progress },
                        modifier = Modifier.fillMaxWidth(),
                        color = AccentOrange,
                        trackColor = RecessedDark,
                    )
                } else {
                    LinearProgressIndicator(
                        modifier = Modifier.fillMaxWidth(),
                        color = AccentOrange,
                        trackColor = RecessedDark,
                    )
                }
                Spacer(Modifier.height(6.dp))
            }

            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween,
            ) {
                val pctText = if (isActive && job.progress > 0f) {
                    "${job.stage} ${(job.progress * 100).toInt()}%"
                } else {
                    job.detail ?: job.stage
                }
                Text(
                    text = pctText,
                    color = statusColor,
                    fontSize = 12.sp,
                    maxLines = 6,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f),
                )

                if (job.isPending) {
                    TextButton(onClick = onCancel) {
                        Text(stringResource(R.string.btn_cancel), color = DangerRed, fontSize = 12.sp)
                    }
                } else if (job.savedUri != null) {
                    Spacer(Modifier.width(8.dp))
                    ListenButton(onListen)
                }
            }

            if (!job.isPending && (job.canRetry || job.searchQuery != null)) {
                FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    if (job.canRetry) {
                        val label = if (job.status == JobStatus.PAUSED) R.string.btn_resume else R.string.btn_retry
                        JobTextButton(stringResource(label)) { onRetry(false) }
                    }
                    if (job.offersEngineUpdate) {
                        JobTextButton(stringResource(R.string.btn_update_retry)) { onRetry(true) }
                    }
                    job.searchQuery?.let { query ->
                        JobTextButton(stringResource(R.string.btn_search_youtube)) {
                            val intent = Intent(Intent.ACTION_VIEW, Uri.parse(UrlResolver.youtubeSearchUrl(query)))
                            runCatching { context.startActivity(intent) }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun JobTextButton(text: String, onClick: () -> Unit) {
    TextButton(onClick = onClick, contentPadding = PaddingValues(horizontal = 4.dp, vertical = 2.dp)) {
        Text(text, color = AccentOrange, fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
    }
}
