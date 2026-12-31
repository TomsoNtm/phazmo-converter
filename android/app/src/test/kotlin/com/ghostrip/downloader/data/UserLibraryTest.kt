package com.ghostrip.downloader.data

import org.json.JSONException
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class UserLibraryTest {
    private fun song(name: String) = SongRef("content://$name", "$name.mp3")
    private val a = song("a")
    private val b = song("b")
    private val c = song("c")

    private fun withList(vararg songs: SongRef) = UserLibrary().withPlaylist(Playlist("1", "Drive", songs.toList()))
    private fun UserLibrary.names() = playlist("1")!!.songs.map { it.fileName.first() }.joinToString("")

    @Test
    fun aSongIsOnlyOnceOnAPlaylist() {
        assertEquals("abc", withList(a).addToPlaylist("1", listOf(b, a, c, b)).names())
    }

    @Test
    fun takingASongOffAPlaylistTouchesNothingElse() {
        val library = withList(a, b).toggleFavorite(a).played(a, Place.playlist("1"))
        val without = library.removeFromPlaylist("1", setOf(a.key))
        assertEquals("b", without.names())
        assertTrue(without.isFavorite(a.key))
        assertEquals(listOf(a), without.history)
    }

    @Test
    fun aNewOrderKeepsTheSongsThatAreAway() {
        assertEquals("cab", withList(a, b, c).orderPlaylist("1", listOf(c.key, a.key)).names())
        assertEquals("abc", withList(a, b, c).orderPlaylist("1", listOf("content://other")).names())
    }

    @Test
    fun aDeletedPlaylistIsNotOfferedAgain() {
        val library = withList(a).played(a, Place.playlist("1")).deletePlaylist("1")
        assertTrue(library.playlists.isEmpty())
        assertTrue(library.recent.isEmpty())
        assertEquals(listOf(a), library.history)
    }

    @Test
    fun theHeartGoesOnAndOff() {
        val library = UserLibrary().toggleFavorite(a).toggleFavorite(b)
        assertEquals(listOf(b, a), library.favorites)
        assertEquals(listOf(b), library.toggleFavorite(a).favorites)
    }

    @Test
    fun theLastPlaceComesFirstAndOnlyOnce() {
        val album = Place.album("x")
        val library = UserLibrary().played(a, album).played(b, Place.playlist("1")).played(c, album)
        assertEquals(listOf(RecentPlace(album, c.key), RecentPlace(Place.playlist("1"), b.key)), library.recent)
        assertEquals(listOf(c, b, a), library.history)
        assertEquals(listOf(a, c, b), library.played(a, null).history)
    }

    @Test
    fun allSongsAreNoPlaceToReturnTo() {
        val library = UserLibrary().played(a, Place.All).played(b, Place.History).played(c, null)
        assertTrue(library.recent.isEmpty())
        assertEquals(3, library.history.size)
    }

    @Test
    fun theHistoryDoesNotGrowForEver() {
        val library = (1..300).fold(UserLibrary()) { all, i -> all.played(song("$i"), Place.album("$i")) }
        assertEquals(100, library.history.size)
        assertEquals("300.mp3", library.history.first().fileName)
        assertEquals(8, library.recent.size)
    }

    @Test
    fun searchesAreKeptShort() {
        val library = listOf("abba", "queen", "ABBA", " ", "x").fold(UserLibrary()) { all, text -> all.searched(text) }
        assertEquals(listOf("ABBA", "queen"), library.searches)
    }

    @Test
    fun deletedFilesLeaveEverything() {
        val library = withList(a, b).toggleFavorite(a).played(a, null).copy(edits = mapOf(a.key to SongEdit("t", "x"))).without(setOf(a.key))
        assertEquals("b", library.names())
        assertTrue(library.favorites.isEmpty() && library.history.isEmpty() && library.edits.isEmpty())
    }

    @Test
    fun aMovedFileIsFoundByItsName() {
        val moved = SongRef("content://new/a", "a.mp3")
        val library = withList(a, b).toggleFavorite(a).played(a, Place.playlist("1")).copy(edits = mapOf(a.key to SongEdit("t", "x")))
        val linked = library.relinked(listOf(moved, b))
        assertEquals(listOf(moved, b), linked.playlist("1")!!.songs)
        assertEquals(listOf(moved), linked.favorites)
        assertEquals(moved.key, linked.recent.single().songKey)
        assertEquals(setOf(moved.key), linked.edits.keys)
    }

    @Test
    fun aFileThatIsAwayOrNotCertainStays() {
        val library = withList(a, b)
        assertEquals(library, library.relinked(listOf(b)))
        val two = listOf(SongRef("content://1", "a.mp3"), SongRef("content://2", "a.mp3"), b)
        assertEquals(library, library.relinked(two))
    }

    @Test
    fun everythingComesBackFromTheDisk() {
        val library = withList(a, b).withPlaylist(Playlist("2", "Żółw \"x\"", cover = "2-1.jpg"))
            .toggleFavorite(b).played(a, Place.playlist("1")).searched("żółw").copy(edits = mapOf(a.key to SongEdit("Tytuł", "")))
        assertEquals(library, UserLibrary.decode(library.encode()))
        assertEquals(UserLibrary(), UserLibrary.decode(UserLibrary().encode()))
        assertNull(UserLibrary.decode(library.encode()).playlist("1")!!.cover)
        assertFalse(UserLibrary.decode("{}").isFavorite("a"))
    }

    @Test
    fun aPlaceOfANewerVersionIsLeftOut() {
        assertTrue(UserLibrary.decode("""{"recent":[{"kind":"RADIO","id":"","song":"a"}]}""").recent.isEmpty())
        assertThrows(JSONException::class.java) { UserLibrary.decode("damaged") }
    }

    @Test
    fun oneDamagedEntryDoesNotTakeTheOthersAway() {
        val decoded = UserLibrary.decodeWhatFits(
            """{"version":1,
            "favorites":[{"key":"a","name":"a.mp3"},{"name":"b.mp3"},7,null,{"key":"c"}],
            "playlists":[{"id":"1","name":"Drive","songs":[{"key":"a","name":"a.mp3"},{"key":null}]},{"name":"no id"},{"id":"2"}],
            "history":"text",
            "recent":[{"kind":"FAVORITES","id":"","song":"a"},{"id":"1","song":"a"},{"kind":"ALBUM","id":"x"}],
            "searches":["abba",null],
            "edits":[{"key":"a","title":"T"},{"title":"T","artist":"A"}]}""",
        )
        val library = decoded.library
        assertTrue(decoded.isPartial)
        assertEquals(listOf(SongRef("a", "a.mp3"), SongRef("c", "")), library.favorites)
        assertEquals(listOf(Playlist("1", "Drive", listOf(SongRef("a", "a.mp3"))), Playlist("2", "")), library.playlists)
        assertTrue(library.history.isEmpty())
        assertEquals(listOf(RecentPlace(Place.Favorites, "a")), library.recent)
        assertEquals(listOf("abba"), library.searches)
        assertEquals(mapOf("a" to SongEdit("T", "")), library.edits)
    }

    @Test
    fun knowsWhenANewerVersionHasWrittenIt() {
        assertFalse(UserLibrary.decodeWhatFits(withList(a).encode()).isPartial)
        assertFalse(UserLibrary.decodeWhatFits("{}").isPartial)
        val newer = UserLibrary.decodeWhatFits(withList(a).encode().replace("\"version\":1", "\"version\":2"))
        assertTrue(newer.isPartial)
        assertEquals(withList(a), newer.library)
    }
}
