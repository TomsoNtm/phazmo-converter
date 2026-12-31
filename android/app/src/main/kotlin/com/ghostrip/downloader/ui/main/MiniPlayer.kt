package com.ghostrip.downloader.ui.main

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutVertically
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.Orientation
import androidx.compose.foundation.gestures.draggable
import androidx.compose.foundation.gestures.rememberDraggableState
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.layout.boundsInRoot
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.ghostrip.downloader.R
import com.ghostrip.downloader.ui.Pause
import com.ghostrip.downloader.ui.PlayArrow
import com.ghostrip.downloader.ui.SkipNext
import com.ghostrip.downloader.ui.rememberLast
import com.ghostrip.downloader.ui.theme.AccentOrange
import com.ghostrip.downloader.ui.theme.BorderSubtle
import com.ghostrip.downloader.ui.theme.FgBright
import com.ghostrip.downloader.ui.theme.FgMuted
import com.ghostrip.downloader.ui.theme.RaisedDark
import kotlin.math.abs
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch

internal const val ENTER_MS = 220
internal const val EXIT_MS = 160

/** How far the title has to be pulled aside to change the track. */
private val SWIPE_DISTANCE = 72.dp

/** What a swipe over the title does: 1 for the next track, -1 for the one before, 0 for nothing. Only the distance counts. */
internal fun swipeStep(offset: Float, threshold: Float, hasNext: Boolean, hasPrevious: Boolean): Int = when {
    offset <= -threshold && hasNext -> 1
    offset >= threshold && hasPrevious -> -1
    else -> 0
}

/** The corners of the bar; the full player grows out of the same shape. */
internal val BAR_CORNER = 18.dp

/**
 * Floats over the end of the list. A tap anywhere but on the buttons or a pull upwards unfolds the full player.
 * [isHidden] while something else needs its place.
 */
@Composable
internal fun MiniPlayer(player: InAppPlayer, sheet: PlayerSheetState, isHidden: Boolean, modifier: Modifier = Modifier) {
    // Stays on the bar while it goes away
    val item = rememberLast(player.current) ?: return
    val isShown = player.current != null && !isHidden

    AnimatedVisibility(
        visible = isShown,
        enter = slideInVertically(tween(ENTER_MS)) { it } + fadeIn(tween(ENTER_MS)),
        exit = slideOutVertically(tween(EXIT_MS)) { it } + fadeOut(tween(EXIT_MS)),
        modifier = modifier,
    ) {
        val shape = RoundedCornerShape(BAR_CORNER)
        Box(
            modifier = Modifier
                .padding(8.dp)
                .fillMaxWidth()
                .onGloballyPositioned { if (isShown) sheet.bar = it.boundsInRoot() }
                .shadow(12.dp, shape)
                .clip(shape)
                .background(RaisedDark)
                .border(1.dp, BorderSubtle, shape)
                .draggable(
                    state = rememberDraggableState(sheet::dragBy),
                    orientation = Orientation.Vertical,
                    onDragStopped = { velocity -> sheet.release(velocity) },
                )
                .clickable(onClickLabel = stringResource(R.string.cd_open_now_playing), onClick = sheet::open),
        ) {
            Row(
                modifier = Modifier.heightIn(min = 60.dp).padding(start = 9.dp, end = 4.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                TrackThumbnail(
                    uri = item.uri,
                    sizeBytes = item.sizeBytes,
                    size = 42.dp,
                    modifier = Modifier
                        .onGloballyPositioned { if (isShown) sheet.barCover = it.boundsInRoot() }
                        // The full player takes the cover over as soon as it starts to unfold
                        .graphicsLayer { alpha = if (sheet.progress > 0f) 0f else 1f },
                )
                Spacer(Modifier.width(11.dp))
                SwipeableTitle(item, player, Modifier.weight(1f))
                Spacer(Modifier.width(4.dp))
                PlayerButton(
                    icon = if (player.isPlaying) Icons.Rounded.Pause else Icons.Rounded.PlayArrow,
                    description = stringResource(if (player.isPlaying) R.string.cd_pause else R.string.cd_play),
                    onClick = player::togglePlaying,
                )
                PlayerButton(
                    icon = Icons.Rounded.SkipNext,
                    description = stringResource(R.string.cd_next),
                    enabled = player.hasNext,
                    onClick = player::next,
                )
            }
            Box(
                Modifier
                    .align(Alignment.BottomCenter)
                    .padding(horizontal = BAR_CORNER)
                    .fillMaxWidth()
                    .height(2.dp)
                    .drawBehind {
                        drawRect(Color(0x1AFFFFFF))
                        if (player.durationMs > 0) {
                            val part = (player.currentPositionMs.toFloat() / player.durationMs).coerceIn(0f, 1f)
                            drawRect(AccentOrange, size = Size(size.width * part, size.height))
                        }
                    },
            )
        }
    }
}

/** The title and artist. Pulled to the left they give way to the next track, to the right to the one before. */
@Composable
private fun SwipeableTitle(item: PlayerItem, player: InAppPlayer, modifier: Modifier) {
    val info = rememberTrackInfo(item.uri, item.sizeBytes, item.fileName)
    val offset = remember { Animatable(0f) }
    var pulled by remember { mutableFloatStateOf(0f) }
    val scope = rememberCoroutineScope()
    val threshold = with(LocalDensity.current) { SWIPE_DISTANCE.toPx() }

    Box(
        modifier = modifier
            .clipToBounds()
            .draggable(
                state = rememberDraggableState { delta ->
                    pulled += delta
                    val leadsNowhere = if (pulled < 0f) !player.hasNext else !player.hasPrevious
                    scope.launch { offset.snapTo(if (leadsNowhere) pulled * 0.2f else pulled) }
                },
                orientation = Orientation.Horizontal,
                onDragStarted = { pulled = 0f },
                // The speed does not count: a careless flick must not skip a track
                onDragStopped = {
                    val step = swipeStep(pulled, threshold, player.hasNext, player.hasPrevious)
                    scope.launch {
                        if (step != 0) {
                            if (step > 0) player.next() else player.previousTrack()
                            val out = threshold * 3f
                            offset.animateTo(-step * out, tween(120))
                            snapshotFlow { player.isLoading }.first { !it }
                            offset.snapTo(step * threshold)
                        }
                        offset.animateTo(0f, tween(ENTER_MS))
                    }
                },
            ),
    ) {
        Column(
            Modifier
                .fillMaxWidth()
                .graphicsLayer {
                    translationX = offset.value
                    alpha = (1f - abs(offset.value) / (threshold * 2f)).coerceIn(0f, 1f)
                },
        ) {
            Text(
                text = info.title,
                color = FgBright,
                fontSize = 14.sp,
                fontWeight = FontWeight.SemiBold,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            Text(
                text = info.artist.orEmpty(),
                color = FgMuted,
                fontSize = 13.sp,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
    }
}

/** An icon with a touch target of 48 dp. */
@Composable
internal fun PlayerButton(
    icon: ImageVector,
    description: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    tint: Color = FgBright,
    iconSize: Dp = 26.dp,
    size: Dp = 48.dp,
) {
    IconButton(onClick = onClick, enabled = enabled, modifier = modifier.size(size)) {
        Icon(
            imageVector = icon,
            contentDescription = description,
            tint = if (enabled) tint else FgMuted.copy(alpha = 0.4f),
            modifier = Modifier.size(iconSize),
        )
    }
}
