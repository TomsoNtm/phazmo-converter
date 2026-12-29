package com.ghostrip.downloader.ui.main

import android.os.SystemClock
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.DragInteraction
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.graphics.BlendMode
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.CompositingStrategy
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.ghostrip.downloader.R
import com.ghostrip.downloader.data.LyricLine
import com.ghostrip.downloader.data.Lyrics
import com.ghostrip.downloader.data.TrackTags
import com.ghostrip.downloader.data.lineAt
import com.ghostrip.downloader.ui.Lyrics
import com.ghostrip.downloader.ui.theme.AccentOrange
import com.ghostrip.downloader.ui.theme.AccentOrangeSoft
import com.ghostrip.downloader.ui.theme.BorderSubtle
import com.ghostrip.downloader.ui.theme.FgBright
import com.ghostrip.downloader.ui.theme.FgMuted
import com.ghostrip.downloader.ui.theme.FgNormal
import java.io.IOException

/** The line stands out a moment before it is sung. */
private const val LEAD_MS = 200L

/** After scrolling by hand the list waits this long before it follows the song again. */
private const val READ_MS = 4_000L

internal enum class LyricsStatus { SEARCHING, FOUND, NONE, NO_ANSWER }

/** The lyrics of one track, for the open player. */
internal class LyricsState(val status: LyricsStatus, val lines: List<LyricLine>, val retry: () -> Unit)

/** Null while lyrics are switched off. */
@Composable
internal fun rememberLyrics(item: PlayerItem, durationMs: Long, enabled: Boolean): LyricsState? {
    if (!enabled) return null
    val context = LocalContext.current
    var tries by remember(item) { mutableIntStateOf(0) }
    val retry = { tries++; Unit }
    var state by remember(item) { mutableStateOf(LyricsState(LyricsStatus.SEARCHING, emptyList(), retry)) }
    LaunchedEffect(item, tries) {
        state = LyricsState(LyricsStatus.SEARCHING, emptyList(), retry)
        val track = TrackTags.info(context, item.uri, item.sizeBytes, item.fileName)
        state = try {
            val lines = Lyrics.find(context, track, durationMs)
            LyricsState(if (lines != null) LyricsStatus.FOUND else LyricsStatus.NONE, lines.orEmpty(), retry)
        } catch (_: IOException) {
            LyricsState(LyricsStatus.NO_ANSWER, emptyList(), retry)
        }
    }
    return state
}

/** Follows the song; a tap on a line jumps to it. */
@Composable
internal fun LyricsView(lines: List<LyricLine>, player: InAppPlayer, modifier: Modifier) {
    val isTimed = lines.first().ms != null
    val active by remember(lines) { derivedStateOf { lineAt(lines, player.currentPositionMs + LEAD_MS) } }
    val list = rememberLazyListState()
    var isHeld by remember { mutableStateOf(false) }
    var releasedAt by remember { mutableLongStateOf(-READ_MS) }

    LaunchedEffect(list) {
        list.interactionSource.interactions.collect {
            when (it) {
                is DragInteraction.Start -> isHeld = true
                is DragInteraction.Stop, is DragInteraction.Cancel -> {
                    isHeld = false
                    releasedAt = SystemClock.elapsedRealtime()
                }
            }
        }
    }
    LaunchedEffect(lines) { list.scrollToItem(active.coerceAtLeast(0)) }
    LaunchedEffect(active) {
        if (isTimed && !isHeld && SystemClock.elapsedRealtime() - releasedAt >= READ_MS) list.animateScrollToItem(active.coerceAtLeast(0))
    }

    BoxWithConstraints(
        modifier
            .graphicsLayer { compositingStrategy = CompositingStrategy.Offscreen }
            .drawWithContent {
                drawContent()
                val fade = Brush.verticalGradient(0f to Color.Transparent, 0.14f to Color.Black, 0.86f to Color.Black, 1f to Color.Transparent)
                drawRect(fade, blendMode = BlendMode.DstIn)
            },
    ) {
        // The first visible place of the list is where the sung line stands
        val padding = if (isTimed) PaddingValues(top = maxHeight * 0.36f, bottom = maxHeight * 0.56f) else PaddingValues(vertical = maxHeight * 0.12f)
        LazyColumn(Modifier.fillMaxSize(), state = list, contentPadding = padding) {
            itemsIndexed(lines) { index, line ->
                if (isTimed) {
                    TimedLine(line.text, isActive = index == active) {
                        releasedAt = -READ_MS
                        line.ms?.let(player::seekTo)
                    }
                } else {
                    Text(line.text, color = FgBright, fontSize = 17.sp, lineHeight = 26.sp, modifier = Modifier.fillMaxWidth())
                }
            }
        }
    }
}

@Composable
private fun TimedLine(text: String, isActive: Boolean, onClick: () -> Unit) {
    val color by animateColorAsState(if (isActive) FgBright else FgMuted.copy(alpha = 0.7f), tween(200), label = "lyricLine")
    Text(
        text = text.ifEmpty { "♪" },
        color = color,
        fontSize = 22.sp,
        lineHeight = 29.sp,
        fontWeight = FontWeight.Bold,
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(8.dp))
            .clickable(onClick = onClick)
            .padding(vertical = 9.dp),
    )
}

/** Says whether there are lyrics; when there are, it switches between them and the cover. */
@Composable
internal fun LyricsButton(state: LyricsState, isOpen: Boolean, onToggle: () -> Unit) {
    val isOn = state.status == LyricsStatus.FOUND && isOpen
    val color = when {
        isOn -> AccentOrange
        state.status == LyricsStatus.FOUND || state.status == LyricsStatus.NO_ANSWER -> FgNormal
        else -> FgMuted
    }
    val onClick = when (state.status) {
        LyricsStatus.FOUND -> onToggle
        LyricsStatus.NO_ANSWER -> state.retry
        else -> null
    }
    Box(
        modifier = Modifier
            .height(48.dp)
            .then(if (onClick != null) Modifier.clip(CircleShape).clickable(role = Role.Button, onClick = onClick) else Modifier),
        contentAlignment = Alignment.Center,
    ) {
        Row(
            modifier = Modifier
                .clip(CircleShape)
                .background(if (isOn) AccentOrangeSoft else Color(0x14FFFFFF))
                .border(1.dp, if (isOn) AccentOrange.copy(alpha = 0.6f) else BorderSubtle, CircleShape)
                .padding(horizontal = 12.dp, vertical = 6.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Icon(Icons.Rounded.Lyrics, contentDescription = null, tint = color, modifier = Modifier.size(16.dp))
            Spacer(Modifier.width(6.dp))
            Text(
                text = stringResource(
                    when (state.status) {
                        LyricsStatus.SEARCHING -> R.string.lyrics_searching
                        LyricsStatus.FOUND -> R.string.lyrics
                        LyricsStatus.NONE -> R.string.lyrics_none
                        LyricsStatus.NO_ANSWER -> R.string.lyrics_retry
                    },
                ),
                color = color,
                fontSize = 12.sp,
                fontWeight = FontWeight.SemiBold,
            )
        }
    }
}
