package com.ghostrip.downloader.ui.library

import android.app.Application
import android.content.IntentSender
import android.net.Uri
import android.os.Build
import android.provider.MediaStore
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import com.ghostrip.downloader.R
import com.ghostrip.downloader.data.DeleteResult
import com.ghostrip.downloader.data.LibraryStore
import com.ghostrip.downloader.data.LibraryTrackItem
import com.ghostrip.downloader.data.ListView
import com.ghostrip.downloader.data.Lyrics
import com.ghostrip.downloader.data.MusicLibrary
import com.ghostrip.downloader.data.Place
import com.ghostrip.downloader.data.Playlist
import com.ghostrip.downloader.data.PlaylistCovers
import com.ghostrip.downloader.data.RecentPlace
import com.ghostrip.downloader.data.Song
import com.ghostrip.downloader.data.SongEdit
import com.ghostrip.downloader.data.SongIndex
import com.ghostrip.downloader.data.SongRef
import com.ghostrip.downloader.data.SongSort
import com.ghostrip.downloader.data.TrackFiles
import com.ghostrip.downloader.data.TrackTags
import com.ghostrip.downloader.data.UserLibrary
import com.ghostrip.downloader.service.DownloadCoordinator
import com.ghostrip.downloader.ui.UiMessages
import com.ghostrip.downloader.ui.main.InAppPlayer
import com.ghostrip.downloader.ui.main.PlayerItem
import java.util.UUID
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.conflate
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.flowOn
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.launch

/** What lies over the library, or over the full player. */
internal sealed interface LibrarySheet {
    /** [isInPlayer] leaves out what makes no sense for the song that plays: the queue, selecting and deleting. */
    data class SongMenu(val key: String, val isInPlayer: Boolean = false) : LibrarySheet
    data object Selection : LibrarySheet
    data class PickPlaylist(val keys: List<String>) : LibrarySheet

    /** A new playlist with [songs] when [id] is null. */
    data class NamePlaylist(val id: String? = null, val songs: List<SongRef> = emptyList()) : LibrarySheet
    data class PlaceMenu(val place: Place) : LibrarySheet
    data class Sort(val place: Place) : LibrarySheet
    data class AddSongs(val playlistId: String) : LibrarySheet
    data class EditSong(val key: String) : LibrarySheet
    data class Delete(val keys: List<String>) : LibrarySheet
}

internal fun Song.toPlayerItem() = PlayerItem(uri, fileName, mimeType, sizeBytes)

internal class LibraryViewModel(application: Application) : AndroidViewModel(application) {
    private val context = application.applicationContext
    private val store = LibraryStore.get(context)
    val player = InAppPlayer.get(context)

    /** Counts up while tags are read from the files. */
    private val tagsRead = MutableStateFlow(0)

    private val index: Flow<SongIndex> = combine(
        DownloadCoordinator.libraryTracks,
        store.state.map { it.edits }.distinctUntilChanged(),
        tagsRead,
    ) { tracks, edits, _ -> tracks to edits }
        .conflate()
        .map { (tracks, edits) -> SongIndex(tracks.map { it.toSong(edits) }) }

    val library: StateFlow<MusicLibrary> = combine(index, store.state, ::MusicLibrary)
        .flowOn(Dispatchers.Default)
        .stateIn(viewModelScope, SharingStarted.Eagerly, MusicLibrary.Empty)

    /** The lists that were opened one from another; the last one is on the screen. */
    var places by mutableStateOf<List<Place>>(emptyList())
        private set
    private var views by mutableStateOf<Map<Place, ListView>>(emptyMap())

    /** What the user looks for in the open list; null while the field is closed. */
    var find by mutableStateOf<String?>(null)

    /** The keys of the picked songs; null while nothing is being picked. */
    var selection by mutableStateOf<Set<String>?>(null)
        private set

    /** The open playlist shows handles instead of menus. */
    var isEditing by mutableStateOf(false)
    var sheet by mutableStateOf<LibrarySheet?>(null)

    /** The text of the Search tab. */
    var query by mutableStateOf("")
    var showsAllResults by mutableStateOf(false)

    init {
        viewModelScope.launch {
            DownloadCoordinator.libraryTracks.collectLatest { tracks ->
                if (tracks.isEmpty()) return@collectLatest
                store.update { it.relinked(tracks.map { track -> SongRef(track.uri.toString(), track.displayName) }) }
                TrackTags.readAll(context, tracks) { tagsRead.value++ }
            }
        }
        viewModelScope.launch { PlaylistCovers.clean(context, store.state.value.playlists.mapNotNullTo(mutableSetOf()) { it.cover }) }
    }

    private fun LibraryTrackItem.toSong(edits: Map<String, SongEdit>): Song {
        val key = uri.toString()
        val tags = TrackTags.tagsOf(this)
        val info = edits[key]?.let { tags.copy(title = it.title, artist = it.artist.ifBlank { null }) } ?: tags
        return Song(key, displayName, info, sizeBytes, dateModifiedSec, mimeType)
    }

    // Places

    fun open(place: Place) {
        leaveModes()
        if (places.lastOrNull() != place) places = places + place
    }

    /** False when there was nothing to go back from. */
    fun back(): Boolean {
        when {
            selection != null -> selection = null
            isEditing -> isEditing = false
            find != null -> find = null
            places.isNotEmpty() -> places = places.dropLast(1)
            showsAllResults -> showsAllResults = false
            else -> return false
        }
        return true
    }

    val canGoBack: Boolean get() = selection != null || isEditing || find != null || places.isNotEmpty() || showsAllResults

    fun closePlaces() {
        leaveModes()
        places = emptyList()
        showsAllResults = false
    }

    private fun leaveModes() {
        selection = null
        isEditing = false
        find = null
    }

    fun viewOf(place: Place): ListView = views[place] ?: ListView(MusicLibrary.defaultSort(place))

    /** The same choice again turns the order round. */
    fun sortBy(place: Place, sort: SongSort) {
        val view = viewOf(place)
        views = views + (place to if (view.sort == sort) view.copy(isReversed = !view.isReversed) else view.copy(sort = sort, isReversed = false))
    }

    fun toggleOnlyFavorites(place: Place) {
        val view = viewOf(place)
        views = views + (place to view.copy(onlyFavorites = !view.onlyFavorites))
    }

    fun songsOf(place: Place): List<Song> = library.value.songsOf(place, viewOf(place))

    // Playing

    fun play(songs: List<Song>, song: Song, from: Place?) {
        if (player.current?.uri == song.uri) return player.togglePlaying()
        player.play(songs.map { it.toPlayerItem() }, songs.indexOf(song).coerceAtLeast(0), from, ::openElsewhere)
    }

    /** Whether [place] is what the player goes through. */
    fun isPlayingFrom(place: Place): Boolean = player.queue != null && player.source == place

    fun playPlace(place: Place) {
        if (isPlayingFrom(place)) return player.togglePlaying()
        val songs = songsOf(place)
        if (songs.isEmpty()) return
        val first = if (player.shuffle) songs.random() else songs.first()
        player.play(songs.map { it.toPlayerItem() }, songs.indexOf(first), place, ::openElsewhere)
    }

    fun shufflePlace(place: Place) {
        val songs = songsOf(place)
        if (songs.isNotEmpty()) player.startShuffled(songs.map { it.toPlayerItem() }, place, ::openElsewhere)
    }

    /** Goes on where the user has stopped in a list. */
    fun resume(recent: RecentPlace) {
        if (isPlayingFrom(recent.place)) return player.togglePlaying()
        val songs = songsOf(recent.place)
        if (songs.isEmpty()) return
        val start = songs.indexOfFirst { it.key == recent.songKey }.coerceAtLeast(0)
        player.play(songs.map { it.toPlayerItem() }, start, recent.place, ::openElsewhere)
    }

    fun playNext(songs: List<Song>) = addToPlayer(songs, R.string.msg_plays_next) { player.playNext(it) }

    fun addToQueue(songs: List<Song>) = addToPlayer(songs, R.string.msg_queued) { player.addToQueue(it) }

    private fun addToPlayer(songs: List<Song>, text: Int, add: (List<PlayerItem>) -> Unit) {
        if (songs.isEmpty()) return
        val before = player.queue
        add(songs.map { it.toPlayerItem() })
        val after = player.queue
        // The first track of an empty queue starts to play, and the player shows that
        if (before == null) return
        UiMessages.show(context.getString(text, nameOf(songs))) { player.restoreQueue(before, after) }
    }

    private fun nameOf(songs: List<Song>): String =
        songs.singleOrNull()?.title ?: context.resources.getQuantityString(R.plurals.song_count, songs.size, songs.size)

    private fun openElsewhere(item: PlayerItem) {
        viewModelScope.launch {
            if (!TrackFiles.openInOtherApp(context, item.uri, item.mimeType)) show(R.string.no_audio_player)
        }
    }

    fun openInOtherApp(song: Song) = openElsewhere(song.toPlayerItem())

    fun share(songs: List<Song>) {
        viewModelScope.launch { if (!TrackFiles.share(context, songs.map { it.uri })) show(R.string.share_failed) }
    }

    // Selecting

    fun select(key: String) {
        val chosen = selection.orEmpty()
        selection = if (key in chosen) chosen - key else chosen + key
    }

    fun startSelecting() {
        find = null
        selection = emptySet()
    }

    fun selectAll(songs: List<Song>) {
        val all = songs.mapTo(LinkedHashSet()) { it.key }
        selection = if (selection?.containsAll(all) == true) emptySet() else all
    }

    fun stopSelecting() {
        selection = null
    }

    /** The picked songs in the order of the open list. */
    fun selectedSongs(): List<Song> {
        val chosen = selection.orEmpty()
        val inPlace = places.lastOrNull()?.let(::songsOf).orEmpty().filter { it.key in chosen }
        val shown = inPlace.mapTo(HashSet()) { it.key }
        return inPlace + (chosen - shown).mapNotNull(library.value::song)
    }

    // Favorites and playlists

    fun toggleFavorite(song: SongRef) = store.update { it.toggleFavorite(song) }

    fun isFavorite(key: String): Boolean = store.state.value.isFavorite(key)

    fun createPlaylist(name: String, songs: List<SongRef>): String {
        val playlist = Playlist(UUID.randomUUID().toString(), name.trim(), songs.distinctBy { it.key })
        store.update { it.withPlaylist(playlist) }
        return playlist.id
    }

    fun tellPlaylistCreated(name: String) = UiMessages.show(context.getString(R.string.msg_playlist_created, name.trim()))

    fun changePlaylist(id: String, name: String, cover: String?) =
        store.update { library -> library.changePlaylist(id) { it.copy(name = name.trim(), cover = cover) } }

    /** Tells what was done only when [isQuiet] is off; the sheet for adding songs shows it by itself. */
    fun addToPlaylist(id: String, songs: List<Song>, isQuiet: Boolean = false) {
        val before = store.state.value.playlist(id) ?: return
        store.update { it.addToPlaylist(id, songs.map(Song::ref)) }
        if (!isQuiet) UiMessages.show(context.getString(R.string.msg_added_to, before.name)) { restoreSongs(before) }
    }

    fun removeFromPlaylist(id: String, keys: Set<String>, isQuiet: Boolean = false) {
        val before = store.state.value.playlist(id) ?: return
        store.update { it.removeFromPlaylist(id, keys) }
        if (!isQuiet) UiMessages.show(context.getString(R.string.msg_removed_from, before.name)) { restoreSongs(before) }
    }

    private fun restoreSongs(before: Playlist) = store.update { library -> library.changePlaylist(before.id) { it.copy(songs = before.songs) } }

    fun orderPlaylist(id: String, keys: List<String>) = store.update { it.orderPlaylist(id, keys) }

    fun deletePlaylist(id: String) {
        val before: UserLibrary = store.state.value
        val playlist = before.playlist(id) ?: return
        val place = Place.playlist(id)
        store.update { it.deletePlaylist(id) }
        places = places.filter { it != place }
        leaveModes()
        UiMessages.show(context.getString(R.string.msg_playlist_deleted, playlist.name)) {
            store.update { now ->
                // Only this playlist comes back: something else may have changed since
                val at = before.playlists.indexOf(playlist).coerceAtMost(now.playlists.size)
                now.copy(playlists = now.playlists.take(at) + playlist + now.playlists.drop(at))
            }
        }
    }

    fun setPlaylistPicture(picture: Uri, onSaved: (String) -> Unit) {
        viewModelScope.launch {
            val name = PlaylistCovers.save(context, picture)
            if (name != null) onSaved(name) else show(R.string.cover_failed)
        }
    }

    // Searching

    fun rememberSearch() = store.update { it.searched(query) }

    fun clearSearches() = store.update { it.copy(searches = emptyList()) }

    // The files

    fun editSong(key: String, title: String, artist: String) {
        val song = library.value.song(key) ?: return
        store.update { library ->
            library.copy(edits = library.edits + (key to SongEdit(title.trim().ifEmpty { song.title }, artist.trim())))
        }
        player.onTagsChanged()
    }

    /** The files that wait for the answer of the user to the question of Android. */
    private var waitingForConsent: List<Song> = emptyList()

    /** [askUser] shows the question Android asks before it lets the app delete files it did not save itself. */
    fun delete(songs: List<Song>, askUser: (IntentSender) -> Unit) {
        viewModelScope.launch {
            val gone = mutableListOf<Song>()
            val refused = mutableListOf<Song>()
            var question: IntentSender? = null
            var hasFailed = false
            for ((place, song) in songs.withIndex()) {
                when (val result = TrackFiles.delete(context, song.uri)) {
                    DeleteResult.Deleted -> gone += song
                    DeleteResult.Failed -> hasFailed = true
                    is DeleteResult.NeedsConsent -> {
                        refused += song
                        question = question ?: result.question
                        // Android 10 asks about one file at a time; the rest goes on after the answer
                        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) {
                            refused += songs.drop(place + 1)
                            break
                        }
                    }
                }
            }
            onDeleted(gone)
            if (hasFailed) show(R.string.delete_failed)
            if (refused.isEmpty()) return@launch
            waitingForConsent = refused
            (TrackFiles.deleteQuestion(context, refused.map { it.uri }) ?: question)?.let(askUser)
        }
    }

    /** The user said yes. From Android 11 on the system has then deleted the files by itself. */
    fun onDeleteAllowed(askUser: (IntentSender) -> Unit) {
        val songs = waitingForConsent
        waitingForConsent = emptyList()
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R && songs.all { it.uri.authority == MediaStore.AUTHORITY }) onDeleted(songs) else delete(songs, askUser)
    }

    private fun onDeleted(songs: List<Song>) {
        if (songs.isEmpty()) return
        songs.forEach {
            player.forget(it.uri)
            Lyrics.received(context).delete(it.key)
        }
        store.update { library -> library.without(songs.mapTo(HashSet()) { it.key }) }
        selection = null
        DownloadCoordinator.refreshLibrary(context)
        UiMessages.show(context.getString(R.string.msg_deleted, nameOf(songs)))
    }

    private fun show(text: Int) = UiMessages.show(context.getString(text))
}
