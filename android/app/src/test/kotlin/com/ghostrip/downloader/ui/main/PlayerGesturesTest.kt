package com.ghostrip.downloader.ui.main

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class PlayerGesturesTest {
    @Test
    fun aShortPullReturnsToWhereThePlayerWas() {
        assertFalse(settlesOpen(wasOpen = false, progress = 0.1f, upVelocityDp = 0f))
        assertTrue(settlesOpen(wasOpen = true, progress = 0.9f, upVelocityDp = 0f))
    }

    @Test
    fun aLongPullGoesThrough() {
        assertTrue(settlesOpen(wasOpen = false, progress = 0.3f, upVelocityDp = 0f))
        assertFalse(settlesOpen(wasOpen = true, progress = 0.7f, upVelocityDp = 0f))
    }

    @Test
    fun aFastFingerDecidesByItsDirection() {
        assertTrue(settlesOpen(wasOpen = false, progress = 0.05f, upVelocityDp = 900f))
        assertFalse(settlesOpen(wasOpen = false, progress = 0.6f, upVelocityDp = -900f))
        assertFalse(settlesOpen(wasOpen = true, progress = 0.95f, upVelocityDp = -900f))
    }

    @Test
    fun aSwipeOverTheTitleNeedsTheDistanceAndATrackToGoTo() {
        assertEquals(1, swipeStep(-72f, 72f, hasNext = true, hasPrevious = true))
        assertEquals(-1, swipeStep(80f, 72f, hasNext = true, hasPrevious = true))
        assertEquals(0, swipeStep(-71f, 72f, hasNext = true, hasPrevious = true))
        assertEquals(0, swipeStep(-200f, 72f, hasNext = false, hasPrevious = true))
        assertEquals(0, swipeStep(200f, 72f, hasNext = true, hasPrevious = false))
    }
}
