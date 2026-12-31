package com.ghostrip.downloader.ui.main

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.ghostrip.downloader.R
import com.ghostrip.downloader.data.MusicLibrary
import com.ghostrip.downloader.data.SongRef
import com.ghostrip.downloader.ui.AppSheet
import com.ghostrip.downloader.ui.Close
import com.ghostrip.downloader.ui.IconAction
import com.ghostrip.downloader.ui.KeepSheetOpen
import com.ghostrip.downloader.ui.MessageHost
import com.ghostrip.downloader.ui.SheetHeader
import com.ghostrip.downloader.ui.TextAction
import com.ghostrip.downloader.ui.UiMessages
import com.ghostrip.downloader.ui.library.LibrarySheet
import com.ghostrip.downloader.ui.library.LibraryViewModel
import com.ghostrip.downloader.ui.library.ReorderHandle
import com.ghostrip.downloader.ui.library.RowTexts
import com.ghostrip.downloader.ui.library.movedBy
import com.ghostrip.downloader.ui.library.movedLook
import com.ghostrip.downloader.ui.library.movedTo
import com.ghostrip.downloader.ui.library.placeName
import com.ghostrip.downloader.ui.library.rememberReorderState
import com.ghostrip.downloader.ui.theme.AccentOrange
import com.ghostrip.downloader.ui.theme.AccentOrangeSoft
import com.ghostrip.downloader.ui.theme.FgMuted

/** A track that is still to come. The same song may be in the queue twice, so its address alone is no [key]. */
internal data class QueueEntry(val key: String, val item: PlayerItem, val isAdded: Boolean)

internal fun <T> comingUp(queue: PlayQueue<T>, address: (T) -> String): List<Triple<String, T, Boolean>> {
    val seen = mutableMapOf<String, Int>()
    return queue.inOrder.drop(queue.position + 1).mapIndexed { place, item ->
        val name = address(item)
        val number = seen.merge(name, 1, Int::plus)
        Triple("$number $name", item, place < queue.queued)
    }
}

/** What plays next: first the tracks the user has added, then the rest of the list. Both can be put in another order. */
@Composable
internal fun QueueSheet(player: InAppPlayer, library: MusicLibrary, viewModel: LibraryViewModel, onClose: () -> Unit) {
    val queue = player.queue ?: return
    val context = LocalContext.current
    val entries = remember(queue) { comingUp(queue) { it.uri.toString() }.map { (key, item, isAdded) -> QueueEntry(key, item, isAdded) } }
    var order by remember(entries) { mutableStateOf(entries) }
    val list = rememberLazyListState()

    fun place(index: Int) = queue.position + 1 + index
    fun commit(key: Any) {
        val from = entries.indexOfFirst { it.key == key }
        val to = order.indexOfFirst { it.key == key }
        if (from >= 0 && to >= 0 && from != to) player.changeQueue { it.move(place(from), place(to)) }
    }
    fun entry(key: Any) = order.firstOrNull { it.key == key }
    val reorder = rememberReorderState(
        list,
        canPass = { moved, other -> entry(moved)?.isAdded == entry(other)?.isAdded },
        onMove = { moved, to ->
            val entry = entry(moved)
            val target = entry(to)
            if (entry != null && target != null) order = order.movedTo(entry, target)
        },
        onDrop = ::commit,
    )
    fun undoable(text: String, change: (PlayQueue<PlayerItem>) -> PlayQueue<PlayerItem>) {
        player.changeQueue(change)
        val after = player.queue
        UiMessages.show(text) { player.restoreQueue(queue, after) }
    }

    AppSheet(onClose, scrolls = false) {
        SheetHeader(stringResource(R.string.queue_title), trailing = {
            TextAction(stringResource(R.string.queue_save), {
                viewModel.sheet = LibrarySheet.NamePlaylist(songs = queue.inOrder.map { SongRef(it.uri.toString(), it.fileName) })
            })
        })
        Box {
            LazyColumn(
                state = list,
                modifier = Modifier
                    .heightIn(max = (LocalConfiguration.current.screenHeightDp * 0.7f).dp)
                    .nestedScroll(KeepSheetOpen),
                contentPadding = PaddingValues(bottom = 16.dp),
            ) {
                item("now") {
                    QueueRow(queue.current, isCurrent = true, onClick = { if (!player.isPlaying) player.resume() })
                }
                val added = order.filter { it.isAdded }
                val rest = order.drop(added.size)
                if (added.isNotEmpty()) {
                    item("added") {
                        QueueLabel(stringResource(R.string.queue_added)) {
                            TextAction(stringResource(R.string.btn_clear), { undoable(context.getString(R.string.msg_queue_cleared)) { it.clearQueued() } })
                        }
                    }
                }
                val row = @Composable { index: Int, entry: QueueEntry, modifier: Modifier ->
                    val title = rememberTrackInfo(entry.item.uri, entry.item.sizeBytes, entry.item.fileName).title
                    fun step(by: Int): (() -> Unit)? =
                        order.getOrNull(index + by)?.takeIf { it.isAdded == entry.isAdded }?.let { { player.changeQueue { it.move(place(index), place(index + by)) } } }
                    val isMoved = reorder.movedKey == entry.key
                    QueueRow(
                        item = entry.item,
                        isCurrent = false,
                        onClick = { player.jumpTo(place(index)) },
                        modifier = (if (isMoved) Modifier else modifier).movedBy(reorder, entry.key).movedLook(isMoved),
                    ) {
                        if (entry.isAdded) {
                            IconAction(Icons.Rounded.Close, stringResource(R.string.cd_remove_from_queue, title), {
                                undoable(context.getString(R.string.msg_removed_from_queue, title)) { it.withoutPosition(place(index)) }
                            }, iconSize = 18.dp)
                        }
                        ReorderHandle(reorder, entry.key, title, onUp = step(-1), onDown = step(1))
                    }
                }
                itemsIndexed(added, key = { _, entry -> entry.key }) { index, entry -> row(index, entry, Modifier.animateItem()) }
                if (rest.isNotEmpty()) {
                    item("rest") {
                        val source = player.source?.let { placeName(it, library) }.orEmpty()
                        QueueLabel(if (source.isEmpty()) stringResource(R.string.queue_next) else stringResource(R.string.queue_next_from, source))
                    }
                    itemsIndexed(rest, key = { _, entry -> entry.key }) { index, entry -> row(added.size + index, entry, Modifier.animateItem()) }
                }
            }
            MessageHost(Modifier.align(Alignment.BottomCenter).padding(bottom = 12.dp))
        }
    }
}

@Composable
private fun QueueLabel(text: String, action: @Composable () -> Unit = {}) {
    Row(Modifier.fillMaxWidth().heightIn(min = 44.dp).padding(start = 20.dp, end = 10.dp, top = 6.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(
            text = text,
            color = FgMuted,
            fontSize = 14.sp,
            fontWeight = FontWeight.SemiBold,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.weight(1f).semantics { heading() },
        )
        action()
    }
}

@Composable
private fun QueueRow(item: PlayerItem, isCurrent: Boolean, onClick: () -> Unit, modifier: Modifier = Modifier, actions: @Composable () -> Unit = {}) {
    val info = rememberTrackInfo(item.uri, item.sizeBytes, item.fileName)
    Row(
        modifier = modifier
            .padding(horizontal = 8.dp)
            .fillMaxWidth()
            .clip(RoundedCornerShape(12.dp))
            .then(if (isCurrent) Modifier.background(AccentOrangeSoft) else Modifier)
            .clickable(onClick = onClick)
            .heightIn(min = 58.dp)
            .padding(start = 12.dp, top = 6.dp, bottom = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        TrackThumbnail(item.uri, item.sizeBytes, 44.dp)
        Spacer(Modifier.width(12.dp))
        if (isCurrent) RowTexts(info.title, info.artist, Modifier.weight(1f), titleColor = AccentOrange) else RowTexts(info.title, info.artist, Modifier.weight(1f))
        actions()
    }
}
