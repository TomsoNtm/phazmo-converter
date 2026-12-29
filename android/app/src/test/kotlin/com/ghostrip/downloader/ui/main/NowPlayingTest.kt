package com.ghostrip.downloader.ui.main

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class NowPlayingTest {
    @Test
    fun timesHaveHoursOnlyWhenNeeded() {
        assertEquals("0:00", formatTime(-5))
        assertEquals("0:14", formatTime(14_999))
        assertEquals("3:32", formatTime(212_000))
        assertEquals("1:02:03", formatTime(3_723_000))
    }

    @Test
    fun coverColorIsTheStrongestHueAndNotTheMix() {
        val pixels = IntArray(700) { if (it % 3 == 0) 0xFF0000A0.toInt() else 0xFF601010.toInt() }
        val color = coverColor(pixels)!!
        val red = color shr 16 and 0xFF
        val blue = color and 0xFF
        assertTrue("$red $blue", red > 180 || blue > 180)
        assertTrue("$red $blue", minOf(red, blue) < 60)
    }

    @Test
    fun aGreyCoverHasNoColor() {
        assertNull(coverColor(IntArray(100) { 0xFF777777.toInt() }))
        assertNull(coverColor(IntArray(0)))
    }
}
