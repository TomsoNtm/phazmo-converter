package com.ghostrip.downloader.data

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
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
    fun theDiscIsPartOfTheTrackNumber() {
        assertEquals(1003, trackNumber("3/12", null))
        assertEquals(2003, trackNumber("3/12", "2/2"))
        assertEquals(2003, trackNumber("2003", "2"))
        assertNull(trackNumber("0", "1"))
        assertNull(trackNumber("A1", null))
        assertNull(trackNumber(null, "1"))
    }

    @Test
    fun savedTagsComeBackTheSame() {
        val tags = mapOf(
            "content://a|12" to TrackInfo("Ślad", "Kombii", "C.D.", "Kombii", 1002, 201_000L),
            "content://b|7" to TrackInfo("a \"b\"", null),
        )
        assertEquals(tags, decodeTags(encodeTags(tags)))
    }

    @Test
    fun theIndexCountsOnlyWhenItKnowsTheArtist() {
        assertEquals(TrackInfo("Ślad", "Kombii"), indexedInfo("Ślad", "Kombii", "a.mp3"))
        assertNull(indexedInfo("a", "<unknown>", "a.mp3"))
        assertNull(indexedInfo("a", null, "a.mp3"))
    }
}
