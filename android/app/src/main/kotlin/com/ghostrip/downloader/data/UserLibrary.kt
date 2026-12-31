package com.ghostrip.downloader.data

import org.json.JSONArray
import org.json.JSONObject

/** A saved file: its address, and its name to find it again when the address has changed. */
data class SongRef(val key: String, val fileName: String)

/** Better tags from the user; the file itself stays as it is. */
data class SongEdit(val title: String, val artist: String)

data class Playlist(
    val id: String,
    val name: String,
    val songs: List<SongRef> = emptyList(),
    /** The name of an own picture, see [PlaylistCovers]; null for the covers of the songs. */
    val cover: String? = null,
)

/** Something the user can open and play. [id] tells the playlist, album or artist. */
data class Place(val kind: Kind, val id: String = "") {
    enum class Kind { ALL, FAVORITES, HISTORY, PLAYLIST, ALBUM, ARTIST, PLAYLISTS, ALBUMS, ARTISTS }

    /** A list of lists instead of songs. */
    val isIndex: Boolean get() = kind == Kind.PLAYLISTS || kind == Kind.ALBUMS || kind == Kind.ARTISTS

    companion object {
        val All = Place(Kind.ALL)
        val Favorites = Place(Kind.FAVORITES)
        val History = Place(Kind.HISTORY)
        val Playlists = Place(Kind.PLAYLISTS)
        val Albums = Place(Kind.ALBUMS)
        val Artists = Place(Kind.ARTISTS)

        fun playlist(id: String) = Place(Kind.PLAYLIST, id)
        fun album(id: String) = Place(Kind.ALBUM, id)
        fun artist(id: String) = Place(Kind.ARTIST, id)
    }
}

/** Where the user stopped in a list. */
data class RecentPlace(val place: Place, val songKey: String)

/** Everything the user has put together on this phone, apart from the files. */
data class UserLibrary(
    val favorites: List<SongRef> = emptyList(),
    val playlists: List<Playlist> = emptyList(),
    /** The newest first. */
    val history: List<SongRef> = emptyList(),
    val recent: List<RecentPlace> = emptyList(),
    val searches: List<String> = emptyList(),
    val edits: Map<String, SongEdit> = emptyMap(),
) {
    fun playlist(id: String): Playlist? = playlists.firstOrNull { it.id == id }

    fun isFavorite(key: String): Boolean = favorites.any { it.key == key }

    fun toggleFavorite(song: SongRef): UserLibrary =
        copy(favorites = if (isFavorite(song.key)) favorites.filter { it.key != song.key } else listOf(song) + favorites)

    /** The new playlist stands first. */
    fun withPlaylist(playlist: Playlist): UserLibrary = copy(playlists = listOf(playlist) + playlists)

    fun changePlaylist(id: String, change: (Playlist) -> Playlist): UserLibrary =
        copy(playlists = playlists.map { if (it.id == id) change(it) else it })

    /** A song is only once on a playlist. */
    fun addToPlaylist(id: String, songs: List<SongRef>): UserLibrary = changePlaylist(id) { list ->
        val known = list.songs.mapTo(mutableSetOf()) { it.key }
        list.copy(songs = list.songs + songs.filter { known.add(it.key) })
    }

    fun removeFromPlaylist(id: String, keys: Set<String>): UserLibrary =
        changePlaylist(id) { list -> list.copy(songs = list.songs.filter { it.key !in keys }) }

    /** [keys] is the new order of the songs that can be seen; the ones whose file is away for now stay at the end. */
    fun orderPlaylist(id: String, keys: List<String>): UserLibrary = changePlaylist(id) { list ->
        val byKey = list.songs.associateBy { it.key }
        val ordered = keys.mapNotNull(byKey::get)
        val moved = keys.toSet()
        list.copy(songs = ordered + list.songs.filter { it.key !in moved })
    }

    fun deletePlaylist(id: String): UserLibrary = copy(
        playlists = playlists.filter { it.id != id },
        recent = recent.filter { it.place != Place.playlist(id) },
    )

    /** A song has started. [from] is the list it plays from, null for one that stands in no list. */
    fun played(song: SongRef, from: Place?): UserLibrary {
        val isWorthReturning = from != null && !from.isIndex && from.kind != Place.Kind.ALL && from.kind != Place.Kind.HISTORY
        return copy(
            history = (listOf(song) + history.filter { it.key != song.key }).take(HISTORY_SIZE),
            recent = if (from != null && isWorthReturning) {
                (listOf(RecentPlace(from, song.key)) + recent.filter { it.place != from }).take(RECENT_SIZE)
            } else {
                recent
            },
        )
    }

    fun searched(query: String): UserLibrary {
        val text = query.trim()
        if (text.length < 2) return this
        return copy(searches = (listOf(text) + searches.filter { !it.equals(text, ignoreCase = true) }).take(SEARCHES_SIZE))
    }

    /** The files are gone for good. */
    fun without(keys: Set<String>): UserLibrary = copy(
        favorites = favorites.filter { it.key !in keys },
        playlists = playlists.map { list -> list.copy(songs = list.songs.filter { it.key !in keys }) },
        history = history.filter { it.key !in keys },
        edits = edits - keys,
    )

    /**
     * After the folder was moved or Android has built its index again, the same files have new addresses.
     * What cannot be found stays: the SD card may only be away for a while.
     */
    fun relinked(files: List<SongRef>): UserLibrary {
        val known = files.mapTo(HashSet()) { it.key }
        val refs = favorites.asSequence() + playlists.asSequence().flatMap { it.songs } + history
        val lost = refs.filter { it.key !in known }.toList()
        if (lost.isEmpty()) return this
        val byName = files.groupBy { it.fileName }.mapNotNull { (name, same) -> same.singleOrNull()?.let { name to it } }.toMap()
        val moved = lost.mapNotNull { ref -> byName[ref.fileName]?.let { ref.key to it } }.toMap()
        if (moved.isEmpty()) return this
        fun List<SongRef>.moved() = map { moved[it.key] ?: it }.distinctBy { it.key }
        return copy(
            favorites = favorites.moved(),
            playlists = playlists.map { it.copy(songs = it.songs.moved()) },
            history = history.moved(),
            recent = recent.map { it.copy(songKey = moved[it.songKey]?.key ?: it.songKey) },
            edits = edits.mapKeys { (key, _) -> moved[key]?.key ?: key },
        )
    }

    fun encode(): String = JSONObject()
        .put("version", VERSION)
        .put("favorites", favorites.toJson())
        .put(
            "playlists",
            JSONArray(
                playlists.map {
                    JSONObject().put("id", it.id).put("name", it.name).put("cover", it.cover ?: JSONObject.NULL).put("songs", it.songs.toJson())
                },
            ),
        )
        .put("history", history.toJson())
        .put("recent", JSONArray(recent.map { JSONObject().put("kind", it.place.kind.name).put("id", it.place.id).put("song", it.songKey) }))
        .put("searches", JSONArray(searches))
        .put("edits", JSONArray(edits.map { (key, edit) -> JSONObject().put("key", key).put("title", edit.title).put("artist", edit.artist) }))
        .toString()

    companion object {
        private const val HISTORY_SIZE = 100
        private const val RECENT_SIZE = 8
        private const val SEARCHES_SIZE = 5

        /** The form in which [encode] writes. */
        private const val VERSION = 1

        /** Throws [org.json.JSONException] when the text is damaged. */
        fun decode(json: String): UserLibrary = decodeWhatFits(json).library

        /** One entry that is damaged or from a newer version is left out, and the rest stays. Throws like [decode]. */
        internal fun decodeWhatFits(json: String): Decoded {
            val root = JSONObject(json)
            var isPartial = root.optInt("version", VERSION) > VERSION

            fun <T : Any> JSONObject.list(name: String, read: JSONArray.(Int) -> T?): List<T> {
                val items = optJSONArray(name)
                if (items == null) {
                    if (!isNull(name)) isPartial = true
                    return emptyList()
                }
                return (0 until items.length()).mapNotNull { i -> items.read(i).also { if (it == null) isPartial = true } }
            }

            fun <T : Any> JSONObject.entries(name: String, read: (JSONObject) -> T?): List<T> = list(name) { i -> optJSONObject(i)?.let(read) }

            fun JSONObject.songs(name: String) = entries(name) { item ->
                item.text("key")?.takeIf { it.isNotEmpty() }?.let { SongRef(it, item.text("name").orEmpty()) }
            }

            val library = UserLibrary(
                favorites = root.songs("favorites"),
                playlists = root.entries("playlists") { item ->
                    item.text("id")?.let { Playlist(it, item.text("name").orEmpty(), item.songs("songs"), item.text("cover")) }
                },
                history = root.songs("history"),
                recent = root.entries("recent") { item ->
                    val kind = Place.Kind.entries.firstOrNull { it.name == item.optString("kind") } ?: return@entries null
                    val id = item.text("id") ?: return@entries null
                    item.text("song")?.let { RecentPlace(Place(kind, id), it) }
                },
                searches = root.list("searches") { i -> if (isNull(i)) null else optString(i) },
                edits = root.entries("edits") { item ->
                    val key = item.text("key") ?: return@entries null
                    item.text("title")?.let { key to SongEdit(it, item.text("artist").orEmpty()) }
                }.toMap(),
            )
            return Decoded(library, isPartial)
        }

        private fun List<SongRef>.toJson() = JSONArray(map { JSONObject().put("key", it.key).put("name", it.fileName) })

        // optString turns a JSON null into the word "null"
        private fun JSONObject.text(name: String): String? = if (isNull(name)) null else optString(name)
    }

    /** [isPartial] when the text holds more than [library] does, so writing over it would lose something. */
    internal class Decoded(val library: UserLibrary, val isPartial: Boolean)
}
