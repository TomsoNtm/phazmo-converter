package com.ghostrip.downloader.ui.main

import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.ContentTransform
import androidx.compose.animation.Crossfade
import androidx.compose.animation.SizeTransform
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInHorizontally
import androidx.compose.animation.slideOutHorizontally
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.Image
import androidx.compose.foundation.LocalIndication
import androidx.compose.foundation.background
import androidx.compose.foundation.border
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
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Share
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.Slider
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.geometry.lerp
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.clipRect
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.lerp
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.layout.LayoutCoordinates
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.onPlaced
import androidx.compose.ui.res.stringResource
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
import com.ghostrip.downloader.R
import com.ghostrip.downloader.data.LyricLine
import com.ghostrip.downloader.data.fileLabel
import com.ghostrip.downloader.ui.ChevronDown
import com.ghostrip.downloader.ui.Pause
import com.ghostrip.downloader.ui.PlayArrow
import com.ghostrip.downloader.ui.Repeat
import com.ghostrip.downloader.ui.RepeatOne
import com.ghostrip.downloader.ui.Shuffle
import com.ghostrip.downloader.ui.SkipNext
import com.ghostrip.downloader.ui.SkipPrevious
import com.ghostrip.downloader.ui.pressScale
import com.ghostrip.downloader.ui.rememberLast
import com.ghostrip.downloader.ui.theme.AccentOnOrange
import com.ghostrip.downloader.ui.theme.AccentOrange
import com.ghostrip.downloader.ui.theme.BgDark
import com.ghostrip.downloader.ui.theme.BorderHighlight
import com.ghostrip.downloader.ui.theme.BorderSubtle
import com.ghostrip.downloader.ui.theme.DialogDark
import com.ghostrip.downloader.ui.theme.FgBright
import com.ghostrip.downloader.ui.theme.FgMuted
import com.ghostrip.downloader.ui.theme.FgNormal
import com.ghostrip.downloader.ui.theme.JetBrainsMono
import kotlin.math.roundToInt
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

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
internal fun NowPlayingSheet(sheet: PlayerSheetState, player: InAppPlayer, showLyrics: Boolean, onShare: (PlayerItem) -> Unit) {
    // Stays on the screen while the sheet folds away after the player was stopped
    val item = rememberLast(player.current) ?: return
    // The choice between the lyrics and the cover stays for the next track
    var isLyricsOpen by rememberSaveable { mutableStateOf(true) }
    if (!sheet.isVisible) return
    BackHandler(enabled = sheet.isOpen, onBack = sheet::close)

    Box(
        Modifier
            .fillMaxSize()
            .graphicsLayer { translationY = sheet.bar.top * (1f - sheet.progress) }
            .drawWithContent {
                val top = sheet.bar.top * (1f - sheet.progress)
                val bottom = lerp(sheet.bar.bottom, size.height, sheet.progress)
                clipRect(bottom = bottom - top) { this@drawWithContent.drawContent() }
            }
            // Also keeps the touches away from the screen below
            .draggable(
                state = rememberDraggableState(sheet::dragBy),
                orientation = Orientation.Vertical,
                onDragStopped = { velocity -> sheet.release(velocity) },
            ),
    ) {
        SheetBackground(item, sheet)
        SheetContent(
            item = item,
            player = player,
            sheet = sheet,
            lyrics = rememberLyrics(item, player.durationMs, showLyrics),
            isLyricsOpen = isLyricsOpen,
            onToggleLyrics = { isLyricsOpen = !isLyricsOpen },
            onShare = { onShare(item) },
        )
    }
}

@Composable
private fun SheetBackground(item: PlayerItem, sheet: PlayerSheetState) {
    val glow by animateColorAsState(rememberGlow(item), tween(600), label = "glow")
    Box(
        Modifier
            .fillMaxSize()
            .graphicsLayer { alpha = progress(sheet.progress, 0f, BACKGROUND_IN) }
            .drawBehind {
                drawRect(lerp(MiniPlayerBackground, BgDark, sheet.progress))
                val center = Offset(size.width / 2f, size.height * 0.36f)
                drawRect(
                    brush = Brush.radialGradient(listOf(glow.copy(alpha = 0.24f), glow.copy(alpha = 0f)), center, size.maxDimension * 0.55f),
                    alpha = sheet.progress,
                )
            },
    ) {
        SubtleAsciiBackdrop(Modifier.fillMaxSize())
    }
}

@Composable
private fun SheetContent(
    item: PlayerItem,
    player: InAppPlayer,
    sheet: PlayerSheetState,
    lyrics: LyricsState?,
    isLyricsOpen: Boolean,
    onToggleLyrics: () -> Unit,
    onShare: () -> Unit,
) {
    var container by remember { mutableStateOf<LayoutCoordinates?>(null) }
    // The place of the cover without the movement of the sheet
    val onCoverPlaced = { cover: LayoutCoordinates ->
        container?.takeIf { it.isAttached }?.let { sheet.fullCover = it.localBoundingBoxOf(cover, clipBounds = false) }
        Unit
    }
    val fadeIn = Modifier.graphicsLayer { alpha = progress(sheet.progress, CONTROLS_FROM, CONTROLS_IN) }
    val lines = lyrics?.lines.orEmpty().takeIf { isLyricsOpen && it.isNotEmpty() }
    val controls = @Composable {
        TrackAndControls(item, player) { if (lyrics != null) LyricsButton(lyrics, isLyricsOpen, onToggleLyrics) }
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
            SheetHeader(player.queue, sheet::close, onShare, fadeIn)
            if (isWide) {
                Row(Modifier.fillMaxSize().padding(horizontal = 28.dp), verticalAlignment = Alignment.CenterVertically) {
                    CoverOrLyrics(item, player, sheet, lines, onCoverPlaced, Modifier.weight(0.8f).fillMaxHeight().padding(vertical = 12.dp))
                    Spacer(Modifier.size(28.dp))
                    Column(Modifier.weight(1.2f).then(fadeIn)) { controls() }
                }
            } else {
                CoverOrLyrics(item, player, sheet, lines, onCoverPlaced, Modifier.weight(1f).fillMaxWidth().padding(horizontal = 28.dp, vertical = 16.dp))
                Column(fadeIn.padding(horizontal = 28.dp)) { controls() }
                Spacer(Modifier.height(28.dp))
            }
        }
    }
}

@Composable
private fun SheetHeader(queue: PlayQueue<PlayerItem>?, onClose: () -> Unit, onShare: () -> Unit, modifier: Modifier) {
    Row(
        modifier = modifier
            .fillMaxWidth()
            .padding(horizontal = 12.dp, vertical = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        PlayerButton(Icons.Rounded.ChevronDown, stringResource(R.string.cd_close_now_playing), onClose, iconSize = 30.dp)
        Column(Modifier.weight(1f), horizontalAlignment = Alignment.CenterHorizontally) {
            Text(
                text = stringResource(R.string.now_playing),
                color = FgNormal,
                fontSize = 11.sp,
                fontFamily = JetBrainsMono,
                fontWeight = FontWeight.ExtraBold,
                letterSpacing = 1.4.sp,
                maxLines = 1,
            )
            if (queue != null) {
                Text(
                    text = "${queue.position + 1} / ${queue.items.size}",
                    color = FgMuted,
                    fontSize = 11.sp,
                    fontFamily = JetBrainsMono,
                )
            }
        }
        PlayerButton(Icons.Rounded.Share, stringResource(R.string.cd_share), onShare, iconSize = 20.dp)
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

/** The lyrics take the place of the cover, but only in the open player: the cover still flies to and from the bar. */
@Composable
private fun CoverOrLyrics(
    item: PlayerItem,
    player: InAppPlayer,
    sheet: PlayerSheetState,
    lines: List<LyricLine>?,
    onCoverPlaced: (LayoutCoordinates) -> Unit,
    modifier: Modifier,
) {
    val shown = animateFloatAsState(if (lines != null) 1f else 0f, tween(TRACK_CHANGE_MS), label = "lyrics")
    fun lyricsAlpha() = shown.value * progress(sheet.progress, CONTROLS_FROM, CONTROLS_IN)
    val lastLines = rememberLast(lines)
    Box(modifier) {
        Cover(item, player, sheet, onCoverPlaced, alpha = { 1f - lyricsAlpha() }, Modifier.fillMaxSize())
        if (lastLines != null && (lines != null || shown.value > 0f)) {
            Box(Modifier.fillMaxSize().graphicsLayer { alpha = lyricsAlpha() }) {
                key(lastLines) { LyricsView(lastLines, player, Modifier.fillMaxSize()) }
            }
        }
    }
}

/** On its way from the small cover on the bar to its place here. Only drawn elsewhere: the layout never moves. */
@Composable
private fun Cover(
    item: PlayerItem,
    player: InAppPlayer,
    sheet: PlayerSheetState,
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
                    this.alpha = alpha()
                },
        ) {
            AnimatedContent(
                targetState = item,
                transitionSpec = { trackChange(player.direction) },
                modifier = Modifier.fillMaxSize(),
                label = "cover",
            ) { CoverPicture(it, sheet) }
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
private fun TrackAndControls(item: PlayerItem, player: InAppPlayer, lyricsButton: @Composable () -> Unit) {
    AnimatedContent(
        targetState = item,
        transitionSpec = { trackChange(player.direction) },
        modifier = Modifier.fillMaxWidth(),
        label = "title",
    ) { TrackTexts(it) { if (it == item) lyricsButton() } }
    Spacer(Modifier.height(10.dp))
    SeekBar(item, player)
    Spacer(Modifier.height(8.dp))
    Controls(player)
}

@Composable
private fun TrackTexts(item: PlayerItem, lyricsButton: @Composable () -> Unit) {
    val info = rememberTrackInfo(item.uri, item.sizeBytes, item.fileName)
    Column(Modifier.fillMaxWidth()) {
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
        val label = fileLabel(item.fileName, item.sizeBytes)
        Spacer(Modifier.height(10.dp))
        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.SpaceBetween,
        ) {
            Text(
                text = label,
                color = FgNormal,
                fontSize = 11.sp,
                fontFamily = JetBrainsMono,
                modifier = Modifier
                    .clip(CircleShape)
                    .background(Color(0x14FFFFFF))
                    .border(1.dp, BorderSubtle, CircleShape)
                    .padding(horizontal = 10.dp, vertical = 4.dp),
            )
            lyricsButton()
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun SeekBar(item: PlayerItem, player: InAppPlayer) {
    // The finger decides while it is down; the track itself jumps once, when it is lifted
    var draggingPos by remember(item.uri) { mutableStateOf<Float?>(null) }
    val duration = player.durationMs.coerceAtLeast(1L)
    val position = draggingPos ?: player.currentPositionMs.toFloat().coerceIn(0f, duration.toFloat())
    val thumbScale by animateFloatAsState(if (draggingPos != null) 1f else 0.7f, label = "thumb")
    val description = stringResource(R.string.cd_seek)
    val time = formatTime(position.toLong())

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
                    .background(AccentOrange),
            )
        },
        track = { state ->
            Canvas(Modifier.fillMaxWidth().height(6.dp)) {
                val part = (state.value / state.valueRange.endInclusive).coerceIn(0f, 1f)
                val y = size.height / 2f
                drawLine(Color(0xFF2C2C31), Offset(0f, y), Offset(size.width, y), size.height, StrokeCap.Round)
                drawLine(AccentOrange, Offset(0f, y), Offset(size.width * part, y), size.height, StrokeCap.Round)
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
        TimeText(time, TextAlign.Start)
        TimeText(formatTime(player.durationMs), TextAlign.End)
    }
}

@Composable
private fun TimeText(text: String, align: TextAlign) {
    Text(
        text = text,
        color = FgMuted,
        fontSize = 12.sp,
        textAlign = align,
        style = TextStyle(fontFamily = JetBrainsMono, fontFeatureSettings = "tnum"),
        modifier = Modifier.widthIn(min = 48.dp),
    )
}

@Composable
private fun Controls(player: InAppPlayer) {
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
        )
        PlayerButton(Icons.Rounded.SkipPrevious, stringResource(R.string.cd_previous), player::previous, iconSize = 36.dp)
        Box(
            modifier = Modifier
                .pressScale(playInteraction)
                .size(72.dp)
                .clip(CircleShape)
                .background(AccentOrange)
                .clickable(playInteraction, LocalIndication.current, onClick = player::togglePlaying),
            contentAlignment = Alignment.Center,
        ) {
            Icon(
                imageVector = if (player.isPlaying) Icons.Rounded.Pause else Icons.Rounded.PlayArrow,
                contentDescription = stringResource(if (player.isPlaying) R.string.cd_pause else R.string.cd_play),
                tint = AccentOnOrange,
                modifier = Modifier.size(40.dp),
            )
        }
        PlayerButton(Icons.Rounded.SkipNext, stringResource(R.string.cd_next), player::next, enabled = player.hasNext, iconSize = 36.dp)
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
        )
    }
}

/** Amber with a dot below while it is on, so that the colour is not the only sign. */
@Composable
private fun ModeButton(icon: ImageVector, description: String, state: String?, active: Boolean, onClick: () -> Unit) {
    Box(contentAlignment = Alignment.BottomCenter) {
        PlayerButton(
            icon = icon,
            description = description,
            onClick = onClick,
            tint = if (active) AccentOrange else FgMuted,
            iconSize = 26.dp,
            modifier = if (state != null) Modifier.semantics { stateDescription = state } else Modifier,
        )
        if (active) {
            Box(
                Modifier
                    .padding(bottom = 3.dp)
                    .size(4.dp)
                    .clip(CircleShape)
                    .background(AccentOrange),
            )
        }
    }
}

/** The colour the cover throws on the background. */
@Composable
private fun rememberGlow(item: PlayerItem): Color {
    val cover by rememberCover(item.uri, item.sizeBytes, large = false)
    val glow by produceState(AccentOrange, cover) {
        val bitmap = cover?.asAndroidBitmap()
        value = if (bitmap == null) {
            AccentOrange
        } else {
            withContext(Dispatchers.Default) {
                val pixels = IntArray(bitmap.width * bitmap.height)
                bitmap.getPixels(pixels, 0, bitmap.width, 0, 0, bitmap.width, bitmap.height)
                coverColor(pixels)?.let(::Color) ?: AccentOrange
            }
        }
    }
    return glow
}

/** The strongest hue of a picture as an opaque colour, or null for a grey one. */
internal fun coverColor(pixels: IntArray): Int? {
    val hues = 12
    val weight = FloatArray(hues)
    val red = FloatArray(hues)
    val green = FloatArray(hues)
    val blue = FloatArray(hues)
    for (i in pixels.indices step 7) {
        val r = pixels[i] shr 16 and 0xFF
        val g = pixels[i] shr 8 and 0xFF
        val b = pixels[i] and 0xFF
        val max = maxOf(r, g, b)
        val chroma = max - minOf(r, g, b)
        if (chroma < 24) continue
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
    if (weight[best] == 0f) return null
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
