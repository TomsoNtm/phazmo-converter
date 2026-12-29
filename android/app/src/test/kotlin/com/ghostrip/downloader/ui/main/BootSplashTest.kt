package com.ghostrip.downloader.ui.main

import org.junit.Assert.assertEquals
import org.junit.Test

class BootSplashTest {
    @Test
    fun `progress stays between 0 and 1`() {
        assertEquals(0f, progress(-50f, 0f, 200f), 0f)
        assertEquals(0.5f, progress(100f, 0f, 200f), 0f)
        assertEquals(0.25f, progress(480f, 460f, 540f), 0.0001f)
        assertEquals(1f, progress(900f, 0f, 200f), 0f)
    }

    @Test
    fun `without an animation the home screen is there at once`() {
        val state = BootSplashState(play = false)
        assertEquals(false, state.isRunning)
        assertEquals(true, state.isRevealing)
    }

    @Test
    fun `skip goes straight to the home screen`() {
        val state = BootSplashState(play = true)
        assertEquals(false, state.isRevealing)
        state.skip()
        assertEquals(false, state.isRunning)
        assertEquals(true, state.isRevealing)
    }
}
