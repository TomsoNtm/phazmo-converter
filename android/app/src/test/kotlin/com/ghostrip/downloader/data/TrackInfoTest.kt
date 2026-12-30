package com.ghostrip.downloader.data

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class TrackInfoTest {
    @Test
    fun tagsComeBeforeTheFileName() {
        assertEquals(TrackInfo("Bądź moją królową", "Long & Junior"), trackInfo(" Bądź moją królową ", "Long & Junior", "Long_Junior - B_d_.mp3"))
    }

    @Test
    fun aFileWithoutTagsGetsAReadableName() {
        assertEquals(TrackInfo("Long Junior - Song.v2", null), trackInfo("", " ", "Long_Junior -  Song.v2.mp3"))
        assertEquals("___.mp3", readableFileName("___.mp3"))
    }

    @Test
    fun searchIgnoresAccentsAndTheOrderOfWords() {
        val info = TrackInfo("Ślad", "Kombii")
        assertTrue(matchesSearch("slad KOMB", info, "a.mp3"))
        assertTrue(matchesSearch("", info, "a.mp3"))
        assertTrue(matchesSearch("lodz", TrackInfo("Łódź", null), "a.mp3"))
        assertTrue(matchesSearch("never", null, "Rick_Astley - Never.mp3"))
        assertFalse(matchesSearch("slad rick", info, "a.mp3"))
    }

    @Test
    fun theIndexCountsOnlyWhenItKnowsTheArtist() {
        assertEquals(TrackInfo("Ślad", "Kombii"), indexedInfo("Ślad", "Kombii", "a.mp3"))
        assertNull(indexedInfo("a", "<unknown>", "a.mp3"))
        assertNull(indexedInfo("a", null, "a.mp3"))
    }
}
