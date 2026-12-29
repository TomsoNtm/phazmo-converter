package com.ghostrip.downloader.ui.main

import androidx.compose.runtime.MonotonicFrameClock
import androidx.compose.ui.geometry.Offset
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withContext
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

    @Test
    fun `the home screen starts to show as soon as the system lets go`() {
        val state = BootSplashState(play = true)
        state.takeOver(Offset(540f, 1200f), iconStartedMs = 0L)
        assertEquals(true, state.isRunning)
        assertEquals(true, state.isRevealing)
    }

    @Test
    fun `the ghost lands within 340 ms`() = runBlocking {
        val state = BootSplashState(play = true)
        var frames = 0
        withContext(object : MonotonicFrameClock {
            override suspend fun <R> withFrameNanos(onFrame: (Long) -> R): R = onFrame(frames++ * 16_666_667L)
        }) { state.run() }
        assertEquals(false, state.isRunning)
        assertEquals(true, (frames - 1) * 16.67f in 280f..340f)
    }
}
