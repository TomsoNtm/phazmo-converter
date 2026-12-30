package com.ghostrip.downloader.ui.main

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class MiniEqualizerTest {
    @Test
    fun barsStayInsideTheTile() {
        for (bar in 0..2) for (step in 0..2000) for (level in listOf(0f, 0.5f, 1f)) {
            val height = equalizerBar(bar, step / 50f, level)
            assertTrue("$bar $step $height", height in 0.2f..1f)
        }
    }

    @Test
    fun barsRestOnPauseAndMoveWhilePlaying() {
        for (bar in 0..2) {
            assertEquals(equalizerBar(bar, 0f, 0f), equalizerBar(bar, 7.3f, 0f), 0.0001f)
            val heights = (0..100).map { equalizerBar(bar, it / 50f, 1f) }
            assertTrue(heights.max() - heights.min() > 0.4f)
        }
    }
}
