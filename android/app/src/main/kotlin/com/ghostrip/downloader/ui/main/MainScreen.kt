package com.ghostrip.downloader.ui.main

import android.Manifest
import android.content.pm.PackageManager
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.Crossfade
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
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
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Search
import androidx.compose.material.icons.outlined.Settings
import androidx.compose.material.icons.rounded.Search
import androidx.compose.material.icons.rounded.Settings
import androidx.compose.material3.Button
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.material3.ripple
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.saveable.rememberSaveableStateHolder
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.content.ContextCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.repeatOnLifecycle
import com.ghostrip.downloader.R
import com.ghostrip.downloader.data.MusicLibrary
import com.ghostrip.downloader.data.Place
import com.ghostrip.downloader.service.DownloadJobUi
import com.ghostrip.downloader.service.JobStatus
import com.ghostrip.downloader.ui.Download
import com.ghostrip.downloader.ui.LibraryMusic
import com.ghostrip.downloader.ui.MessageHost
import com.ghostrip.downloader.ui.library.IndexScreen
import com.ghostrip.downloader.ui.library.LibraryBackHandler
import com.ghostrip.downloader.ui.library.LibraryHome
import com.ghostrip.downloader.ui.library.LibrarySheets
import com.ghostrip.downloader.ui.library.LibraryViewModel
import com.ghostrip.downloader.ui.library.PlaceScreen
import com.ghostrip.downloader.ui.library.SearchTab
import com.ghostrip.downloader.ui.library.SelectionBar
import com.ghostrip.downloader.ui.theme.AccentOrange
import com.ghostrip.downloader.ui.theme.BgDark
import com.ghostrip.downloader.ui.theme.BorderSubtle
import com.ghostrip.downloader.ui.theme.DangerRed
import com.ghostrip.downloader.ui.theme.FgBright
import com.ghostrip.downloader.ui.theme.FgMuted
import com.ghostrip.downloader.ui.theme.JetBrainsMono
import kotlinx.coroutines.delay

private val NAV_LIGHT_WIDTH = 28.dp
private val NAV_LIGHT_BOTTOM = 3.dp
private const val NAV_FADE_MS = 160

@Composable
internal fun MainScreen(viewModel: MainScreenViewModel, libraryModel: LibraryViewModel, bootSplash: BootSplashState) {
    val state by viewModel.uiState.collectAsStateWithLifecycle()
    val library by libraryModel.library.collectAsStateWithLifecycle()
    val player = viewModel.player
    val playerSheet = rememberPlayerSheetState()
    val selectTab = { tab: AppTab ->
        libraryModel.closePlaces()
        viewModel.onTabSelect(tab)
    }
    // Search keeps its place, so that Back leads to the results again
    val openPlace = { place: Place ->
        if (playerSheet.isOpen || state.activeTab == AppTab.DOWNLOADER || state.activeTab == AppTab.SETTINGS) {
            playerSheet.close()
            viewModel.onTabSelect(AppTab.LIBRARY)
        }
        libraryModel.open(place)
    }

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

    val lifecycleOwner = LocalLifecycleOwner.current
    LaunchedEffect(lifecycleOwner, player.isPlaying, player.current) {
        // Music that plays with the screen off needs no progress bar
        lifecycleOwner.repeatOnLifecycle(Lifecycle.State.STARTED) {
            while (player.isPlaying) {
                player.updatePosition()
                delay(250L)
            }
        }
    }
    // The next track that is started must not open the full player by itself
    LaunchedEffect(player.current == null) {
        if (player.current == null) playerSheet.close()
    }
    LaunchedEffect(lifecycleOwner) {
        // Another app may have changed the folder in the meantime
        lifecycleOwner.repeatOnLifecycle(Lifecycle.State.STARTED) { viewModel.refreshLibrary() }
    }

    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(BgDark),
    ) {
        Column(
            modifier = Modifier
                .fillMaxSize()
                .statusBarsPadding()
                .navigationBarsPadding(),
        ) {
            Box(Modifier.weight(1f).fillMaxWidth()) {
                TabContent(state, library, viewModel, libraryModel, bootSplash, openPlace, selectTab, onPickFolder = { folderPicker.launch(null) })
                // The end of a list goes out softly under the floating player
                Box(
                    Modifier
                        .align(Alignment.BottomCenter)
                        .fillMaxWidth()
                        .height(72.dp)
                        .background(Brush.verticalGradient(listOf(BgDark.copy(alpha = 0f), BgDark.copy(alpha = 0.9f)))),
                )
                MiniPlayer(player, playerSheet, isHidden = libraryModel.selection != null, Modifier.align(Alignment.BottomCenter))
                // "Select all" means the rows that are on the list now
                val place = libraryModel.places.lastOrNull().takeIf { libraryModel.selection != null }
                val view = place?.let(libraryModel::viewOf)
                val find = libraryModel.find.orEmpty()
                val shown = remember(library, place, view, find) { if (place != null && view != null) library.songsOf(place, view, find) else emptyList() }
                SelectionBar(libraryModel, shown, Modifier.align(Alignment.BottomCenter))
            }
            BottomNavigation(activeTab = state.activeTab, onSelect = selectTab)
        }
        // Back closes the player first, which registers its own handler later
        BackHandler(enabled = state.activeTab != AppTab.LIBRARY && !libraryModel.canGoBack) { selectTab(AppTab.LIBRARY) }
        LibraryBackHandler(libraryModel, isEnabled = true)

        NowPlayingSheet(
            sheet = playerSheet,
            player = player,
            library = library,
            viewModel = libraryModel,
            asksInternet = state.showLyrics,
            onAskInternet = { viewModel.onShowLyricsChange(true) },
        )
        LibrarySheets(library, libraryModel, openPlace)
        MessageHost(
            Modifier
                .align(if (playerSheet.isOpen) Alignment.TopCenter else Alignment.BottomCenter)
                .statusBarsPadding()
                .navigationBarsPadding()
                // Under the header of the open player, whose buttons are all at the bottom
                .padding(top = 64.dp, bottom = if (player.current != null) 146.dp else 78.dp),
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

/** What the open tab shows: the last list that was opened from it, or its own first screen. */
@Composable
private fun TabContent(
    state: MainUiState,
    library: MusicLibrary,
    viewModel: MainScreenViewModel,
    libraryModel: LibraryViewModel,
    bootSplash: BootSplashState,
    openPlace: (Place) -> Unit,
    selectTab: (AppTab) -> Unit,
    onPickFolder: () -> Unit,
) {
    // Every list keeps its scroll position until it is left with Back
    val saved = rememberSaveableStateHolder()
    val places = libraryModel.places
    val keys = places.indices.map { "$it ${places[it]}" }
    val known = remember { mutableSetOf<String>() }
    LaunchedEffect(keys) {
        (known - keys.toSet()).forEach(saved::removeState)
        known.clear()
        known += keys
    }
    val place = places.lastOrNull()
    val searchEverywhere = { text: String ->
        selectTab(AppTab.SEARCH)
        libraryModel.query = text
    }
    val searchOnline = { text: String ->
        libraryModel.closePlaces()
        viewModel.searchOnline(text)
    }
    val downloads = @Composable { DownloadsPill(state.jobs) { selectTab(AppTab.DOWNLOADER) } }

    saved.SaveableStateProvider(keys.lastOrNull() ?: state.activeTab.name) {
        when {
            place != null && place.isIndex -> IndexScreen(place, library, libraryModel)
            place != null -> PlaceScreen(place, library, libraryModel, searchEverywhere)
            state.activeTab == AppTab.LIBRARY -> Column(Modifier.fillMaxSize()) {
                BrandBar(Modifier.bootSplashSlot(bootSplash), downloads)
                LibraryHome(library, state.isLibraryLoaded, libraryModel) { selectTab(AppTab.DOWNLOADER) }
            }
            state.activeTab == AppTab.SEARCH -> SearchTab(library, libraryModel, { TitleBar(stringResource(R.string.tab_search), downloads) }, searchOnline)
            state.activeTab == AppTab.DOWNLOADER -> DownloadTab(state, library, viewModel, { TitleBar(stringResource(R.string.tab_downloader)) }) {
                libraryModel.play(listOf(it), it, null)
            }
            else -> SettingsTab(state, library, viewModel, { TitleBar(stringResource(R.string.tab_settings)) }, onPickFolder)
        }
    }
}

/** The ghost and the name, on the first screen only. */
@Composable
private fun BrandBar(logoModifier: Modifier, trailing: @Composable () -> Unit) {
    Row(
        modifier = Modifier.fillMaxWidth().heightIn(min = 52.dp).padding(start = 16.dp, end = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Image(
            painter = painterResource(id = R.drawable.ic_ghostrip),
            contentDescription = null,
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
            modifier = Modifier.weight(1f),
        )
        trailing()
    }
}

@Composable
private fun TitleBar(title: String, trailing: @Composable () -> Unit = {}) {
    Row(Modifier.fillMaxWidth().heightIn(min = 52.dp).padding(start = 16.dp, end = 8.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(title, color = FgBright, fontSize = 24.sp, fontWeight = FontWeight.Bold, modifier = Modifier.weight(1f).semantics { heading() })
        trailing()
    }
}

/** How many downloads are left, or that some have failed; not there at all when there is nothing to say. */
@Composable
private fun DownloadsPill(jobs: List<DownloadJobUi>, onClick: () -> Unit) {
    val left = jobs.count { it.isPending || it.status == JobStatus.PAUSED }
    val failed = jobs.count { it.status == JobStatus.ERROR }
    if (left == 0 && failed == 0) return
    val text = if (left > 0) pluralStringResource(R.plurals.downloads_left, left, left) else stringResource(R.string.downloads_failed)
    val color = if (left > 0) AccentOrange else DangerRed
    Row(
        Modifier
            .clip(CircleShape)
            .clickable(role = Role.Button, onClick = onClick)
            .heightIn(min = 44.dp)
            .padding(horizontal = 12.dp)
            .semantics(mergeDescendants = true) { contentDescription = text },
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(Icons.Rounded.Download, contentDescription = null, tint = color, modifier = Modifier.size(19.dp))
        Spacer(Modifier.width(6.dp))
        Text((if (left > 0) left else failed).toString(), color = color, fontSize = 14.sp, fontWeight = FontWeight.SemiBold)
    }
}

/**
 * Quiet like the bars of the big music apps: the open tab has a filled, bright icon, and one thin light
 * glides below its label. On the upper edge it would look like a handle of the player bar.
 */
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
                    topLeft = Offset(tab * (lightPlace.value + 0.5f) - light.width / 2f, size.height - light.height - NAV_LIGHT_BOTTOM.toPx()),
                    size = light,
                    cornerRadius = CornerRadius(light.height / 2f),
                )
            }
            .selectableGroup(),
    ) {
        BottomNavItem(
            icon = Icons.Outlined.LibraryMusic,
            activeIcon = Icons.Rounded.LibraryMusic,
            label = stringResource(R.string.tab_library),
            selected = activeTab == AppTab.LIBRARY,
            onClick = { onSelect(AppTab.LIBRARY) },
            modifier = Modifier.weight(1f),
        )
        BottomNavItem(
            icon = Icons.Outlined.Search,
            activeIcon = Icons.Rounded.Search,
            label = stringResource(R.string.tab_search),
            selected = activeTab == AppTab.SEARCH,
            onClick = { onSelect(AppTab.SEARCH) },
            modifier = Modifier.weight(1f),
        )
        BottomNavItem(
            icon = Icons.Outlined.Download,
            activeIcon = Icons.Rounded.Download,
            label = stringResource(R.string.tab_downloader),
            selected = activeTab == AppTab.DOWNLOADER,
            onClick = { onSelect(AppTab.DOWNLOADER) },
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
            .padding(top = 10.dp, bottom = 11.dp),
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
