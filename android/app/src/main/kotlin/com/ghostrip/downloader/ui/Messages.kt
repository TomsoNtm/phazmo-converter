package com.ghostrip.downloader.ui

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutVertically
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.ghostrip.downloader.R
import com.ghostrip.downloader.ui.theme.BorderHighlight
import com.ghostrip.downloader.ui.theme.FgBright
import kotlinx.coroutines.delay

private const val SHORT_MS = 2_600L
private const val WITH_UNDO_MS = 6_000L

internal class UiMessage(val text: String, val onUndo: (() -> Unit)?)

/** One short line about what has just happened, with a way back where there is one. For the main thread. */
internal object UiMessages {
    var current by mutableStateOf<UiMessage?>(null)
        private set

    fun show(text: String, onUndo: (() -> Unit)? = null) {
        current = UiMessage(text, onUndo)
    }

    fun clear(message: UiMessage? = current) {
        if (current === message) current = null
    }
}

/** A sheet is a window of its own, so it needs its own host for the messages that come up while it is open. */
@Composable
internal fun MessageHost(modifier: Modifier = Modifier) {
    val message = UiMessages.current
    LaunchedEffect(message) {
        if (message == null) return@LaunchedEffect
        delay(if (message.onUndo != null) WITH_UNDO_MS else SHORT_MS)
        UiMessages.clear(message)
    }
    val shown = rememberLast(message)
    AnimatedVisibility(
        visible = message != null,
        enter = fadeIn() + slideInVertically { it / 2 },
        exit = fadeOut() + slideOutVertically { it / 2 },
        modifier = modifier.padding(horizontal = 16.dp),
    ) {
        if (shown == null) return@AnimatedVisibility
        val shape = RoundedCornerShape(14.dp)
        Row(
            Modifier
                .clip(shape)
                .background(Color(0xFF2B2933))
                .border(1.dp, BorderHighlight, shape)
                .heightIn(min = 48.dp)
                .padding(start = 18.dp, end = if (shown.onUndo != null) 6.dp else 18.dp)
                .semantics { liveRegion = LiveRegionMode.Polite },
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(
                text = shown.text,
                color = FgBright,
                fontSize = 14.sp,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f, fill = false).padding(vertical = 8.dp),
            )
            shown.onUndo?.let { undo ->
                TextAction(stringResource(R.string.btn_undo), onClick = {
                    UiMessages.clear(shown)
                    undo()
                }, modifier = Modifier.padding(start = 6.dp))
            }
        }
    }
}
