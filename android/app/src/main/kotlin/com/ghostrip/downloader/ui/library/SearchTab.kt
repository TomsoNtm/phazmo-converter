package com.ghostrip.downloader.ui.library

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Search
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.ghostrip.downloader.R
import com.ghostrip.downloader.data.MusicLibrary
import com.ghostrip.downloader.data.Place
import com.ghostrip.downloader.data.Song
import com.ghostrip.downloader.ui.AppButton
import com.ghostrip.downloader.ui.AppTextField
import com.ghostrip.downloader.ui.ButtonLook
import com.ghostrip.downloader.ui.Close
import com.ghostrip.downloader.ui.Download
import com.ghostrip.downloader.ui.EmptyNote
import com.ghostrip.downloader.ui.History
import com.ghostrip.downloader.ui.IconAction
import com.ghostrip.downloader.ui.TextAction
import com.ghostrip.downloader.ui.theme.FgBright
import com.ghostrip.downloader.ui.theme.FgMuted

private const val SONGS_SHOWN = 5
private const val LISTS_SHOWN = 3

/** Looks through the library as the user types. What is not there can be looked for on the internet with one tap. */
@Composable
internal fun SearchTab(library: MusicLibrary, viewModel: LibraryViewModel, topBar: @Composable () -> Unit, onSearchOnline: (String) -> Unit) {
    val focusManager = LocalFocusManager.current
    val query = viewModel.query
    val results = remember(library, query) { library.search(query) }
    val leave = {
        focusManager.clearFocus()
        viewModel.rememberSearch()
    }
    val open = { place: Place ->
        leave()
        viewModel.open(place)
    }
    val online = {
        leave()
        onSearchOnline(query.trim())
    }

    Column(Modifier.fillMaxSize()) {
        if (viewModel.showsAllResults) {
            PlaceBar("„${query.trim()}”", showsTitle = true, onBack = { viewModel.back() })
        } else {
            topBar()
            AppTextField(
                value = query,
                onValueChange = { viewModel.query = it },
                hint = stringResource(R.string.search_hint),
                icon = Icons.Rounded.Search,
                keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
                keyboardActions = KeyboardActions(onSearch = { leave() }),
                modifier = Modifier.padding(start = 16.dp, end = 16.dp, bottom = 8.dp),
            ) {
                if (query.isNotEmpty()) IconAction(Icons.Rounded.Close, stringResource(R.string.cd_clear), { viewModel.query = "" }, iconSize = 18.dp)
            }
        }
        LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(bottom = UNDER_PLAYER)) {
            when {
                query.isBlank() -> recentSearches(library.user.searches, viewModel)
                viewModel.showsAllResults -> songRows(results.songs, results.songs, viewModel, leave)
                results.isEmpty -> item("nothing") {
                    EmptyNote(stringResource(R.string.search_nothing)) {
                        AppButton(stringResource(R.string.search_online_action), online, icon = Icons.Rounded.Download)
                    }
                }
                else -> {
                    if (results.songs.isNotEmpty()) {
                        val showAll = if (results.songs.size > SONGS_SHOWN) ({ focusManager.clearFocus(); viewModel.showsAllResults = true }) else null
                        item("songs") { HomeHeader(stringResource(R.string.songs), onAll = showAll) }
                        songRows(results.songs.take(SONGS_SHOWN), results.songs, viewModel, leave)
                    }
                    if (results.artists.isNotEmpty()) {
                        item("artists") { HomeHeader(stringResource(R.string.place_artists), onAll = null) }
                        items(results.artists.take(LISTS_SHOWN), { "artist ${it.id}" }) {
                            PlaceRow(Place.artist(it.id), library, songCount(it.songs.size), { open(Place.artist(it.id)) })
                        }
                    }
                    if (results.albums.isNotEmpty()) {
                        item("albums") { HomeHeader(stringResource(R.string.place_albums), onAll = null) }
                        items(results.albums.take(LISTS_SHOWN), { "album ${it.id}" }) {
                            PlaceRow(Place.album(it.id), library, it.artist.orEmpty(), { open(Place.album(it.id)) })
                        }
                    }
                    if (results.playlists.isNotEmpty()) {
                        item("playlists") { HomeHeader(stringResource(R.string.place_playlists), onAll = null) }
                        items(results.playlists.take(LISTS_SHOWN), { "playlist ${it.id}" }) {
                            val place = Place.playlist(it.id)
                            PlaceRow(place, library, songCount(library.songsOf(place).size), { open(place) })
                        }
                    }
                    item("online") {
                        AppButton(
                            text = stringResource(R.string.search_online, query.trim()),
                            onClick = online,
                            look = ButtonLook.QUIET,
                            icon = Icons.Rounded.Download,
                            modifier = Modifier.fillMaxWidth().padding(start = 16.dp, end = 16.dp, top = 18.dp),
                        )
                    }
                }
            }
        }
    }
}

private fun LazyListScope.songRows(shown: List<Song>, all: List<Song>, viewModel: LibraryViewModel, onPlay: () -> Unit) {
    items(shown, { it.key }) { song ->
        SongRow(
            song = song,
            isCurrent = viewModel.player.current?.uri == song.uri,
            onClick = {
                onPlay()
                viewModel.play(all, song, null)
            },
            onMenu = { viewModel.sheet = LibrarySheet.SongMenu(song.key) },
            onQueue = { viewModel.addToQueue(listOf(song)) },
        )
    }
}

private fun LazyListScope.recentSearches(searches: List<String>, viewModel: LibraryViewModel) {
    if (searches.isEmpty()) {
        item("hint") {
            Text(
                text = stringResource(R.string.search_empty),
                color = FgMuted,
                fontSize = 14.sp,
                textAlign = TextAlign.Center,
                modifier = Modifier.fillMaxWidth().padding(horizontal = 32.dp, vertical = 32.dp),
            )
        }
        return
    }
    item("recent") {
        HomeHeader(stringResource(R.string.search_recent), action = { TextAction(stringResource(R.string.btn_clear), viewModel::clearSearches) }, onAll = null)
    }
    items(searches, { it }) { text ->
        Row(
            Modifier
                .fillMaxWidth()
                .clickable(role = Role.Button) { viewModel.query = text }
                .heightIn(min = 52.dp)
                .padding(horizontal = 16.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Icon(Icons.Rounded.History, contentDescription = null, tint = FgMuted, modifier = Modifier.size(20.dp))
            Spacer(Modifier.width(14.dp))
            Text(text, color = FgBright, fontSize = 15.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
    }
}
