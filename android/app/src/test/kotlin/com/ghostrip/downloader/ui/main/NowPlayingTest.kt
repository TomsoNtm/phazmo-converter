package com.ghostrip.downloader.ui.main

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.luminance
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

    @Test
    fun aFewColourfulPixelsDoNotCount() {
        assertNull(coverColor(IntArray(7000) { if (it < 70) 0xFFFF0000.toInt() else 0xFF222222.toInt() }))
    }

    @Test
    fun theAccentIsAlwaysReadableAndKeepsItsHue() {
        for (color in listOf(Color(0xFF0000D2), Color(0xFFD20000), Color(0xFF6000D2), Color.Black)) {
            assertTrue("$color", readableAccent(color).luminance() >= 0.2f)
        }
        val blue = readableAccent(Color(0xFF0000D2))
        assertTrue(blue.blue > blue.red + 0.2f)
        assertEquals(Color(0xFFE78A53), readableAccent(Color(0xFFE78A53)))
    }
}
