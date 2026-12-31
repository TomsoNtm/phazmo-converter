package com.ghostrip.downloader.ui.car

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.Crossfade
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.displayCutoutPadding
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.lerp
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.TextUnit
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.lerp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.util.lerp
import com.ghostrip.downloader.R
import com.ghostrip.downloader.car.CAR_LATENCY_MAX_MS
import com.ghostrip.downloader.car.CAR_LATENCY_STEP_MS
import com.ghostrip.downloader.car.CarCover
import com.ghostrip.downloader.car.CarDisplayState
import com.ghostrip.downloader.car.CarLink
import com.ghostrip.downloader.data.TrackTags
import com.ghostrip.downloader.ui.Close
import com.ghostrip.downloader.ui.Download
import com.ghostrip.downloader.ui.Lyrics
import com.ghostrip.downloader.ui.LyricsTiming
import com.ghostrip.downloader.ui.Moon
import com.ghostrip.downloader.ui.main.Controls
import com.ghostrip.downloader.ui.main.LocalPlayerAccent
import com.ghostrip.downloader.ui.main.LyricsView
import com.ghostrip.downloader.ui.main.SeekBar
import com.ghostrip.downloader.ui.main.SpinningAsciiCd
import com.ghostrip.downloader.ui.main.SubtleAsciiBackdrop
import com.ghostrip.downloader.ui.main.readableAccent
import com.ghostrip.downloader.ui.pressScale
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
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext

private const val MODE_MS = 320
private const val FADE_MS = 220
private const val POSITION_MS = 100L
private const val COVER_PX = 1024
private const val DIM = 0.55f

/** A finger in a moving car needs more than the usual 48. */
internal val CarTouch = 56.dp

/** Lower screens, like 1024×600 at 240 dpi, get the smallest sizes that are still easy to hit. */
private val LowScreen = 480.dp

@Composable
internal fun CarDisplayScreen(viewModel: CarDisplayViewModel, onClose: () -> Unit) {
    val state = viewModel.state
    // Here, so that the way back from the Android settings is still known when a song has started in the meantime
    val startUpdate = rememberUpdateStart(viewModel)
    CarScreen(
        state = state,
        isCentered = !viewModel.showsLyrics || !state.hasLyrics,
        isDimmed = viewModel.isDimmed,
        player = {
            CarPlayerScreen(
                state = state,
                player = viewModel.player,
                showsLyrics = viewModel.showsLyrics,
                onToggleLyrics = viewModel::toggleLyrics,
                isDimmed = viewModel.isDimmed,
                onToggleDimmed = viewModel::toggleDimmed,
                latencyMs = viewModel.latencyMs,
                onLatencyChange = viewModel::changeLatency,
                isUpdateOpen = viewModel.isUpdateOpen,
                onUpdateOpenChange = viewModel::changeUpdateOpen,
                onUpdate = startUpdate,
                onUpdateCancel = viewModel::cancelUpdate,
                onClose = onClose,
            )
        },
        waiting = { CarWaitingScreen(viewModel, startUpdate, onClose) },
    )
}

/** The background with the light of the cover, and the night shade over everything. */
@Composable
internal fun CarScreen(
    state: CarDisplayState,
    /** The cover stands in the middle, and so does its light. */
    isCentered: Boolean,
    isDimmed: Boolean,
    player: @Composable () -> Unit,
    waiting: @Composable () -> Unit,
) {
    val accent = state.track?.accentColorArgb?.takeIf { it != 0 }?.let(::Color) ?: AccentOrange
    val glow by animateColorAsState(accent, tween(600), label = "glow")
    val shade = animateFloatAsState(if (isDimmed) DIM else 0f, tween(FADE_MS), label = "dim")
    val glowX = animateFloatAsState(if (isCentered) 0.5f else 0.24f, tween(MODE_MS), label = "glowX")
    Box(
        Modifier
            .fillMaxSize()
            .background(BgDark)
            .drawWithContent {
                drawContent()
                if (shade.value > 0f) drawRect(Color.Black, alpha = shade.value)
            },
    ) {
        Box(
            Modifier.fillMaxSize().drawBehind {
                val center = Offset(size.width * glowX.value, size.height * 0.4f)
                drawRect(Brush.radialGradient(listOf(glow.copy(alpha = 0.34f), glow.copy(alpha = 0f)), center, size.maxDimension * 0.62f))
            },
        )
        SubtleAsciiBackdrop(Modifier.fillMaxSize(), bright = glow, quiet = lerp(glow, FgMuted, 0.5f))
        CompositionLocalProvider(LocalPlayerAccent provides readableAccent(glow)) {
            Crossfade(state.track != null, Modifier.fillMaxSize().displayCutoutPadding(), tween(FADE_MS), label = "carScreen") { hasTrack ->
                if (hasTrack) player() else waiting()
            }
        }
    }
}

/**
 * The song. With lyrics the cover and the buttons stand on the left; without them they move to the middle and grow.
 */
@Composable
internal fun CarPlayerScreen(
    state: CarDisplayState,
    player: CarPlayer,
    showsLyrics: Boolean,
    onToggleLyrics: () -> Unit,
    isDimmed: Boolean,
    onToggleDimmed: () -> Unit,
    latencyMs: Int,
    onLatencyChange: (Int) -> Unit,
    isUpdateOpen: Boolean,
    onUpdateOpenChange: (Boolean) -> Unit,
    onUpdate: () -> Unit,
    onUpdateCancel: () -> Unit,
    onClose: () -> Unit,
) {
    LaunchedEffect(state.anchor, state.link) {
        do {
            player.updatePosition()
            delay(POSITION_MS)
        } while (state.anchor?.isMoving == true)
    }
    val lines = state.lines
    val hasLyrics = state.hasLyrics
    // A song without lyrics gets the big cover by itself
    val isOpen = showsLyrics && hasLyrics
    val open by animateFloatAsState(if (isOpen) 1f else 0f, tween(MODE_MS, easing = FastOutSlowInEasing), label = "carMode")
    var isTimingOpen by remember { mutableStateOf(false) }
    val showsUpdate = isUpdateOpen && state.offer != null

    BoxWithConstraints(Modifier.fillMaxSize()) {
        val isWide = maxWidth > maxHeight
        val isLow = maxHeight < LowScreen
        val margin = if (isLow) 12.dp else 20.dp
        val fullWidth = maxWidth
        val lyrics = @Composable { width: Dp, modifier: Modifier ->
            if (lines != null) CarLyricsPane(state, player, isOpen, carLyricsSize(width), modifier)
        }
        if (isWide) {
            val side = maxOf(maxWidth * 0.42f, 340.dp).coerceAtMost(maxWidth * 0.6f)
            val lyricsWidth = maxWidth - side
            CarSong(
                state = state,
                player = player,
                isLow = isLow,
                onCoverClick = onToggleLyrics.takeIf { hasLyrics },
                modifier = Modifier
                    .width(lerp(maxWidth, side, open))
                    .fillMaxHeight()
                    .padding(margin),
            )
            if (open > 0f) {
                Box(
                    Modifier
                        .align(Alignment.CenterEnd)
                        .width(lyricsWidth)
                        .fillMaxHeight()
                        .graphicsLayer {
                            // The words come when the cover has made room for them
                            alpha = ((open - 0.4f) / 0.6f).coerceIn(0f, 1f)
                            translationX = lerp(lyricsWidth.toPx() * 0.2f, 0f, open)
                        }
                        .padding(start = 14.dp, end = margin, top = margin + CarTouch),
                ) { lyrics(lyricsWidth - margin * 2, Modifier.fillMaxSize()) }
            }
        } else {
            Column(Modifier.fillMaxSize().padding(horizontal = margin).padding(top = margin + CarTouch, bottom = margin)) {
                if (isOpen) lyrics(fullWidth - margin * 2, Modifier.weight(1f).fillMaxWidth())
                CarSong(state, player, isLow, onToggleLyrics.takeIf { hasLyrics }, if (isOpen) Modifier else Modifier.weight(1f), showsCover = !isOpen)
            }
        }

        if (state.link != CarLink.CONNECTED) ReconnectingPill(Modifier.align(Alignment.TopStart).padding(margin))
        Column(Modifier.align(Alignment.TopEnd).padding(margin), horizontalAlignment = Alignment.End) {
            Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                // Only in a pause: while the music plays, the driver has other things to do
                val hasUpdateButton = state.offer != null && (!player.isPlaying || isUpdateOpen || state.updateProgress != null)
                AnimatedVisibility(hasUpdateButton, enter = fadeIn(tween(FADE_MS)), exit = fadeOut(tween(FADE_MS))) {
                    CarIconButton(Icons.Rounded.Download, stringResource(R.string.cd_car_update), showsUpdate) {
                        isTimingOpen = false
                        onUpdateOpenChange(!isUpdateOpen)
                    }
                }
                AnimatedVisibility(isOpen, enter = fadeIn(tween(FADE_MS)), exit = fadeOut(tween(FADE_MS))) {
                    CarIconButton(Icons.Rounded.LyricsTiming, stringResource(R.string.cd_car_timing), isTimingOpen) {
                        onUpdateOpenChange(false)
                        isTimingOpen = !isTimingOpen
                    }
                }
                CarIconButton(Icons.Rounded.Lyrics, stringResource(R.string.cd_car_lyrics), isOpen, enabled = hasLyrics, onClick = onToggleLyrics)
                CarIconButton(Icons.Rounded.Moon, stringResource(R.string.cd_car_dim), isDimmed, onClick = onToggleDimmed)
                CarIconButton(Icons.Rounded.Close, stringResource(R.string.cd_car_close), isOn = false, onClick = onClose)
            }
            AnimatedVisibility(isTimingOpen && isOpen, enter = fadeIn(tween(FADE_MS)), exit = fadeOut(tween(FADE_MS))) {
                TimingPanel(latencyMs, onLatencyChange)
            }
            AnimatedVisibility(showsUpdate, enter = fadeIn(tween(FADE_MS)), exit = fadeOut(tween(FADE_MS))) {
                CarUpdatePanel(state, onUpdate, onUpdateCancel)
            }
        }
    }
}

/** Large enough to read at a glance, with about five words in a row. */
internal fun carLyricsSize(width: Dp): TextUnit = (width.value / 17f).coerceIn(24f, 36f).sp

@Composable
private fun CarLyricsPane(state: CarDisplayState, player: CarPlayer, isShown: Boolean, textSize: TextUnit, modifier: Modifier) {
    val lines = state.lines ?: return
    var isReading by remember(lines) { mutableStateOf(false) }
    // Nobody should have to find the song again while driving
    LaunchedEffect(isReading) {
        if (!isReading) return@LaunchedEffect
        delay(READING_MS)
        isReading = false
    }
    key(state.track?.trackId, lines) {
        LyricsView(lines, player.heard, isShown, isReading, { isReading = it }, modifier, textSize)
    }
}

private const val READING_MS = 8_000L

@Composable
private fun CarSong(
    state: CarDisplayState,
    player: CarPlayer,
    isLow: Boolean,
    onCoverClick: (() -> Unit)?,
    modifier: Modifier,
    showsCover: Boolean = true,
) {
    val track = state.track ?: return
    Column(modifier, horizontalAlignment = Alignment.CenterHorizontally) {
        if (showsCover) {
            Box(Modifier.weight(1f).fillMaxWidth(), contentAlignment = Alignment.Center) { CarCoverPicture(state.cover, player.isPlaying, onCoverClick) }
        }
        Spacer(Modifier.height(if (isLow) 8.dp else 16.dp))
        Text(
            text = track.title,
            color = FgBright,
            fontSize = if (isLow) 20.sp else 25.sp,
            fontWeight = FontWeight.Bold,
            lineHeight = if (isLow) 26.sp else 32.sp,
            textAlign = TextAlign.Center,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
        // Keeps its place without an artist, so that the buttons never move
        Text(
            text = track.artist.orEmpty(),
            color = FgNormal,
            fontSize = if (isLow) 15.sp else 18.sp,
            textAlign = TextAlign.Center,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
        Column(Modifier.widthIn(max = 520.dp).fillMaxWidth().alpha(if (state.link == CarLink.CONNECTED) 1f else 0.4f)) {
            SeekBar(track.trackId, player, isLarge = true)
            Spacer(Modifier.height(if (isLow) 0.dp else 6.dp))
            Controls(player, scale = if (isLow) 1.17f else 1.34f)
        }
    }
}

@Composable
private fun CarCoverPicture(cover: CarCover?, isPlaying: Boolean, onClick: (() -> Unit)?) {
    val bitmap by produceState<ImageBitmap?>(null, cover) {
        value = cover?.let { withContext(Dispatchers.Default) { TrackTags.decode(it.bytes, COVER_PX) } }
    }
    val scale = animateFloatAsState(if (isPlaying) 1f else 0.95f, tween(MODE_MS), label = "carCover")
    val shape = RoundedCornerShape(16.dp)
    val interaction = remember { MutableInteractionSource() }
    Box(
        Modifier
            .aspectRatio(1f, matchHeightConstraintsFirst = true)
            .graphicsLayer {
                scaleX = scale.value
                scaleY = scale.value
            }
            .shadow(24.dp, shape)
            .background(DialogDark)
            .border(1.dp, BorderHighlight, shape)
            .then(
                if (onClick == null) Modifier
                else Modifier.clickable(interaction, indication = null, onClickLabel = stringResource(R.string.cd_car_lyrics), role = Role.Button, onClick = onClick),
            ),
    ) {
        Crossfade(bitmap, animationSpec = tween(260), label = "carCoverPicture") { picture ->
            if (picture != null) {
                Image(picture, contentDescription = null, contentScale = ContentScale.Crop, modifier = Modifier.fillMaxSize())
            } else if (cover == null) {
                SpinningAsciiCd(Modifier.fillMaxSize().padding(20.dp))
            }
        }
    }
}

@Composable
internal fun CarIconButton(icon: ImageVector, description: String, isOn: Boolean, enabled: Boolean = true, onClick: () -> Unit) {
    val interaction = remember { MutableInteractionSource() }
    val accent = LocalPlayerAccent.current
    Box(
        Modifier
            .size(CarTouch)
            .clickable(interaction, indication = null, enabled = enabled, role = Role.Button, onClick = onClick),
        contentAlignment = Alignment.Center,
    ) {
        Box(
            Modifier
                .pressScale(interaction)
                .size(46.dp)
                .clip(CircleShape)
                // Dark, because the lyrics and the light of the cover are behind it
                .background(BgDark.copy(alpha = 0.6f))
                .background(if (isOn) accent.copy(alpha = 0.18f) else Color(0x14FFFFFF))
                .border(1.dp, if (isOn) accent.copy(alpha = 0.6f) else BorderSubtle, CircleShape),
            contentAlignment = Alignment.Center,
        ) {
            val tint = if (isOn) accent else FgNormal
            Icon(icon, description, tint = if (enabled) tint else FgMuted.copy(alpha = 0.4f), modifier = Modifier.size(24.dp))
        }
    }
}

/** Moves the lyrics against the sound, which Bluetooth brings later than the phone plays it. */
@Composable
private fun TimingPanel(latencyMs: Int, onChange: (Int) -> Unit) {
    val shape = RoundedCornerShape(14.dp)
    Column(
        Modifier
            .padding(top = 4.dp)
            .width(300.dp)
            .clip(shape)
            .background(DialogDark)
            .border(1.dp, BorderHighlight, shape)
            .padding(12.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            CarKey(signedMs(-CAR_LATENCY_STEP_MS), Modifier.width(84.dp), enabled = latencyMs > -CAR_LATENCY_MAX_MS) { onChange(-CAR_LATENCY_STEP_MS) }
            Text(
                text = "${signedMs(latencyMs)} ms",
                color = FgBright,
                fontSize = 18.sp,
                fontFamily = JetBrainsMono,
                fontWeight = FontWeight.SemiBold,
                textAlign = TextAlign.Center,
                maxLines = 1,
                modifier = Modifier.weight(1f),
            )
            CarKey(signedMs(CAR_LATENCY_STEP_MS), Modifier.width(84.dp), enabled = latencyMs < CAR_LATENCY_MAX_MS) { onChange(CAR_LATENCY_STEP_MS) }
        }
        Spacer(Modifier.height(8.dp))
        Text(stringResource(R.string.car_timing_hint), color = FgMuted, fontSize = 13.sp, textAlign = TextAlign.Center)
    }
}

/** "−250", "0" or "+50", with a real minus sign. */
internal fun signedMs(ms: Int): String = when {
    ms < 0 -> "−${-ms}"
    ms > 0 -> "+$ms"
    else -> "0"
}

@Composable
private fun ReconnectingPill(modifier: Modifier) {
    Box(
        modifier
            .clip(CircleShape)
            .background(BgDark.copy(alpha = 0.8f))
            .border(1.dp, BorderHighlight, CircleShape)
            .padding(horizontal = 14.dp, vertical = 8.dp),
    ) { Text(stringResource(R.string.car_reconnecting), color = FgNormal, fontSize = 13.sp, fontWeight = FontWeight.SemiBold) }
}
