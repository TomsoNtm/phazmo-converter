package com.ghostrip.downloader.ui.main

import android.content.Intent
import android.graphics.BitmapFactory
import android.graphics.Paint
import android.graphics.Typeface
import android.media.MediaMetadataRetriever
import android.media.MediaPlayer
import android.net.Uri
import androidx.compose.material.icons.rounded.Pause
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import android.text.format.Formatter
import android.util.LruCache
import android.widget.Toast
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Canvas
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
import androidx.compose.material.icons.rounded.ContentPaste
import androidx.compose.material.icons.rounded.Download
import androidx.compose.material.icons.rounded.FolderOpen
import androidx.compose.material.icons.rounded.LibraryMusic
import androidx.compose.material.icons.rounded.MusicNote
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
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.nativeCanvas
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
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.roundToInt
import kotlin.math.sin

private val BG_ASCII_CHARS = charArrayOf('.', ':', '-', '+', '=')
private val CD_RAMP = " .:-=+*#%@".toCharArray()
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

    var playerTitle by remember { mutableStateOf<String?>(null) }
    var playerPlaying by remember { mutableStateOf(false) }
    var playerProgress by remember { mutableStateOf(0f) }
    val mediaPlayerRef = remember { arrayOfNulls<MediaPlayer>(1) }

    fun stopInAppPlayer() {
        runCatching {
            mediaPlayerRef[0]?.stop()
            mediaPlayerRef[0]?.release()
        }
        mediaPlayerRef[0] = null
        playerPlaying = false
        playerTitle = null
        playerProgress = 0f
    }

    DisposableEffect(Unit) {
        onDispose { stopInAppPlayer() }
    }

    LaunchedEffect(playerPlaying, playerTitle) {
        while (playerPlaying) {
            val mp = mediaPlayerRef[0]
            if (mp != null) {
                val dur = runCatching { mp.duration }.getOrDefault(0)
                val pos = runCatching { mp.currentPosition }.getOrDefault(0)
                if (dur > 0) playerProgress = (pos.toFloat() / dur.toFloat()).coerceIn(0f, 1f)
            }
            kotlinx.coroutines.delay(250L)
        }
    }

    fun openAudio(uri: Uri, mimeType: String?) {
        val label = state.libraryTracks.firstOrNull { it.uri == uri }?.displayName?.substringBeforeLast('.')
            ?: uri.lastPathSegment?.substringAfterLast('/')?.substringBeforeLast('.')
            ?: "Audio"
        runCatching {
            stopInAppPlayer()
            val mp = MediaPlayer().apply {
                setDataSource(context, uri)
                setOnCompletionListener {
                    playerPlaying = false
                    playerProgress = 0f
                }
                prepare()
                start()
            }
            mediaPlayerRef[0] = mp
            playerTitle = label
            playerPlaying = true
            playerProgress = 0f
        }.onFailure {
            val intent = Intent(Intent.ACTION_VIEW).apply {
                setDataAndType(uri, mimeType ?: "audio/*")
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            }
            runCatching {
                context.startActivity(Intent.createChooser(intent, context.getString(R.string.chooser_listen)))
            }.onFailure {
                Toast.makeText(context, context.getString(R.string.no_audio_player), Toast.LENGTH_SHORT).show()
            }
        }
    }

    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(BgDark),
    ) {
        SubtleAsciiBackdrop(
            animate = true,
            modifier = Modifier.fillMaxSize(),
        )

        Column(
            modifier = Modifier
                .fillMaxSize()
                .statusBarsPadding()
                .navigationBarsPadding(),
        ) {
            // Unified Top Bar: Phazmo mascot + brand + single clickable status badge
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
                    ready = state.engineReady,
                    updating = state.updatingYtDlp,
                    hasError = state.engineInitError != null,
                    onClick = { viewModel.setEngineDialogVisible(true) },
                )
            }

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

            // Built-in Darkmatter In-App Mini-Player
            if (playerTitle != null) {
                HorizontalDivider(color = BorderSubtle, thickness = 1.dp)
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .background(Color(0xF5141318)),
                ) {
                    LinearProgressIndicator(
                        progress = { playerProgress },
                        modifier = Modifier.fillMaxWidth().height(2.dp),
                        color = AccentOrange,
                        trackColor = Color(0xFF23222A),
                    )
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(horizontal = 14.dp, vertical = 8.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        Box(
                            modifier = Modifier
                                .size(32.dp)
                                .clip(CircleShape)
                                .background(AccentOrange)
                                .clickable {
                                    val mp = mediaPlayerRef[0] ?: return@clickable
                                    if (playerPlaying) {
                                        runCatching { mp.pause() }
                                        playerPlaying = false
                                    } else {
                                        runCatching { mp.start() }
                                        playerPlaying = true
                                    }
                                },
                            contentAlignment = Alignment.Center,
                        ) {
                            Icon(
                                imageVector = if (playerPlaying) Icons.Rounded.Pause else Icons.Rounded.PlayArrow,
                                contentDescription = "Play/Pause",
                                tint = AccentOnOrange,
                                modifier = Modifier.size(18.dp),
                            )
                        }
                        Text(
                            text = playerTitle ?: "",
                            color = FgBright,
                            fontSize = 13.sp,
                            fontWeight = FontWeight.SemiBold,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.weight(1f),
                        )
                        Icon(
                            imageVector = Icons.Rounded.Close,
                            contentDescription = "Close Player",
                            tint = FgMuted,
                            modifier = Modifier
                                .size(20.dp)
                                .clickable { stopInAppPlayer() },
                        )
                    }
                }
            }

            // Bottom Navigation Bar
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
                    selected = state.activeTab == AppTab.DOWNLOADER,
                    onClick = { viewModel.onTabSelect(AppTab.DOWNLOADER) },
                    modifier = Modifier.weight(1f),
                )
                BottomNavItem(
                    icon = Icons.Rounded.LibraryMusic,
                    label = stringResource(R.string.tab_library),
                    selected = state.activeTab == AppTab.LIBRARY,
                    onClick = { viewModel.onTabSelect(AppTab.LIBRARY) },
                    modifier = Modifier.weight(1f),
                )
                BottomNavItem(
                    icon = Icons.Rounded.Settings,
                    label = stringResource(R.string.tab_settings),
                    selected = state.activeTab == AppTab.SETTINGS,
                    onClick = { viewModel.onTabSelect(AppTab.SETTINGS) },
                    modifier = Modifier.weight(1f),
                )
            }
        }

        // Engine status & yt-dlp update dialog
        if (state.showEngineDialog) {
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
                                state.engineInitError != null -> state.engineInitError!!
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
                                text = state.statusBanner!!,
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
        // Smart clipboard detection banner (non-intrusive)
        state.clipboardSuggestion?.let { suggestion ->
            val sourceName = when (suggestion.sourceKey) {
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
                        onClick = viewModel::acceptClipboardSuggestion,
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
                        onClick = viewModel::dismissClipboardSuggestion,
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

        if (state.statusBanner != null) {
            Text(
                text = state.statusBanner,
                color = AccentOrange,
                fontSize = 11.sp,
                fontFamily = FontFamily.Monospace,
                modifier = Modifier.padding(bottom = 6.dp),
            )
        }

        // URL bar
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .height(48.dp)
                .clip(RoundedCornerShape(10.dp))
                .background(PanelDark)
                .border(
                    width = 1.dp,
                    color = if (state.urlInput.isNotBlank()) AccentOrange.copy(alpha = 0.55f) else BorderSubtle,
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
                if (state.urlInput.isEmpty()) {
                    Text(
                        text = stringResource(R.string.url_placeholder),
                        color = FgMuted,
                        fontSize = 13.sp,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
                BasicTextField(
                    value = state.urlInput,
                    onValueChange = viewModel::onUrlChange,
                    singleLine = true,
                    textStyle = TextStyle(color = FgBright, fontSize = 13.sp),
                    cursorBrush = SolidColor(AccentOrange),
                    modifier = Modifier.fillMaxWidth(),
                )
            }
            if (state.urlInput.isNotEmpty()) {
                IconButton(onClick = { viewModel.onUrlChange("") }, modifier = Modifier.size(38.dp)) {
                    Icon(
                        imageVector = Icons.Rounded.Close,
                        contentDescription = stringResource(R.string.cd_clear),
                        tint = FgMuted,
                        modifier = Modifier.size(17.dp),
                    )
                }
            } else {
                IconButton(
                    onClick = { clipboard.getText()?.text?.let { viewModel.onUrlChange(it) } },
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

        Spacer(Modifier.height(10.dp))

        // Export Target 2x2 Panel
        Surface(
            color = PanelDark,
            shape = RoundedCornerShape(10.dp),
            border = BorderStroke(1.dp, BorderSubtle),
            modifier = Modifier.fillMaxWidth(),
        ) {
            Column(modifier = Modifier.padding(12.dp)) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(
                        text = stringResource(R.string.export_target),
                        color = FgMuted,
                        fontSize = 10.sp,
                        fontFamily = FontFamily.Monospace,
                        letterSpacing = 1.2.sp,
                    )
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

                val formats = AudioFormat.entries
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    FormatCard(
                        format = formats[0],
                        selected = state.selectedFormat == formats[0],
                        onClick = { viewModel.onFormatSelect(formats[0]) },
                        modifier = Modifier.weight(1f),
                    )
                    FormatCard(
                        format = formats[1],
                        selected = state.selectedFormat == formats[1],
                        onClick = { viewModel.onFormatSelect(formats[1]) },
                        modifier = Modifier.weight(1f),
                    )
                }
                Spacer(Modifier.height(8.dp))
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    FormatCard(
                        format = formats[2],
                        selected = state.selectedFormat == formats[2],
                        onClick = { viewModel.onFormatSelect(formats[2]) },
                        modifier = Modifier.weight(1f),
                    )
                    FormatCard(
                        format = formats[3],
                        selected = state.selectedFormat == formats[3],
                        onClick = { viewModel.onFormatSelect(formats[3]) },
                        modifier = Modifier.weight(1f),
                    )
                }

                Spacer(Modifier.height(10.dp))

                Button(
                    onClick = viewModel::startDownload,
                    enabled = state.urlInput.isNotBlank(),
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
                    Text(
                        text = stringResource(R.string.queue_header, state.jobs.size),
                        color = FgMuted,
                        fontSize = 10.sp,
                        fontFamily = FontFamily.Monospace,
                        letterSpacing = 1.2.sp,
                    )
                    if (state.jobs.any { it.status != JobStatus.RUNNING && it.status != JobStatus.QUEUED }) {
                        TextButton(
                            onClick = viewModel::clearFinishedJobs,
                            contentPadding = PaddingValues(horizontal = 8.dp, vertical = 2.dp),
                        ) {
                            Text(stringResource(R.string.btn_clear), color = FgMuted, fontSize = 11.sp)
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
                Text(
                    text = stringResource(R.string.recent_header),
                    color = FgMuted,
                    fontSize = 10.sp,
                    fontFamily = FontFamily.Monospace,
                    letterSpacing = 1.2.sp,
                    modifier = Modifier.padding(bottom = 6.dp),
                )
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
                Surface(
                    color = PanelDark,
                    shape = RoundedCornerShape(10.dp),
                    border = BorderStroke(1.dp, BorderSubtle),
                    modifier = Modifier
                        .weight(1f)
                        .fillMaxWidth()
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
                            animate = true,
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
            Surface(
                color = PanelDark,
                shape = RoundedCornerShape(10.dp),
                border = BorderStroke(1.dp, BorderSubtle),
                modifier = Modifier
                    .fillMaxWidth()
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
        Surface(
            color = PanelDark,
            shape = RoundedCornerShape(10.dp),
            border = BorderStroke(1.dp, BorderSubtle),
            modifier = Modifier.fillMaxWidth(),
        ) {
            Column(modifier = Modifier.padding(14.dp)) {
                Text(
                    text = stringResource(R.string.settings_folder_title),
                    color = FgMuted,
                    fontSize = 10.sp,
                    fontFamily = FontFamily.Monospace,
                    letterSpacing = 1.2.sp,
                )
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
        Surface(
            color = PanelDark,
            shape = RoundedCornerShape(10.dp),
            border = BorderStroke(1.dp, BorderSubtle),
            modifier = Modifier.fillMaxWidth(),
        ) {
            Column(modifier = Modifier.padding(14.dp)) {
                Text(
                    text = stringResource(R.string.settings_default_format),
                    color = FgMuted,
                    fontSize = 10.sp,
                    fontFamily = FontFamily.Monospace,
                    letterSpacing = 1.2.sp,
                )
                Spacer(Modifier.height(8.dp))
                val formats = AudioFormat.entries
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    FormatCard(
                        format = formats[0],
                        selected = state.defaultFormat == formats[0],
                        onClick = { onSelectDefaultFormat(formats[0]) },
                        modifier = Modifier.weight(1f),
                    )
                    FormatCard(
                        format = formats[1],
                        selected = state.defaultFormat == formats[1],
                        onClick = { onSelectDefaultFormat(formats[1]) },
                        modifier = Modifier.weight(1f),
                    )
                }
                Spacer(Modifier.height(8.dp))
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    FormatCard(
                        format = formats[2],
                        selected = state.defaultFormat == formats[2],
                        onClick = { onSelectDefaultFormat(formats[2]) },
                        modifier = Modifier.weight(1f),
                    )
                    FormatCard(
                        format = formats[3],
                        selected = state.defaultFormat == formats[3],
                        onClick = { onSelectDefaultFormat(formats[3]) },
                        modifier = Modifier.weight(1f),
                    )
                }
            }
        }

        // Filename template section
        Surface(
            color = PanelDark,
            shape = RoundedCornerShape(10.dp),
            border = BorderStroke(1.dp, BorderSubtle),
            modifier = Modifier.fillMaxWidth(),
        ) {
            Column(modifier = Modifier.padding(14.dp)) {
                Text(
                    text = stringResource(R.string.settings_filename_title),
                    color = FgMuted,
                    fontSize = 10.sp,
                    fontFamily = FontFamily.Monospace,
                    letterSpacing = 1.2.sp,
                )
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
        Surface(
            color = PanelDark,
            shape = RoundedCornerShape(10.dp),
            border = BorderStroke(1.dp, BorderSubtle),
            modifier = Modifier.fillMaxWidth(),
        ) {
            Column(modifier = Modifier.padding(14.dp)) {
                Text(
                    text = stringResource(R.string.settings_engine_title),
                    color = FgMuted,
                    fontSize = 10.sp,
                    fontFamily = FontFamily.Monospace,
                    letterSpacing = 1.2.sp,
                )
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

    Surface(
        color = PanelDark,
        shape = RoundedCornerShape(10.dp),
        border = BorderStroke(1.dp, BorderSubtle),
        modifier = Modifier.fillMaxWidth(),
    ) {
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

@Composable
private fun FormatCard(
    format: AudioFormat,
    selected: Boolean,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
) {
    Surface(
        color = if (selected) AccentOrangeSoft else RecessedDark,
        shape = RoundedCornerShape(8.dp),
        border = BorderStroke(
            width = 1.dp,
            color = if (selected) AccentOrange else BorderSubtle,
        ),
        modifier = modifier
            .clip(RoundedCornerShape(8.dp))
            .clickable(onClick = onClick),
    ) {
        Column(modifier = Modifier.padding(horizontal = 11.dp, vertical = 9.dp)) {
            Text(
                text = format.title,
                color = if (selected) AccentOrange else FgBright,
                fontSize = 12.sp,
                fontWeight = FontWeight.Bold,
                fontFamily = FontFamily.Monospace,
                maxLines = 1,
            )
            Spacer(Modifier.height(2.dp))
            Text(
                text = format.subtitle,
                color = if (selected) FgNormal else FgMuted,
                fontSize = 10.sp,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
    }
}

@Composable
private fun SpinningAsciiCd(
    animate: Boolean,
    modifier: Modifier = Modifier,
) {
    var frameMs by remember { mutableLongStateOf(0L) }

    LaunchedEffect(animate) {
        if (!animate) return@LaunchedEffect
        val startNanos = withFrameNanos { it }
        while (true) {
            withFrameNanos { now ->
                frameMs = (now - startNanos) / 1_000_000L
            }
        }
    }

    val brightPaint = remember {
        Paint(Paint.ANTI_ALIAS_FLAG).apply {
            typeface = Typeface.create(Typeface.MONOSPACE, Typeface.BOLD)
            textAlign = Paint.Align.CENTER
            color = android.graphics.Color.argb(235, 255, 232, 214)
        }
    }
    val amberPaint = remember {
        Paint(Paint.ANTI_ALIAS_FLAG).apply {
            typeface = Typeface.create(Typeface.MONOSPACE, Typeface.BOLD)
            textAlign = Paint.Align.CENTER
            color = android.graphics.Color.argb(215, 231, 138, 83)
        }
    }
    val tealPaint = remember {
        Paint(Paint.ANTI_ALIAS_FLAG).apply {
            typeface = Typeface.create(Typeface.MONOSPACE, Typeface.BOLD)
            textAlign = Paint.Align.CENTER
            color = android.graphics.Color.argb(175, 95, 135, 135)
        }
    }

    val maxCols = 64
    val maxRows = 48
    val zBuf = remember { FloatArray(maxCols * maxRows) }
    val lumBuf = remember { FloatArray(maxCols * maxRows) }
    val charBuf = remember { CharArray(maxCols * maxRows) }

    Canvas(modifier = modifier) {
        val w = size.width
        val h = size.height
        if (w <= 0f || h <= 0f) return@Canvas

        val now = frameMs.toFloat()
        val spinZ = now * 0.00075f
        val tiltX = 0.88f + sin(now * 0.00055f) * 0.14f
        val tiltY = sin(now * 0.0008f) * 0.26f
        val cosX = cos(tiltX)
        val sinX = sin(tiltX)
        val cosY = cos(tiltY)
        val sinY = sin(tiltY)

        val cellX = (min(w, h) / 28f).coerceIn(14f, 28f)
        val cellY = cellX * 1.22f
        val fontSize = cellY * 0.88f
        brightPaint.textSize = fontSize
        amberPaint.textSize = fontSize
        tealPaint.textSize = fontSize

        val cols = (w / cellX).toInt().coerceIn(1, maxCols)
        val rows = (h / cellY).toInt().coerceIn(1, maxRows)
        val total = cols * rows
        for (i in 0 until total) {
            zBuf[i] = -999f
        }

        val cx = w * 0.5f
        val cy = h * 0.5f
        val scale = min(w, h) * 0.44f
        val rSteps = 16
        val aSteps = 60

        for (ri in 0..rSteps) {
            val r = 0.18f + (ri.toFloat() / rSteps) * 0.82f
            val isInner = r < 0.34f
            val isRim = ri == rSteps || ri == 0
            for (ai in 0 until aSteps) {
                val theta = (ai.toFloat() / aSteps) * (2f * PI.toFloat())
                val x0 = r * cos(theta)
                val y0 = r * sin(theta)

                val x1 = x0 * cosY
                val z1 = -x0 * sinY
                val y2 = y0 * cosX - z1 * sinX
                val z2 = y0 * sinX + z1 * cosX

                val persp = 2.6f / (2.6f - z2 * 0.75f)
                val sx = cx + x1 * scale * persp
                val sy = cy + y2 * scale * persp

                val gx = (sx / cellX).roundToInt()
                val gy = (sy / cellY).roundToInt()
                if (gx !in 0 until cols || gy !in 0 until rows) continue

                val idxCell = gy * cols + gx
                if (z2 > zBuf[idxCell]) {
                    val sheen1 = (0.5f + 0.5f * cos(2f * (theta - spinZ))).pow(2.4f)
                    val sheen2 = (0.5f + 0.5f * cos(2f * (theta + spinZ * 0.4f + 1.2f))).pow(3.0f) * 0.45f
                    val groove = 0.5f + 0.5f * sin(r * 28f - spinZ * 1.6f)
                    var lum = 0.18f + sheen1 * 0.62f + sheen2 * 0.24f + groove * 0.10f
                    if (isInner) lum *= 0.5f
                    if (isRim) lum = min(1f, lum + 0.25f)

                    val rampIdx = (lum * (CD_RAMP.size - 1)).toInt().coerceIn(1, CD_RAMP.size - 1)
                    zBuf[idxCell] = z2
                    lumBuf[idxCell] = lum
                    charBuf[idxCell] = CD_RAMP[rampIdx]
                }
            }
        }

        val native = drawContext.canvas.nativeCanvas
        val singleChar = CharArray(1)
        for (gy in 0 until rows) {
            val py = gy * cellY + cellY * 0.5f
            for (gx in 0 until cols) {
                val idxCell = gy * cols + gx
                if (zBuf[idxCell] <= -900f) continue
                val lum = lumBuf[idxCell]
                val paint = when {
                    lum > 0.78f -> brightPaint
                    lum > 0.52f -> amberPaint
                    else -> tealPaint
                }
                singleChar[0] = charBuf[idxCell]
                native.drawText(singleChar, 0, 1, gx * cellX + cellX * 0.5f, py, paint)
            }
        }
    }
}

@Composable
private fun SubtleAsciiBackdrop(
    animate: Boolean,
    modifier: Modifier = Modifier,
) {
    val phase = if (animate) {
        val transition = rememberInfiniteTransition(label = "bgAscii")
        transition.animateFloat(
            initialValue = 0f,
            targetValue = (2.0 * PI).toFloat(),
            animationSpec = infiniteRepeatable(
                animation = tween(durationMillis = 10000, easing = LinearEasing),
                repeatMode = RepeatMode.Restart,
            ),
            label = "phase",
        ).value
    } else {
        0f
    }

    val neutralPaint = remember {
        Paint(Paint.ANTI_ALIAS_FLAG).apply {
            typeface = Typeface.MONOSPACE
            textSize = 24f
            color = android.graphics.Color.argb(18, 201, 201, 206)
        }
    }
    val amberPaint = remember {
        Paint(Paint.ANTI_ALIAS_FLAG).apply {
            typeface = Typeface.MONOSPACE
            textSize = 24f
            color = android.graphics.Color.argb(34, 231, 138, 83)
        }
    }

    Canvas(modifier = modifier) {
        val cell = 28.dp.toPx()
        val cols = (size.width / cell).toInt() + 1
        val rows = (size.height / cell).toInt() + 1
        val canvas = drawContext.canvas.nativeCanvas
        val buf = CharArray(1)

        for (r in 0 until rows) {
            val y = r * cell + cell * 0.7f
            for (c in 0 until cols) {
                val wave = sin(c * 0.32f + r * 0.22f - phase) +
                    sin(c * 0.14f - r * 0.27f + phase * 0.7f)
                val norm = ((wave + 2f) * 0.25f).coerceIn(0f, 1f)
                buf[0] = BG_ASCII_CHARS[(norm * (BG_ASCII_CHARS.size - 1)).toInt()]
                val paint = if (norm > 0.84f) amberPaint else neutralPaint
                canvas.drawText(buf, 0, 1, c * cell + cell * 0.3f, y, paint)
            }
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
        JobStatus.RUNNING, JobStatus.QUEUED -> AccentOrange
        JobStatus.DONE -> OkGreen
        JobStatus.ERROR -> DangerRed
        JobStatus.CANCELLED -> FgMuted
    }

    Surface(
        color = PanelDark,
        shape = RoundedCornerShape(10.dp),
        border = BorderStroke(1.dp, if (isActive) BorderHighlight else BorderSubtle),
        modifier = Modifier.fillMaxWidth(),
    ) {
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
                    maxLines = 4,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f),
                )

                if (isActive) {
                    TextButton(onClick = onCancel) {
                        Text(stringResource(R.string.btn_cancel), color = DangerRed, fontSize = 12.sp)
                    }
                } else if (job.savedUri != null) {
                    Spacer(Modifier.width(8.dp))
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
            }

            if (!isActive && (job.canRetry || job.searchQuery != null)) {
                FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    if (job.canRetry) {
                        JobTextButton(stringResource(R.string.btn_retry)) { onRetry(false) }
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
