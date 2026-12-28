package com.ghostrip.downloader.engine

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The examples of the score come from the tests in src-tauri/src/universal/ytdlp.rs. */
class TrackMatcherTest {
    private fun song(title: String, uploader: String, sec: Double?, ytm: Boolean = false) =
        MatchCandidate("https://y/$title", title, uploader, sec, ytm)

    @Test
    fun sameTitleByAnotherArtistIsNotAMatch() {
        fun score(title: String, uploader: String, sec: Double) =
            TrackMatcher.score(song(title, uploader, sec), "Cheem", "Pivot", 172.0)
        assertTrue(score("Pivot (feat. LiLokiFrmDa3)", "LilReeseEBK - Topic", 157.0) < 40)
        assertTrue(score("Pivot", "CHEEM ", 173.0) >= 200)
        val other = song("Death Wasn’t Your Type", "Lord Nano", 177.0)
        assertTrue(TrackMatcher.score(other, "nano, Sipper, 4evr", "Death", 193.0) < 40)
    }

    @Test
    fun anotherSongByTheSameArtistIsNotAMatch() {
        fun score(want: String, title: String) = TrackMatcher.score(song(title, "Artist", 131.0, ytm = true), "Artist", want, 131.0)
        assertTrue(score("wyszedłbym z klubu", "VETURILO") < 40)
        assertTrue(score("Группа крови", "Звезда по имени Солнце") < 40)
        assertTrue(score("Группа крови", "Группа крови") >= 200)
        assertTrue(score("Группа крови", "Gruppa krovi") >= 200)
    }

    @Test
    fun otherVersionsAreNotAMatch() {
        class Case(val artist: String, val want: String, val title: String, val uploader: String, val off: Double = 0.0)

        for (c in listOf(
            Case("Linkin Park", "Somewhere I Belong", "Linkin Park - Somewhere I Belong (Live In Texas)", "Linkin Park", 2.0),
            Case("The Beaches", "Blame Brett", "The Beaches - Blame Brett (Live Performance) | Vevo", "The Beaches", 1.0),
            Case("Daft Punk", "Give Life Back to Music", "Daft Punk - Give Life Back to Music (Drumless Edition) (Official Audio)", "Daft Punk", 1.0),
            Case("Yes", "Roundabout - 2024 Remaster", "Roundabout (Early Rough Mix) [2024 Remaster]", "yesofficial"),
            Case("Baha Men", "Who Let The Dogs Out", "Who Let The Dogs Out (Barking Mad Mix)", "Baha Men", 1.0),
            Case("czubibubi", "Anime Dziefczynka", "Anime Dziefczynka 2", "czubibubi - Topic", 1.0),
            Case("youth®", "MIDNIGHT", "PLAYAMANE x Nateki - MIDNIGHT", "PLAYAMANE", 4.0),
            Case("Achi", "glory", "Glory Boy prod. Mulatto Beats", "LUCKI", 3.0),
        )) {
            val found = song(c.title, c.uploader, 200.0 + c.off, ytm = true)
            val got = TrackMatcher.score(found, c.artist, c.want, 200.0)
            assertTrue("${c.title}: $got", got < 160)
            assertFalse(c.title, TrackMatcher.isSafe(found, c.artist, c.want, 200.0))
        }
        for (c in listOf(
            Case("Linkin Park", "Somewhere I Belong", "Somewhere I Belong", "Linkin Park"),
            Case("Oasis", "Live Forever - Remastered", "Live Forever (Remastered)", "Oasis - Topic"),
            Case("U96", "Das Boot", "U 96 - Das Boot (Official Video)", "Some Channel"),
            Case("Nirvana", "About A Girl - Live", "About A Girl (Live At MTV Unplugged)", "Nirvana"),
            Case("Fisher", "Losing It - Extended Mix", "Losing It (Extended Mix)", "FISHER"),
            Case("Mr. Oizo", "Flat Beat", "Flat Beat (Original Mix)", "Mr. Oizo"),
            Case("Tyson Yen", "A Soul Can't Be Cut - Platinum Mix", "A Soul Can't Be Cut (Platinum Mix)", "Tyson Yen"),
        )) {
            val found = song(c.title, c.uploader, 200.0, ytm = true)
            val got = TrackMatcher.score(found, c.artist, c.want, 200.0)
            assertTrue("${c.title}: $got", got >= 160)
            assertTrue(c.title, TrackMatcher.isSafe(found, c.artist, c.want, 200.0))
        }
    }

    @Test
    fun refusesWhatThePcMarksForReview() {
        fun safe(title: String, uploader: String, sec: Double?, artist: String = "Radiohead") =
            TrackMatcher.isSafe(song(title, uploader, sec, ytm = true), artist, "Lucky", 200.0)
        assertTrue(safe("Lucky", "Radiohead - Topic", 202.0))
        assertTrue(safe("Lucky (2017 Remaster)", "Radiohead", 200.0))
        assertTrue(safe("Lucky", "Radiohead", 218.0))
        assertFalse(safe("Lucky", "Radiohead - Topic", 225.0))
        assertFalse(safe("Lucky (Live in Prague)", "Radiohead - Topic", 200.0))
        assertFalse(safe("Lucky (Slowed)", "Radiohead - Topic", 200.0))
        assertFalse(safe("Lucky", "8-Bit Misfits", 200.0))
        assertTrue(TrackMatcher.isSafe(song("Radiohead - Lucky", "Some Channel", 200.0), "Radiohead", "Lucky", 200.0))
        // Without an artist only the exact length can prove the song
        assertTrue(safe("Lucky", "Radiohead", 201.0, artist = ""))
        assertFalse(safe("Lucky", "Radiohead", 207.0, artist = ""))
        assertFalse(safe("Lucky", "Radiohead", null, artist = ""))
    }

    @Test
    fun picksTheBestSafeSongInsteadOfTheFirst() {
        val live = song("Lucky (Live)", "Radiohead", 200.0, ytm = true)
        val fan = song("Radiohead - Lucky", "Some Fan", 201.0)
        val official = song("Lucky", "Radiohead - Topic", 200.0)
        assertEquals(official, TrackMatcher.pickSafe(listOf(live, fan, official), "Radiohead", "Lucky", 200.0))
        assertNull(TrackMatcher.pickSafe(listOf(live), "Radiohead", "Lucky", 200.0))
    }

    @Test
    fun knowsTheRightLength() {
        assertFalse(TrackMatcher.isRightLength(song("a", "b", 247.0), 286.0))
        assertTrue(TrackMatcher.isRightLength(song("a", "b", 247.0), 250.0))
        assertTrue(TrackMatcher.isRightLength(song("a", "b", 247.0), null))
        assertTrue(TrackMatcher.isRightLength(song("a", "b", null), 250.0))
    }

    @Test
    fun normalizesNames() {
        assertEquals("wyszedlbym z klubu", TrackMatcher.normalize("Wyszedłbym  z klubu!"))
        assertEquals("beyonce", TrackMatcher.normalize("Beyoncé"))
        assertEquals("ak47liltwan", TrackMatcher.primaryArtist("ak47liltwan, gustaw muszla"))
    }
}
