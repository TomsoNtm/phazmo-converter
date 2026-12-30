package com.ghostrip.downloader.data

import org.json.JSONArray
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class LyricsTest {
    @get:Rule
    val temp = TemporaryFolder()

    private fun short(words: List<LrcWord>?) = words?.map { Triple(it.ms, it.endMs, it.text) }
    private fun words(vararg words: Triple<Int, Int, String>) = words.map { (ms, endMs, text) -> Triple(ms.toLong(), endMs.toLong(), text) }
    private fun wordsOf(text: String) = short(parseLrc(text).first().words)

    // The same cases as in tests/lrc.test.ts of the PC

    @Test
    fun readsWordsWithTheirOwnTimes() {
        val line = parseLrc("[01:23.45] <01:23.45> And <01:23.70> we <01:24.02> left <01:24.300> all <01:24.90>").single()
        assertEquals(83_450L to "And we left all", line.ms to line.text)
        assertEquals(words(Triple(83_450, 83_700, "And "), Triple(83_700, 84_020, "we "), Triple(84_020, 84_300, "left "), Triple(84_300, 84_900, "all")), short(line.words))
        // The first word may have only the time of its line
        assertEquals(
            words(Triple(83_450, 83_700, "And "), Triple(83_700, 84_020, "we "), Triple(84_020, 86_520, "left")),
            wordsOf("[01:23.45] And <01:23.70> we <01:24.02> left"),
        )
    }

    @Test
    fun putsNoSpacesBetweenSyllables() {
        val line = parseLrc("[00:10.00] <00:10.00>beau<00:10.25>ti<00:10.50>ful <00:10.80>day").single()
        assertEquals("beautiful day", line.text)
        assertEquals(listOf("beau", "ti", "ful ", "day"), line.words?.map { it.text })
        assertEquals("beauti day", parseLrc("[00:10.00]<00:10.00>beau<00:10.25>ti<00:10.50> <00:10.80> day").single().text)
    }

    @Test
    fun readsWordTimesInSquareBrackets() {
        val expected = words(Triple(10_000, 10_300, "And "), Triple(10_300, 10_600, "we "), Triple(10_600, 11_000, "left"))
        assertEquals(expected, wordsOf("[00:10.00]And [00:10.30]we [00:10.60]left[00:11.00]"))
        assertEquals(expected, wordsOf("[00:10.00][00:10.00]And [00:10.30]we [00:10.60]left[00:11.00]"))
        val line = parseLrc("[00:09.80] [00:10.00] And [00:10.30] we [00:10.60] left [00:11.00]").single()
        assertEquals(9_800L to expected, line.ms to short(line.words))
    }

    @Test
    fun aWordWithoutAnEndIsSungUntilTheNextWordOrLine() {
        val lines = parseLrc("[00:01.00]<00:01.00>a <00:02.00>b\n[00:04.00]<00:04.00>c <00:05.00> <00:06.00>d")
        assertEquals(words(Triple(1_000, 2_000, "a "), Triple(2_000, 4_000, "b")), short(lines[0].words))
        assertEquals(words(Triple(4_000, 5_000, "c "), Triple(6_000, 8_500, "d")), short(lines[1].words))
    }

    @Test
    fun aRepeatedLineMovesItsWords() {
        for (start in listOf("[00:12.00][01:02.00]", "[01:02.00][00:12.00]")) {
            for ((open, close) in listOf("<" to ">", "[" to "]")) {
                val lines = parseLrc("$start And ${open}00:12.50$close we ${open}00:13.10$close")
                assertEquals(listOf(12_000L, 62_000L), lines.map { it.ms })
                assertEquals(words(Triple(12_000, 12_500, "And "), Triple(12_500, 13_100, "we")), short(lines[0].words))
                assertEquals(words(Triple(62_000, 62_500, "And "), Triple(62_500, 63_100, "we")), short(lines[1].words))
            }
        }
    }

    @Test
    fun theOffsetMovesWordsToo() {
        assertEquals(words(Triple(1_500, 1_900, "a "), Triple(1_900, 2_500, "b")), wordsOf("[offset:500]\n[00:02.00]<00:02.00>a <00:02.40>b<00:03.00>"))
    }

    @Test
    fun mixesLinesWithAndWithoutWordTimes() {
        val lines = parseLrc("[00:01.00]line\n[00:02.00]<00:02.00>a <00:02.40>b<00:03.00>\n[00:04.00]<00:04.00>\n[00:05.00]Yeah<00:05.50>")
        assertEquals(listOf("line" to null, "a b" to 2, "" to null, "Yeah" to 1), lines.map { it.text to it.words?.size })
        // Only the ends of lines are known here
        assertEquals(listOf(LyricLine(1_000, "One line")), parseLrc("[00:01.00]One line[00:02.00]"))
    }

    @Test
    fun tellsHowMuchOfAWordIsSung() {
        val word = LrcWord(10_000, 12_000, "a")
        assertEquals(listOf(0f, 0f, 0.25f, 1f, 1f), listOf(9_000L, 10_000L, 10_500L, 12_000L, 99_000L).map { wordProgress(word, it) })
        assertEquals(1f, wordProgress(LrcWord(10, 10, "a"), 10))
    }

    @Test
    fun aLineComesSoonerButNotBeforeTheLastWordIsOver() {
        val lines = parseLrc("[00:01.00]<00:01.00>a <00:02.00>b\n[00:03.00]<00:03.00>c <00:03.50>d<00:04.00>\n[00:05.00]e")
        assertEquals(listOf(0, 0, 1, 1, 2), listOf(900L, 2_900L, 3_000L, 4_700L, 4_900L).map { lineSoonAt(lines, it, 200) })
    }

    @Test
    fun keepsLyricsFromThePc() {
        val received = ReceivedLyrics(temp.root.resolve("lyrics"))
        val track = "content://media/external/audio/media/7"
        assertNull(received.read(track))
        received.delete(track)
        received.save(track, "old")
        received.save(track, "[00:01.00]Zażółć")
        received.save("${track}1", "other")
        assertEquals("[00:01.00]Zażółć", received.read(track))
        received.delete(track)
        assertNull(received.read(track))
        assertEquals("other", received.read("${track}1"))
        assertTrue(temp.root.resolve("lyrics").list()!!.size == 1)
    }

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
