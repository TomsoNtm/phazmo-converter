package com.ghostrip.downloader.data

import android.net.Uri
import java.text.Collator
import java.text.Normalizer
import java.util.Locale

/** A saved song with everything the lists show about it. */
class Song(
    /** The address of the file. */
    val key: String,
    val fileName: String,
    val info: TrackInfo,
    val sizeBytes: Long = 0L,
    val addedSec: Long = 0L,
    val mimeType: String = "audio/*",
) {
    val uri: Uri by lazy(LazyThreadSafetyMode.PUBLICATION) { Uri.parse(key) }
    val ref: SongRef get() = SongRef(key, fileName)
    val title: String get() = info.title
    val artist: String? get() = info.artist

    /** The title from its first letter or digit on, as it is sorted. */
    val sortTitle: String = info.title.trimStart { !it.isLetterOrDigit() }.ifEmpty { info.title }
    internal val searchTitle = foldText(info.title)
    internal val searchArtist = foldText(info.artist.orEmpty())
    internal val searchText = "$searchTitle $searchArtist ${foldText(info.album.orEmpty())} ${foldText(readableFileName(fileName))}"

    fun matches(words: List<String>): Boolean = words.all { it in searchText }
}

class Album(val id: String, val name: String, val artist: String?, val songs: List<Song>) {
    private val searchText = foldText("$name ${artist.orEmpty()}")

    fun matches(words: List<String>): Boolean = words.all { it in searchText }
}

class Artist(val id: String, val name: String, val songs: List<Song>) {
    private val searchText = foldText(name)

    fun matches(words: List<String>): Boolean = words.all { it in searchText }
}

enum class SongSort { OWN, ADDED, TITLE, ARTIST, ALBUM, LENGTH }

/** How the songs of one place are shown. */
data class ListView(val sort: SongSort, val isReversed: Boolean = false, val onlyFavorites: Boolean = false)

data class SearchResults(val songs: List<Song>, val artists: List<Artist>, val albums: List<Album>, val playlists: List<Playlist>) {
    val isEmpty: Boolean get() = songs.isEmpty() && artists.isEmpty() && albums.isEmpty() && playlists.isEmpty()
}

/** The saved songs, sorted into albums and artists. Built away from the main thread. */
class SongIndex(songs: List<Song>) {
    /** The newest first. */
    val songs: List<Song> = songs.sortedByDescending { it.addedSec }
    val byKey: Map<String, Song> = songs.associateBy { it.key }

    val artists: List<Artist> = this.songs.filter { it.artist != null }
        .groupBy { foldText(it.artist!!) }
        .map { (id, own) -> Artist(id, own.first().artist!!, own.sortedWith(albumOrder)) }
        .sortedWith(compareBy(collator()) { it.name })

    /** One song alone is a single, not an album. */
    val albums: List<Album> = this.songs.filter { it.info.album != null }
        .groupBy { albumId(it)!! }
        .filterValues { it.size > 1 }
        .map { (id, own) ->
            val artist = own.firstNotNullOfOrNull { it.info.albumArtist } ?: own.mapNotNull { it.artist }.groupingBy { it }.eachCount().maxByOrNull { it.value }?.key
            Album(id, own.first().info.album!!, artist, own.sortedWith(albumOrder))
        }
        .sortedWith(compareBy(collator()) { it.name })
    private val albumById = albums.associateBy { it.id }
    private val artistById = artists.associateBy { it.id }

    fun album(id: String): Album? = albumById[id]
    fun artist(id: String): Artist? = artistById[id]
    fun albumOf(song: Song): Album? = albumId(song)?.let(albumById::get)
    fun artistOf(song: Song): Artist? = song.artist?.let { artistById[foldText(it)] }
    fun albumsOf(artist: Artist): List<Album> = artist.songs.mapNotNull(::albumOf).distinct()

    private companion object {
        val albumOrder = compareBy<Song, String?>(nullsLast()) { song -> song.info.album?.let(::foldText) }
            .thenBy { it.info.trackNumber ?: Int.MAX_VALUE }
            .thenBy { it.addedSec }

        /** Guests of single songs must not tear an album apart. */
        fun albumId(song: Song): String? {
            val album = song.info.album ?: return null
            val artist = song.info.albumArtist ?: song.artist?.split(", ", " feat", " ft.", " & ")?.first()
            return foldText("$album|${artist.orEmpty()}")
        }
    }
}

/** What the screens read: the songs together with the playlists and favorites. */
class MusicLibrary(val index: SongIndex, val user: UserLibrary) {
    val songs: List<Song> get() = index.songs
    val favoriteKeys: Set<String> = user.favorites.mapTo(HashSet()) { it.key }

    fun song(key: String): Song? = index.byKey[key]

    /** The songs of a place in its own order. */
    fun songsOf(place: Place): List<Song> = when (place.kind) {
        Place.Kind.ALL -> songs
        Place.Kind.FAVORITES -> resolve(user.favorites)
        Place.Kind.HISTORY -> resolve(user.history)
        Place.Kind.PLAYLIST -> resolve(user.playlist(place.id)?.songs.orEmpty())
        Place.Kind.ALBUM -> index.album(place.id)?.songs.orEmpty()
        Place.Kind.ARTIST -> index.artist(place.id)?.songs.orEmpty()
        Place.Kind.PLAYLISTS, Place.Kind.ALBUMS, Place.Kind.ARTISTS -> emptyList()
    }

    /** A deleted playlist, or an album whose last song is gone. */
    fun has(place: Place): Boolean = when (place.kind) {
        Place.Kind.PLAYLIST -> user.playlist(place.id) != null
        Place.Kind.ALBUM -> index.album(place.id) != null
        Place.Kind.ARTIST -> index.artist(place.id) != null
        else -> true
    }

    private fun resolve(refs: List<SongRef>) = refs.mapNotNull { index.byKey[it.key] }

    fun songsOf(place: Place, view: ListView, query: String = ""): List<Song> {
        val words = searchWords(query)
        val shown = songsOf(place).filter { (!view.onlyFavorites || it.key in favoriteKeys) && it.matches(words) }
        val sorted = sortSongs(shown, view.sort)
        return if (view.isReversed) sorted.asReversed() else sorted
    }

    fun search(query: String): SearchResults {
        val words = searchWords(query)
        if (words.isEmpty()) return SearchResults(emptyList(), emptyList(), emptyList(), emptyList())
        val phrase = words.joinToString(" ")
        fun score(song: Song): Int = when {
            song.searchTitle == phrase -> 5
            song.searchTitle.startsWith(phrase) -> 4
            " $phrase" in " ${song.searchTitle}" -> 3
            song.searchArtist.startsWith(phrase) -> 2
            " $phrase" in " ${song.searchArtist}" -> 1
            else -> 0
        }
        return SearchResults(
            songs = songs.filter { it.matches(words) }.sortedByDescending(::score),
            artists = index.artists.filter { it.matches(words) }.sortedByDescending { it.songs.size },
            albums = index.albums.filter { it.matches(words) },
            playlists = user.playlists.filter { list -> foldText(list.name).let { name -> words.all { it in name } } },
        )
    }

    /** The song a download would bring, when it is here already. */
    fun owned(title: String, artist: String): Song? {
        val name = foldText(title)
        val by = foldText(artist)
        return songs.firstOrNull { it.searchTitle == name && it.searchArtist == by }
    }

    companion object {
        val Empty = MusicLibrary(SongIndex(emptyList()), UserLibrary())

        fun defaultSort(place: Place): SongSort = when (place.kind) {
            Place.Kind.PLAYLIST, Place.Kind.ALBUM, Place.Kind.HISTORY, Place.Kind.FAVORITES -> SongSort.OWN
            Place.Kind.ARTIST -> SongSort.ALBUM
            else -> SongSort.ADDED
        }
    }
}

/** Polish letters stand where a Polish reader looks for them, digits in the order of their value do not matter here. */
private fun collator(): Collator = Collator.getInstance(Locale.forLanguageTag("pl")).apply { strength = Collator.SECONDARY }

internal fun sortSongs(songs: List<Song>, sort: SongSort): List<Song> {
    // Comparing keys is many times faster than comparing the texts each time
    val collator = collator()
    fun byText(text: (Song) -> String?): List<Song> =
        songs.map { song -> song to text(song)?.let(collator::getCollationKey) }
            .sortedWith(compareBy(nullsLast()) { it.second })
            .map { it.first }
    return when (sort) {
        SongSort.OWN -> songs
        SongSort.ADDED -> songs.sortedByDescending { it.addedSec }
        SongSort.TITLE -> byText { it.sortTitle }
        SongSort.ARTIST -> sortSongs(songs, SongSort.TITLE).let { titles ->
            titles.map { song -> song to song.artist?.let(collator::getCollationKey) }.sortedWith(compareBy(nullsLast()) { it.second }).map { it.first }
        }
        SongSort.ALBUM -> songs.sortedBy { it.info.trackNumber ?: Int.MAX_VALUE }
            .map { song -> song to song.info.album?.let(collator::getCollationKey) }.sortedWith(compareBy(nullsLast()) { it.second }).map { it.first }
        SongSort.LENGTH -> songs.sortedBy { it.info.durationMs }
    }
}

private val ACCENTS = Regex("\\p{Mn}+")

/** Small letters without accents. */
internal fun foldText(text: String): String =
    Normalizer.normalize(text.lowercase().replace('ł', 'l'), Normalizer.Form.NFD).replace(ACCENTS, "")

internal fun searchWords(query: String): List<String> = foldText(query).split(' ', '\t', '\n').filter { it.isNotEmpty() }

/** The letters on the edge of a long list. */
const val ALPHABET = "#ABCDEFGHIJKLMNOPQRSTUVWXYZ"

/** The letter a text stands under; everything but A to Z under "#". */
internal fun letterOf(text: String): Char = foldText(text.take(1)).firstOrNull()?.uppercaseChar()?.takeIf { it in 'A'..'Z' } ?: '#'

/** The first of [letters], which are in the order of the list, that stands under [letter] or after it. */
internal fun indexOfLetter(letters: List<Char>, letter: Char): Int {
    val wanted = ALPHABET.indexOf(letter)
    return letters.indexOfFirst { ALPHABET.indexOf(it) >= wanted }.takeIf { it >= 0 } ?: letters.lastIndex
}
