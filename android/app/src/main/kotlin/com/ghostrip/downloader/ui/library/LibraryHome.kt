package com.ghostrip.downloader.ui.library

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.KeyboardArrowRight
import androidx.compose.material.icons.rounded.Add
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.ghostrip.downloader.R
import com.ghostrip.downloader.data.MusicLibrary
import com.ghostrip.downloader.data.Place
import com.ghostrip.downloader.data.RecentPlace
import com.ghostrip.downloader.data.Song
import com.ghostrip.downloader.ui.AppButton
import com.ghostrip.downloader.ui.Download
import com.ghostrip.downloader.ui.EmptyNote
import com.ghostrip.downloader.ui.Pause
import com.ghostrip.downloader.ui.PlayArrow
import com.ghostrip.downloader.ui.TextAction
import com.ghostrip.downloader.ui.theme.AccentOrange
import com.ghostrip.downloader.ui.theme.FgBright
import com.ghostrip.downloader.ui.theme.FgMuted
import com.ghostrip.downloader.ui.theme.RaisedDark

private const val RECENT_SHOWN = 4
private const val CARDS_SHOWN = 10
private val CARD = 112.dp
private val TILE = 58.dp

@Composable
internal fun songCount(count: Int): String = pluralStringResource(R.plurals.song_count, count, count)

/** The first screen: everything that is worth coming back to, one tap away. */
@Composable
internal fun LibraryHome(library: MusicLibrary, isLoaded: Boolean, viewModel: LibraryViewModel, onDownload: () -> Unit) {
    if (library.songs.isEmpty()) {
        if (isLoaded) {
            Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                EmptyNote(stringResource(R.string.library_empty_title), stringResource(R.string.library_empty_text)) {
                    AppButton(stringResource(R.string.library_empty_action), onDownload, icon = Icons.Rounded.Download)
                }
            }
        }
        return
    }
    val recent = remember(library) { library.user.recent.filter { library.songsOf(it.place).isNotEmpty() }.take(RECENT_SHOWN) }
    val artists = remember(library) { library.index.artists.sortedByDescending { it.songs.size }.take(CARDS_SHOWN) }
    val open = viewModel::open
    LazyColumn(Modifier.fillMaxSize(), state = rememberLazyListState(), contentPadding = PaddingValues(top = 4.dp, bottom = UNDER_PLAYER)) {
        item("tiles") {
            TwoTiles {
                PlaceTile(Place.All, library, Modifier.weight(1f)) { open(Place.All) }
                PlaceTile(Place.Favorites, library, Modifier.weight(1f)) { open(Place.Favorites) }
            }
        }
        if (recent.isNotEmpty()) {
            item("recent") {
                HomeHeader(stringResource(R.string.home_resume)) { open(Place.History) }
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    recent.chunked(2).forEach { pair ->
                        TwoTiles {
                            pair.forEach { ResumeTile(it, library, viewModel, Modifier.weight(1f)) }
                            if (pair.size == 1) Spacer(Modifier.weight(1f))
                        }
                    }
                }
            }
        }
        item("playlists") {
            val newPlaylist = { viewModel.sheet = LibrarySheet.NamePlaylist() }
            val playlists = library.user.playlists
            HomeHeader(
                title = stringResource(R.string.home_playlists),
                action = { TextAction(stringResource(R.string.playlist_new_short), newPlaylist, icon = Icons.Rounded.Add) },
                onAll = if (playlists.isEmpty()) null else ({ open(Place.Playlists) }),
            )
            if (playlists.isEmpty()) {
                Text(stringResource(R.string.home_no_playlists), color = FgMuted, fontSize = 14.sp, modifier = Modifier.padding(horizontal = 16.dp))
            } else {
                Cards(playlists.take(CARDS_SHOWN), { it.id }) { playlist ->
                    val place = Place.playlist(playlist.id)
                    PlaceCard(place, library, songCount(library.songsOf(place).size), viewModel) { open(place) }
                }
            }
        }
        item("added") {
            HomeHeader(stringResource(R.string.home_added)) { open(Place.All) }
            Cards(library.songs.take(CARDS_SHOWN), { it.key }) { song ->
                SongCard(song, isCurrent = viewModel.player.current?.uri == song.uri) { viewModel.play(library.songs, song, Place.All) }
            }
        }
        if (library.index.albums.isNotEmpty()) {
            item("albums") {
                HomeHeader(stringResource(R.string.place_albums)) { open(Place.Albums) }
                Cards(remember(library) { library.index.albums.sortedByDescending { album -> album.songs.maxOf { it.addedSec } }.take(CARDS_SHOWN) }, { it.id }) { album ->
                    val place = Place.album(album.id)
                    PlaceCard(place, library, album.artist.orEmpty(), viewModel) { open(place) }
                }
            }
        }
        if (artists.isNotEmpty()) {
            item("artists") {
                HomeHeader(stringResource(R.string.place_artists)) { open(Place.Artists) }
                Cards(artists, { it.id }) { artist ->
                    val place = Place.artist(artist.id)
                    PlaceCard(place, library, songCount(artist.songs.size), viewModel) { open(place) }
                }
            }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun TwoTiles(content: @Composable RowScope.() -> Unit) {
    // One under the other when the names would have no room: on a small screen with large letters
    val isNarrow = LocalConfiguration.current.run { screenWidthDp / fontScale } < 300f
    FlowRow(
        modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp),
        maxItemsInEachRow = if (isNarrow) 1 else 2,
    ) { content() }
}

@Composable
internal fun HomeHeader(title: String, modifier: Modifier = Modifier, action: (@Composable () -> Unit)? = null, onAll: (() -> Unit)?) {
    Row(
        modifier.fillMaxWidth().heightIn(min = 44.dp).padding(start = 16.dp, end = 6.dp, top = 14.dp, bottom = 2.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(
            text = title,
            color = FgBright,
            fontSize = 17.sp,
            fontWeight = FontWeight.SemiBold,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.weight(1f).semantics { heading() },
        )
        action?.invoke()
        if (onAll != null) SeeAll(title, onAll)
    }
}

@Composable
internal fun SeeAll(title: String, onClick: () -> Unit) {
    val description = stringResource(R.string.cd_see_all, title)
    Row(
        Modifier
            .clip(CircleShape)
            .clickable(role = Role.Button, onClick = onClick)
            .heightIn(min = 44.dp)
            .padding(start = 10.dp, end = 4.dp)
            .semantics { contentDescription = description },
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(stringResource(R.string.see_all), color = AccentOrange, fontSize = 14.sp, fontWeight = FontWeight.SemiBold)
        Icon(Icons.AutoMirrored.Rounded.KeyboardArrowRight, contentDescription = null, tint = AccentOrange, modifier = Modifier.size(18.dp))
    }
}

@Composable
private fun PlaceTile(place: Place, library: MusicLibrary, modifier: Modifier, onClick: () -> Unit) {
    val count = if (place == Place.All) library.songs.size else library.songsOf(place).size
    Tile(modifier, onClick, { PlaceArt(place, library, TILE, corner = 0.dp) }) {
        RowTexts(placeName(place, library), count.toString(), Modifier.padding(vertical = 3.dp), titleLines = 2)
    }
}

/** Plays from where the user has stopped; the picture shows whether it does now. */
@Composable
private fun ResumeTile(recent: RecentPlace, library: MusicLibrary, viewModel: LibraryViewModel, modifier: Modifier) {
    val player = viewModel.player
    val isCurrent = viewModel.isPlayingFrom(recent.place)
    val isPlaying = isCurrent && player.isPlaying
    val name = placeName(recent.place, library)
    val song = (if (isCurrent) player.current?.uri?.toString() else recent.songKey)?.let(library::song)
    val description = stringResource(if (isPlaying) R.string.cd_pause_place else R.string.cd_resume_place, name, song?.title.orEmpty())
    Tile(
        modifier.semantics(mergeDescendants = true) { contentDescription = description },
        onClick = { viewModel.resume(recent) },
        picture = {
            Box(contentAlignment = Alignment.Center) {
                PlaceArt(recent.place, library, TILE, corner = 0.dp)
                Box(Modifier.size(28.dp).clip(CircleShape).background(Color(0xB3000000)), contentAlignment = Alignment.Center) {
                    Icon(if (isPlaying) Icons.Rounded.Pause else Icons.Rounded.PlayArrow, contentDescription = null, tint = Color.White, modifier = Modifier.size(16.dp))
                }
            }
        },
    ) { RowTexts(name, song?.title, Modifier.padding(vertical = 3.dp), if (isCurrent) AccentOrange else FgBright, titleLines = 2) }
}

@Composable
private fun Tile(modifier: Modifier, onClick: () -> Unit, picture: @Composable () -> Unit, texts: @Composable () -> Unit) {
    Row(
        modifier
            .heightIn(min = TILE)
            .clip(RoundedCornerShape(12.dp))
            .background(RaisedDark)
            .clickable(role = Role.Button, onClick = onClick)
            .padding(end = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        picture()
        Spacer(Modifier.width(10.dp))
        texts()
    }
}

@Composable
private fun <T> Cards(items: List<T>, key: (T) -> Any, card: @Composable (T) -> Unit) {
    LazyRow(contentPadding = PaddingValues(horizontal = 16.dp), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
        items(items, key) { card(it) }
    }
}

@Composable
internal fun PlaceCard(place: Place, library: MusicLibrary, subtitle: String, viewModel: LibraryViewModel, onClick: () -> Unit) {
    Card(placeName(place, library), subtitle, viewModel.isPlayingFrom(place), onClick) { PlaceArt(place, library, CARD, corner = 10.dp) }
}

@Composable
private fun SongCard(song: Song, isCurrent: Boolean, onClick: () -> Unit) {
    Card(song.title, song.artist.orEmpty(), isCurrent, onClick) { SongCover(song, CARD) }
}

@Composable
private fun Card(title: String, subtitle: String, isCurrent: Boolean, onClick: () -> Unit, picture: @Composable () -> Unit) {
    Column(Modifier.width(CARD).clip(RoundedCornerShape(10.dp)).clickable(role = Role.Button, onClick = onClick)) {
        picture()
        Spacer(Modifier.height(7.dp))
        RowTexts(title, subtitle, titleColor = if (isCurrent) AccentOrange else FgBright)
    }
}
