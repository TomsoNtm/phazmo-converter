package com.ghostrip.downloader.ui.library

import androidx.activity.compose.BackHandler
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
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
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material.icons.rounded.Add
import androidx.compose.material.icons.rounded.Favorite
import androidx.compose.material.icons.rounded.MoreVert
import androidx.compose.material.icons.rounded.Search
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalDensity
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
import com.ghostrip.downloader.data.Song
import com.ghostrip.downloader.data.SongSort
import com.ghostrip.downloader.data.letterOf
import com.ghostrip.downloader.data.searchWords
import com.ghostrip.downloader.ui.AppButton
import com.ghostrip.downloader.ui.AppTextField
import com.ghostrip.downloader.ui.ButtonLook
import com.ghostrip.downloader.ui.Close
import com.ghostrip.downloader.ui.EmptyNote
import com.ghostrip.downloader.ui.IconAction
import com.ghostrip.downloader.ui.Pause
import com.ghostrip.downloader.ui.PlayArrow
import com.ghostrip.downloader.ui.Shuffle
import com.ghostrip.downloader.ui.Sort
import com.ghostrip.downloader.ui.TextAction
import com.ghostrip.downloader.ui.main.coverGlow
import com.ghostrip.downloader.ui.main.rememberCover
import com.ghostrip.downloader.ui.theme.AccentOrange
import com.ghostrip.downloader.ui.theme.FgBright
import com.ghostrip.downloader.ui.theme.FgMuted

@Composable
internal fun sortName(sort: SongSort, place: Place): String = stringResource(
    when (sort) {
        SongSort.OWN -> when (place.kind) {
            Place.Kind.ALBUM -> R.string.sort_own_album
            Place.Kind.HISTORY -> R.string.sort_own_history
            Place.Kind.FAVORITES -> R.string.sort_own_favorites
            else -> R.string.sort_own_playlist
        }
        SongSort.ADDED -> R.string.sort_added
        SongSort.TITLE -> R.string.sort_title
        SongSort.ARTIST -> R.string.sort_artist
        SongSort.ALBUM -> R.string.sort_album
        SongSort.LENGTH -> R.string.sort_length
    },
)

/** Back and a name that shows up once the big one has gone under it. */
@Composable
internal fun PlaceBar(title: String, showsTitle: Boolean, onBack: () -> Unit, trailing: @Composable () -> Unit = {}) {
    val titleAlpha by animateFloatAsState(if (showsTitle) 1f else 0f, label = "barTitle")
    Row(Modifier.fillMaxWidth().heightIn(min = 48.dp).padding(start = 4.dp, end = 6.dp), verticalAlignment = Alignment.CenterVertically) {
        IconAction(Icons.AutoMirrored.Rounded.ArrowBack, stringResource(R.string.cd_back), onBack, tint = FgBright, iconSize = 24.dp)
        Text(
            text = title,
            color = FgBright,
            fontSize = 17.sp,
            fontWeight = FontWeight.SemiBold,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.weight(1f).padding(horizontal = 4.dp).graphicsLayer { alpha = titleAlpha },
        )
        trailing()
    }
}

/** The songs of one list: a playlist, an album, an artist, the favorites or everything. */
@Composable
internal fun PlaceScreen(place: Place, library: MusicLibrary, viewModel: LibraryViewModel, onSearchEverywhere: (String) -> Unit) {
    // Deleted, or its last song is gone
    LaunchedEffect(library, place) { if (library.songs.isNotEmpty() && !library.has(place)) viewModel.back() }
    if (viewModel.isEditing && place.kind == Place.Kind.PLAYLIST) return PlaylistEditor(place, library, viewModel)

    val player = viewModel.player
    val view = viewModel.viewOf(place)
    val find = viewModel.find
    val selection = viewModel.selection
    val name = placeName(place, library)
    val all = remember(library, place) { library.songsOf(place) }
    val sorted = remember(library, place, view) { library.songsOf(place, view) }
    val songs = remember(sorted, find) { searchWords(find.orEmpty()).let { words -> if (words.isEmpty()) sorted else sorted.filter { it.matches(words) } } }
    val albums = remember(library, place) { library.index.artist(place.id)?.takeIf { place.kind == Place.Kind.ARTIST }?.let(library.index::albumsOf).orEmpty() }
    val album = library.index.album(place.id).takeIf { place.kind == Place.Kind.ALBUM }
    val addSongs = { viewModel.sheet = LibrarySheet.AddSongs(place.id) }

    val list = rememberLazyListState()
    val isScrolled by remember { derivedStateOf { list.firstVisibleItemIndex > 0 || list.firstVisibleItemScrollOffset > 120 } }
    val hasLetters = songs.size >= LETTERS_FROM && !view.isReversed && (view.sort == SongSort.TITLE || view.sort == SongSort.ARTIST)
    val letters = remember(songs, view, hasLetters) {
        if (hasLetters) songs.map { letterOf(if (view.sort == SongSort.TITLE) it.sortTitle else it.artist.orEmpty()) } else emptyList()
    }

    Column(Modifier.fillMaxSize().coverLight(all.firstOrNull(), isShown = !isScrolled)) {
        PlaceBar(name, isScrolled, onBack = { viewModel.back() }) {
            if (place.kind == Place.Kind.PLAYLIST && selection == null) {
                if (all.isEmpty()) {
                    IconAction(Icons.Rounded.MoreVert, stringResource(R.string.cd_place_menu), { viewModel.sheet = LibrarySheet.PlaceMenu(place) })
                } else {
                    TextAction(stringResource(R.string.add_songs), addSongs, icon = Icons.Rounded.Add)
                }
            }
        }
        Box(Modifier.weight(1f).fillMaxWidth()) {
            val showsAlbums = albums.isNotEmpty() && selection == null && find == null
            var headers = 1
            if (all.isNotEmpty()) headers++
            if (view.onlyFavorites) headers++
            if (showsAlbums) headers++
            LazyColumn(Modifier.fillMaxSize(), state = list, contentPadding = PaddingValues(bottom = if (selection != null) 132.dp else UNDER_PLAYER)) {
                item("header") {
                    val details = listOfNotNull(album?.artist, songCount(songs.size)).joinToString(" · ")
                    PlaceHeader(place, library, name, details, sort = if (album != null || all.isEmpty()) null else sortName(view.sort, place)) {
                        viewModel.sheet = LibrarySheet.Sort(place)
                    }
                }
                if (all.isNotEmpty()) {
                    item("actions") {
                        Box(Modifier.graphicsLayer { alpha = if (selection != null) 0.35f else 1f }) {
                            if (find != null) FindField(find, viewModel) else PlaceActions(place, viewModel, isEnabled = selection == null)
                        }
                    }
                }
                if (view.onlyFavorites) {
                    item("filter") {
                        TextAction(
                            text = stringResource(R.string.only_favorites_off),
                            onClick = { viewModel.toggleOnlyFavorites(place) },
                            modifier = Modifier.padding(horizontal = 6.dp),
                            icon = Icons.Rounded.Favorite,
                        )
                    }
                }
                if (showsAlbums) {
                    item("albums") {
                        LazyRow(
                            contentPadding = PaddingValues(horizontal = 16.dp),
                            horizontalArrangement = Arrangement.spacedBy(12.dp),
                            modifier = Modifier.padding(top = 4.dp, bottom = 12.dp),
                        ) {
                            items(albums, { it.id }) { PlaceCard(Place.album(it.id), library, songCount(it.songs.size), viewModel) { viewModel.open(Place.album(it.id)) } }
                        }
                    }
                }
                itemsIndexed(songs, key = { _, song -> song.key }) { index, song ->
                    SongRow(
                        song = song,
                        isCurrent = player.current?.uri == song.uri,
                        onClick = { if (selection != null) viewModel.select(song.key) else viewModel.play(sorted, song, place) },
                        onMenu = { viewModel.sheet = LibrarySheet.SongMenu(song.key) },
                        isSelected = selection?.contains(song.key),
                        onLongClick = { viewModel.select(song.key) },
                        onQueue = { viewModel.addToQueue(listOf(song)) },
                        // The numbers of the album itself, as long as nothing is left out
                        number = if (album != null && view.sort == SongSort.OWN && !view.isReversed && find.isNullOrBlank() && !view.onlyFavorites) index + 1 else null,
                        subtitle = when {
                            album != null -> song.artist.takeIf { it != album.artist }
                            place.kind == Place.Kind.ARTIST -> song.info.album
                            else -> song.artist
                        },
                        endPadding = if (hasLetters) LETTER_BAR_WIDTH - 6.dp else 0.dp,
                        modifier = Modifier.animateItem(fadeInSpec = null, fadeOutSpec = null),
                    )
                }
                if (songs.isEmpty()) item("empty") { NoSongs(place, find, view.onlyFavorites, addSongs, onSearchEverywhere) }
            }
            if (hasLetters && selection == null) LetterBar(letters, list, headers)
        }
    }
}

/** The first cover throws its colour on the top of the screen, also behind the status bar. */
@Composable
private fun Modifier.coverLight(song: Song?, isShown: Boolean): Modifier {
    if (song == null) return this
    val cover by rememberCover(song.uri, song.sizeBytes, large = false)
    val glow by produceState<Color?>(null, cover) { value = cover?.let { coverGlow(it) } }
    val strength = animateFloatAsState(if (isShown && glow != null) 0.24f else 0f, label = "coverLight")
    return drawBehind {
        val color = glow ?: return@drawBehind
        val top = -60.dp.toPx()
        val bottom = 230.dp.toPx()
        drawRect(
            Brush.verticalGradient(listOf(color.copy(alpha = strength.value), color.copy(alpha = 0f)), top, bottom),
            topLeft = Offset(0f, top),
            size = Size(size.width, bottom - top),
        )
    }
}

@Composable
private fun PlaceHeader(place: Place, library: MusicLibrary, name: String, details: String, sort: String?, onSort: () -> Unit) {
    Row(Modifier.fillMaxWidth().padding(start = 16.dp, end = 8.dp, bottom = 10.dp), verticalAlignment = Alignment.CenterVertically) {
        PlaceArt(place, library, 72.dp, corner = 10.dp)
        Spacer(Modifier.width(14.dp))
        Column(Modifier.weight(1f)) {
            Text(
                text = name,
                color = FgBright,
                fontSize = 22.sp,
                fontWeight = FontWeight.Bold,
                lineHeight = 27.sp,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.semantics { heading() },
            )
            Row(Modifier.heightIn(min = 36.dp), verticalAlignment = Alignment.CenterVertically) {
                Text(details, color = FgMuted, fontSize = 14.sp, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f, fill = false))
                if (sort != null) {
                    val description = stringResource(R.string.cd_sorting, sort)
                    Row(
                        Modifier
                            .padding(start = 4.dp)
                            .clip(CircleShape)
                            .clickable(role = Role.Button, onClick = onSort)
                            .heightIn(min = 44.dp)
                            .padding(horizontal = 8.dp)
                            .semantics { contentDescription = description },
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Icon(Icons.Rounded.Sort, contentDescription = null, tint = AccentOrange, modifier = Modifier.size(17.dp))
                        Spacer(Modifier.width(4.dp))
                        Text(sort, color = AccentOrange, fontSize = 14.sp, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    }
                }
            }
        }
    }
}

/** The only row of buttons, with the only orange one of the screen. */
@Composable
private fun PlaceActions(place: Place, viewModel: LibraryViewModel, isEnabled: Boolean) {
    val isPlaying = viewModel.isPlayingFrom(place) && viewModel.player.isPlaying
    // On a small screen or with large letters the words matter more than their icons
    val hasIcons = LocalConfiguration.current.run { screenWidthDp / fontScale } >= 350f
    Row(
        Modifier.fillMaxWidth().padding(start = 16.dp, end = 8.dp, bottom = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        AppButton(
            text = stringResource(if (isPlaying) R.string.cd_pause else R.string.cd_play),
            onClick = { viewModel.playPlace(place) },
            icon = (if (isPlaying) Icons.Rounded.Pause else Icons.Rounded.PlayArrow).takeIf { hasIcons },
            enabled = isEnabled,
            padding = 10.dp,
            modifier = Modifier.weight(1f),
        )
        AppButton(
            text = stringResource(R.string.place_shuffle),
            onClick = { viewModel.shufflePlace(place) },
            icon = Icons.Rounded.Shuffle.takeIf { hasIcons },
            look = ButtonLook.QUIET,
            enabled = isEnabled,
            padding = 10.dp,
            modifier = Modifier.weight(1f),
        )
        IconAction(Icons.Rounded.Search, stringResource(R.string.find_in_list), { if (isEnabled) viewModel.find = "" })
        IconAction(Icons.Rounded.MoreVert, stringResource(R.string.cd_place_menu), { if (isEnabled) viewModel.sheet = LibrarySheet.PlaceMenu(place) })
    }
}

@Composable
private fun FindField(find: String, viewModel: LibraryViewModel) {
    val focus = remember { FocusRequester() }
    LaunchedEffect(Unit) { focus.requestFocus() }
    AppTextField(
        value = find,
        onValueChange = { viewModel.find = it },
        hint = stringResource(R.string.find_in_list),
        icon = Icons.Rounded.Search,
        height = 46.dp,
        modifier = Modifier.padding(start = 16.dp, end = 16.dp, bottom = 8.dp).focusRequester(focus),
    ) { IconAction(Icons.Rounded.Close, stringResource(R.string.find_close), { viewModel.find = null }, iconSize = 18.dp) }
}

@Composable
private fun NoSongs(place: Place, find: String?, onlyFavorites: Boolean, onAdd: () -> Unit, onSearchEverywhere: (String) -> Unit) {
    when {
        !find.isNullOrBlank() -> EmptyNote(stringResource(R.string.find_nothing)) {
            AppButton(stringResource(R.string.find_everywhere), { onSearchEverywhere(find) }, look = ButtonLook.QUIET, icon = Icons.Rounded.Search)
        }
        onlyFavorites -> EmptyNote(stringResource(R.string.no_favorites_here))
        place.kind == Place.Kind.PLAYLIST -> EmptyNote(stringResource(R.string.playlist_empty)) {
            AppButton(stringResource(R.string.add_songs), onAdd, icon = Icons.Rounded.Add)
        }
        place.kind == Place.Kind.FAVORITES -> EmptyNote(stringResource(R.string.favorites_empty), stringResource(R.string.favorites_empty_text))
        else -> EmptyNote(stringResource(R.string.place_empty))
    }
}

/** The playlist as it is put in order: a button to take a song off, and a handle to move it. */
@Composable
private fun PlaylistEditor(place: Place, library: MusicLibrary, viewModel: LibraryViewModel) {
    val songs = remember(library, place) { library.songsOf(place) }
    var order by remember(songs) { mutableStateOf(songs) }
    val list = rememberLazyListState()
    fun move(song: Song, to: Song) {
        order = order.movedTo(song, to)
    }
    fun save() = viewModel.orderPlaylist(place.id, order.map { it.key })
    val reorder = rememberReorderState(
        list,
        onMove = { moved, to ->
            val song = order.firstOrNull { it.key == moved }
            val target = order.firstOrNull { it.key == to }
            if (song != null && target != null) move(song, target)
        },
        onDrop = { save() },
    )
    Column(Modifier.fillMaxSize()) {
        PlaceBar(stringResource(R.string.playlist_edit), showsTitle = true, onBack = { viewModel.back() }) {
            TextAction(stringResource(R.string.btn_done), { viewModel.back() })
        }
        LazyColumn(Modifier.weight(1f), state = list, contentPadding = PaddingValues(bottom = UNDER_PLAYER)) {
            itemsIndexed(order, key = { _, song -> song.key }) { index, song ->
                val isMoved = reorder.movedKey == song.key
                Row(
                    Modifier
                        .then(if (isMoved) Modifier else Modifier.animateItem())
                        .movedBy(reorder, song.key)
                        .movedLook(isMoved)
                        .fillMaxWidth()
                        .heightIn(min = 58.dp)
                        .padding(start = 4.dp, end = 4.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    IconAction(Icons.Rounded.Close, stringResource(R.string.cd_take_off, song.title), { viewModel.removeFromPlaylist(place.id, setOf(song.key)) }, iconSize = 18.dp)
                    SongCover(song, 44.dp)
                    Spacer(Modifier.width(12.dp))
                    RowTexts(song.title, song.artist, Modifier.weight(1f))
                    ReorderHandle(
                        reorder,
                        song.key,
                        song.title,
                        onUp = order.getOrNull(index - 1)?.let { { move(song, it); save() } },
                        onDown = order.getOrNull(index + 1)?.let { { move(song, it); save() } },
                    )
                }
            }
        }
    }
}

/** All playlists, albums or artists. */
@Composable
internal fun IndexScreen(place: Place, library: MusicLibrary, viewModel: LibraryViewModel) {
    Column(Modifier.fillMaxSize()) {
        PlaceBar(placeName(place, library), showsTitle = true, onBack = { viewModel.back() })
        when (place.kind) {
            Place.Kind.PLAYLISTS -> PlaylistIndex(library, viewModel)
            Place.Kind.ALBUMS -> AlbumIndex(library, viewModel)
            else -> ArtistIndex(library, viewModel)
        }
    }
}

@Composable
internal fun PlaceRow(place: Place, library: MusicLibrary, subtitle: String, onClick: () -> Unit, modifier: Modifier = Modifier) {
    Row(
        modifier
            .fillMaxWidth()
            .clickable(role = Role.Button, onClick = onClick)
            .heightIn(min = 60.dp)
            .padding(horizontal = 16.dp, vertical = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        PlaceArt(place, library, 46.dp)
        Spacer(Modifier.width(12.dp))
        RowTexts(placeName(place, library), subtitle, Modifier.weight(1f))
    }
}

@Composable
private fun PlaylistIndex(library: MusicLibrary, viewModel: LibraryViewModel) {
    LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(bottom = UNDER_PLAYER)) {
        item("new") {
            TextAction(stringResource(R.string.playlist_new), { viewModel.sheet = LibrarySheet.NamePlaylist() }, Modifier.padding(horizontal = 6.dp), Icons.Rounded.Add)
        }
        if (library.user.history.isNotEmpty()) {
            item("history") { PlaceRow(Place.History, library, songCount(library.songsOf(Place.History).size), { viewModel.open(Place.History) }) }
        }
        items(library.user.playlists, { it.id }) {
            val place = Place.playlist(it.id)
            PlaceRow(place, library, songCount(library.songsOf(place).size), { viewModel.open(place) })
        }
    }
}

@Composable
private fun AlbumIndex(library: MusicLibrary, viewModel: LibraryViewModel) {
    var width by remember { mutableStateOf(0) }
    LazyVerticalGrid(
        columns = GridCells.Adaptive(150.dp),
        contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 4.dp, bottom = UNDER_PLAYER),
        horizontalArrangement = Arrangement.spacedBy(14.dp),
        verticalArrangement = Arrangement.spacedBy(16.dp),
        modifier = Modifier.fillMaxSize(),
    ) {
        items(library.index.albums.size, { library.index.albums[it].id }) { index ->
            val album = library.index.albums[index]
            val place = Place.album(album.id)
            Column(Modifier.clip(RoundedCornerShape(10.dp)).clickable(role = Role.Button) { viewModel.open(place) }.onSizeChanged { width = it.width }) {
                val size = with(LocalDensity.current) { width.toDp() }.coerceAtLeast(150.dp)
                PlaceArt(place, library, size, corner = 10.dp)
                RowTexts(album.name, album.artist, Modifier.padding(top = 7.dp), if (viewModel.isPlayingFrom(place)) AccentOrange else FgBright)
            }
        }
    }
}

@Composable
private fun ArtistIndex(library: MusicLibrary, viewModel: LibraryViewModel) {
    val artists = library.index.artists
    val list = rememberLazyListState()
    val letters = remember(artists) { artists.map { letterOf(it.name) } }
    Box(Modifier.fillMaxSize()) {
        LazyColumn(Modifier.fillMaxSize(), state = list, contentPadding = PaddingValues(bottom = UNDER_PLAYER)) {
            items(artists, { it.id }) {
                val place = Place.artist(it.id)
                PlaceRow(place, library, songCount(it.songs.size), { viewModel.open(place) }, Modifier.padding(end = LETTER_BAR_WIDTH))
            }
        }
        LetterBar(letters, list, firstRow = 0)
    }
}

@Composable
internal fun LibraryBackHandler(viewModel: LibraryViewModel, isEnabled: Boolean) {
    BackHandler(enabled = isEnabled && viewModel.canGoBack) { viewModel.back() }
}
