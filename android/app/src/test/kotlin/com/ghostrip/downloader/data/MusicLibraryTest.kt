package com.ghostrip.downloader.data

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class MusicLibraryTest {
    private fun song(title: String, artist: String?, album: String? = null, track: Int? = null, added: Long = 0L, length: Long = 0L, albumArtist: String? = null) =
        Song("content://$title", "$title.mp3", TrackInfo(title, artist, album, albumArtist, track, length), addedSec = added)

    private fun library(vararg songs: Song, user: UserLibrary = UserLibrary()) = MusicLibrary(SongIndex(songs.toList()), user)
    private fun List<Song>.titles() = map { it.title }

    @Test
    fun searchIgnoresAccentsAndTheOrderOfWords() {
        val slad = song("Ślad", "Kombii")
        assertTrue(slad.matches(searchWords("slad KOMB")))
        assertTrue(slad.matches(searchWords(" ")))
        assertFalse(slad.matches(searchWords("slad rick")))
        assertTrue(song("Łódź", null).matches(searchWords("lodz")))
        assertTrue(Song("k", "Rick_Astley - Never.mp3", TrackInfo("x", null)).matches(searchWords("never")))
    }

    @Test
    fun searchFindsEveryKindAndTheBestTitleFirst() {
        val library = library(
            song("Moja Noc", "Kombii", "C.D.", 1, added = 3),
            song("Nocny pociąg", "Kombii", "C.D.", 2, added = 2),
            song("Noc", "Inny", added = 1),
            user = UserLibrary(playlists = listOf(Playlist("1", "Na noc"), Playlist("2", "Rano"))),
        )
        val found = library.search("noc")
        assertEquals(listOf("Noc", "Nocny pociąg", "Moja Noc"), found.songs.titles())
        assertEquals(listOf("Na noc"), found.playlists.map { it.name })
        assertEquals(listOf("Kombii"), library.search("kombii").artists.map { it.name })
        assertEquals(listOf("C.D."), library.search("c.d. kombii").albums.map { it.name })
        assertTrue(library.search("abba").isEmpty)
        assertTrue(library.search(" ").isEmpty)
    }

    @Test
    fun anAlbumPlaysInTheOrderOfItsTracks() {
        val index = SongIndex(listOf(song("b", "X", "One", 1002), song("c", "X feat. Y", "One", 2001), song("a", "X", "One", 1001), song("d", "X", "Single")))
        val album = index.albums.single()
        assertEquals(listOf("a", "b", "c"), album.songs.titles())
        assertEquals("X", album.artist)
        assertEquals(album, index.albumOf(album.songs.first()))
    }

    @Test
    fun twoAlbumsOfTheSameNameStayApart() {
        val index = SongIndex(listOf(song("a", "X", "Hits"), song("b", "X", "Hits"), song("c", "Y", "Hits"), song("d", "Y", "Hits")))
        assertEquals(listOf("X", "Y"), index.albums.map { it.artist }.sortedBy { it })
    }

    @Test
    fun artistsStandInPolishOrderAndOnlyOnce() {
        val index = SongIndex(listOf(song("a", "Żabson"), song("b", "Łona"), song("c", "Lao Che"), song("d", "MATA"), song("e", "Mata"), song("f", null)))
        assertEquals(listOf("lao che", "lona", "mata", "zabson"), index.artists.map { it.id })
        assertEquals(2, index.artist("mata")!!.songs.size)
        assertNull(index.artistOf(song("f", null)))
    }

    @Test
    fun listsAreSortedBothWaysAndFiltered() {
        val user = UserLibrary().toggleFavorite(SongRef("content://Ćma", "Ćma.mp3"))
        val library = library(song("Dom", "B", added = 1, length = 3), song("Ćma", "C", added = 3, length = 1), song("(Cis)", null, added = 2, length = 2), user = user)
        fun titles(sort: SongSort, isReversed: Boolean = false) = library.songsOf(Place.All, ListView(sort, isReversed)).titles()
        assertEquals(listOf("Ćma", "(Cis)", "Dom"), titles(SongSort.ADDED))
        assertEquals(listOf("(Cis)", "Ćma", "Dom"), titles(SongSort.TITLE))
        assertEquals(listOf("Dom", "Ćma", "(Cis)"), titles(SongSort.TITLE, isReversed = true))
        assertEquals(listOf("Dom", "Ćma", "(Cis)"), titles(SongSort.ARTIST))
        assertEquals(listOf("Ćma", "(Cis)", "Dom"), titles(SongSort.LENGTH))
        assertEquals(listOf("Ćma"), library.songsOf(Place.All, ListView(SongSort.ADDED, onlyFavorites = true)).titles())
        assertEquals(listOf("Dom"), library.songsOf(Place.All, ListView(SongSort.ADDED), "do").titles())
    }

    @Test
    fun aPlaylistSkipsFilesThatAreAway() {
        val list = Playlist("1", "x", listOf(SongRef("gone", "gone.mp3"), SongRef("content://a", "a.mp3")))
        val library = library(song("a", null), user = UserLibrary(playlists = listOf(list)))
        assertEquals(listOf("a"), library.songsOf(Place.playlist("1")).titles())
        assertTrue(library.has(Place.playlist("1")))
        assertFalse(library.has(Place.playlist("2")))
        assertFalse(library.has(Place.album("x")))
    }

    @Test
    fun aSongThatIsHereAlreadyIsKnown() {
        val library = library(song("Ślad", "Kombii"))
        assertNotNull(library.owned("ślad", "KOMBII"))
        assertNull(library.owned("Ślad", "Inny"))
    }

    @Test
    fun theLettersLeadToTheNextOneThereIs() {
        assertEquals('L', letterOf("Łona"))
        assertEquals('#', letterOf("2Pac"))
        assertEquals('#', letterOf(""))
        val letters = listOf('#', 'A', 'A', 'L', 'Z')
        assertEquals(0, indexOfLetter(letters, '#'))
        assertEquals(1, indexOfLetter(letters, 'A'))
        assertEquals(3, indexOfLetter(letters, 'B'))
        assertEquals(4, indexOfLetter(listOf('A', 'B', 'C', 'D', 'E'), 'Z'))
    }
}
