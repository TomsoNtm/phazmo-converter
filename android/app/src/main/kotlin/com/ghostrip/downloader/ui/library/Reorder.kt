package com.ghostrip.downloader.ui.library

import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.detectDragGestures
import androidx.compose.foundation.gestures.scrollBy
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyListItemInfo
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material3.Icon
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.compose.ui.zIndex
import com.ghostrip.downloader.R
import com.ghostrip.downloader.ui.DragHandle
import com.ghostrip.downloader.ui.theme.FgMuted
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch

/**
 * Moves the rows of a list by a handle. Works with the keys of the rows, so other rows may stand between them.
 * The list itself belongs to the caller, who changes it in [onMove] and keeps the result in [onDrop].
 */
@Stable
internal class ReorderState(
    val list: LazyListState,
    private val scope: CoroutineScope,
    private val edgePx: Float,
    private val canPass: (moved: Any, other: Any) -> Boolean,
    private val onMove: (moved: Any, to: Any) -> Unit,
    private val onDrop: (moved: Any) -> Unit,
) {
    var movedKey by mutableStateOf<Any?>(null)
        private set

    /** Where the upper edge of the moved row is on the screen, whatever place it has in the list. */
    private var top by mutableFloatStateOf(0f)
    private var scrolling: Job? = null

    private fun row(key: Any?): LazyListItemInfo? = list.layoutInfo.visibleItemsInfo.firstOrNull { it.key == key }

    fun offsetOf(key: Any): Float = if (key == movedKey) row(key)?.let { top - it.offset } ?: 0f else 0f

    fun start(key: Any) {
        top = (row(key) ?: return).offset.toFloat()
        movedKey = key
        scrolling = scope.launch {
            while (true) {
                withFrameNanos { }
                scrollAtTheEdge()
            }
        }
    }

    fun drag(delta: Float) {
        if (movedKey == null) return
        top += delta
        pass()
    }

    private suspend fun scrollAtTheEdge() {
        val height = row(movedKey)?.size ?: return
        val layout = list.layoutInfo
        val above = layout.viewportStartOffset + edgePx - top
        val below = top + height - (layout.viewportEndOffset - layout.afterContentPadding - edgePx)
        val step = when {
            above > 0f -> -above
            below > 0f -> below
            else -> return
        }
        if (list.scrollBy(step.coerceIn(-edgePx, edgePx) * SCROLL_PART) != 0f) pass()
    }

    private fun pass() {
        val moved = movedKey ?: return
        val own = row(moved) ?: return
        val middle = top + own.size / 2f
        val other = list.layoutInfo.visibleItemsInfo.firstOrNull {
            it.key != moved && middle >= it.offset && middle < it.offset + it.size && canPass(moved, it.key)
        } ?: return
        // The list holds on to its first row, and would run after it
        if (own.index == list.firstVisibleItemIndex || other.index == list.firstVisibleItemIndex) {
            list.requestScrollToItem(list.firstVisibleItemIndex, list.firstVisibleItemScrollOffset)
        }
        onMove(moved, other.key)
    }

    fun end() {
        scrolling?.cancel()
        movedKey?.let(onDrop)
        movedKey = null
    }

    private companion object {
        /** How much of the way over the edge the list scrolls in one frame. */
        const val SCROLL_PART = 0.18f
    }
}

@Composable
internal fun rememberReorderState(
    list: LazyListState,
    canPass: (moved: Any, other: Any) -> Boolean = { _, _ -> true },
    onMove: (moved: Any, to: Any) -> Unit,
    onDrop: (moved: Any) -> Unit,
): ReorderState {
    val scope = rememberCoroutineScope()
    val edge = with(LocalDensity.current) { 48.dp.toPx() }
    val pass by rememberUpdatedState(canPass)
    val move by rememberUpdatedState(onMove)
    val drop by rememberUpdatedState(onDrop)
    return remember(list) { ReorderState(list, scope, edge, { a, b -> pass(a, b) }, { a, b -> move(a, b) }, { drop(it) }) }
}

/** Lifts the row that is being moved over the other ones. */
internal fun Modifier.movedBy(state: ReorderState, key: Any): Modifier =
    zIndex(if (state.movedKey == key) 1f else 0f).graphicsLayer { translationY = state.offsetOf(key) }

/** The handle at the end of a row. A screen reader gets two actions instead of the drag; null where there is nowhere to go. */
@Composable
internal fun ReorderHandle(state: ReorderState, key: Any, title: String, onUp: (() -> Unit)?, onDown: (() -> Unit)?) {
    val haptics = LocalHapticFeedback.current
    val description = stringResource(R.string.cd_move, title)
    val up = stringResource(R.string.cd_move_up)
    val down = stringResource(R.string.cd_move_down)
    Box(
        Modifier
            .size(48.dp)
            .pointerInput(state, key) {
                detectDragGestures(
                    onDragStart = {
                        haptics.performHapticFeedback(HapticFeedbackType.LongPress)
                        state.start(key)
                    },
                    onDragEnd = state::end,
                    onDragCancel = state::end,
                ) { change, amount ->
                    change.consume()
                    state.drag(amount.y)
                }
            }
            .semantics {
                contentDescription = description
                customActions = listOfNotNull(
                    onUp?.let { CustomAccessibilityAction(up) { it(); true } },
                    onDown?.let { CustomAccessibilityAction(down) { it(); true } },
                )
            },
        contentAlignment = Alignment.Center,
    ) {
        Icon(Icons.Rounded.DragHandle, contentDescription = null, tint = FgMuted, modifier = Modifier.size(24.dp))
    }
}

/** The list with [moved] in the place of [to]. */
internal fun <T> List<T>.movedTo(moved: T, to: T): List<T> {
    val target = indexOf(to)
    if (target < 0 || moved !in this) return this
    return (this - moved).toMutableList().also { it.add(target, moved) }
}

/** The row in the hand lies on a surface of its own, so that the ones below do not show through. */
internal fun Modifier.movedLook(isMoved: Boolean): Modifier = if (isMoved) clip(RoundedCornerShape(10.dp)).background(LiftedRow) else this

private val LiftedRow = Color(0xFF2B2933)
