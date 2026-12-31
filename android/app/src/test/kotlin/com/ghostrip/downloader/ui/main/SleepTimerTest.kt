package com.ghostrip.downloader.ui.main

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class SleepTimerTest {
    @Test
    fun theTimeRunsOut() {
        val timer = SleepTimer.after(15, 1_000L)
        assertEquals(900_000L, timer.remainingMs(1_000L))
        assertFalse(timer.isOver(900_999L))
        assertTrue(timer.isOver(901_000L))
        assertEquals(0L, timer.remainingMs(5_000_000L))
    }

    @Test
    fun theEndOfTheTrackHasNoTime() {
        assertNull(SleepTimer.EndOfTrack.remainingMs(0L))
        assertFalse(SleepTimer.EndOfTrack.isOver(Long.MAX_VALUE))
    }

    @Test
    fun itDecidesWhenATrackEnds() {
        assertTrue(SleepTimer.EndOfTrack.stopsAfterTrack(0L))
        assertFalse(SleepTimer.after(15, 0L).stopsAfterTrack(899_999L))
        assertTrue(SleepTimer.after(15, 0L).stopsAfterTrack(900_000L))
        assertFalse(null.stopsAfterTrack(0L))
    }

    @Test
    fun theLabelCountsStartedMinutes() {
        assertEquals(15, minutesLeft(900_000L))
        assertEquals(1, minutesLeft(1L))
        assertEquals(0, minutesLeft(0L))
    }
}
