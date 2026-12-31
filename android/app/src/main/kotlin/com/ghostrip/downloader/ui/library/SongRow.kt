package com.ghostrip.downloader.ui.library

import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.spring
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.gestures.Orientation
import androidx.compose.foundation.gestures.draggable
import androidx.compose.foundation.gestures.rememberDraggableState
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Check
import androidx.compose.material.icons.rounded.MoreVert
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.ghostrip.downloader.R
import com.ghostrip.downloader.data.Song
import com.ghostrip.downloader.ui.IconAction
import com.ghostrip.downloader.ui.Queue
import com.ghostrip.downloader.ui.main.formatTime
import com.ghostrip.downloader.ui.theme.AccentOnOrange
import com.ghostrip.downloader.ui.theme.AccentOrange
import com.ghostrip.downloader.ui.theme.AccentOrangeSoft
import com.ghostrip.downloader.ui.theme.BgDark
import com.ghostrip.downloader.ui.theme.FgBright
import com.ghostrip.downloader.ui.theme.FgMuted
import com.ghostrip.downloader.ui.theme.Inter
import kotlinx.coroutines.launch

/** How far a row has to be pulled aside to go to the queue. */
private val QUEUE_DISTANCE = 84.dp

/** The place for a list under the small player, which lies over it. */
internal val UNDER_PLAYER = 92.dp

/** Title and artist, the same in every row of the library. */
@Composable
internal fun RowTexts(title: String, subtitle: String?, modifier: Modifier = Modifier, titleColor: Color = FgBright, titleLines: Int = 1) {
    Column(modifier) {
        Text(title, color = titleColor, fontSize = 15.sp, fontWeight = FontWeight.SemiBold, lineHeight = if (titleLines > 1) 18.sp else 20.sp, maxLines = titleLines, overflow = TextOverflow.Ellipsis)
        if (!subtitle.isNullOrEmpty()) {
            Text(subtitle, color = FgMuted, fontSize = 13.sp, lineHeight = 18.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
    }
}

/**
 * Cover, title, artist, length and a menu. A tap plays, a long press starts to pick, a pull to the right puts the song
 * into the queue.
 */
@OptIn(ExperimentalFoundationApi::class)
@Composable
internal fun SongRow(
    song: Song,
    isCurrent: Boolean,
    onClick: () -> Unit,
    onMenu: () -> Unit,
    modifier: Modifier = Modifier,
    /** Whether the row is picked; null while nothing is being picked. */
    isSelected: Boolean? = null,
    onLongClick: (() -> Unit)? = null,
    onQueue: (() -> Unit)? = null,
    /** The place on an album, shown instead of the cover. */
    number: Int? = null,
    subtitle: String? = song.artist,
    /** Room for the letters on the edge. */
    endPadding: Dp = 0.dp,
) {
    val haptics = LocalHapticFeedback.current
    val addToQueue = stringResource(R.string.menu_add_to_queue)
    val nowPlaying = stringResource(R.string.cd_now_playing)
    SwipeToQueue(onQueue.takeIf { isSelected == null }, modifier) { swipe ->
        Row(
            modifier = swipe
                .fillMaxWidth()
                .background(if (isSelected == true) AccentOrangeSoft else Color.Transparent)
                .combinedClickable(
                    onLongClick = onLongClick?.let {
                        {
                            haptics.performHapticFeedback(HapticFeedbackType.LongPress)
                            it()
                        }
                    },
                    onLongClickLabel = stringResource(R.string.menu_select),
                    onClick = onClick,
                )
                .semantics {
                    if (isSelected != null) selected = isSelected
                    if (isCurrent) stateDescription = nowPlaying
                    if (onQueue != null) customActions = listOf(CustomAccessibilityAction(addToQueue) { onQueue(); true })
                }
                .heightIn(min = 58.dp)
                .padding(start = 16.dp, end = 4.dp + endPadding, top = 6.dp, bottom = 6.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            if (number != null) {
                Text(number.toString(), color = if (isCurrent) AccentOrange else FgMuted, fontSize = 15.sp, textAlign = TextAlign.Center, style = Digits, modifier = Modifier.width(28.dp))
            } else {
                SongCover(song, 44.dp)
            }
            Spacer(Modifier.width(12.dp))
            RowTexts(song.title, subtitle, Modifier.weight(1f), titleColor = if (isCurrent) AccentOrange else FgBright)
            if (isSelected != null) {
                Tick(isSelected)
            } else {
                if (song.info.durationMs > 0) {
                    Text(formatTime(song.info.durationMs), color = FgMuted, fontSize = 13.sp, style = Digits, modifier = Modifier.padding(start = 10.dp))
                }
                IconAction(Icons.Rounded.MoreVert, stringResource(R.string.cd_song_menu, song.title), onMenu, iconSize = 20.dp)
            }
        }
    }
}

private val Digits = TextStyle(fontFamily = Inter, fontFeatureSettings = "tnum")

@Composable
private fun Tick(isOn: Boolean) {
    Box(
        Modifier
            .padding(horizontal = 14.dp)
            .size(24.dp)
            .clip(CircleShape)
            .then(if (isOn) Modifier.background(AccentOrange) else Modifier.border(2.dp, FgMuted.copy(alpha = 0.6f), CircleShape)),
        contentAlignment = Alignment.Center,
    ) {
        if (isOn) Icon(Icons.Rounded.Check, contentDescription = null, tint = AccentOnOrange, modifier = Modifier.size(17.dp))
    }
}

/** The row slides to the right over a label that says what will happen. */
@Composable
private fun SwipeToQueue(onQueue: (() -> Unit)?, modifier: Modifier, row: @Composable (Modifier) -> Unit) {
    if (onQueue == null) return Box(modifier) { row(Modifier) }
    val offset = remember { Animatable(0f) }
    var pulled by remember { mutableFloatStateOf(0f) }
    val scope = rememberCoroutineScope()
    val haptics = LocalHapticFeedback.current
    val threshold = with(LocalDensity.current) { QUEUE_DISTANCE.toPx() }
    Box(
        modifier.draggable(
            state = rememberDraggableState { delta ->
                val before = pulled
                pulled = (pulled + delta).coerceAtLeast(0f)
                if (before < threshold && pulled >= threshold) haptics.performHapticFeedback(HapticFeedbackType.LongPress)
                // Past the point where it counts the row gets heavy
                scope.launch { offset.snapTo(if (pulled > threshold) threshold + (pulled - threshold) * 0.25f else pulled) }
            },
            orientation = Orientation.Horizontal,
            onDragStarted = { pulled = 0f },
            onDragStopped = {
                if (pulled >= threshold) onQueue()
                pulled = 0f
                scope.launch { offset.animateTo(0f, spring(stiffness = 500f)) }
            },
        ),
    ) {
        val isPulled = pulled > 0f || offset.isRunning
        if (isPulled) {
            Row(
                Modifier.matchParentSize().background(AccentOrangeSoft).padding(start = 18.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Icon(Icons.Rounded.Queue, contentDescription = null, tint = AccentOrange, modifier = Modifier.size(22.dp))
                Spacer(Modifier.width(8.dp))
                Text(stringResource(R.string.swipe_to_queue), color = AccentOrange, fontSize = 14.sp, fontWeight = FontWeight.SemiBold)
            }
        }
        row(Modifier.graphicsLayer { translationX = offset.value }.then(if (isPulled) Modifier.background(BgDark) else Modifier))
    }
}
