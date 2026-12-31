package com.ghostrip.downloader.ui.library

import android.app.Activity
import android.content.IntentSender
import android.net.Uri
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.IntentSenderRequest
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutVertically
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Add
import androidx.compose.material.icons.rounded.Check
import androidx.compose.material.icons.rounded.Delete
import androidx.compose.material.icons.rounded.Edit
import androidx.compose.material.icons.rounded.Favorite
import androidx.compose.material.icons.rounded.FavoriteBorder
import androidx.compose.material.icons.rounded.MoreVert
import androidx.compose.material.icons.rounded.Person
import androidx.compose.material.icons.rounded.Search
import androidx.compose.material.icons.rounded.Share
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.ghostrip.downloader.R
import com.ghostrip.downloader.data.MusicLibrary
import com.ghostrip.downloader.data.Place
import com.ghostrip.downloader.data.Song
import com.ghostrip.downloader.data.SongSort
import com.ghostrip.downloader.data.searchWords
import com.ghostrip.downloader.ui.AppButton
import com.ghostrip.downloader.ui.AppSheet
import com.ghostrip.downloader.ui.AppSwitch
import com.ghostrip.downloader.ui.AppTextField
import com.ghostrip.downloader.ui.ButtonLook
import com.ghostrip.downloader.ui.ChoiceChip
import com.ghostrip.downloader.ui.Close
import com.ghostrip.downloader.ui.Disc
import com.ghostrip.downloader.ui.DragHandle
import com.ghostrip.downloader.ui.EmptyNote
import com.ghostrip.downloader.ui.IconAction
import com.ghostrip.downloader.ui.KeepSheetOpen
import com.ghostrip.downloader.ui.MusicNote
import com.ghostrip.downloader.ui.OptionRow
import com.ghostrip.downloader.ui.PlayNext
import com.ghostrip.downloader.ui.Queue
import com.ghostrip.downloader.ui.Select
import com.ghostrip.downloader.ui.SheetHeader
import com.ghostrip.downloader.ui.SheetLine
import com.ghostrip.downloader.ui.SheetRow
import com.ghostrip.downloader.ui.Sort
import com.ghostrip.downloader.ui.TakeOff
import com.ghostrip.downloader.ui.TextAction
import com.ghostrip.downloader.ui.theme.AccentOrange
import com.ghostrip.downloader.ui.theme.BorderSubtle
import com.ghostrip.downloader.ui.theme.FgBright
import com.ghostrip.downloader.ui.theme.FgMuted
import com.ghostrip.downloader.ui.theme.FgNormal
import com.ghostrip.downloader.ui.theme.RaisedDark

/** The sheet that is open now. [onOpenPlace] also has to bring the library to the front when the player lies over it. */
@Composable
internal fun LibrarySheets(library: MusicLibrary, viewModel: LibraryViewModel, onOpenPlace: (Place) -> Unit) {
    // Lives outside the sheet: the question of Android comes when the sheet is closed already
    val launcher = remember { mutableStateOf<((IntentSender) -> Unit)?>(null) }
    val systemQuestion = rememberLauncherForActivityResult(ActivityResultContracts.StartIntentSenderForResult()) { result ->
        if (result.resultCode == Activity.RESULT_OK) launcher.value?.let(viewModel::onDeleteAllowed)
    }
    val askUser = { question: IntentSender -> systemQuestion.launch(IntentSenderRequest.Builder(question).build()) }
    launcher.value = askUser

    val sheet = viewModel.sheet ?: return
    val close = { if (viewModel.sheet == sheet) viewModel.sheet = null }
    when (sheet) {
        is LibrarySheet.SongMenu -> library.song(sheet.key)?.let { SongMenu(it, sheet.isInPlayer, library, viewModel, close, onOpenPlace) } ?: close()
        LibrarySheet.Selection -> SelectionMenu(viewModel, close)
        is LibrarySheet.PickPlaylist -> PickPlaylist(sheet.keys.mapNotNull(library::song), library, viewModel, close)
        is LibrarySheet.NamePlaylist -> NamePlaylist(sheet, library, viewModel, close, onOpenPlace)
        is LibrarySheet.PlaceMenu -> PlaceMenu(sheet.place, library, viewModel, close)
        is LibrarySheet.Sort -> SortSheet(sheet.place, library, viewModel, close)
        is LibrarySheet.AddSongs -> AddSongs(sheet.playlistId, library, viewModel, close)
        is LibrarySheet.EditSong -> library.song(sheet.key)?.let { EditSong(it, viewModel, close) } ?: close()
        is LibrarySheet.Delete -> DeleteSheet(sheet.keys.mapNotNull(library::song), viewModel, askUser, close)
    }
}

@Composable
private fun SongMenu(
    song: Song,
    isInPlayer: Boolean,
    library: MusicLibrary,
    viewModel: LibraryViewModel,
    onClose: () -> Unit,
    onOpenPlace: (Place) -> Unit,
) {
    val place = viewModel.places.lastOrNull().takeIf { !isInPlayer }
    val album = library.index.albumOf(song)
    val artist = library.index.artistOf(song)
    fun then(action: () -> Unit) = {
        onClose()
        action()
    }
    AppSheet(onClose) {
        SheetHeader(song.title, song.artist, leading = { SongCover(song, 48.dp) })
        if (!isInPlayer) {
            SheetRow(stringResource(R.string.menu_play_next), Icons.Rounded.PlayNext, then { viewModel.playNext(listOf(song)) })
            SheetRow(stringResource(R.string.menu_add_to_queue), Icons.Rounded.Queue, then { viewModel.addToQueue(listOf(song)) })
        }
        SheetRow(stringResource(R.string.menu_add_to_playlist), Icons.Rounded.Add, { viewModel.sheet = LibrarySheet.PickPlaylist(listOf(song.key)) })
        if (place?.kind == Place.Kind.PLAYLIST) {
            SheetRow(stringResource(R.string.menu_remove_from_playlist), Icons.Rounded.TakeOff, then { viewModel.removeFromPlaylist(place.id, setOf(song.key)) })
        }
        if (!isInPlayer) {
            val isFavorite = song.key in library.favoriteKeys
            SheetRow(
                text = stringResource(if (isFavorite) R.string.menu_favorite_remove else R.string.menu_favorite_add),
                icon = if (isFavorite) Icons.Rounded.Favorite else Icons.Rounded.FavoriteBorder,
                onClick = then { viewModel.toggleFavorite(song.ref) },
            )
            SheetLine()
        }
        if (artist != null && place?.kind != Place.Kind.ARTIST) {
            SheetRow(stringResource(R.string.menu_go_artist), Icons.Rounded.Person, then { onOpenPlace(Place.artist(artist.id)) })
        }
        if (album != null && place?.kind != Place.Kind.ALBUM) {
            SheetRow(stringResource(R.string.menu_go_album), Icons.Rounded.Disc, then { onOpenPlace(Place.album(album.id)) })
        }
        SheetRow(stringResource(R.string.track_share), Icons.Rounded.Share, then { viewModel.share(listOf(song)) })
        SheetRow(stringResource(R.string.menu_edit_song), Icons.Rounded.Edit, { viewModel.sheet = LibrarySheet.EditSong(song.key) })
        if (!isInPlayer) {
            SheetRow(stringResource(R.string.track_open_with), Icons.Rounded.MusicNote, then { viewModel.openInOtherApp(song) })
            SheetLine()
            SheetRow(stringResource(R.string.menu_select), Icons.Rounded.Select, then { if (viewModel.places.isEmpty()) viewModel.open(Place.All); viewModel.select(song.key) })
            SheetRow(stringResource(R.string.menu_delete), Icons.Rounded.Delete, { viewModel.sheet = LibrarySheet.Delete(listOf(song.key)) }, isDanger = true)
        }
    }
}

@Composable
private fun SelectionMenu(viewModel: LibraryViewModel, onClose: () -> Unit) {
    val songs = viewModel.selectedSongs()
    AppSheet(onClose) {
        SheetHeader(stringResource(R.string.selected_count, songs.size))
        SheetRow(stringResource(R.string.menu_play_next), Icons.Rounded.PlayNext, {
            onClose()
            viewModel.playNext(songs)
            viewModel.stopSelecting()
        })
        SheetRow(stringResource(R.string.track_share), Icons.Rounded.Share, {
            onClose()
            viewModel.share(songs)
        })
        SheetRow(stringResource(R.string.menu_delete), Icons.Rounded.Delete, { viewModel.sheet = LibrarySheet.Delete(songs.map { it.key }) }, isDanger = true)
    }
}

/** What can be done with the picked songs. Takes the place of the small player. */
@Composable
internal fun SelectionBar(viewModel: LibraryViewModel, shown: List<Song>, modifier: Modifier = Modifier) {
    val selection = viewModel.selection
    AnimatedVisibility(selection != null, modifier, enter = fadeIn() + slideInVertically { it }, exit = fadeOut() + slideOutVertically { it }) {
        val count = selection?.size ?: 0
        val shape = RoundedCornerShape(18.dp)
        val playlist = viewModel.places.lastOrNull()?.takeIf { it.kind == Place.Kind.PLAYLIST }
        Column(Modifier.padding(8.dp).fillMaxWidth().clip(shape).background(RaisedDark).border(1.dp, BorderSubtle, shape)) {
            Row(Modifier.fillMaxWidth().padding(start = 2.dp, end = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                IconAction(Icons.Rounded.Close, stringResource(R.string.cd_stop_selecting), viewModel::stopSelecting, iconSize = 20.dp)
                Text(stringResource(R.string.selected_count, count), color = FgBright, fontSize = 15.sp, fontWeight = FontWeight.SemiBold, modifier = Modifier.weight(1f))
                TextAction(stringResource(R.string.select_all), { viewModel.selectAll(shown) })
            }
            Row(Modifier.fillMaxWidth().padding(start = 6.dp, end = 6.dp, bottom = 6.dp)) {
                BarAction(stringResource(R.string.bar_queue), Icons.Rounded.Queue, count > 0) {
                    viewModel.addToQueue(viewModel.selectedSongs())
                    viewModel.stopSelecting()
                }
                BarAction(stringResource(R.string.bar_playlist), Icons.Rounded.Add, count > 0) {
                    viewModel.sheet = LibrarySheet.PickPlaylist(viewModel.selectedSongs().map { it.key })
                }
                if (playlist != null) {
                    BarAction(stringResource(R.string.bar_take_off), Icons.Rounded.TakeOff, count > 0) {
                        viewModel.removeFromPlaylist(playlist.id, selection.orEmpty())
                        viewModel.stopSelecting()
                    }
                }
                BarAction(stringResource(R.string.bar_more), Icons.Rounded.MoreVert, count > 0) { viewModel.sheet = LibrarySheet.Selection }
            }
        }
    }
}

@Composable
private fun RowScope.BarAction(text: String, icon: ImageVector, isEnabled: Boolean, onClick: () -> Unit) {
    Column(
        Modifier
            .weight(1f)
            .clip(RoundedCornerShape(12.dp))
            .clickable(enabled = isEnabled, role = Role.Button, onClick = onClick)
            .graphicsLayer { alpha = if (isEnabled) 1f else 0.4f }
            .heightIn(min = 58.dp)
            .padding(vertical = 6.dp, horizontal = 2.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.Center,
    ) {
        Icon(icon, contentDescription = null, tint = FgNormal, modifier = Modifier.size(22.dp))
        Text(text, color = FgNormal, fontSize = 12.sp, textAlign = TextAlign.Center, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.padding(top = 3.dp))
    }
}

@Composable
private fun PlaceMenu(place: Place, library: MusicLibrary, viewModel: LibraryViewModel, onClose: () -> Unit) {
    val view = viewModel.viewOf(place)
    val songs = library.songsOf(place)
    AppSheet(onClose) {
        SheetHeader(placeName(place, library), songCount(songs.size), leading = { PlaceArt(place, library, 48.dp) })
        if (songs.isNotEmpty()) {
            SheetRow(stringResource(R.string.menu_sort), Icons.Rounded.Sort, { viewModel.sheet = LibrarySheet.Sort(place) }, trailing = {
                Text(sortName(view.sort, place), color = FgMuted, fontSize = 14.sp)
            })
            if (place.kind != Place.Kind.FAVORITES) {
                SheetRow(stringResource(R.string.only_favorites), Icons.Rounded.FavoriteBorder, { viewModel.toggleOnlyFavorites(place) }, trailing = { AppSwitch(view.onlyFavorites) })
            }
            SheetRow(stringResource(R.string.menu_select_songs), Icons.Rounded.Select, {
                onClose()
                viewModel.startSelecting()
            })
            SheetRow(stringResource(R.string.menu_queue_all), Icons.Rounded.Queue, {
                onClose()
                viewModel.addToQueue(viewModel.songsOf(place))
            })
        }
        if (place.kind == Place.Kind.PLAYLIST) {
            SheetLine()
            if (songs.size > 1) {
                SheetRow(stringResource(R.string.playlist_edit), Icons.Rounded.DragHandle, {
                    onClose()
                    viewModel.find = null
                    viewModel.isEditing = true
                })
            }
            SheetRow(stringResource(R.string.playlist_rename), Icons.Rounded.Edit, { viewModel.sheet = LibrarySheet.NamePlaylist(place.id) })
            SheetRow(stringResource(R.string.playlist_delete), Icons.Rounded.Delete, {
                onClose()
                viewModel.deletePlaylist(place.id)
            }, isDanger = true)
        }
    }
}

@Composable
private fun SortSheet(place: Place, library: MusicLibrary, viewModel: LibraryViewModel, onClose: () -> Unit) {
    val view = viewModel.viewOf(place)
    val hasOwnOrder = MusicLibrary.defaultSort(place) == SongSort.OWN
    AppSheet(onClose) {
        SheetHeader(stringResource(R.string.menu_sort), placeName(place, library))
        SongSort.entries.filter { (it != SongSort.OWN || hasOwnOrder) && (it != SongSort.ARTIST || place.kind != Place.Kind.ARTIST) }.forEach { sort ->
            val isChosen = view.sort == sort
            OptionRow(
                text = sortName(sort, place),
                isChosen = isChosen,
                onClick = {
                    viewModel.sortBy(place, sort)
                    // Stays open for the second tap that turns the order round
                    if (isChosen) onClose()
                },
                subtitle = if (isChosen) stringResource(if (view.isReversed) R.string.sort_reversed else R.string.sort_reverse_hint) else null,
            )
        }
    }
}

@Composable
private fun PickPlaylist(songs: List<Song>, library: MusicLibrary, viewModel: LibraryViewModel, onClose: () -> Unit) {
    AppSheet(onClose, scrolls = false) {
        SheetHeader(stringResource(R.string.menu_add_to_playlist), songs.singleOrNull()?.title ?: songCount(songs.size))
        LazyColumn(Modifier.nestedScroll(KeepSheetOpen)) {
            item("new") {
                SheetRow(stringResource(R.string.playlist_new), Icons.Rounded.Add, { viewModel.sheet = LibrarySheet.NamePlaylist(songs = songs.map { it.ref }) })
            }
            items(library.user.playlists, { it.id }) { playlist ->
                val place = Place.playlist(playlist.id)
                val known = remember(playlist) { playlist.songs.mapTo(HashSet()) { it.key } }
                val hasAll = songs.all { it.key in known }
                PlaceRow(
                    place = place,
                    library = library,
                    subtitle = if (hasAll) stringResource(R.string.playlist_has_it) else songCount(library.songsOf(place).size),
                    onClick = {
                        onClose()
                        if (!hasAll) viewModel.addToPlaylist(playlist.id, songs)
                        viewModel.stopSelecting()
                    },
                    modifier = Modifier.graphicsLayer { alpha = if (hasAll) 0.55f else 1f },
                )
            }
        }
    }
}

/** A new playlist needs only a name. One that is there already can get a picture here too. */
@Composable
private fun NamePlaylist(sheet: LibrarySheet.NamePlaylist, library: MusicLibrary, viewModel: LibraryViewModel, onClose: () -> Unit, onOpenPlace: (Place) -> Unit) {
    val playlist = sheet.id?.let(library.user::playlist)
    var name by rememberSaveable { mutableStateOf(playlist?.name.orEmpty()) }
    var cover by rememberSaveable { mutableStateOf(playlist?.cover) }
    val focus = remember { FocusRequester() }
    val save = {
        if (name.isNotBlank()) {
            onClose()
            if (playlist != null) {
                viewModel.changePlaylist(playlist.id, name, cover)
            } else {
                val id = viewModel.createPlaylist(name, sheet.songs)
                viewModel.stopSelecting()
                // An empty playlist wants songs, one made of songs is ready
                if (sheet.songs.isEmpty()) onOpenPlace(Place.playlist(id)) else viewModel.tellPlaylistCreated(name)
            }
        }
    }
    AppSheet(onClose) {
        SheetHeader(stringResource(if (playlist != null) R.string.playlist_rename else R.string.playlist_new), sheet.songs.size.takeIf { it > 0 }?.let { songCount(it) })
        if (playlist != null) {
            val picker = rememberLauncherForActivityResult(ActivityResultContracts.PickVisualMedia()) { picture: Uri? ->
                if (picture != null) viewModel.setPlaylistPicture(picture) { cover = it }
            }
            Row(Modifier.padding(horizontal = 20.dp), verticalAlignment = Alignment.CenterVertically) {
                val preview = remember(library, cover) {
                    MusicLibrary(library.index, library.user.changePlaylist(playlist.id) { it.copy(cover = cover) })
                }
                PlaceArt(Place.playlist(playlist.id), preview, 88.dp, corner = 10.dp)
                Column(Modifier.padding(start = 8.dp)) {
                    TextAction(stringResource(R.string.cover_pick), { picker.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly)) })
                    if (cover != null) TextAction(stringResource(R.string.cover_from_songs), { cover = null }, color = FgNormal)
                }
            }
            Spacer(Modifier.height(14.dp))
        } else {
            LaunchedEffect(Unit) { focus.requestFocus() }
        }
        AppTextField(
            value = name,
            onValueChange = { name = it.take(60) },
            hint = stringResource(R.string.playlist_name),
            keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences, imeAction = ImeAction.Done),
            keyboardActions = KeyboardActions(onDone = { save() }),
            modifier = Modifier.padding(horizontal = 20.dp).focusRequester(focus),
        )
        Spacer(Modifier.height(14.dp))
        AppButton(
            text = stringResource(if (playlist != null) R.string.btn_save else R.string.btn_create),
            onClick = save,
            enabled = name.isNotBlank(),
            modifier = Modifier.fillMaxWidth().padding(horizontal = 20.dp),
        )
    }
}

private enum class AddKind { SONGS, ALBUMS, ARTISTS }

/** Songs, or whole albums and artists, one tap each; a second tap takes them off again. */
@Composable
private fun AddSongs(playlistId: String, library: MusicLibrary, viewModel: LibraryViewModel, onClose: () -> Unit) {
    val playlist = library.user.playlist(playlistId) ?: return onClose()
    var query by rememberSaveable { mutableStateOf("") }
    var kind by rememberSaveable { mutableStateOf(AddKind.SONGS) }
    val known = remember(playlist) { playlist.songs.mapTo(HashSet()) { it.key } }
    val words = remember(query) { searchWords(query) }
    fun toggle(songs: List<Song>, isIn: Boolean) {
        if (isIn) viewModel.removeFromPlaylist(playlistId, songs.mapTo(HashSet()) { it.key }, isQuiet = true) else viewModel.addToPlaylist(playlistId, songs, isQuiet = true)
    }
    AppSheet(onClose, scrolls = false) {
        SheetHeader(stringResource(R.string.add_songs), "${playlist.name} · ${songCount(known.size)}", trailing = {
            AppButton(stringResource(R.string.btn_done), onClose, height = 44.dp)
        })
        AppTextField(query, { query = it }, stringResource(R.string.search_library), Modifier.padding(horizontal = 20.dp), Icons.Rounded.Search) {
            if (query.isNotEmpty()) IconAction(Icons.Rounded.Close, stringResource(R.string.cd_clear), { query = "" }, iconSize = 18.dp)
        }
        Row(Modifier.padding(horizontal = 20.dp, vertical = 10.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            ChoiceChip(stringResource(R.string.songs), kind == AddKind.SONGS, { kind = AddKind.SONGS })
            ChoiceChip(stringResource(R.string.place_albums), kind == AddKind.ALBUMS, { kind = AddKind.ALBUMS })
            ChoiceChip(stringResource(R.string.place_artists), kind == AddKind.ARTISTS, { kind = AddKind.ARTISTS })
        }
        // Always as high, so that the field does not jump while the user types
        val listModifier = Modifier.height((LocalConfiguration.current.screenHeightDp * 0.55f).dp).nestedScroll(KeepSheetOpen)
        val nothing = @Composable { EmptyNote(stringResource(R.string.search_nothing)) }
        when (kind) {
            AddKind.SONGS -> {
                // The songs that are on the list at the start do not have to be offered
                val offered = remember(playlistId) { known.toSet() }
                val found = remember(library.index, words) {
                    if (words.isNotEmpty()) library.search(query).songs else (library.songsOf(Place.Favorites) + library.songs).distinct().filter { it.key !in offered }
                }
                LazyColumn(listModifier) {
                    itemsIndexed(found, key = { _, song -> song.key }) { _, song ->
                        AddRow({ SongCover(song, 44.dp) }, song.title, song.artist, song.key in known) { toggle(listOf(song), song.key in known) }
                    }
                    if (found.isEmpty()) item { nothing() }
                }
            }
            AddKind.ALBUMS -> {
                val found = remember(library.index, words) { library.index.albums.filter { it.matches(words) } }
                LazyColumn(listModifier) {
                    items(found, { it.id }) { album ->
                        val isIn = album.songs.all { it.key in known }
                        AddRow({ PlaceArt(Place.album(album.id), library, 44.dp) }, album.name, listOfNotNull(album.artist, songCount(album.songs.size)).joinToString(" · "), isIn) { toggle(album.songs, isIn) }
                    }
                    if (found.isEmpty()) item { nothing() }
                }
            }
            AddKind.ARTISTS -> {
                val found = remember(library.index, words) { library.index.artists.filter { it.matches(words) } }
                LazyColumn(listModifier) {
                    items(found, { it.id }) { artist ->
                        val isIn = artist.songs.all { it.key in known }
                        AddRow({ PlaceArt(Place.artist(artist.id), library, 44.dp) }, artist.name, songCount(artist.songs.size), isIn) { toggle(artist.songs, isIn) }
                    }
                    if (found.isEmpty()) item { nothing() }
                }
            }
        }
    }
}

@Composable
private fun AddRow(picture: @Composable () -> Unit, title: String, subtitle: String?, isIn: Boolean, onClick: () -> Unit) {
    Row(
        Modifier
            .fillMaxWidth()
            .clickable(role = Role.Button, onClickLabel = stringResource(if (isIn) R.string.menu_remove_from_playlist else R.string.menu_add_to_playlist), onClick = onClick)
            .semantics { selected = isIn }
            .heightIn(min = 58.dp)
            .padding(horizontal = 20.dp, vertical = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        picture()
        Spacer(Modifier.width(12.dp))
        RowTexts(title, subtitle, Modifier.weight(1f))
        Icon(if (isIn) Icons.Rounded.Check else Icons.Rounded.Add, contentDescription = null, tint = if (isIn) AccentOrange else FgMuted, modifier = Modifier.size(24.dp))
    }
}

/** The names Phazmo shows. The tags in the file stay as they are. */
@Composable
private fun EditSong(song: Song, viewModel: LibraryViewModel, onClose: () -> Unit) {
    var title by rememberSaveable { mutableStateOf(song.title) }
    var artist by rememberSaveable { mutableStateOf(song.artist.orEmpty()) }
    AppSheet(onClose) {
        SheetHeader(stringResource(R.string.menu_edit_song), stringResource(R.string.edit_song_hint))
        val field = Modifier.padding(start = 20.dp, end = 20.dp, bottom = 12.dp)
        FieldLabel(stringResource(R.string.edit_title))
        AppTextField(title, { title = it }, stringResource(R.string.edit_title), field)
        FieldLabel(stringResource(R.string.edit_artist))
        AppTextField(artist, { artist = it }, stringResource(R.string.edit_artist), field)
        AppButton(stringResource(R.string.btn_save), {
            onClose()
            viewModel.editSong(song.key, title, artist)
        }, Modifier.fillMaxWidth().padding(horizontal = 20.dp), enabled = title.isNotBlank())
    }
}

@Composable
private fun FieldLabel(text: String) {
    Text(text, color = FgMuted, fontSize = 14.sp, modifier = Modifier.padding(start = 24.dp, bottom = 5.dp))
}

@Composable
private fun DeleteSheet(songs: List<Song>, viewModel: LibraryViewModel, askUser: (IntentSender) -> Unit, onClose: () -> Unit) {
    AppSheet(onClose) {
        val single = songs.singleOrNull()
        SheetHeader(if (single != null) stringResource(R.string.delete_title) else stringResource(R.string.delete_many_title, songCount(songs.size)), single?.title)
        Text(stringResource(R.string.delete_note), color = FgNormal, fontSize = 15.sp, modifier = Modifier.padding(start = 20.dp, end = 20.dp, bottom = 16.dp))
        Row(Modifier.padding(horizontal = 20.dp), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            AppButton(stringResource(R.string.btn_cancel), onClose, Modifier.weight(1f), ButtonLook.QUIET)
            AppButton(stringResource(R.string.track_delete), {
                onClose()
                viewModel.delete(songs, askUser)
            }, Modifier.weight(1f), ButtonLook.DANGER)
        }
    }
}
