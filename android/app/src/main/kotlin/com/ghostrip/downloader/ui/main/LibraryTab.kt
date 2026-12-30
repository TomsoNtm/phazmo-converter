package com.ghostrip.downloader.ui.main

import android.app.Activity
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.IntentSenderRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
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
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Delete
import androidx.compose.material.icons.rounded.MoreVert
import androidx.compose.material.icons.rounded.Refresh
import androidx.compose.material.icons.rounded.Search
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.MotionDurationScale
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.ghostrip.downloader.R
import com.ghostrip.downloader.data.LibraryTrackItem
import com.ghostrip.downloader.data.TrackInfo
import com.ghostrip.downloader.data.TrackTags
import com.ghostrip.downloader.data.fileLabel
import com.ghostrip.downloader.data.matchesSearch
import com.ghostrip.downloader.ui.Close
import com.ghostrip.downloader.ui.DarkmatterDialog
import com.ghostrip.downloader.ui.MusicNote
import com.ghostrip.downloader.ui.Panel
import com.ghostrip.downloader.ui.Pause
import com.ghostrip.downloader.ui.PlayArrow
import com.ghostrip.downloader.ui.pressScale
import com.ghostrip.downloader.ui.theme.AccentOrange
import com.ghostrip.downloader.ui.theme.AccentOrangeSoft
import com.ghostrip.downloader.ui.theme.BorderHighlight
import com.ghostrip.downloader.ui.theme.BorderSubtle
import com.ghostrip.downloader.ui.theme.DangerRed
import com.ghostrip.downloader.ui.theme.DialogDark
import com.ghostrip.downloader.ui.theme.FgBright
import com.ghostrip.downloader.ui.theme.FgMuted
import com.ghostrip.downloader.ui.theme.FgNormal
import com.ghostrip.downloader.ui.theme.Inter
import com.ghostrip.downloader.ui.theme.JetBrainsMono
import com.ghostrip.downloader.ui.theme.RecessedDark
import kotlin.math.sin

@Composable
internal fun LibraryTab(tracks: List<LibraryTrackItem>, folderLabel: String, viewModel: MainScreenViewModel) {
    var query by rememberSaveable { mutableStateOf("") }
    val shown = searchTracks(tracks, query.trim())

    Column(modifier = Modifier.fillMaxSize()) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(bottom = 4.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(
                text = pluralStringResource(R.plurals.library_count, tracks.size, tracks.size, folderLabel),
                color = FgMuted,
                fontSize = 12.sp,
                fontFamily = JetBrainsMono,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f),
            )
            IconButton(onClick = viewModel::refreshLibrary, modifier = Modifier.size(44.dp)) {
                Icon(
                    imageVector = Icons.Rounded.Refresh,
                    contentDescription = stringResource(R.string.library_refresh),
                    tint = FgNormal,
                    modifier = Modifier.size(18.dp),
                )
            }
        }

        if (tracks.isNotEmpty()) {
            SearchField(query, onChange = { query = it })
            Spacer(Modifier.height(10.dp))
        }

        when {
            tracks.isEmpty() -> Panel(
                modifier = Modifier
                    .weight(1f)
                    .padding(bottom = 10.dp),
            ) {
                Column(
                    modifier = Modifier
                        .fillMaxSize()
                        .padding(24.dp),
                    verticalArrangement = Arrangement.Center,
                    horizontalAlignment = Alignment.CenterHorizontally,
                ) {
                    Icon(Icons.Rounded.MusicNote, contentDescription = null, tint = AccentOrange, modifier = Modifier.size(32.dp))
                    Spacer(Modifier.height(10.dp))
                    Text(
                        text = stringResource(R.string.library_empty_title),
                        color = FgBright,
                        fontSize = 14.sp,
                        fontWeight = FontWeight.SemiBold,
                    )
                    Spacer(Modifier.height(4.dp))
                    Text(
                        text = stringResource(R.string.library_empty_subtitle, folderLabel),
                        color = FgMuted,
                        fontSize = 13.sp,
                        textAlign = TextAlign.Center,
                    )
                }
            }
            shown.isEmpty() -> Text(
                text = stringResource(R.string.library_no_results),
                color = FgMuted,
                fontSize = 14.sp,
                textAlign = TextAlign.Center,
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(top = 32.dp),
            )
            else -> LazyColumn(
                modifier = Modifier.weight(1f),
                verticalArrangement = Arrangement.spacedBy(8.dp),
                contentPadding = PaddingValues(bottom = 12.dp),
            ) {
                items(shown, key = { it.id }) { track -> LibraryTrackCard(track, shown, viewModel, Modifier.animateItem()) }
            }
        }
    }
}

/**
 * Files whose tags the media index of Android does not know are opened only when somebody searches; until then their
 * names have to do. What was read stays for the next search.
 */
@Composable
private fun searchTracks(tracks: List<LibraryTrackItem>, query: String): List<LibraryTrackItem> {
    val context = LocalContext.current
    val isSearching = query.isNotEmpty()
    val read by produceState(emptyMap<String, TrackInfo>(), tracks, isSearching) {
        if (!isSearching) return@produceState
        value = tracks.filter { it.indexed == null }
            .associate { it.id to TrackTags.info(context, it.uri, it.sizeBytes, it.displayName) }
    }
    if (!isSearching) return tracks
    return remember(tracks, query, read) { tracks.filter { matchesSearch(query, it.indexed ?: read[it.id], it.displayName) } }
}

@Composable
private fun SearchField(query: String, onChange: (String) -> Unit) {
    val focusManager = LocalFocusManager.current
    val shape = RoundedCornerShape(10.dp)
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .height(44.dp)
            .clip(shape)
            .background(RecessedDark)
            .border(1.dp, BorderSubtle, shape)
            .padding(start = 12.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(Icons.Rounded.Search, contentDescription = null, tint = FgMuted, modifier = Modifier.size(18.dp))
        Spacer(Modifier.width(10.dp))
        BasicTextField(
            value = query,
            onValueChange = onChange,
            singleLine = true,
            textStyle = TextStyle(color = FgBright, fontSize = 14.sp, fontFamily = Inter),
            cursorBrush = SolidColor(AccentOrange),
            keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
            keyboardActions = KeyboardActions(onSearch = { focusManager.clearFocus() }),
            decorationBox = { field ->
                Box(contentAlignment = Alignment.CenterStart) {
                    if (query.isEmpty()) {
                        Text(stringResource(R.string.library_search), color = FgMuted, fontSize = 14.sp, maxLines = 1)
                    }
                    field()
                }
            },
            modifier = Modifier.weight(1f),
        )
        if (query.isNotEmpty()) {
            IconButton(onClick = { onChange("") }, modifier = Modifier.size(44.dp)) {
                Icon(
                    imageVector = Icons.Rounded.Close,
                    contentDescription = stringResource(R.string.cd_clear),
                    tint = FgMuted,
                    modifier = Modifier.size(17.dp),
                )
            }
        }
    }
}

/** A tap plays the track, followed by the other ones of [list]; a tap on the playing one pauses it. */
@Composable
internal fun LibraryTrackCard(
    track: LibraryTrackItem,
    list: List<LibraryTrackItem>,
    viewModel: MainScreenViewModel,
    modifier: Modifier = Modifier,
) {
    val player = viewModel.player
    val info = rememberTrackInfo(track.uri, track.sizeBytes, track.displayName)
    val isCurrent = player.current?.uri == track.uri
    val onClick = { if (isCurrent) player.togglePlaying() else viewModel.play(track, list) }

    Panel(modifier = modifier, borderColor = if (isCurrent) AccentOrange else BorderSubtle) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .clickable(onClick = onClick)
                .padding(start = 10.dp, top = 8.dp, bottom = 8.dp, end = 2.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            TrackThumbnail(track.uri, track.sizeBytes, 46.dp)
            Spacer(Modifier.width(10.dp))
            Column(modifier = Modifier.weight(1f)) {
                Text(
                    text = info.title,
                    color = if (isCurrent) AccentOrange else FgBright,
                    fontSize = 15.sp,
                    fontWeight = FontWeight.SemiBold,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                info.artist?.let {
                    Text(text = it, color = FgNormal, fontSize = 13.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                }
                Text(
                    text = fileLabel(track.displayName, track.sizeBytes),
                    color = FgMuted,
                    fontSize = 11.sp,
                    fontFamily = JetBrainsMono,
                    maxLines = 1,
                )
            }
            PlayPauseButton(isCurrent, player.isPlaying, onClick)
            TrackMenu(track, info, viewModel)
        }
    }
}

/** The Play tile of a card. The current track has an equalizer there: the bar above the tabs already shows a big Pause. */
@Composable
internal fun PlayPauseButton(isCurrent: Boolean, isPlaying: Boolean, onClick: () -> Unit) {
    Tile(onClick, touchSize = 44.dp, size = 36.dp, corner = 10.dp, background = AccentOrangeSoft) {
        if (isCurrent) {
            MiniEqualizer(isPlaying)
        } else {
            Icon(
                imageVector = Icons.Rounded.PlayArrow,
                contentDescription = stringResource(R.string.cd_play),
                tint = AccentOrange,
                modifier = Modifier.size(20.dp),
            )
        }
    }
}

/** Three bars that move while the music plays and rest low while it is paused. */
@Composable
internal fun MiniEqualizer(isPlaying: Boolean, color: Color = AccentOrange) {
    val description = stringResource(if (isPlaying) R.string.cd_pause else R.string.cd_play)
    val level = animateFloatAsState(if (isPlaying) 1f else 0f, tween(EQ_SETTLE_MS), label = "eqLevel")
    // Read only while drawing. Stays where it was on pause, so the bars never jump
    var seconds by remember { mutableFloatStateOf(0f) }
    LaunchedEffect(isPlaying) {
        // The user turned the animations of the system off
        if (!isPlaying || coroutineContext[MotionDurationScale]?.scaleFactor == 0f) return@LaunchedEffect
        var last = withFrameNanos { it }
        while (true) {
            withFrameNanos { now ->
                seconds += (now - last) / 1_000_000_000f
                last = now
            }
        }
    }
    Canvas(
        Modifier
            .size(width = 16.dp, height = 16.dp)
            .semantics { contentDescription = description },
    ) {
        val bar = size.width / 4f
        val gap = bar / 2f
        for (i in 0 until EQ_BARS) {
            val height = size.height * equalizerBar(i, seconds, level.value)
            drawRoundRect(
                color = color,
                topLeft = Offset(i * (bar + gap), size.height - height),
                size = Size(bar, height),
                cornerRadius = CornerRadius(bar / 2f),
            )
        }
    }
}

private const val EQ_BARS = 3
private const val EQ_SETTLE_MS = 260

/** Height of a bar from 0 to 1. Each one mixes two waves of its own, so they do not move together; [level] is 0 on pause. */
internal fun equalizerBar(bar: Int, seconds: Float, level: Float): Float {
    val rest = if (bar == 1) 0.5f else 0.32f
    val wave = 0.5f + 0.3f * sin(seconds * (6.1f + bar * 1.7f) + bar * 2.1f) + 0.2f * sin(seconds * (10.3f - bar * 1.3f) + bar)
    return rest + (0.25f + 0.75f * wave - rest) * level
}

/** Play or Pause on a tile with the shape of the logo. */
@Composable
internal fun PlayTile(
    isPlaying: Boolean,
    onClick: () -> Unit,
    touchSize: Dp,
    size: Dp,
    corner: Dp,
    iconSize: Dp,
    background: Color,
    tint: Color,
) {
    Tile(onClick, touchSize, size, corner, background) {
        Icon(
            imageVector = if (isPlaying) Icons.Rounded.Pause else Icons.Rounded.PlayArrow,
            contentDescription = stringResource(if (isPlaying) R.string.cd_pause else R.string.cd_play),
            tint = tint,
            modifier = Modifier.size(iconSize),
        )
    }
}

@Composable
private fun Tile(onClick: () -> Unit, touchSize: Dp, size: Dp, corner: Dp, background: Color, content: @Composable () -> Unit) {
    val interactionSource = remember { MutableInteractionSource() }
    IconButton(onClick = onClick, interactionSource = interactionSource, modifier = Modifier.size(touchSize)) {
        Box(
            modifier = Modifier
                .pressScale(interactionSource)
                .size(size)
                .clip(RoundedCornerShape(corner))
                .background(background),
            contentAlignment = Alignment.Center,
        ) { content() }
    }
}

@Composable
private fun TrackMenu(track: LibraryTrackItem, info: TrackInfo, viewModel: MainScreenViewModel) {
    var isOpen by remember { mutableStateOf(false) }
    var asksToDelete by remember { mutableStateOf(false) }
    val systemQuestion = rememberLauncherForActivityResult(ActivityResultContracts.StartIntentSenderForResult()) { result ->
        if (result.resultCode == Activity.RESULT_OK) viewModel.onDeleteAllowed(track)
    }

    Box {
        IconButton(onClick = { isOpen = true }, modifier = Modifier.size(44.dp)) {
            Icon(
                imageVector = Icons.Rounded.MoreVert,
                contentDescription = stringResource(R.string.cd_track_menu),
                tint = FgMuted,
                modifier = Modifier.size(20.dp),
            )
        }
        DropdownMenu(
            expanded = isOpen,
            onDismissRequest = { isOpen = false },
            containerColor = DialogDark,
            shape = RoundedCornerShape(10.dp),
            border = BorderStroke(1.dp, BorderHighlight),
        ) {
            MenuItem(stringResource(R.string.track_open_with), Icons.Rounded.MusicNote, FgNormal) {
                isOpen = false
                viewModel.openInOtherApp(track.uri, track.mimeType)
            }
            MenuItem(stringResource(R.string.track_delete), Icons.Rounded.Delete, DangerRed) {
                isOpen = false
                asksToDelete = true
            }
        }
    }

    if (asksToDelete) {
        DarkmatterDialog(
            title = stringResource(R.string.delete_title),
            onDismiss = { asksToDelete = false },
            confirmText = stringResource(R.string.track_delete),
            confirmColor = DangerRed,
            onConfirm = {
                asksToDelete = false
                viewModel.deleteTrack(track) { question -> systemQuestion.launch(IntentSenderRequest.Builder(question).build()) }
            },
            dismissText = stringResource(R.string.btn_cancel),
        ) {
            Text(stringResource(R.string.delete_text, info.title), color = FgNormal, fontSize = 14.sp)
        }
    }
}

@Composable
private fun MenuItem(text: String, icon: ImageVector, color: Color, onClick: () -> Unit) {
    DropdownMenuItem(
        text = { Text(text, color = color, fontSize = 14.sp) },
        leadingIcon = { Icon(icon, contentDescription = null, tint = color, modifier = Modifier.size(18.dp)) },
        onClick = onClick,
    )
}
