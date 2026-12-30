package com.ghostrip.downloader.ui.main

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.nestedscroll.NestedScrollConnection
import androidx.compose.ui.input.nestedscroll.NestedScrollSource
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Velocity
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.ghostrip.downloader.R
import com.ghostrip.downloader.ui.SectionLabel
import com.ghostrip.downloader.ui.theme.BorderHighlight
import com.ghostrip.downloader.ui.theme.DialogDark
import com.ghostrip.downloader.ui.theme.FgBright
import com.ghostrip.downloader.ui.theme.FgMuted
import com.ghostrip.downloader.ui.theme.FgNormal
import com.ghostrip.downloader.ui.theme.JetBrainsMono

/** The tracks in the order they will play, over the full player. A tap plays one and leaves the queue as it is. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun QueueSheet(player: InAppPlayer, onClose: () -> Unit) {
    val queue = player.queue ?: return
    ModalBottomSheet(
        onDismissRequest = onClose,
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        shape = RoundedCornerShape(topStart = 20.dp, topEnd = 20.dp),
        containerColor = DialogDark,
        dragHandle = { SheetHandle() },
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(start = 20.dp, end = 20.dp, top = 4.dp, bottom = 10.dp),
            horizontalArrangement = Arrangement.SpaceBetween,
        ) {
            SectionLabel(stringResource(R.string.queue_title), color = FgNormal)
            Text("${queue.position + 1} / ${queue.items.size}", color = FgMuted, fontSize = 12.sp, fontFamily = JetBrainsMono)
        }
        // Opens at the current track; the ones that played before it are above
        val list = rememberLazyListState(queue.position)
        LazyColumn(
            state = list,
            // All of the list is on the screen, so the current track is in sight even at the end of the queue
            modifier = Modifier
                .heightIn(max = (LocalConfiguration.current.screenHeightDp * 0.6f).dp)
                .nestedScroll(KeepSheetOpen),
            contentPadding = PaddingValues(start = 8.dp, end = 8.dp, bottom = 16.dp),
        ) {
            itemsIndexed(queue.inOrder) { position, item ->
                QueueRow(item, isCurrent = position == queue.position, isPlaying = player.isPlaying) { player.jumpTo(position) }
            }
        }
    }
}

@Composable
internal fun SheetHandle() {
    Box(
        Modifier
            .padding(vertical = 10.dp)
            .size(width = 36.dp, height = 4.dp)
            .clip(RoundedCornerShape(2.dp))
            .background(BorderHighlight),
    )
}

/** Scrolling up stops at the first row. The sheet itself is pulled down by its header. */
internal object KeepSheetOpen : NestedScrollConnection {
    override fun onPostScroll(consumed: Offset, available: Offset, source: NestedScrollSource): Offset =
        Offset(0f, available.y.coerceAtLeast(0f))

    override suspend fun onPostFling(consumed: Velocity, available: Velocity): Velocity = available
}

@Composable
private fun QueueRow(item: PlayerItem, isCurrent: Boolean, isPlaying: Boolean, onClick: () -> Unit) {
    val info = rememberTrackInfo(item.uri, item.sizeBytes, item.fileName)
    val accent = LocalPlayerAccent.current
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(10.dp))
            .background(if (isCurrent) accent.copy(alpha = 0.12f) else Color.Transparent)
            .clickable(onClick = onClick)
            .padding(horizontal = 12.dp, vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        TrackThumbnail(item.uri, item.sizeBytes, 44.dp)
        Spacer(Modifier.width(12.dp))
        Column(Modifier.weight(1f)) {
            Text(
                text = info.title,
                color = if (isCurrent) accent else FgBright,
                fontSize = 15.sp,
                fontWeight = FontWeight.SemiBold,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            info.artist?.let { Text(it, color = FgMuted, fontSize = 13.sp, maxLines = 1, overflow = TextOverflow.Ellipsis) }
        }
        if (isCurrent) {
            Spacer(Modifier.width(12.dp))
            MiniEqualizer(isPlaying, accent)
            Spacer(Modifier.width(4.dp))
        }
    }
}
