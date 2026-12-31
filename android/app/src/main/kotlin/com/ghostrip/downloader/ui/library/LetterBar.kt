package com.ghostrip.downloader.ui.library

import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.drag
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.ghostrip.downloader.data.ALPHABET
import com.ghostrip.downloader.data.indexOfLetter
import com.ghostrip.downloader.ui.theme.AccentOnOrange
import com.ghostrip.downloader.ui.theme.AccentOrange
import com.ghostrip.downloader.ui.theme.FgMuted
import kotlin.math.roundToInt

/** A list that fits on a few screens needs no letters. */
internal const val LETTERS_FROM = 60
internal val LETTER_BAR_WIDTH = 26.dp

/** The alphabet on the edge of a long list. The finger goes over it, and the list follows. */
@Composable
internal fun BoxScope.LetterBar(letters: List<Char>, list: LazyListState, firstRow: Int) {
    val current by remember(letters, list, firstRow) {
        derivedStateOf { letters.getOrNull((list.firstVisibleItemIndex - firstRow).coerceAtLeast(0)) }
    }
    var held by remember { mutableStateOf<Char?>(null) }
    var fingerY by remember { mutableFloatStateOf(0f) }
    val haptics = LocalHapticFeedback.current
    val rows by rememberUpdatedState(letters)
    LaunchedEffect(held) {
        val letter = held ?: return@LaunchedEffect
        haptics.performHapticFeedback(HapticFeedbackType.TextHandleMove)
        if (rows.isNotEmpty()) list.scrollToItem(firstRow + indexOfLetter(rows, letter))
    }
    Column(
        Modifier
            .align(Alignment.CenterEnd)
            .fillMaxHeight()
            .padding(top = 8.dp, bottom = UNDER_PLAYER)
            .width(LETTER_BAR_WIDTH)
            .pointerInput(Unit) {
                awaitEachGesture {
                    fun hold(y: Float) {
                        fingerY = y
                        held = ALPHABET[(y / size.height * ALPHABET.length).toInt().coerceIn(ALPHABET.indices)]
                    }
                    val down = awaitFirstDown()
                    down.consume()
                    hold(down.position.y)
                    drag(down.id) {
                        it.consume()
                        hold(it.position.y)
                    }
                    held = null
                }
            }
            // A screen reader goes through the rows, or through the search
            .clearAndSetSemantics {},
        verticalArrangement = Arrangement.SpaceBetween,
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        // Its size follows the screen, not the size of the text: all letters have to fit
        val textSize = with(LocalDensity.current) { 10.dp.toSp() }
        ALPHABET.forEach { letter ->
            val isCurrent = letter == (held ?: current)
            Text(
                text = letter.toString(),
                color = if (isCurrent) AccentOrange else FgMuted,
                fontSize = textSize,
                lineHeight = textSize,
                fontWeight = if (isCurrent) FontWeight.Bold else FontWeight.Medium,
            )
        }
    }
    held?.let { letter ->
        Box(
            Modifier
                .align(Alignment.TopEnd)
                .offset { IntOffset(-44.dp.roundToPx(), (fingerY - 20.dp.toPx()).roundToInt().coerceAtLeast(0)) }
                .size(60.dp)
                .clip(RoundedCornerShape(topStart = 30.dp, topEnd = 30.dp, bottomEnd = 6.dp, bottomStart = 30.dp))
                .background(AccentOrange)
                .clearAndSetSemantics {},
            contentAlignment = Alignment.Center,
        ) { Text(letter.toString(), color = AccentOnOrange, fontSize = 26.sp, fontWeight = FontWeight.Bold) }
    }
}
