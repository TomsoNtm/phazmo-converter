package com.ghostrip.downloader.ui.main

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.text.format.Formatter
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.Crossfade
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.selection.triStateToggleable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowForward
import androidx.compose.material.icons.automirrored.rounded.KeyboardArrowRight
import androidx.compose.material.icons.outlined.Settings
import androidx.compose.material.icons.rounded.Settings
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CheckboxDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TriStateCheckbox
import androidx.compose.material3.ripple
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.state.ToggleableState
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.content.ContextCompat
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.ghostrip.downloader.BuildConfig
import com.ghostrip.downloader.R
import com.ghostrip.downloader.data.AppPrefs
import com.ghostrip.downloader.data.AppUpdate
import com.ghostrip.downloader.data.fileLabel
import com.ghostrip.downloader.data.formatMegabytes
import com.ghostrip.downloader.data.readableFileName
import com.ghostrip.downloader.engine.AudioFormat
import com.ghostrip.downloader.engine.BeamAddress
import com.ghostrip.downloader.engine.EngineVersion
import com.ghostrip.downloader.engine.UrlResolver
import com.ghostrip.downloader.service.DownloadJobUi
import com.ghostrip.downloader.service.JobStatus
import com.ghostrip.downloader.ui.Close
import com.ghostrip.downloader.ui.ContentPaste
import com.ghostrip.downloader.ui.DarkmatterDialog
import com.ghostrip.downloader.ui.Devices
import com.ghostrip.downloader.ui.Download
import com.ghostrip.downloader.ui.FolderOpen
import com.ghostrip.downloader.ui.FormatPicker
import com.ghostrip.downloader.ui.LibraryMusic
import com.ghostrip.downloader.ui.Panel
import com.ghostrip.downloader.ui.ScanCode
import com.ghostrip.downloader.ui.SectionLabel
import com.ghostrip.downloader.ui.rememberLast
import com.ghostrip.downloader.ui.theme.AccentOnOrange
import com.ghostrip.downloader.ui.theme.AccentOrange
import com.ghostrip.downloader.ui.theme.AccentOrangeSoft
import com.ghostrip.downloader.ui.theme.BgDark
import com.ghostrip.downloader.ui.theme.BorderHighlight
import com.ghostrip.downloader.ui.theme.BorderSubtle
import com.ghostrip.downloader.ui.theme.Cream
import com.ghostrip.downloader.ui.theme.DangerRed
import com.ghostrip.downloader.ui.theme.FgBright
import com.ghostrip.downloader.ui.theme.FgMuted
import com.ghostrip.downloader.ui.theme.FgNormal
import com.ghostrip.downloader.ui.theme.Inter
import com.ghostrip.downloader.ui.theme.JetBrainsMono
import com.ghostrip.downloader.ui.theme.OkGreen
import com.ghostrip.downloader.ui.theme.PanelDark
import com.ghostrip.downloader.ui.theme.RecessedDark
import com.ghostrip.downloader.ui.theme.TealSecondary
import kotlinx.coroutines.delay

private val FILENAME_PRESETS = listOf("{artist} - {title}", "{title}", "{title} - {artist}")
private val NAV_LIGHT_WIDTH = 28.dp
private const val NAV_FADE_MS = 160
private const val PROGRESS_MS = 200L
private const val DONE_HOLD_MS = 300L
private const val OLD_ENGINE_DAYS = 90 // yt-dlp itself warns after 90 days

@Composable
internal fun MainScreen(viewModel: MainScreenViewModel, bootSplash: BootSplashState) {
    val state by viewModel.uiState.collectAsStateWithLifecycle()
    val player = viewModel.player
    val playerSheet = rememberPlayerSheetState()

    val folderPicker = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.OpenDocumentTree(),
    ) { uri ->
        if (uri != null) viewModel.onCustomFolderSelected(uri)
    }

    val context = LocalContext.current
    var isScanning by rememberSaveable { mutableStateOf(false) }
    val hasCamera = remember { context.packageManager.hasSystemFeature(PackageManager.FEATURE_CAMERA_ANY) }
    val cameraPermission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { isGranted ->
        isScanning = isGranted
        if (!isGranted) viewModel.onBeamScanFailed(R.string.beam_camera_denied)
    }
    val startScan = {
        viewModel.onBeamScanStarted()
        if (ContextCompat.checkSelfPermission(context, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) {
            isScanning = true
        } else {
            cameraPermission.launch(Manifest.permission.CAMERA)
        }
    }

    LaunchedEffect(player.isPlaying, player.current) {
        while (player.isPlaying) {
            player.updatePosition()
            delay(250L)
        }
    }
    // The next track that is started must not open the full player by itself
    LaunchedEffect(player.current == null) {
        if (player.current == null) playerSheet.close()
    }

    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(BgDark),
    ) {
        // The full player has its own; nobody would see this one below it
        if (!playerSheet.coversScreen) SubtleAsciiBackdrop(modifier = Modifier.fillMaxSize())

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
                isLit = bootSplash.isRevealing,
                logoModifier = Modifier.bootSplashSlot(bootSplash),
            )
            HorizontalDivider(color = BorderSubtle, thickness = 1.dp)

            // Tab content
            Box(
                modifier = Modifier
                    .weight(1f)
                    .fillMaxWidth()
                    .padding(start = 16.dp, end = 16.dp, top = 12.dp),
            ) {
                when (state.activeTab) {
                    AppTab.DOWNLOADER -> DownloaderTab(state = state, viewModel = viewModel)
                    AppTab.LIBRARY -> LibraryTab(
                        tracks = state.libraryTracks,
                        folderLabel = state.customFolderLabel?.takeIf { state.customFolderAvailable } ?: AppPrefs.DEFAULT_FOLDER,
                        viewModel = viewModel,
                    )
                    AppTab.SETTINGS -> SettingsTab(
                        state = state,
                        onPickFolder = { folderPicker.launch(null) },
                        onResetFolder = viewModel::onResetFolder,
                        onSelectDefaultFormat = viewModel::onDefaultFormatChange,
                        onFilenameTemplateChange = viewModel::onFilenameTemplateChange,
                        onShowLyricsChange = viewModel::onShowLyricsChange,
                        onUpdateYtDlp = viewModel::updateYtDlp,
                        onCheckAppUpdate = viewModel::checkAppUpdate,
                    )
                }
            }

            MiniPlayer(player, playerSheet)
            BottomNavigation(activeTab = state.activeTab, onSelect = viewModel::onTabSelect)
        }

        NowPlayingSheet(
            sheet = playerSheet,
            player = player,
            showLyrics = state.showLyrics,
            onShare = { viewModel.share(it.uri, it.mimeType) },
        )

        if (state.showEngineDialog) EngineDialog(state, viewModel)

        // Waits until the user is done with the other dialogs
        state.appUpdate?.takeIf { !state.showEngineDialog && state.beam == null && !isScanning }?.let { update ->
            UpdateDialog(
                update = update,
                onDownload = viewModel::downloadAppUpdate,
                onLater = viewModel::closeAppUpdate,
                onSkip = viewModel::skipAppUpdate,
            )
        }

        // The dialog is a window of its own and would lie over the camera
        state.beam?.takeIf { !isScanning }?.let { beam ->
            BeamDialog(
                beam = beam,
                onScan = if (hasCamera) startScan else null,
                onAddressChange = viewModel::onBeamAddressChange,
                onPinChange = viewModel::onBeamPinChange,
                onCheck = viewModel::checkBeam,
                onToggleFile = viewModel::toggleBeamFile,
                onToggleAll = viewModel::toggleAllBeamFiles,
                onReceive = viewModel::acceptBeam,
                onClose = viewModel::closeBeam,
            )
        }

        if (isScanning) {
            BeamScanner(
                onFound = { address ->
                    isScanning = false
                    viewModel.openBeam(address)
                },
                onFailure = {
                    isScanning = false
                    viewModel.onBeamScanFailed(R.string.beam_camera_failed)
                },
                onClose = { isScanning = false },
            )
        }

        BootSplash(bootSplash, Modifier.fillMaxSize())
    }
}

@Composable
private fun TopBar(
    engineReady: Boolean,
    updating: Boolean,
    hasError: Boolean,
    onEngineClick: () -> Unit,
    isLit: Boolean,
    logoModifier: Modifier,
) {
    // Mascot, brand and one status badge that opens the engine dialog
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(start = 16.dp, end = 8.dp, top = 5.dp, bottom = 5.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.SpaceBetween,
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Image(
                painter = painterResource(id = R.drawable.ic_ghostrip),
                contentDescription = stringResource(R.string.app_name),
                modifier = logoModifier
                    .size(28.dp)
                    .clip(RoundedCornerShape(7.dp)),
            )
            Spacer(Modifier.width(10.dp))
            Text(
                text = stringResource(R.string.brand_upper),
                color = FgBright,
                fontSize = 17.sp,
                fontWeight = FontWeight.ExtraBold,
                fontFamily = JetBrainsMono,
                letterSpacing = 1.5.sp,
            )
        }

        EngineStatusDot(
            ready = engineReady,
            updating = updating,
            hasError = hasError,
            isLit = isLit,
            onClick = onEngineClick,
        )
    }
}

/** Quiet like the bars of the big music apps: the open tab has a filled, bright icon, and one thin light glides above it. */
@Composable
private fun BottomNavigation(activeTab: AppTab, onSelect: (AppTab) -> Unit) {
    val lightPlace = animateFloatAsState(
        targetValue = activeTab.ordinal.toFloat(),
        animationSpec = spring(dampingRatio = 0.85f, stiffness = 420f),
        label = "navLight",
    )
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .background(Color(0xF0121215))
            .drawBehind {
                drawRect(BorderSubtle, size = Size(size.width, 1.dp.toPx()))
                val light = Size(NAV_LIGHT_WIDTH.toPx(), 2.dp.toPx())
                val tab = size.width / AppTab.entries.size
                drawRoundRect(
                    color = AccentOrange,
                    topLeft = Offset(tab * (lightPlace.value + 0.5f) - light.width / 2f, 0f),
                    size = light,
                    cornerRadius = CornerRadius(light.height / 2f),
                )
            }
            .selectableGroup(),
    ) {
        BottomNavItem(
            icon = Icons.Outlined.Download,
            activeIcon = Icons.Rounded.Download,
            label = stringResource(R.string.tab_downloader),
            selected = activeTab == AppTab.DOWNLOADER,
            onClick = { onSelect(AppTab.DOWNLOADER) },
            modifier = Modifier.weight(1f),
        )
        BottomNavItem(
            icon = Icons.Outlined.LibraryMusic,
            activeIcon = Icons.Rounded.LibraryMusic,
            label = stringResource(R.string.tab_library),
            selected = activeTab == AppTab.LIBRARY,
            onClick = { onSelect(AppTab.LIBRARY) },
            modifier = Modifier.weight(1f),
        )
        BottomNavItem(
            icon = Icons.Outlined.Settings,
            activeIcon = Icons.Rounded.Settings,
            label = stringResource(R.string.tab_settings),
            selected = activeTab == AppTab.SETTINGS,
            onClick = { onSelect(AppTab.SETTINGS) },
            modifier = Modifier.weight(1f),
        )
    }
}

/** "yt-dlp 2026.12.12" */
@Composable
private fun engineName(version: EngineVersion?): String = version?.let { stringResource(R.string.engine_version, it.name) } ?: "yt-dlp"

@Composable
private fun engineAge(days: Int): String =
    if (days == 0) stringResource(R.string.engine_age_today) else pluralStringResource(R.plurals.engine_age, days, days)

/** Engine status, version and the yt-dlp update. */
@Composable
private fun EngineDialog(state: MainUiState, viewModel: MainScreenViewModel) {
    DarkmatterDialog(
        title = stringResource(R.string.engine_dialog_title),
        onDismiss = { viewModel.setEngineDialogVisible(false) },
        confirmText = stringResource(if (state.updatingYtDlp) R.string.settings_updating else R.string.engine_dialog_update),
        confirmEnabled = state.engineReady && !state.updatingYtDlp,
        onConfirm = viewModel::updateYtDlp,
        dismissText = stringResource(R.string.engine_dialog_close),
        stackButtons = true,
    ) {
        Column {
            Text(
                text = when {
                    state.engineInitError != null -> state.engineInitError
                    state.engineReady -> stringResource(R.string.engine_dialog_ready)
                    else -> stringResource(R.string.engine_dialog_loading)
                },
                color = if (state.engineInitError != null) DangerRed else FgNormal,
                fontSize = 14.sp,
            )
            state.engineVersion?.let { version ->
                val age = version.ageDays
                Spacer(Modifier.height(12.dp))
                Text(engineName(version), color = FgBright, fontSize = 14.sp, fontFamily = JetBrainsMono)
                if (age != null) Text(engineAge(age), color = FgMuted, fontSize = 13.sp)
                if (age != null && age > OLD_ENGINE_DAYS) {
                    Text(stringResource(R.string.engine_version_old), color = AccentOrange, fontSize = 13.sp)
                }
                if (version.isUpdated) {
                    TextButton(
                        enabled = !state.updatingYtDlp,
                        onClick = viewModel::restoreBuiltInYtDlp,
                        contentPadding = PaddingValues(0.dp),
                    ) {
                        Text(stringResource(R.string.engine_restore), color = FgMuted, fontSize = 13.sp)
                    }
                }
            }
            state.statusBanner?.let {
                Spacer(Modifier.height(12.dp))
                Text(it, color = AccentOrange, fontSize = 14.sp)
            }
        }
    }
}

/** A new version of Phazmo itself. */
@Composable
private fun UpdateDialog(update: AppUpdate, onDownload: () -> Unit, onLater: () -> Unit, onSkip: () -> Unit) {
    DarkmatterDialog(
        title = stringResource(R.string.update_title, update.version),
        onDismiss = onLater,
        confirmText = stringResource(R.string.update_download),
        onConfirm = onDownload,
        dismissText = stringResource(R.string.update_later),
        stackButtons = true,
    ) {
        Column {
            val details = listOf("v${BuildConfig.VERSION_NAME} → v${update.version}", formatMegabytes(update.sizeBytes))
            Text(
                text = details.filter { it.isNotEmpty() }.joinToString(" · "),
                color = FgMuted,
                fontSize = 13.sp,
                fontFamily = JetBrainsMono,
            )
            Spacer(Modifier.height(12.dp))
            update.notes.ifEmpty { listOf(stringResource(R.string.update_no_notes)) }.forEach { note ->
                Text(
                    text = if (update.notes.isEmpty()) note else "•  $note",
                    color = FgNormal,
                    fontSize = 14.sp,
                    modifier = Modifier.padding(bottom = 4.dp),
                )
            }
            if (update.sizeBytes > 0) {
                Spacer(Modifier.height(8.dp))
                Text(stringResource(R.string.update_hint), color = FgMuted, fontSize = 13.sp)
            }
            TextButton(onClick = onSkip, contentPadding = PaddingValues(0.dp)) {
                Text(stringResource(R.string.update_skip), color = FgMuted, fontSize = 13.sp)
            }
        }
    }
}

@Composable
private fun BeamDialog(
    beam: BeamUiState,
    /** Null on a device without a camera. */
    onScan: (() -> Unit)?,
    onAddressChange: (String) -> Unit,
    onPinChange: (String) -> Unit,
    onCheck: () -> Unit,
    onToggleFile: (String) -> Unit,
    onToggleAll: () -> Unit,
    onReceive: () -> Unit,
    onClose: () -> Unit,
) {
    val files = beam.files
    DarkmatterDialog(
        title = stringResource(R.string.beam_title),
        onDismiss = onClose,
        confirmText = when {
            beam.loading -> stringResource(R.string.beam_connecting)
            files == null -> stringResource(R.string.beam_connect)
            beam.chosen.isEmpty() -> stringResource(R.string.beam_receive)
            else -> stringResource(R.string.beam_receive_count, beam.chosen.size)
        },
        confirmEnabled = if (files != null) beam.chosen.isNotEmpty() else !beam.loading && beam.address.isNotBlank(),
        onConfirm = if (files != null) onReceive else onCheck,
        dismissText = stringResource(R.string.btn_cancel),
        scrolls = files == null,
    ) {
        if (files != null) {
            BeamFileList(beam, files, onToggleFile, onToggleAll)
        } else {
            Column {
                Text(stringResource(R.string.beam_hint), color = FgNormal, fontSize = 14.sp)
                Spacer(Modifier.height(16.dp))
                if (onScan != null) {
                    ScanButton(onScan, enabled = !beam.loading)
                    Spacer(Modifier.height(18.dp))
                }
                SectionLabel(stringResource(R.string.beam_address_label), Modifier.padding(bottom = 6.dp))
                BeamTextField(beam.address, onAddressChange, stringResource(R.string.beam_address), KeyboardType.Uri)
                if (beam.needsPin) {
                    Spacer(Modifier.height(12.dp))
                    SectionLabel(stringResource(R.string.beam_pin_label), Modifier.padding(bottom = 6.dp))
                    BeamTextField(beam.pin, onPinChange, stringResource(R.string.beam_pin), KeyboardType.Number)
                }
                if (beam.error != null) {
                    Spacer(Modifier.height(10.dp))
                    Text(stringResource(beam.error), color = DangerRed, fontSize = 13.sp)
                }
            }
        }
    }
}

/** Everything the PC offers. What the phone already has is shown, but cannot be picked. */
@Composable
private fun BeamFileList(beam: BeamUiState, files: List<BeamListItem>, onToggleFile: (String) -> Unit, onToggleAll: () -> Unit) {
    val choosable = beam.choosable
    Column {
        if (choosable.isEmpty()) {
            Text(stringResource(R.string.beam_all_on_phone), color = FgNormal, fontSize = 14.sp)
        } else {
            val bytes = choosable.sumOf { if (it.file.downloadPath in beam.chosen) it.file.sizeBytes else 0L }
            val state = when (beam.chosen.size) {
                0 -> ToggleableState.Off
                choosable.size -> ToggleableState.On
                else -> ToggleableState.Indeterminate
            }
            BeamCheckRow(state, enabled = true, onClick = onToggleAll) {
                Text(
                    text = stringResource(if (state == ToggleableState.On) R.string.beam_select_none else R.string.beam_select_all),
                    color = AccentOrange,
                    fontSize = 14.sp,
                    fontWeight = FontWeight.SemiBold,
                )
                Text(
                    text = stringResource(
                        R.string.beam_selected,
                        beam.chosen.size,
                        choosable.size,
                        Formatter.formatShortFileSize(LocalContext.current, bytes),
                    ),
                    color = FgMuted,
                    fontSize = 12.sp,
                )
            }
        }
        Spacer(Modifier.height(8.dp))
        HorizontalDivider(color = BorderSubtle, thickness = 1.dp)
        LazyColumn {
            items(files, key = { it.file.downloadPath }) { item ->
                val path = item.file.downloadPath
                BeamFileRow(item, beam.source, isChosen = path in beam.chosen, onClick = { onToggleFile(path) })
            }
        }
    }
}

/** Looks like a track in the library: cover, title, artist, file. */
@Composable
private fun BeamFileRow(item: BeamListItem, source: BeamAddress?, isChosen: Boolean, onClick: () -> Unit) {
    val name = item.file.filename
    val preview = rememberBeamPreview(source, item.file)
    val title = preview?.info?.title ?: name?.let(::readableFileName) ?: stringResource(R.string.beam_not_audio)
    BeamCheckRow(
        state = ToggleableState(isChosen),
        enabled = item.canChoose,
        onClick = onClick,
        leading = { CoverTile(preview?.cover, 48.dp, Modifier.graphicsLayer { alpha = if (item.canChoose) 1f else 0.5f }) },
    ) {
        Text(
            text = title,
            color = if (item.canChoose) FgBright else FgMuted,
            fontSize = 14.sp,
            fontWeight = FontWeight.SemiBold,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
        preview?.info?.artist?.let {
            Text(it, color = if (item.canChoose) FgNormal else FgMuted, fontSize = 13.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
        if (item.isOnPhone) {
            Text(stringResource(R.string.beam_on_phone), color = OkGreen, fontSize = 12.sp, maxLines = 1)
        } else {
            Text(fileLabel(name.orEmpty(), item.file.sizeBytes), color = FgMuted, fontSize = 11.sp, fontFamily = JetBrainsMono, maxLines = 1)
        }
    }
}

@Composable
private fun BeamCheckRow(
    state: ToggleableState,
    enabled: Boolean,
    onClick: () -> Unit,
    leading: (@Composable () -> Unit)? = null,
    texts: @Composable ColumnScope.() -> Unit,
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(8.dp))
            .triStateToggleable(state, enabled = enabled, role = Role.Checkbox, onClick = onClick)
            // The same height with and without an artist, so the list does not jump while the tags come in
            .heightIn(min = if (leading != null) 72.dp else 56.dp)
            .padding(vertical = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (leading != null) {
            leading()
            Spacer(Modifier.width(12.dp))
        }
        Column(Modifier.weight(1f), content = texts)
        Spacer(Modifier.width(12.dp))
        TriStateCheckbox(
            state = state,
            onClick = null,
            enabled = enabled,
            colors = CheckboxDefaults.colors(
                checkedColor = AccentOrange,
                checkmarkColor = AccentOnOrange,
                uncheckedColor = FgMuted,
                disabledUncheckedColor = BorderSubtle,
            ),
            modifier = Modifier.padding(horizontal = 4.dp),
        )
    }
}

@Composable
private fun ScanButton(onClick: () -> Unit, enabled: Boolean) {
    OutlinedButton(
        onClick = onClick,
        enabled = enabled,
        shape = RoundedCornerShape(8.dp),
        border = BorderStroke(1.dp, AccentOrange.copy(alpha = 0.6f)),
        colors = ButtonDefaults.outlinedButtonColors(containerColor = AccentOrangeSoft, contentColor = AccentOrange),
        modifier = Modifier
            .fillMaxWidth()
            .height(52.dp),
    ) {
        Icon(Icons.Rounded.ScanCode, contentDescription = null, modifier = Modifier.size(24.dp))
        Spacer(Modifier.width(10.dp))
        Text(stringResource(R.string.beam_scan), fontSize = 14.sp, fontWeight = FontWeight.SemiBold)
    }
}

@Composable
private fun BeamTextField(value: String, onValueChange: (String) -> Unit, hint: String, keyboardType: KeyboardType) {
    Box(
        modifier = Modifier
            .fillMaxWidth()
            .height(48.dp)
            .clip(RoundedCornerShape(8.dp))
            .background(RecessedDark)
            .border(1.dp, BorderSubtle, RoundedCornerShape(8.dp))
            .padding(horizontal = 12.dp),
        contentAlignment = Alignment.CenterStart,
    ) {
        if (value.isEmpty()) {
            Text(text = hint, color = FgMuted, fontSize = 14.sp, fontFamily = JetBrainsMono, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
        BasicTextField(
            value = value,
            onValueChange = onValueChange,
            singleLine = true,
            textStyle = TextStyle(color = FgBright, fontSize = 14.sp, fontFamily = JetBrainsMono),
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
    isLit: Boolean,
    onClick: () -> Unit,
) {
    val light by animateFloatAsState(
        targetValue = if (isLit) 1f else 0f,
        animationSpec = spring(dampingRatio = 0.5f, stiffness = Spring.StiffnessMedium),
        label = "engineLight",
    )
    val dotColor = when {
        hasError -> DangerRed
        updating || !ready -> AccentOrange
        else -> OkGreen
    }

    Box(
        modifier = Modifier
            .size(48.dp)
            .clip(CircleShape)
            .clickable(onClickLabel = stringResource(R.string.cd_engine_status), onClick = onClick)
            .graphicsLayer {
                alpha = light.coerceIn(0f, 1f)
                scaleX = light
                scaleY = light
            },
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
) {
    val clipboard = LocalClipboardManager.current
    val focusManager = LocalFocusManager.current
    val player = viewModel.player
    val keyboard = LocalSoftwareKeyboardController.current

    Column(modifier = Modifier.fillMaxSize()) {
        val suggestion = rememberLast(state.clipboardSuggestion)
        AnimatedVisibility(
            visible = state.clipboardSuggestion != null,
            enter = expandVertically(tween(ENTER_MS)) + fadeIn(tween(ENTER_MS)),
            exit = shrinkVertically(tween(EXIT_MS)) + fadeOut(tween(EXIT_MS)),
        ) {
            if (suggestion != null) {
                ClipboardBanner(
                    sourceKey = suggestion.sourceKey,
                    onAccept = viewModel::acceptClipboardSuggestion,
                    onDismiss = viewModel::dismissClipboardSuggestion,
                )
            }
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
            onDownload = {
                // The keyboard would cover the card with the progress
                focusManager.clearFocus()
                keyboard?.hide()
                viewModel.startDownload()
            },
        )

        Spacer(Modifier.height(10.dp))

        BeamRow(onClick = { viewModel.openBeam() })

        Spacer(Modifier.height(10.dp))

        // Bottom area: 1) Active queue -> 2) Recent downloads -> 3) 3D ASCII CD empty state
        when {
            state.jobs.isNotEmpty() -> {
                Row(
                    // As high as its buttons, so that the cards do not jump when the first job ends
                    modifier = Modifier
                        .fillMaxWidth()
                        .heightIn(min = 48.dp),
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
                                SectionLabel(stringResource(R.string.btn_resume_all).uppercase(), color = AccentOrange)
                            }
                        }
                        if (state.jobs.any { !it.isPending }) {
                            TextButton(
                                onClick = viewModel::clearFinishedJobs,
                                contentPadding = PaddingValues(horizontal = 8.dp, vertical = 2.dp),
                            ) {
                                SectionLabel(stringResource(R.string.btn_clear).uppercase(), color = FgNormal)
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
                            isPlaying = player.isPlaying && job.savedUri != null && player.current?.uri == job.savedUri,
                            onListen = {
                                job.savedUri?.let { uri ->
                                    if (player.current?.uri == uri) player.togglePlaying() else viewModel.playSaved(uri, job.savedMime)
                                }
                            },
                            onRetry = { updateEngine -> viewModel.retryJob(job, updateEngine) },
                            modifier = Modifier.animateItem(),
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
                        LibraryTrackCard(track, state.libraryTracks, viewModel, Modifier.animateItem())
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
                            fontSize = 14.sp,
                            fontWeight = FontWeight.SemiBold,
                            textAlign = TextAlign.Center,
                        )
                        Spacer(Modifier.height(3.dp))
                        Text(
                            text = stringResource(R.string.empty_subtitle),
                            color = FgMuted,
                            fontSize = 11.sp,
                            fontFamily = JetBrainsMono,
                            textAlign = TextAlign.Center,
                        )
                    }
                }
            }
        }
    }
}

/** Way to the files sent from the computer. */
@Composable
private fun BeamRow(onClick: () -> Unit) {
    Panel(borderColor = TealSecondary.copy(alpha = 0.55f)) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .clickable(onClick = onClick)
                .padding(horizontal = 12.dp, vertical = 9.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Box(
                modifier = Modifier
                    .size(36.dp)
                    .clip(RoundedCornerShape(8.dp))
                    .background(TealSecondary.copy(alpha = 0.22f)),
                contentAlignment = Alignment.Center,
            ) {
                Icon(Icons.Rounded.Devices, contentDescription = null, tint = Cream, modifier = Modifier.size(20.dp))
            }
            Spacer(Modifier.width(12.dp))
            Column(modifier = Modifier.weight(1f)) {
                Text(
                    text = stringResource(R.string.beam_title),
                    color = FgBright,
                    fontSize = 14.sp,
                    fontWeight = FontWeight.SemiBold,
                )
                Text(
                    text = stringResource(R.string.beam_subtitle),
                    color = FgMuted,
                    fontSize = 12.sp,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
            Icon(
                imageVector = Icons.AutoMirrored.Rounded.KeyboardArrowRight,
                contentDescription = null,
                tint = FgMuted,
                modifier = Modifier.size(20.dp),
            )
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
                fontSize = 13.sp,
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
                    fontSize = 13.sp,
                    fontWeight = FontWeight.Bold,
                )
            }
            IconButton(
                onClick = onDismiss,
                modifier = Modifier.size(44.dp),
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
            color = TealSecondary,
            fontSize = 12.sp,
            fontFamily = JetBrainsMono,
            fontWeight = FontWeight.ExtraBold,
            letterSpacing = 1.sp,
        )
        Spacer(Modifier.width(10.dp))
        Box(modifier = Modifier.weight(1f), contentAlignment = Alignment.CenterStart) {
            if (url.isEmpty()) {
                Text(
                    text = stringResource(R.string.url_placeholder),
                    color = FgMuted,
                    fontSize = 14.sp,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
            BasicTextField(
                value = url,
                onValueChange = onChange,
                singleLine = true,
                textStyle = TextStyle(color = FgBright, fontSize = 14.sp, fontFamily = Inter),
                cursorBrush = SolidColor(AccentOrange),
                // The usual keyboard corrects a typed address and starts it with a capital letter
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri),
                modifier = Modifier.fillMaxWidth(),
            )
        }
        if (url.isNotEmpty()) {
            IconButton(onClick = { onChange("") }, modifier = Modifier.size(44.dp)) {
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
                modifier = Modifier.size(44.dp),
            ) {
                Icon(
                    imageVector = Icons.Rounded.ContentPaste,
                    contentDescription = stringResource(R.string.cd_paste),
                    tint = AccentOrange,
                    modifier = Modifier.size(20.dp),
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
            SectionLabel(stringResource(R.string.export_target))

            Spacer(Modifier.height(8.dp))

            FormatPicker(selected = selectedFormat, onSelect = onFormatSelect)

            Spacer(Modifier.height(10.dp))

            Button(
                onClick = onDownload,
                enabled = canDownload,
                modifier = Modifier
                    .fillMaxWidth()
                    .height(48.dp),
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
                    fontSize = 13.sp,
                    fontWeight = FontWeight.ExtraBold,
                    fontFamily = JetBrainsMono,
                    letterSpacing = 1.2.sp,
                )
                Spacer(Modifier.width(6.dp))
                Icon(
                    imageVector = Icons.AutoMirrored.Rounded.ArrowForward,
                    contentDescription = null,
                    modifier = Modifier.size(20.dp),
                )
            }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun SettingsTab(
    state: MainUiState,
    onPickFolder: () -> Unit,
    onResetFolder: () -> Unit,
    onSelectDefaultFormat: (AudioFormat) -> Unit,
    onFilenameTemplateChange: (String) -> Unit,
    onShowLyricsChange: (Boolean) -> Unit,
    onUpdateYtDlp: () -> Unit,
    onCheckAppUpdate: () -> Unit,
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
                SectionLabel(stringResource(R.string.settings_folder_title), color = FgNormal)
                Spacer(Modifier.height(6.dp))
                Text(
                    text = state.customFolderLabel ?: stringResource(R.string.settings_folder_default),
                    color = FgBright,
                    fontSize = 15.sp,
                    fontWeight = FontWeight.SemiBold,
                )
                Spacer(Modifier.height(10.dp))
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlinedButton(
                        onClick = onPickFolder,
                        shape = RoundedCornerShape(8.dp),
                        border = BorderStroke(1.dp, BorderHighlight),
                        contentPadding = PaddingValues(horizontal = 14.dp),
                        modifier = Modifier.height(44.dp),
                    ) {
                        Icon(
                            imageVector = Icons.Rounded.FolderOpen,
                            contentDescription = null,
                            tint = FgNormal,
                            modifier = Modifier.size(20.dp),
                        )
                        Spacer(Modifier.width(8.dp))
                        Text(stringResource(R.string.settings_folder_choose), color = FgBright, fontSize = 14.sp, fontWeight = FontWeight.SemiBold)
                    }
                    if (state.customFolderLabel != null) {
                        OutlinedButton(
                            onClick = onResetFolder,
                            shape = RoundedCornerShape(8.dp),
                            border = BorderStroke(1.dp, BorderSubtle),
                            contentPadding = PaddingValues(horizontal = 14.dp),
                            modifier = Modifier.height(44.dp),
                        ) {
                            Text(stringResource(R.string.settings_folder_reset), color = FgNormal, fontSize = 14.sp, fontWeight = FontWeight.SemiBold)
                        }
                    }
                }
            }
        }

        // Default format section
        Panel {
            Column(modifier = Modifier.padding(14.dp)) {
                SectionLabel(stringResource(R.string.settings_default_format), color = FgNormal)
                Spacer(Modifier.height(8.dp))
                FormatPicker(selected = state.defaultFormat, onSelect = onSelectDefaultFormat)
            }
        }

        // Filename template section
        Panel {
            Column(modifier = Modifier.padding(14.dp)) {
                SectionLabel(stringResource(R.string.settings_filename_title), color = FgNormal)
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
                            fontSize = 14.sp,
                            fontFamily = JetBrainsMono,
                            fontWeight = FontWeight.SemiBold,
                        ),
                        cursorBrush = SolidColor(AccentOrange),
                        modifier = Modifier.fillMaxWidth(),
                    )
                }
                Spacer(Modifier.height(8.dp))
                FlowRow(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                    verticalArrangement = Arrangement.spacedBy(6.dp),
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
                                fontSize = 12.sp,
                                fontFamily = JetBrainsMono,
                                fontWeight = FontWeight.SemiBold,
                                maxLines = 1,
                                modifier = Modifier.padding(horizontal = 10.dp, vertical = 9.dp),
                            )
                        }
                    }
                }
                Spacer(Modifier.height(6.dp))
                Text(
                    text = stringResource(R.string.settings_filename_hint),
                    color = FgMuted,
                    fontSize = 13.sp,
                )
            }
        }

        // Lyrics section
        Panel {
            Row(
                modifier = Modifier
                    .toggleable(state.showLyrics, role = Role.Switch, onValueChange = onShowLyricsChange)
                    .padding(14.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Column(Modifier.weight(1f)) {
                    SectionLabel(stringResource(R.string.settings_lyrics_title), color = FgNormal)
                    Spacer(Modifier.height(6.dp))
                    Text(stringResource(R.string.settings_lyrics_hint), color = FgMuted, fontSize = 13.sp)
                }
                Spacer(Modifier.width(14.dp))
                Switch(
                    checked = state.showLyrics,
                    onCheckedChange = null,
                    colors = SwitchDefaults.colors(
                        checkedThumbColor = AccentOnOrange,
                        checkedTrackColor = AccentOrange,
                        uncheckedThumbColor = FgMuted,
                        uncheckedTrackColor = RecessedDark,
                        uncheckedBorderColor = BorderHighlight,
                    ),
                )
            }
        }

        // Engine update section
        Panel {
            Column(modifier = Modifier.padding(14.dp)) {
                SectionLabel(stringResource(R.string.settings_engine_title), color = FgNormal)
                Spacer(Modifier.height(6.dp))
                Text(
                    // The engine dialog shows the answer itself when it is open over this tab
                    text = state.statusBanner?.takeIf { !state.showEngineDialog } ?: if (state.engineReady) {
                        stringResource(R.string.engine_dialog_ready)
                    } else {
                        stringResource(R.string.engine_dialog_loading)
                    },
                    color = FgNormal,
                    fontSize = 14.sp,
                )
                Spacer(Modifier.height(10.dp))
                OutlinedButton(
                    onClick = onUpdateYtDlp,
                    enabled = state.engineReady && !state.updatingYtDlp,
                    shape = RoundedCornerShape(8.dp),
                    border = BorderStroke(1.dp, AccentOrange.copy(alpha = 0.6f)),
                    modifier = Modifier.height(44.dp),
                ) {
                    Text(
                        text = if (state.updatingYtDlp) {
                            stringResource(R.string.settings_updating)
                        } else {
                            stringResource(R.string.engine_dialog_update)
                        },
                        color = AccentOrange,
                        fontSize = 14.sp,
                        fontWeight = FontWeight.SemiBold,
                    )
                }
            }
        }

        Text(
            text = "${stringResource(R.string.app_version, BuildConfig.VERSION_NAME)} · ${engineName(state.engineVersion)}",
            color = FgMuted,
            fontSize = 12.sp,
            fontFamily = JetBrainsMono,
            textAlign = TextAlign.Center,
            modifier = Modifier
                .fillMaxWidth()
                .padding(top = 6.dp),
        )
        TextButton(
            onClick = onCheckAppUpdate,
            enabled = !state.checkingAppUpdate,
            modifier = Modifier.align(Alignment.CenterHorizontally),
        ) {
            Text(
                text = stringResource(if (state.checkingAppUpdate) R.string.settings_updating else R.string.update_check),
                color = if (state.checkingAppUpdate) FgMuted else AccentOrange,
                fontSize = 14.sp,
                fontWeight = FontWeight.SemiBold,
            )
        }
    }
}

@Composable
private fun BottomNavItem(
    icon: ImageVector,
    activeIcon: ImageVector,
    label: String,
    selected: Boolean,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val tint by animateColorAsState(if (selected) FgBright else FgMuted, tween(NAV_FADE_MS), label = "navTint")
    Column(
        modifier = modifier
            .selectable(
                selected = selected,
                role = Role.Tab,
                interactionSource = null,
                indication = ripple(bounded = false, radius = 40.dp),
                onClick = onClick,
            )
            .padding(top = 11.dp, bottom = 9.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Crossfade(targetState = selected, animationSpec = tween(NAV_FADE_MS), label = "navIcon") { isActive ->
            Icon(
                imageVector = if (isActive) activeIcon else icon,
                contentDescription = null, // The label says it
                tint = tint,
                modifier = Modifier.size(24.dp),
            )
        }
        Spacer(Modifier.height(4.dp))
        Text(text = label, color = tint, fontSize = 11.sp, fontWeight = FontWeight.Medium, maxLines = 1)
    }
}

/**
 * Set like the cards of the library: the title and what people read in Inter, below them one line of
 * technical details in JetBrains Mono. A line never mixes the two.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun DownloadJobCard(
    job: DownloadJobUi,
    isPlaying: Boolean,
    onCancel: () -> Unit,
    onListen: () -> Unit,
    onRetry: (updateEngine: Boolean) -> Unit,
    modifier: Modifier = Modifier,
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

    Panel(modifier = modifier, borderColor = if (isActive) BorderHighlight else BorderSubtle) {
        Column(modifier = Modifier.padding(horizontal = 10.dp, vertical = 8.dp)) {
            Row(modifier = Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                // The tile is there from the start, so that nothing moves when the cover comes
                Crossfade(targetState = job.savedUri, animationSpec = tween(ENTER_MS), label = "jobCover") { saved ->
                    if (saved != null) TrackThumbnail(saved, job.savedBytes, 46.dp) else CoverTile(null, 46.dp)
                }
                Spacer(Modifier.width(10.dp))
                Column(modifier = Modifier.weight(1f)) {
                    Text(
                        text = job.title,
                        color = FgBright,
                        fontSize = 15.sp,
                        fontWeight = FontWeight.SemiBold,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                    Text(
                        text = if (isActive && job.progress > 0f) job.stage else job.detail ?: job.stage,
                        color = statusColor,
                        fontSize = 13.sp,
                        maxLines = 6,
                        overflow = TextOverflow.Ellipsis,
                    )
                    Text(
                        text = listOf(
                            if (job.isBeam) stringResource(R.string.beam_badge) else job.format.badge,
                            if (isActive && job.progress > 0f) "${(job.progress * 100).toInt()}%" else "",
                            formatMegabytes(job.savedBytes),
                        ).filter { it.isNotEmpty() }.joinToString(" · "),
                        color = FgMuted,
                        fontSize = 11.sp,
                        maxLines = 1,
                        style = TextStyle(fontFamily = JetBrainsMono, fontFeatureSettings = "tnum"),
                    )
                }
                Spacer(Modifier.width(8.dp))
                if (job.isPending) {
                    TextButton(onClick = onCancel) {
                        Text(stringResource(R.string.btn_cancel), color = DangerRed, fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
                    }
                } else if (job.savedUri != null) {
                    PlayPauseButton(isPlaying, onListen)
                }
            }

            JobProgress(job)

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
        Text(text, color = AccentOrange, fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
    }
}

/** Runs smoothly between the values, ends full and green, and only then folds away. */
@Composable
private fun JobProgress(job: DownloadJobUi) {
    val isActive = job.isActive
    val isDone = job.status == JobStatus.DONE
    var isShown by remember { mutableStateOf(isActive) }
    LaunchedEffect(isActive, isDone) {
        if (isDone && isShown) delay(PROGRESS_MS + DONE_HOLD_MS)
        isShown = isActive
    }
    val progress by animateFloatAsState(job.progress, tween(PROGRESS_MS.toInt()), label = "jobProgress")
    val color by animateColorAsState(if (isDone) OkGreen else AccentOrange, tween(PROGRESS_MS.toInt()), label = "jobColor")

    AnimatedVisibility(
        visible = isShown,
        enter = expandVertically(tween(ENTER_MS)) + fadeIn(tween(ENTER_MS)),
        exit = shrinkVertically(tween(ENTER_MS)) + fadeOut(tween(ENTER_MS)),
    ) {
        val modifier = Modifier
            .fillMaxWidth()
            .padding(top = 10.dp)
        if (job.progress > 0f || !isActive) {
            LinearProgressIndicator(progress = { progress }, modifier = modifier, color = color, trackColor = RecessedDark)
        } else {
            LinearProgressIndicator(modifier = modifier, color = color, trackColor = RecessedDark)
        }
    }
}
