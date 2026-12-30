package com.ghostrip.downloader.ui.main

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class PlaybackClockTest {
    private fun nanos(ms: Long) = ms * 1_000_000

    @Test
    fun countsBetweenTwoAnswers() {
        val clock = PlaybackClock()
        clock.start(5_000, nanos(100))
        assertEquals(listOf(5_000L, 5_016L, 5_250L), listOf(100L, 116L, 350L).map { clock.positionAt(nanos(it)) })
    }

    @Test
    fun evensOutSmallDifferencesAndFollowsLargeOnes() {
        val clock = PlaybackClock()
        clock.start(0, 0)
        clock.correct(210, nanos(250))
        assertEquals(240L, clock.positionAt(nanos(250)))
        // The player stays 40 ms behind
        for (i in 2L..20L) clock.correct(i * 250 - 40, nanos(i * 250))
        assertTrue(clock.positionAt(nanos(5_000)) in 4_960L..4_961L)
        clock.correct(60_000, nanos(5_250))
        assertEquals(60_000L, clock.positionAt(nanos(5_250)))
    }
}
