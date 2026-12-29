package com.ghostrip.downloader.ui.main

import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.Crossfade
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutVertically
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.Orientation
import androidx.compose.foundation.gestures.draggable
import androidx.compose.foundation.gestures.rememberDraggableState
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
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.KeyboardArrowDown
import androidx.compose.material.icons.rounded.PlayArrow
import androidx.compose.material.icons.rounded.Share
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.Slider
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.ghostrip.downloader.R
import com.ghostrip.downloader.data.TrackInfo
import com.ghostrip.downloader.data.fileLabel
import com.ghostrip.downloader.ui.Pause
import com.ghostrip.downloader.ui.Repeat
import com.ghostrip.downloader.ui.RepeatOne
import com.ghostrip.downloader.ui.Shuffle
import com.ghostrip.downloader.ui.SkipNext
import com.ghostrip.downloader.ui.SkipPrevious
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
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlin.math.roundToInt

private val CLOSE_DISTANCE = 120.dp
private val CLOSE_VELOCITY = 900.dp // per second

/** The full player. It slides up over the whole app and goes away with a swipe down, the arrow or Back. */
@Composable
internal fun NowPlayingSheet(visible: Boolean, player: InAppPlayer, onClose: () -> Unit, onShare: (PlayerItem) -> Unit) {
    // Stays on the screen while the sheet slides away after the player was stopped
    var lastItem by remember { mutableStateOf(player.current) }
    player.current?.let { lastItem = it }
    val item = lastItem ?: return

    AnimatedVisibility(
        visible = visible && player.current != null,
        enter = slideInVertically(spring(stiffness = Spring.StiffnessMediumLow, dampingRatio = 0.92f)) { it },
        exit = slideOutVertically(tween(240)) { it },
    ) {
        BackHandler(onBack = onClose)
        val drag = remember { Animatable(0f) }
        val scope = rememberCoroutineScope()
        val closeDistancePx = with(LocalDensity.current) { CLOSE_DISTANCE.toPx() }
        val closeVelocityPx = with(LocalDensity.current) { CLOSE_VELOCITY.toPx() }
        // The surface also keeps the touches away from the screen below
        Surface(
            color = BgDark,
            modifier = Modifier
                .fillMaxSize()
                .offset { IntOffset(0, drag.value.roundToInt()) }
                .draggable(
                    state = rememberDraggableState { delta ->
                        scope.launch { drag.snapTo((drag.value + delta).coerceAtLeast(0f)) }
                    },
                    orientation = Orientation.Vertical,
                    onDragStopped = { velocity ->
                        if (drag.value > closeDistancePx || (velocity > closeVelocityPx && drag.value > 0f)) onClose() else drag.animateTo(0f)
                    },
                ),
        ) {
            NowPlayingContent(item, player, onClose, onShare = { onShare(item) })
        }
    }
}

@Composable
private fun NowPlayingContent(item: PlayerItem, player: InAppPlayer, onClose: () -> Unit, onShare: () -> Unit) {
    val info = rememberTrackInfo(item.uri, item.sizeBytes, item.fileName)
    val glow by animateColorAsState(rememberGlow(item), tween(600), label = "glow")

    Box(
        modifier = Modifier
            .fillMaxSize()
            .drawBehind {
                val center = Offset(size.width / 2f, size.height * 0.36f)
                drawRect(Brush.radialGradient(listOf(glow.copy(alpha = 0.24f), glow.copy(alpha = 0f)), center, size.maxDimension * 0.55f))
            },
    ) {
        SubtleAsciiBackdrop(Modifier.fillMaxSize())
        BoxWithConstraints(
            Modifier
                .fillMaxSize()
                .statusBarsPadding()
                .navigationBarsPadding(),
        ) {
            val isWide = maxWidth > maxHeight
            Column(Modifier.fillMaxSize()) {
                SheetHeader(player.queue, onClose, onShare)
                if (isWide) {
                    Row(Modifier.fillMaxSize().padding(horizontal = 28.dp), verticalAlignment = Alignment.CenterVertically) {
                        Cover(item, player.isPlaying, Modifier.weight(0.8f).fillMaxHeight().padding(vertical = 12.dp))
                        Spacer(Modifier.size(28.dp))
                        Column(Modifier.weight(1.2f)) { TrackAndControls(item, info, player) }
                    }
                } else {
                    Cover(item, player.isPlaying, Modifier.weight(1f).fillMaxWidth().padding(horizontal = 28.dp, vertical = 16.dp))
                    Column(Modifier.padding(horizontal = 28.dp)) { TrackAndControls(item, info, player) }
                    Spacer(Modifier.height(28.dp))
                }
            }
        }
    }
}

@Composable
private fun SheetHeader(queue: PlayQueue<PlayerItem>?, onClose: () -> Unit, onShare: () -> Unit) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 12.dp, vertical = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        PlayerButton(Icons.Rounded.KeyboardArrowDown, stringResource(R.string.cd_close_now_playing), onClose, iconSize = 30.dp)
        Column(Modifier.weight(1f), horizontalAlignment = Alignment.CenterHorizontally) {
            Text(
                text = stringResource(R.string.now_playing),
                color = FgNormal,
                fontSize = 11.sp,
                fontFamily = JetBrainsMono,
                fontWeight = FontWeight.SemiBold,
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

@Composable
private fun Cover(item: PlayerItem, isPlaying: Boolean, modifier: Modifier) {
    val cover by rememberCover(item.uri, item.sizeBytes, large = true)
    val scale by animateFloatAsState(
        targetValue = if (isPlaying) 1f else 0.94f,
        animationSpec = spring(dampingRatio = 0.7f, stiffness = Spring.StiffnessMediumLow),
        label = "coverScale",
    )
    val shape = RoundedCornerShape(16.dp)
    Box(modifier, contentAlignment = Alignment.Center) {
        Box(
            modifier = Modifier
                .aspectRatio(1f)
                .graphicsLayer {
                    scaleX = scale
                    scaleY = scale
                }
                .shadow(28.dp, shape, ambientColor = Color.Black, spotColor = Color.Black)
                .clip(shape)
                .background(DialogDark)
                .border(1.dp, BorderHighlight, shape),
        ) {
            Crossfade(targetState = cover, animationSpec = tween(260), label = "cover") { bitmap ->
                if (bitmap != null) {
                    Image(bitmap, contentDescription = null, contentScale = ContentScale.Crop, modifier = Modifier.fillMaxSize())
                } else {
                    SpinningAsciiCd(Modifier.fillMaxSize().padding(20.dp))
                }
            }
        }
    }
}

@Composable
private fun TrackAndControls(item: PlayerItem, info: TrackInfo, player: InAppPlayer) {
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
    if (label.isNotEmpty()) {
        Spacer(Modifier.height(10.dp))
        Text(
            text = label,
            color = FgNormal,
            fontSize = 10.sp,
            fontFamily = JetBrainsMono,
            modifier = Modifier
                .clip(CircleShape)
                .background(Color(0x14FFFFFF))
                .border(1.dp, BorderSubtle, CircleShape)
                .padding(horizontal = 10.dp, vertical = 4.dp),
        )
    }
    Spacer(Modifier.height(10.dp))
    SeekBar(item, player)
    Spacer(Modifier.height(8.dp))
    Controls(player)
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
            Canvas(Modifier.fillMaxWidth().height(4.dp)) {
                val part = (state.value / state.valueRange.endInclusive).coerceIn(0f, 1f)
                val y = size.height / 2f
                drawLine(Color(0xFF2B2A32), Offset(0f, y), Offset(size.width, y), size.height, StrokeCap.Round)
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
        PlayerButton(Icons.Rounded.SkipPrevious, stringResource(R.string.cd_previous), player::previous, iconSize = 34.dp)
        Box(
            modifier = Modifier
                .size(64.dp)
                .clip(CircleShape)
                .background(AccentOrange)
                .clickable(onClick = player::togglePlaying),
            contentAlignment = Alignment.Center,
        ) {
            Icon(
                imageVector = if (player.isPlaying) Icons.Rounded.Pause else Icons.Rounded.PlayArrow,
                contentDescription = stringResource(if (player.isPlaying) R.string.cd_pause else R.string.cd_play),
                tint = AccentOnOrange,
                modifier = Modifier.size(34.dp),
            )
        }
        PlayerButton(Icons.Rounded.SkipNext, stringResource(R.string.cd_next), player::next, enabled = player.hasNext, iconSize = 34.dp)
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
            iconSize = 22.dp,
            modifier = if (state != null) Modifier.semantics { stateDescription = state } else Modifier,
        )
        if (active) {
            Box(
                Modifier
                    .padding(bottom = 5.dp)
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
