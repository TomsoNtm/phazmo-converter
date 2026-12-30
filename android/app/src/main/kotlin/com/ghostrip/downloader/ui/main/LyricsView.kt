package com.ghostrip.downloader.ui.main

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutVertically
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.DragInteraction
import androidx.compose.foundation.interaction.MutableInteractionSource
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
import androidx.compose.foundation.lazy.LazyListState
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
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.graphics.BlendMode
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.CompositingStrategy
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.clipRect
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.text.drawText
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.ghostrip.downloader.R
import com.ghostrip.downloader.data.LrcWord
import com.ghostrip.downloader.data.LyricLine
import com.ghostrip.downloader.data.Lyrics
import com.ghostrip.downloader.data.TrackTags
import com.ghostrip.downloader.data.lineSoonAt
import com.ghostrip.downloader.data.wordProgress
import com.ghostrip.downloader.ui.ChevronDown
import com.ghostrip.downloader.ui.Lyrics
import com.ghostrip.downloader.ui.pressScale
import com.ghostrip.downloader.ui.theme.AccentOnOrange
import com.ghostrip.downloader.ui.theme.BorderSubtle
import com.ghostrip.downloader.ui.theme.FgBright
import com.ghostrip.downloader.ui.theme.FgMuted
import com.ghostrip.downloader.ui.theme.FgNormal
import java.io.IOException

/** The line stands out a moment before it is sung. */
private const val LEAD_MS = 200L

/** The soft edge of a word that is being filled, as a part of its width. */
private const val WORD_EDGE = 0.1f

/** Words of the sung line that are still to come. */
private val UnsungWord = FgBright.copy(alpha = 0.42f)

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
            val lines = Lyrics.find(context, item.uri, track, durationMs)
            LyricsState(if (lines != null) LyricsStatus.FOUND else LyricsStatus.NONE, lines.orEmpty(), retry)
        } catch (_: IOException) {
            LyricsState(LyricsStatus.NO_ANSWER, emptyList(), retry)
        }
    }
    return state
}

/**
 * Follows the song; a tap on a line jumps to it. Scrolling by hand starts [isReading]: the list then stays where
 * the user left it, until the button at the bottom or a tap on a line brings it back to the song.
 */
@Composable
internal fun LyricsView(
    lines: List<LyricLine>,
    player: InAppPlayer,
    isShown: Boolean,
    isReading: Boolean,
    onReadingChange: (Boolean) -> Unit,
    modifier: Modifier,
) {
    val isTimed = lines.first().ms != null
    val position = remember(lines) { mutableLongStateOf(player.currentPositionMs) }
    val active by remember(lines) { derivedStateOf { lineSoonAt(lines, position.longValue, LEAD_MS) } }
    val list = rememberLazyListState()
    val reportReading by rememberUpdatedState(onReadingChange)

    // Every frame, but only while a song with timed words plays and the words can be seen
    val hasWordSync = remember(lines) { lines.any { it.words != null } }
    val runsWords = hasWordSync && isShown && player.isPlaying
    LaunchedEffect(lines, runsWords) {
        if (runsWords) {
            while (true) withFrameNanos { position.longValue = player.smoothPositionMs }
        } else {
            snapshotFlow { player.currentPositionMs }.collect { position.longValue = it }
        }
    }

    LaunchedEffect(list, isTimed) {
        if (isTimed) list.interactionSource.interactions.collect { if (it is DragInteraction.Start) reportReading(true) }
    }
    LaunchedEffect(lines) { list.scrollToItem(active.coerceAtLeast(0)) }
    LaunchedEffect(active, isReading) {
        if (isTimed && !isReading) list.animateScrollToItem(active.coerceAtLeast(0))
    }

    Box(modifier) {
        LyricsList(lines, list, active, isTimed, isReading, position::longValue) { line ->
            onReadingChange(false)
            line.ms?.let(player::seekTo)
            position.longValue = player.currentPositionMs
        }
        AnimatedVisibility(
            visible = isReading,
            enter = fadeIn(tween(ENTER_MS)) + slideInVertically(tween(ENTER_MS)) { it / 2 },
            exit = fadeOut(tween(EXIT_MS)) + slideOutVertically(tween(EXIT_MS)) { it / 2 },
            modifier = Modifier.align(Alignment.BottomCenter),
        ) {
            val isAbove by remember(lines) { derivedStateOf { active < list.firstVisibleItemIndex } }
            SyncButton(isAbove) { onReadingChange(false) }
        }
    }
}

/** Back to the line that is sung now; the arrow shows where it is. */
@Composable
private fun SyncButton(isAbove: Boolean, onClick: () -> Unit) {
    val turn by animateFloatAsState(if (isAbove) 180f else 0f, tween(ENTER_MS), label = "syncArrow")
    val interactionSource = remember { MutableInteractionSource() }
    Box(
        modifier = Modifier
            .height(48.dp)
            .clickable(interactionSource, indication = null, role = Role.Button, onClick = onClick),
        contentAlignment = Alignment.Center,
    ) {
        Row(
            modifier = Modifier
                .pressScale(interactionSource)
                .clip(CircleShape)
                .background(LocalPlayerAccent.current)
                .padding(start = 12.dp, end = 16.dp, top = 8.dp, bottom = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Icon(
                imageVector = Icons.Rounded.ChevronDown,
                contentDescription = null,
                tint = AccentOnOrange,
                modifier = Modifier
                    .size(18.dp)
                    .graphicsLayer { rotationZ = turn },
            )
            Spacer(Modifier.width(6.dp))
            Text(stringResource(R.string.lyrics_sync), color = AccentOnOrange, fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
        }
    }
}

@Composable
private fun LyricsList(
    lines: List<LyricLine>,
    list: LazyListState,
    active: Int,
    isTimed: Boolean,
    isReading: Boolean,
    positionMs: () -> Long,
    onLineClick: (LyricLine) -> Unit,
) {
    // The text ends above the button that is there while the user reads
    val end = animateFloatAsState(if (isReading) 0.13f else 0f, tween(ENTER_MS), label = "lyricsEnd")
    BoxWithConstraints(
        Modifier
            .fillMaxSize()
            .graphicsLayer { compositingStrategy = CompositingStrategy.Offscreen }
            .drawWithContent {
                drawContent()
                val fade = Brush.verticalGradient(0f to Color.Transparent, 0.14f to Color.Black, 0.86f - end.value to Color.Black, 1f - end.value to Color.Transparent)
                drawRect(fade, blendMode = BlendMode.DstIn)
            },
    ) {
        // The first visible place of the list is where the sung line stands
        // and it must not move when the title makes room for more lines, so the smaller height counts
        val smallest = remember(maxWidth) { floatArrayOf(Float.MAX_VALUE) }
        smallest[0] = minOf(smallest[0], maxHeight.value)
        val top = smallest[0].dp * 0.36f
        val padding = if (isTimed) PaddingValues(top = top, bottom = maxHeight * 0.92f - top) else PaddingValues(vertical = maxHeight * 0.12f)
        LazyColumn(Modifier.fillMaxSize(), state = list, contentPadding = padding) {
            itemsIndexed(lines) { index, line ->
                if (isTimed) {
                    TimedLine(line, isActive = index == active, positionMs) { onLineClick(line) }
                } else {
                    Text(line.text, color = FgBright, fontSize = 17.sp, lineHeight = 26.sp, modifier = Modifier.fillMaxWidth())
                }
            }
        }
    }
}

@Composable
private fun TimedLine(line: LyricLine, isActive: Boolean, positionMs: () -> Long, onClick: () -> Unit) {
    val activeColor = if (line.words != null) UnsungWord else FgBright
    val color by animateColorAsState(if (isActive) activeColor else FgMuted.copy(alpha = 0.7f), tween(200), label = "lyricLine")
    val wordsAlpha = animateFloatAsState(if (isActive && line.words != null) 1f else 0f, tween(200), label = "lyricWords")
    var layout by remember(line) { mutableStateOf<WordsLayout?>(null) }
    Text(
        text = line.text.ifEmpty { "♪" },
        onTextLayout = { result -> layout = line.words?.let { WordsLayout(result, it) } },
        color = color,
        fontSize = 22.sp,
        lineHeight = 29.sp,
        fontWeight = FontWeight.Bold,
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(8.dp))
            .clickable(onClick = onClick)
            .padding(vertical = 9.dp)
            .drawWithContent {
                drawContent()
                // Read here, so that a frame only draws the sung line again
                if (wordsAlpha.value > 0f) layout?.let { drawSungWords(it, positionMs(), wordsAlpha.value) }
            },
    )
}

/** Where the words of a line stand. One that goes on in the next row has more than one part. */
private class WordsLayout(val text: TextLayoutResult, val words: List<LrcWord>) {
    val parts: List<List<Rect>>

    init {
        var start = 0
        parts = words.map { word ->
            val end = start + word.text.trimEnd().length
            val rows = text.getLineForOffset(start)..text.getLineForOffset(end - 1)
            val rects = rows.map { row ->
                val inRow = text.getPathForRange(maxOf(start, text.getLineStart(row)), minOf(end, text.getLineEnd(row))).getBounds()
                Rect(inRow.left, text.getLineTop(row), inRow.right, text.getLineBottom(row))
            }
            start += word.text.length
            rects
        }
    }
}

/** Fills the words from the left, with a soft edge, over the dim text. */
private fun DrawScope.drawSungWords(layout: WordsLayout, ms: Long, alpha: Float) {
    if (layout.words.last().endMs <= ms) return drawText(layout.text, Color.White, alpha = alpha)
    layout.words.forEachIndexed { i, word ->
        val progress = wordProgress(word, ms)
        if (progress == 0f) return@forEachIndexed
        val parts = layout.parts[i]
        val width = parts.fold(0f) { sum, part -> sum + part.width }
        val softness = width * WORD_EDGE
        val filled = (width + softness) * progress
        var before = 0f
        for (part in parts) {
            val edge = part.left + filled - before
            before += part.width
            if (edge <= part.left) break
            clipRect(part.left, part.top, minOf(part.right, edge), part.bottom) {
                if (edge - softness >= part.right) {
                    drawText(layout.text, Color.White, alpha = alpha)
                } else {
                    drawText(layout.text, Brush.horizontalGradient(listOf(Color.White, Color.White.copy(alpha = 0f)), edge - softness, edge), alpha = alpha)
                }
            }
        }
    }
}

/** Says whether there are lyrics; when there are, it switches between them and the cover. */
@Composable
internal fun LyricsButton(state: LyricsState, isOpen: Boolean, onToggle: () -> Unit) {
    val isOn = state.status == LyricsStatus.FOUND && isOpen
    val accent = LocalPlayerAccent.current
    val color = when {
        isOn -> accent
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
                .background(if (isOn) accent.copy(alpha = 0.14f) else Color(0x14FFFFFF))
                .border(1.dp, if (isOn) accent.copy(alpha = 0.6f) else BorderSubtle, CircleShape)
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
