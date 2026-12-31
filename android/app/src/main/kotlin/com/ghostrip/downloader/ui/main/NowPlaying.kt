package com.ghostrip.downloader.ui.main

import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.ContentTransform
import androidx.compose.animation.Crossfade
import androidx.compose.animation.EnterTransition
import androidx.compose.animation.ExitTransition
import androidx.compose.animation.SizeTransform
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.animation.slideInHorizontally
import androidx.compose.animation.slideOutHorizontally
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.Image
import androidx.compose.foundation.LocalIndication
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.Orientation
import androidx.compose.foundation.gestures.draggable
import androidx.compose.foundation.gestures.rememberDraggableState
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Favorite
import androidx.compose.material.icons.rounded.FavoriteBorder
import androidx.compose.material.icons.rounded.MoreVert
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.Slider
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.RoundRect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.geometry.lerp
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.clipPath
import androidx.compose.ui.graphics.drawscope.scale
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.lerp
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.layout.LayoutCoordinates
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.onPlaced
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.lerp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.util.lerp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.ghostrip.downloader.R
import com.ghostrip.downloader.car.CarHost
import com.ghostrip.downloader.data.MusicLibrary
import com.ghostrip.downloader.data.SongRef
import com.ghostrip.downloader.ui.Car
import com.ghostrip.downloader.ui.ChevronDown
import com.ghostrip.downloader.ui.Lyrics
import com.ghostrip.downloader.ui.Moon
import com.ghostrip.downloader.ui.Pause
import com.ghostrip.downloader.ui.PlayArrow
import com.ghostrip.downloader.ui.Queue
import com.ghostrip.downloader.ui.Repeat
import com.ghostrip.downloader.ui.RepeatOne
import com.ghostrip.downloader.ui.Shuffle
import com.ghostrip.downloader.ui.SkipNext
import com.ghostrip.downloader.ui.SkipPrevious
import com.ghostrip.downloader.ui.car.CarHostSheet
import com.ghostrip.downloader.ui.library.LibrarySheet
import com.ghostrip.downloader.ui.library.LibraryViewModel
import com.ghostrip.downloader.ui.library.RowTexts
import com.ghostrip.downloader.ui.library.placeName
import com.ghostrip.downloader.ui.pressScale
import com.ghostrip.downloader.ui.rememberLast
import com.ghostrip.downloader.ui.theme.AccentOnOrange
import com.ghostrip.downloader.ui.theme.AccentOrange
import com.ghostrip.downloader.ui.theme.BgDark
import com.ghostrip.downloader.ui.theme.BorderHighlight
import com.ghostrip.downloader.ui.theme.DialogDark
import com.ghostrip.downloader.ui.theme.FgBright
import com.ghostrip.downloader.ui.theme.FgMuted
import com.ghostrip.downloader.ui.theme.FgNormal
import com.ghostrip.downloader.ui.theme.JetBrainsMono
import com.ghostrip.downloader.ui.theme.OkGreen
import com.ghostrip.downloader.ui.theme.RaisedDark
import kotlin.math.abs
import kotlin.math.roundToInt
import kotlin.math.sign
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/** The colour of the buttons: orange like everywhere on the phone, in the car the one of the cover. */
internal val LocalPlayerAccent = compositionLocalOf { AccentOrange }

/** The bar turns into the background of the full player on the first part of the way, the buttons come in later. */
private const val BACKGROUND_IN = 0.12f
private const val CONTROLS_FROM = 0.35f
private const val CONTROLS_IN = 0.85f

private const val TRACK_CHANGE_MS = 220
private val COVER_CORNER = 16.dp
private val BAR_COVER_CORNER = 8.dp

/**
 * The full player. It unfolds out of the bar above the tabs, following the finger, and folds back
 * with a pull down, the arrow or Back. The cover grows out of the small one on the bar.
 */
@Composable
internal fun NowPlayingSheet(sheet: PlayerSheetState, player: InAppPlayer, library: MusicLibrary, viewModel: LibraryViewModel, asksInternet: Boolean, onAskInternet: () -> Unit) {
    // Stays on the screen while the sheet folds away after the player was stopped
    val item = rememberLast(player.current) ?: return
    // The choice between the lyrics and the cover stays for the next track
    var isLyricsOpen by rememberSaveable { mutableStateOf(false) }
    // Known before the player opens, so that it does not start in another colour
    val glow by animateColorAsState(rememberGlow(item), tween(600), label = "glow")
    if (!sheet.isVisible) return
    BackHandler(enabled = sheet.isOpen, onBack = sheet::close)

    Box(
        Modifier
            .fillMaxSize()
            .graphicsLayer { translationY = sheet.bar.top * (1f - sheet.progress) }
            .drawWithContent {
                // From the round bar to the whole screen
                val part = sheet.progress
                val bar = sheet.bar
                val radius = BAR_CORNER.toPx() * (1f - part)
                val outline = Path().apply {
                    addRoundRect(
                        RoundRect(
                            left = lerp(bar.left, 0f, part),
                            top = 0f,
                            right = lerp(bar.right, size.width, part),
                            bottom = lerp(bar.height, size.height, part),
                            cornerRadius = CornerRadius(radius),
                        ),
                    )
                }
                clipPath(outline) { this@drawWithContent.drawContent() }
            }
            // Also keeps the touches away from the screen below
            .draggable(
                state = rememberDraggableState(sheet::dragBy),
                orientation = Orientation.Vertical,
                onDragStopped = { velocity -> sheet.release(velocity) },
            ),
    ) {
        SheetBackground(glow, sheet)
        SheetContent(
            item = item,
            player = player,
            library = library,
            viewModel = viewModel,
            sheet = sheet,
            // Read only when somebody wants to see them
            lyrics = rememberLyrics(item, player.durationMs, isLyricsOpen, asksInternet),
            onToggleLyrics = { isLyricsOpen = !isLyricsOpen },
            onAskInternet = onAskInternet.takeIf { !asksInternet },
        )
    }
}

@Composable
private fun SheetBackground(glow: Color, sheet: PlayerSheetState) {
    Box(
        Modifier
            .fillMaxSize()
            .graphicsLayer { alpha = progress(sheet.progress, 0f, BACKGROUND_IN) }
            .drawBehind {
                drawRect(lerp(RaisedDark, BgDark, sheet.progress))
                val center = Offset(size.width / 2f, size.height * 0.36f)
                drawRect(
                    brush = Brush.radialGradient(listOf(glow.copy(alpha = 0.32f), glow.copy(alpha = 0f)), center, size.maxDimension * 0.55f),
                    alpha = sheet.progress,
                )
            },
    )
}

private enum class PlayerPanel { QUEUE, SLEEP, CAR }

@Composable
private fun SheetContent(
    item: PlayerItem,
    player: InAppPlayer,
    library: MusicLibrary,
    viewModel: LibraryViewModel,
    sheet: PlayerSheetState,
    /** Null while the cover is on the screen. */
    lyrics: LyricsState?,
    onToggleLyrics: () -> Unit,
    onAskInternet: (() -> Unit)?,
) {
    var container by remember { mutableStateOf<LayoutCoordinates?>(null) }
    // The place of the cover without the movement of the sheet
    val onCoverPlaced = { cover: LayoutCoordinates ->
        container?.takeIf { it.isAttached }?.let { sheet.fullCover = it.localBoundingBoxOf(cover, clipBounds = false) }
        Unit
    }
    val fadeIn = Modifier.graphicsLayer { alpha = progress(sheet.progress, CONTROLS_FROM, CONTROLS_IN) }
    // The lyrics are scrolled by hand; the next track starts with the song again
    var isReading by remember(item) { mutableStateOf(false) }
    var panel by rememberSaveable { mutableStateOf<PlayerPanel?>(null) }
    val closePanel = { panel = null }
    when (panel) {
        PlayerPanel.QUEUE -> QueueSheet(player, library, viewModel, closePanel)
        PlayerPanel.SLEEP -> SleepSheet(player, closePanel)
        PlayerPanel.CAR -> CarHostSheet(closePanel)
        null -> {}
    }
    val isFavorite = item.uri.toString() in library.favoriteKeys
    val heart = @Composable { FavoriteButton(isFavorite) { viewModel.toggleFavorite(SongRef(item.uri.toString(), item.fileName)) } }
    val controls = @Composable { showsTitle: Boolean ->
        TrackAndControls(item, player, showsTitle, heart)
        BottomActions(
            player = player,
            isLyricsOpen = lyrics != null,
            onLyrics = {
                isReading = false
                onToggleLyrics()
            },
            onSleep = { panel = PlayerPanel.SLEEP },
            onQueue = { panel = PlayerPanel.QUEUE },
        )
    }

    BoxWithConstraints(
        Modifier
            .fillMaxSize()
            .onPlaced { container = it }
            .statusBarsPadding()
            .navigationBarsPadding(),
    ) {
        val isWide = maxWidth > maxHeight
        Column(Modifier.fillMaxSize()) {
            SheetHeader(
                item = item,
                source = player.currentSource?.let { placeName(it, library) }.orEmpty().ifEmpty { stringResource(R.string.queue_title) },
                showsTrack = lyrics != null && !isWide,
                onClose = sheet::close,
                onCar = { panel = PlayerPanel.CAR },
                onMenu = { viewModel.sheet = LibrarySheet.SongMenu(item.uri.toString(), isInPlayer = true) },
                heart = heart,
                modifier = fadeIn,
            )
            if (isWide) {
                Row(Modifier.fillMaxSize().padding(horizontal = 28.dp), verticalAlignment = Alignment.CenterVertically) {
                    CoverOrLyrics(item, player, sheet, lyrics, onAskInternet, isReading, { isReading = it }, onCoverPlaced, isWide, Modifier.weight(0.8f).fillMaxHeight().padding(vertical = 12.dp))
                    Spacer(Modifier.size(28.dp))
                    Column(Modifier.weight(1.2f).then(fadeIn)) { controls(true) }
                }
            } else {
                val margin = if (lyrics != null) 8.dp else 16.dp
                CoverOrLyrics(item, player, sheet, lyrics, onAskInternet, isReading, { isReading = it }, onCoverPlaced, isWide, Modifier.weight(1f).fillMaxWidth().padding(horizontal = 24.dp, vertical = margin))
                // Everything from here on stands on the lower edge, so Pause never moves
                Column(fadeIn.padding(horizontal = 24.dp)) { controls(lyrics == null) }
                Spacer(Modifier.height(10.dp))
            }
        }
    }
}

/** Where the music comes from, or with the lyrics below the track itself; the car is one tap away in both. */
@Composable
private fun SheetHeader(
    item: PlayerItem,
    source: String,
    showsTrack: Boolean,
    onClose: () -> Unit,
    onCar: () -> Unit,
    onMenu: () -> Unit,
    heart: @Composable () -> Unit,
    modifier: Modifier,
) {
    Row(
        modifier = modifier
            .fillMaxWidth()
            .heightIn(min = 56.dp)
            .padding(horizontal = 8.dp, vertical = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        PlayerButton(Icons.Rounded.ChevronDown, stringResource(R.string.cd_close_now_playing), onClose, iconSize = 28.dp)
        Crossfade(showsTrack, Modifier.weight(1f), tween(TRACK_CHANGE_MS), label = "header") { isTrack ->
            if (isTrack) {
                val info = rememberTrackInfo(item.uri, item.sizeBytes, item.fileName)
                Row(verticalAlignment = Alignment.CenterVertically) {
                    TrackThumbnail(item.uri, item.sizeBytes, 40.dp)
                    Spacer(Modifier.size(10.dp))
                    RowTexts(info.title, info.artist)
                }
            } else {
                Column(Modifier.fillMaxWidth()) {
                    Text(stringResource(R.string.playing_from), color = FgMuted, fontSize = 12.sp, maxLines = 1)
                    Text(source, color = FgBright, fontSize = 14.sp, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
                }
            }
        }
        CarButton(onCar)
        if (showsTrack) heart() else PlayerButton(Icons.Rounded.MoreVert, stringResource(R.string.cd_player_menu), onMenu, iconSize = 24.dp)
    }
}

/** Opens the sheet of the car host. Lit while the phone waits for a car, with a dot once one is connected. */
@Composable
private fun CarButton(onClick: () -> Unit) {
    val host by CarHost.state.collectAsStateWithLifecycle()
    val isConnected = host.isRunning && host.cars.isNotEmpty()
    val state = when {
        isConnected -> stringResource(R.string.car_host_connected, host.cars.joinToString())
        host.isRunning -> stringResource(R.string.car_host_waiting)
        else -> stringResource(R.string.cd_off)
    }
    Box(contentAlignment = Alignment.Center) {
        if (host.isRunning) Box(Modifier.size(38.dp).clip(CircleShape).background(AccentOrange.copy(alpha = 0.18f)))
        PlayerButton(
            icon = Icons.Rounded.Car,
            description = stringResource(R.string.car_host_title),
            onClick = onClick,
            tint = if (host.isRunning) AccentOrange else FgBright,
            iconSize = 25.dp,
            modifier = Modifier.semantics { stateDescription = state },
        )
        if (isConnected) {
            Box(Modifier.align(Alignment.TopEnd).padding(top = 7.dp, end = 7.dp).size(9.dp).clip(CircleShape).background(OkGreen))
        }
    }
}

@Composable
private fun FavoriteButton(isFavorite: Boolean, onClick: () -> Unit) {
    val state = stringResource(if (isFavorite) R.string.cd_on else R.string.cd_off)
    PlayerButton(
        icon = if (isFavorite) Icons.Rounded.Favorite else Icons.Rounded.FavoriteBorder,
        description = stringResource(R.string.cd_favorite),
        onClick = onClick,
        tint = if (isFavorite) AccentOrange else FgNormal,
        iconSize = 25.dp,
        modifier = Modifier.semantics { stateDescription = state },
    )
}

/** Lyrics, the sleep timer and the queue: each one tap away, and quieter than the controls above. */
@Composable
private fun BottomActions(player: InAppPlayer, isLyricsOpen: Boolean, onLyrics: () -> Unit, onSleep: () -> Unit, onQueue: () -> Unit) {
    // On a small screen with large letters only the time that is left has room
    val hasNames = LocalConfiguration.current.run { screenWidthDp / fontScale } >= 300f
    Row(Modifier.fillMaxWidth().padding(top = 4.dp), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
        val on = stringResource(if (isLyricsOpen) R.string.cd_on else R.string.cd_off)
        BottomAction(Icons.Rounded.Lyrics, stringResource(R.string.lyrics), isLyricsOpen, onLyrics, Modifier.semantics { stateDescription = on }, hasNames)
        val timer = player.sleepTimer
        val sleepName = stringResource(R.string.sleep_title)
        BottomAction(Icons.Rounded.Moon, timer?.let { sleepLabel(it) }.orEmpty(), timer != null, onSleep, Modifier.semantics { contentDescription = sleepName })
        BottomAction(Icons.Rounded.Queue, stringResource(R.string.queue_title), false, onQueue, showsText = hasNames)
    }
}

@Composable
private fun BottomAction(icon: ImageVector, text: String, isOn: Boolean, onClick: () -> Unit, modifier: Modifier = Modifier, showsText: Boolean = true) {
    val color = if (isOn) AccentOrange else FgNormal
    Row(
        modifier
            .clip(CircleShape)
            .clickable(role = Role.Button, onClick = onClick)
            .heightIn(min = 48.dp)
            .widthIn(min = 48.dp)
            .padding(horizontal = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.Center,
    ) {
        Icon(icon, contentDescription = text.takeIf { !showsText }, tint = color, modifier = Modifier.size(22.dp))
        if (text.isNotEmpty() && showsText) {
            Spacer(Modifier.size(7.dp))
            Text(text, color = color, fontSize = 14.sp, fontWeight = FontWeight.SemiBold, maxLines = 1)
        }
    }
}

/** The new track comes from the side it was called from; one picked from a list just fades in. */
private fun trackChange(direction: Int): ContentTransform {
    var enter = fadeIn(tween(TRACK_CHANGE_MS))
    var exit = fadeOut(tween(TRACK_CHANGE_MS))
    if (direction != 0) {
        enter += slideInHorizontally(tween(TRACK_CHANGE_MS)) { it * direction }
        exit += slideOutHorizontally(tween(TRACK_CHANGE_MS)) { -it * direction }
    }
    return ContentTransform(enter, exit, sizeTransform = SizeTransform(clip = false))
}

/**
 * The lyrics take the place of the cover, but only in the open player: the cover still flies to and from the bar.
 * Pulled to the left they give way to the next track, to the right to the one before.
 */
@Composable
private fun CoverOrLyrics(
    item: PlayerItem,
    player: InAppPlayer,
    sheet: PlayerSheetState,
    lyrics: LyricsState?,
    onAskInternet: (() -> Unit)?,
    isReading: Boolean,
    onReadingChange: (Boolean) -> Unit,
    onCoverPlaced: (LayoutCoordinates) -> Unit,
    isWide: Boolean,
    modifier: Modifier,
) {
    val swipe = remember(player) { CoverSwipe(player) }
    val scope = rememberCoroutineScope()
    LaunchedEffect(item) { if (swipe.shown?.second != item) swipe.shown = null }
    // The queue moves on before the new track is ready; until then the neighbours stay
    val neighbours = remember(item) { arrayOfNulls<PlayerItem>(2) }
    player.queue?.takeIf { it.current == item }?.let {
        neighbours[0] = it.previous()?.current
        neighbours[1] = it.next()?.current
    }
    val (before, after) = neighbours
    val density = LocalDensity.current
    fun travel() = sheet.fullCover.width + with(density) { COVER_GAP.toPx() }
    val side by remember(item) { derivedStateOf { sign(swipe.offsetOf(item)).toInt() } }


    val shown = remember { Animatable(if (lyrics != null) 1f else 0f) }
    LaunchedEffect(lyrics != null) { shown.animateTo(if (lyrics != null) 1f else 0f, tween(TRACK_CHANGE_MS)) }
    fun lyricsAlpha() = shown.value * progress(sheet.progress, CONTROLS_FROM, CONTROLS_IN)
    val lastLyrics = key(item) { rememberLast(lyrics) }
    Box(
        modifier
            // Next to the controls the covers must not slide over them
            .graphicsLayer { clip = isWide && side != 0 }
            .draggable(
                state = rememberDraggableState { delta -> scope.launch { swipe.drag(delta, before, after) } },
                orientation = Orientation.Horizontal,
                enabled = sheet.isOpen && !swipe.isLeaving,
                onDragStarted = { swipe.start(item) },
                onDragStopped = { velocity ->
                    val dp = density.density
                    scope.launch { swipe.release(item, velocity, travel(), 24f * dp, 500f * dp, before, after) }
                },
            ),
    ) {
        Cover(item, player, sheet, swipe, side, if (side < 0) after else before, ::travel, onCoverPlaced, alpha = { 1f - lyricsAlpha() }, Modifier.fillMaxSize())
        if (lastLyrics != null && (lyrics != null || shown.value > 0f)) {
            Box(
                Modifier.fillMaxSize().graphicsLayer {
                    alpha = lyricsAlpha()
                    translationX = swipe.offsetOf(item)
                },
            ) {
                val lines = lastLyrics.lines
                if (lines.isEmpty()) {
                    LyricsNote(lastLyrics, onAskInternet, Modifier.align(Alignment.Center))
                } else {
                    key(lines) { LyricsView(lines, player, isShown = lyrics != null, isReading, onReadingChange, Modifier.fillMaxSize()) }
                }
            }
        }
    }
}

/** The cover under the finger, with the ones before and after it at its sides. */
private class CoverSwipe(private val player: InAppPlayer) {
    private val offset = Animatable(0f)

    /** The track that was pulled. Once another one plays, it lies in the middle whatever [offset] still says. */
    private var pulled by mutableStateOf<PlayerItem?>(null)

    /** The change that the finger has already shown, so that it is not animated again. */
    var shown: Pair<PlayerItem, PlayerItem>? = null
    var isLeaving by mutableStateOf(false)
        private set
    private var distance = 0f

    fun offsetOf(item: PlayerItem): Float = if (item == pulled) offset.value else 0f

    fun start(item: PlayerItem) {
        distance = offsetOf(item)
        pulled = item
    }

    suspend fun drag(delta: Float, before: PlayerItem?, after: PlayerItem?) {
        distance += delta
        val leadsNowhere = (if (distance < 0f) after else before) == null
        offset.snapTo(if (leadsNowhere) distance * 0.2f else distance)
    }

    /** [travel] is the way from one cover to the next, [flingFrom] the shortest pull that a fast finger needs. */
    suspend fun release(item: PlayerItem, velocity: Float, travel: Float, flingFrom: Float, flingSpeed: Float, before: PlayerItem?, after: PlayerItem?) {
        val isFling = abs(velocity) > flingSpeed && velocity * distance > 0f
        val step = swipeStep(distance, if (isFling) flingFrom else travel * 0.3f, after != null, before != null)
        val target = if (step > 0) after else before
        if (step == 0 || target == null) {
            offset.animateTo(0f, spring(dampingRatio = 0.8f, stiffness = Spring.StiffnessMediumLow))
            return
        }
        isLeaving = true
        try {
            offset.animateTo(-step * travel, spring(Spring.DampingRatioNoBouncy, stiffness = 500f, visibilityThreshold = 1f), velocity)
            // Something else, like the end of the track, may have changed it in the meantime
            if (player.queue?.current == item) {
                shown = item to target
                if (step > 0) player.next() else player.previousTrack()
                snapshotFlow { player.isLoading }.first { !it }
            }
            offset.snapTo(0f)
        } finally {
            isLeaving = false
        }
    }
}

/** Between two covers; as wide as the margin, so the next one waits right behind the edge of the screen. */
private val COVER_GAP = 28.dp

/**
 * On its way from the small cover on the bar to its place here. Only drawn elsewhere: the layout never moves.
 */
@Composable
private fun Cover(
    item: PlayerItem,
    player: InAppPlayer,
    sheet: PlayerSheetState,
    swipe: CoverSwipe,
    /** The side the cover is pulled to, -1 or 1, and the track that comes from the other one. */
    side: Int,
    next: PlayerItem?,
    travel: () -> Float,
    onPlaced: (LayoutCoordinates) -> Unit,
    alpha: () -> Float,
    modifier: Modifier,
) {
    val playingScale by animateFloatAsState(
        targetValue = if (player.isPlaying) 1f else 0.94f,
        animationSpec = spring(dampingRatio = 0.7f, stiffness = Spring.StiffnessMediumLow),
        label = "coverScale",
    )
    Box(modifier, contentAlignment = Alignment.Center) {
        Box(
            Modifier
                .aspectRatio(1f)
                .onGloballyPositioned(onPlaced)
                .graphicsLayer {
                    val part = sheet.progress
                    val full = sheet.fullCover
                    val small = sheet.barCover
                    if (part < 1f && !full.isEmpty && !small.isEmpty) {
                        val center = lerp(small.center, full.center, part)
                        translationX = center.x - full.center.x
                        translationY = center.y - full.center.y - sheet.bar.top * (1f - part)
                    }
                    val scale = sheet.coverScale() * lerp(1f, playingScale, part)
                    scaleX = scale
                    scaleY = scale
                },
        ) {
            AnimatedContent(
                targetState = item,
                transitionSpec = {
                    if (swipe.shown == initialState to targetState) {
                        ContentTransform(EnterTransition.None, ExitTransition.None, sizeTransform = null)
                    } else {
                        trackChange(player.direction)
                    }
                },
                modifier = Modifier.fillMaxSize(),
                label = "cover",
            ) { shown ->
                Box(
                    Modifier.graphicsLayer {
                        this.alpha = alpha()
                        translationX = swipe.offsetOf(shown)
                    },
                ) { CoverPicture(shown, sheet) }
            }
            if (side != 0 && next != null) {
                Box(Modifier.graphicsLayer { translationX = swipe.offsetOf(item) - side * travel() }) { key(next) { CoverPicture(next, sheet) } }
            }
        }
    }
}

/** Size of the cover now, compared with the one in the open player. */
private fun PlayerSheetState.coverScale(): Float =
    if (fullCover.isEmpty || barCover.isEmpty) 1f else lerp(barCover.width / fullCover.width, 1f, progress)

@Composable
private fun CoverPicture(item: PlayerItem, sheet: PlayerSheetState) {
    val large by rememberCover(item.uri, item.sizeBytes, large = true)
    // Already in memory from the bar, so there is a picture from the first frame on
    val small by rememberCover(item.uri, item.sizeBytes, large = false)
    // The corners look the same as on the bar when the cover is that small
    fun corner(density: Density) = with(density) { lerp(BAR_COVER_CORNER, COVER_CORNER, sheet.progress).toPx() } / sheet.coverScale()

    Box(
        modifier = Modifier
            .fillMaxSize()
            .graphicsLayer {
                shape = RoundedCornerShape(corner(this))
                clip = true
                shadowElevation = 28.dp.toPx() * sheet.progress
                ambientShadowColor = Color.Black
                spotShadowColor = Color.Black
            }
            .background(DialogDark)
            .drawWithContent {
                drawContent()
                val width = 1.dp.toPx() / sheet.coverScale()
                val radius = corner(this) - width / 2f
                drawRoundRect(
                    color = BorderHighlight,
                    topLeft = Offset(width / 2f, width / 2f),
                    size = Size(size.width - width, size.height - width),
                    cornerRadius = CornerRadius(radius, radius),
                    style = Stroke(width),
                )
            },
    ) {
        Crossfade(targetState = large ?: small, animationSpec = tween(260), label = "coverPicture") { bitmap ->
            if (bitmap != null) {
                Image(bitmap, contentDescription = null, contentScale = ContentScale.Crop, modifier = Modifier.fillMaxSize())
            } else {
                SpinningAsciiCd(Modifier.fillMaxSize().padding(20.dp))
            }
        }
    }
}

@Composable
private fun TrackAndControls(item: PlayerItem, player: InAppPlayer, showsTitle: Boolean, heart: @Composable () -> Unit) {
    AnimatedContent(
        targetState = item,
        transitionSpec = { trackChange(player.direction) },
        modifier = Modifier.fillMaxWidth(),
        label = "title",
    ) { TrackTexts(it, showsTitle, heart) }
    Spacer(Modifier.height(4.dp))
    SeekBar(item.uri, player)
    Spacer(Modifier.height(4.dp))
    Controls(player)
}

@Composable
private fun TrackTexts(item: PlayerItem, showsTitle: Boolean, heart: @Composable () -> Unit) {
    val info = rememberTrackInfo(item.uri, item.sizeBytes, item.fileName)
    Column(Modifier.fillMaxWidth()) {
        // Makes room for the lyrics; the header has the title then
        AnimatedVisibility(
            visible = showsTitle,
            enter = expandVertically(tween(TRACK_CHANGE_MS)) + fadeIn(tween(TRACK_CHANGE_MS)),
            exit = shrinkVertically(tween(TRACK_CHANGE_MS)) + fadeOut(tween(TRACK_CHANGE_MS)),
        ) {
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                Column(Modifier.weight(1f)) {
                    Text(
                        text = info.title,
                        color = FgBright,
                        fontSize = 20.sp,
                        fontWeight = FontWeight.Bold,
                        lineHeight = 26.sp,
                        maxLines = 2,
                        overflow = TextOverflow.Ellipsis,
                    )
                    info.artist?.let {
                        Spacer(Modifier.height(4.dp))
                        Text(text = it, color = FgMuted, fontSize = 14.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    }
                }
                Spacer(Modifier.size(12.dp))
                heart()
            }
        }
    }
}

/** [isLarge] is for the car, where the times are read from further away. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun SeekBar(track: Any?, player: PlayerControls, isLarge: Boolean = false) {
    // The finger decides while it is down; the track itself jumps once, when it is lifted
    var draggingPos by remember(track) { mutableStateOf<Float?>(null) }
    val duration = player.durationMs.coerceAtLeast(1L)
    val position = draggingPos ?: player.currentPositionMs.toFloat().coerceIn(0f, duration.toFloat())
    val thumbScale by animateFloatAsState(if (draggingPos != null) 1f else 0.7f, label = "thumb")
    val description = stringResource(R.string.cd_seek)
    val time = formatTime(position.toLong())
    val accent = LocalPlayerAccent.current

    Slider(
        value = position,
        onValueChange = { draggingPos = it },
        onValueChangeFinished = {
            draggingPos?.let { player.seekTo(it.toLong()) }
            draggingPos = null
        },
        valueRange = 0f..duration.toFloat(),
        thumb = {
            Box(
                Modifier
                    .size(20.dp)
                    .graphicsLayer {
                        scaleX = thumbScale
                        scaleY = thumbScale
                    }
                    .clip(CircleShape)
                    .background(accent),
            )
        },
        track = { state ->
            Canvas(Modifier.fillMaxWidth().height(6.dp)) {
                val part = (state.value / state.valueRange.endInclusive).coerceIn(0f, 1f)
                val y = size.height / 2f
                drawLine(Color(0xFF2C2C31), Offset(0f, y), Offset(size.width, y), size.height, StrokeCap.Round)
                drawLine(accent, Offset(0f, y), Offset(size.width * part, y), size.height, StrokeCap.Round)
            }
        },
        modifier = Modifier
            .fillMaxWidth()
            .height(48.dp)
            .semantics {
                contentDescription = description
                stateDescription = time
            },
    )
    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
        TimeText(time, TextAlign.Start, isLarge)
        TimeText(formatTime(player.durationMs), TextAlign.End, isLarge)
    }
}

@Composable
private fun TimeText(text: String, align: TextAlign, isLarge: Boolean) {
    Text(
        text = text,
        color = if (isLarge) FgNormal else FgMuted,
        fontSize = if (isLarge) 15.sp else 12.sp,
        textAlign = align,
        style = TextStyle(fontFamily = JetBrainsMono, fontFeatureSettings = "tnum"),
        modifier = Modifier
            .widthIn(min = 48.dp),
    )
}

/** [scale] makes everything bigger for the car; the buttons then have more room for a finger too. */
@Composable
internal fun Controls(player: PlayerControls, scale: Float = 1f) {
    val playInteraction = remember { MutableInteractionSource() }
    Row(
        modifier = Modifier.fillMaxWidth(),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.SpaceBetween,
    ) {
        ModeButton(
            icon = Icons.Rounded.Shuffle,
            description = stringResource(R.string.cd_shuffle),
            state = stringResource(if (player.shuffle) R.string.cd_on else R.string.cd_off),
            active = player.shuffle,
            onClick = player::toggleShuffle,
            scale = scale,
        )
        PlayerButton(Icons.Rounded.SkipPrevious, stringResource(R.string.cd_previous), player::previous, iconSize = 36.dp * scale, size = 48.dp * scale)
        Box(
            modifier = Modifier
                .pressScale(playInteraction)
                .size(72.dp * scale)
                .clip(CircleShape)
                .background(LocalPlayerAccent.current)
                .clickable(playInteraction, LocalIndication.current, onClick = player::togglePlaying),
            contentAlignment = Alignment.Center,
        ) {
            Icon(
                imageVector = if (player.isPlaying) Icons.Rounded.Pause else Icons.Rounded.PlayArrow,
                contentDescription = stringResource(if (player.isPlaying) R.string.cd_pause else R.string.cd_play),
                tint = AccentOnOrange,
                modifier = Modifier.size(40.dp * scale),
            )
        }
        PlayerButton(Icons.Rounded.SkipNext, stringResource(R.string.cd_next), player::next, enabled = player.hasNext, iconSize = 36.dp * scale, size = 48.dp * scale)
        ModeButton(
            icon = if (player.repeatMode == RepeatMode.ONE) Icons.Rounded.RepeatOne else Icons.Rounded.Repeat,
            description = stringResource(
                when (player.repeatMode) {
                    RepeatMode.OFF -> R.string.cd_repeat_off
                    RepeatMode.ALL -> R.string.cd_repeat_all
                    RepeatMode.ONE -> R.string.cd_repeat_one
                },
            ),
            state = null,
            active = player.repeatMode != RepeatMode.OFF,
            onClick = player::cycleRepeatMode,
            scale = scale,
        )
    }
}

/** Amber with a dot below while it is on, so that the colour is not the only sign. */
@Composable
private fun ModeButton(icon: ImageVector, description: String, state: String?, active: Boolean, onClick: () -> Unit, scale: Float) {
    Box(contentAlignment = Alignment.BottomCenter) {
        PlayerButton(
            icon = icon,
            description = description,
            onClick = onClick,
            tint = if (active) LocalPlayerAccent.current else FgMuted,
            iconSize = 26.dp * scale,
            size = 48.dp * scale,
            modifier = if (state != null) Modifier.semantics { stateDescription = state } else Modifier,
        )
        if (active) {
            Box(
                Modifier
                    .padding(bottom = 3.dp)
                    .size(4.dp)
                    .clip(CircleShape)
                    .background(LocalPlayerAccent.current),
            )
        }
    }
}

/** For the buttons and the seek bar: dark colours get lighter until they stand out from the background and carry dark icons. */
internal fun readableAccent(color: Color): Color {
    var accent = color
    while (accent.luminance() < 0.2f) accent = lerp(accent, Color.White, 0.08f)
    return accent
}

/** The colour the cover throws on the background: orange without a cover, light grey for a black and white one. */
@Composable
private fun rememberGlow(item: PlayerItem): Color {
    val cover by rememberCover(item.uri, item.sizeBytes, large = false)
    val glow by produceState(AccentOrange, cover) { value = coverGlow(cover) }
    return glow
}

internal suspend fun coverGlow(cover: ImageBitmap?): Color {
    val bitmap = cover?.asAndroidBitmap() ?: return AccentOrange
    return withContext(Dispatchers.Default) {
        val pixels = IntArray(bitmap.width * bitmap.height)
        bitmap.getPixels(pixels, 0, bitmap.width, 0, 0, bitmap.width, bitmap.height)
        coverColor(pixels)?.let(::Color) ?: FgNormal
    }
}

/** The strongest hue of a picture as an opaque colour, or null for a grey one. */
internal fun coverColor(pixels: IntArray): Int? {
    val hues = 12
    val weight = FloatArray(hues)
    val red = FloatArray(hues)
    val green = FloatArray(hues)
    val blue = FloatArray(hues)
    var colourful = 0
    for (i in pixels.indices step 7) {
        val r = pixels[i] shr 16 and 0xFF
        val g = pixels[i] shr 8 and 0xFF
        val b = pixels[i] and 0xFF
        val max = maxOf(r, g, b)
        val chroma = max - minOf(r, g, b)
        if (chroma < 24) continue
        colourful++
        val sector = when (max) {
            r -> (g - b).toFloat() / chroma + 6f
            g -> (b - r).toFloat() / chroma + 2f
            else -> (r - g).toFloat() / chroma + 4f
        }
        val hue = (sector * hues / 6f).toInt() % hues
        weight[hue] += chroma.toFloat()
        red[hue] += (r * chroma).toFloat()
        green[hue] += (g * chroma).toFloat()
        blue[hue] += (b * chroma).toFloat()
    }
    val best = weight.indices.maxBy { weight[it] }
    // A few stray pixels do not make a black and white cover colourful
    if (weight[best] == 0f || colourful * 7 * 50 < pixels.size) return null
    val average = floatArrayOf(red[best] / weight[best], green[best] / weight[best], blue[best] / weight[best])
    // A dark cover still has to give some light
    val gain = 210f / average.max()
    val (r, g, b) = average.map { (it * gain).roundToInt().coerceIn(0, 255) }
    return (0xFF shl 24) or (r shl 16) or (g shl 8) or b
}

/** "3:32", with hours only when there are any. */
internal fun formatTime(ms: Long): String {
    val seconds = ms.coerceAtLeast(0L) / 1000
    val minutes = seconds / 60
    fun two(value: Long) = value.toString().padStart(2, '0')
    return if (minutes < 60) "$minutes:${two(seconds % 60)}" else "${minutes / 60}:${two(minutes % 60)}:${two(seconds % 60)}"
}
