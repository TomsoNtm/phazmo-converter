package com.ghostrip.downloader.car

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class CarClockTest {
    /** The clock of the phone is this far ahead in all tests. */
    private val offset = 5_000.0

    private fun CarClockSync.answer(atMs: Double, wayThere: Double, wayBack: Double): Boolean {
        val received = atMs + wayThere + offset
        return add(atMs, received, received + 1, atMs + wayThere + 1 + wayBack)
    }

    private fun anchor(posMs: Long, phoneMs: Long, isPlaying: Boolean = true, trackId: String? = "t", isLoading: Boolean = false) =
        CarAnchor(0, trackId, isPlaying, isLoading, posMs, phoneMs)

    @Test
    fun takesTheFastestAnswer() {
        val sync = CarClockSync()
        assertNull(sync.offsetMs)
        sync.guess(6_010.0, 1_000.0)
        assertEquals(5_010.0, sync.offsetMs!!, 0.0)
        // The slow ones have a crooked way, so they are wrong
        assertFalse(sync.answer(1_000.0, 90.0, 5.0))
        assertFalse(sync.answer(1_040.0, 3.0, 30.0))
        assertFalse(sync.answer(1_080.0, 2.0, 2.0))
        assertFalse(sync.answer(1_120.0, 4.0, 18.0))
        assertTrue(sync.answer(1_160.0, 60.0, 1.0))
        assertEquals(offset, sync.offsetMs!!, 0.001)
    }

    @Test
    fun aSlowRoundDoesNotReplaceAGoodOne() {
        val sync = CarClockSync()
        sync.guess(0.0, 0.0)
        // Nothing better is known yet
        repeat(CarClockSync.ROUND) { sync.answer(1_000.0, 100.0, 20.0) }
        assertEquals(offset + 40, sync.offsetMs!!, 0.001)
        repeat(CarClockSync.ROUND) { sync.answer(2_000.0, 2.0, 2.0) }
        assertEquals(offset, sync.offsetMs!!, 0.001)
        repeat(CarClockSync.ROUND) { assertFalse(sync.answer(3_000.0, 100.0, 20.0)) }
        assertEquals(offset, sync.offsetMs!!, 0.001)
    }

    @Test
    fun countsOnBetweenAnchors() {
        val clock = CarPlaybackClock()
        assertEquals(0.0, clock.positionAt(1.0), 0.0)
        // Sent when the car had 1000, received 30 ms later
        clock.update(anchor(60_000, 6_000), offset, 1_030.0)
        assertEquals(60_030.0, clock.positionAt(1_030.0), 0.001)
        assertEquals(60_046.6, clock.positionAt(1_046.6), 0.001)
        clock.update(anchor(61_000, 7_000, isPlaying = false), offset, 2_000.0)
        assertEquals(61_000.0, clock.positionAt(9_000.0), 0.001)
        clock.update(anchor(61_000, 14_000, isLoading = true), offset, 9_000.0)
        assertEquals(61_000.0, clock.positionAt(9_500.0), 0.001)
    }

    @Test
    fun ignoresSmallDriftSlewsMediumAndJumpsLarge() {
        val clock = CarPlaybackClock()
        clock.update(anchor(10_000, 5_000), offset, 0.0)
        // 14 ms off: stays as it is, now and later
        clock.update(anchor(11_014, 6_000), offset, 1_000.0)
        assertEquals(11_000.0, clock.positionAt(1_000.0), 0.001)
        assertEquals(11_500.0, clock.positionAt(1_500.0), 0.001)
        // 60 ms ahead of the phone: no step, always forward, gone after 600 ms
        clock.update(anchor(11_940, 7_000), offset, 2_000.0)
        assertEquals(12_000.0, clock.positionAt(2_000.0), 0.001)
        val frames = (0..60).map { clock.positionAt(2_000.0 + it * 16.0) }
        assertTrue(frames.zipWithNext().all { (a, b) -> b - a in 14.0..18.0 })
        assertEquals(11_940.0 + 700, clock.positionAt(2_700.0), 0.001)
        // 101 ms: a jump
        clock.update(anchor(13_041, 8_000), offset, 3_000.0)
        assertEquals(13_041.0, clock.positionAt(3_000.0), 0.001)
    }

    @Test
    fun aBetterClockOffsetIsSlewedToo() {
        val clock = CarPlaybackClock()
        clock.update(anchor(10_000, 5_000), offset + 50, 0.0)
        clock.changeOffset(offset, 1_000.0)
        assertEquals(11_050.0, clock.positionAt(1_000.0), 0.001)
        assertEquals(11_500.0, clock.positionAt(1_500.0), 0.001)
    }

    @Test
    fun lyricsFollowTheSpeakers() {
        val clock = CarPlaybackClock()
        clock.update(anchor(10_000, 5_000), offset, 0.0)
        // The car came in the middle of the song
        assertEquals(9_750.0, clock.heardAt(0.0, -250), 0.001)
        assertEquals(19_750.0, clock.heardAt(10_000.0, -250), 0.001)
        assertEquals(20_300.0, clock.heardAt(10_000.0, 300), 0.001)
        // In a pause the sound has caught up
        clock.update(anchor(20_000, 15_000, isPlaying = false), offset, 10_000.0)
        assertEquals(20_000.0, clock.heardAt(10_500.0, -250), 0.001)
        // After it the lyrics wait for the sound instead of going back
        clock.update(anchor(20_000, 16_000), offset, 11_000.0)
        assertEquals(20_000.0, clock.heardAt(11_000.0, -250), 0.001)
        assertEquals(20_000.0, clock.heardAt(11_200.0, -250), 0.001)
        assertEquals(20_150.0, clock.heardAt(11_400.0, -250), 0.001)
    }

    @Test
    fun aJumpFromTheCarShowsAtOnce() {
        val clock = CarPlaybackClock()
        clock.update(anchor(10_000, 5_000), offset, 0.0)
        clock.seek(90_000, 1_000.0)
        assertEquals(90_000.0, clock.positionAt(1_000.0), 1.0)
        assertEquals(90_000.0, clock.heardAt(1_010.0, -250), 1.0)
        // This one left the phone before it knew
        clock.update(anchor(11_010, 6_010), offset, 1_015.0)
        assertEquals(90_015.0, clock.positionAt(1_015.0), 1.0)
        // The answer to the jump
        clock.update(anchor(90_000, 6_030), offset, 1_040.0)
        assertEquals(90_040.0, clock.positionAt(1_040.0), 1.0)
        // A jump the phone did not follow does not stay
        clock.seek(0, 2_000.0)
        clock.update(anchor(91_710, 7_740), offset, 2_750.0)
        assertEquals(91_720.0, clock.positionAt(2_750.0), 1.0)
    }

    @Test
    fun anotherTrackStartsFromItsOwnPlace() {
        val clock = CarPlaybackClock()
        clock.update(anchor(50, 5_000), offset, 0.0)
        clock.seek(40, 10.0)
        clock.update(anchor(0, 5_020, trackId = "u"), offset, 20.0)
        assertEquals(0.0, clock.positionAt(20.0), 0.001)
        clock.clear()
        assertEquals(0.0, clock.positionAt(500.0), 0.0)
    }

    @Test
    fun keepsTheOffsetInItsRangeAndTheTriesApart() {
        assertEquals(listOf(-500, -250, 0, 500), listOf(-501, -250, 0, 900).map(::carLatency))
        assertEquals(listOf(500L, 1_000L, 2_000L, 3_000L, 3_000L), listOf(0, 1, 2, 3, 50).map(::carBackoffMs))
    }
}
