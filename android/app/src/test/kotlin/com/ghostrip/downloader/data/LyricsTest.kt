package com.ghostrip.downloader.data

import org.json.JSONArray
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class LyricsTest {
    @Test
    fun readsTimesAndSortsTheLines() {
        val lines = parseLrc("\uFEFF[ar:Someone]\r\n[00:12.50]Second <00:12.90>words\r\n[00:01.2][01:00]Refrain\r\nno time\r\n[00:20.00]")
        assertEquals(listOf(1_200L to "Refrain", 12_500L to "Second words", 20_000L to "", 60_000L to "Refrain"), lines.map { it.ms to it.text })
    }

    @Test
    fun movesTheLinesByTheOffset() {
        assertEquals(listOf(0L, 9_500L), parseLrc("[offset:+500]\n[00:00.20]a\n[00:10.00]b").map { it.ms })
    }

    @Test
    fun keepsLyricsWithoutTimes() {
        assertEquals(listOf("One", "", "Two"), parseLrc("\n\nOne\n\nTwo\n").map { it.text })
    }

    @Test
    fun findsTheSungLine() {
        val lines = parseLrc("[00:01.00]a\n[00:05.00]b")
        assertEquals(listOf(-1, 0, 0, 1, 1), listOf(999L, 1_000L, 4_999L, 5_000L, 90_000L).map { lineAt(lines, it) })
        assertEquals(-1, lineAt(parseLrc("plain"), 5_000L))
    }

    @Test
    fun looksForTheRealNameOfTheSong() {
        fun searches(title: String, artist: String?) = lyricsSearches(TrackInfo(title, artist)).map { it.artist to it.title }
        assertEquals(
            listOf("Rick Astley" to "Never Gonna Give You Up"),
            searches("Rick Astley - Never Gonna Give You Up (Official Video) [4K Remaster]", "Rick Astley"),
        )
        assertEquals(
            listOf("SomeLabel" to "Taco Hemingway – Deszcz na betonie", "Taco Hemingway" to "Deszcz na betonie"),
            searches("Taco Hemingway – Deszcz na betonie", "SomeLabel"),
        )
        assertEquals(listOf("Queen" to "Radio Ga Ga"), searches("Radio Ga Ga - Remastered 2011", "Queen - Topic"))
        assertEquals(emptyList<Pair<String, String>>(), searches("Voice memo", null))
        // Another recording has other times
        assertEquals(listOf("A" to "Song (Live)"), searches("Song (Live)", "A"))
    }

    @Test
    fun picksLyricsOfTheSameLength() {
        val results = JSONArray(
            """[{"duration":300,"syncedLyrics":"[00:01.00]long"},
                {"duration":200,"plainLyrics":"plain","syncedLyrics":null},
                {"duration":202,"plainLyrics":"x","syncedLyrics":"[00:01.00]right"}]""",
        )
        assertEquals("[00:01.00]right", bestLyrics(results, 201))
        assertEquals("plain", bestLyrics(results, 198))
        assertNull(bestLyrics(results, 100))
    }
}
