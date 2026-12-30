package com.ghostrip.downloader.ui.main

import kotlin.math.abs

/** Counts the time between two answers of the player, so that what follows the music moves without steps. */
internal class PlaybackClock {
    private var positionMs = 0.0
    private var atNanos = 0L

    fun start(positionMs: Long, nowNanos: Long) {
        this.positionMs = positionMs.toDouble()
        atNanos = nowNanos
    }

    /** The player answers in small steps, so a little difference is evened out over a few answers. */
    fun correct(playerMs: Long, nowNanos: Long) {
        val expected = exactAt(nowNanos)
        val drift = playerMs - expected
        positionMs = if (abs(drift) > MAX_DRIFT_MS) playerMs.toDouble() else expected + drift * CORRECTION
        atNanos = nowNanos
    }

    fun positionAt(nowNanos: Long): Long = exactAt(nowNanos).toLong()

    private fun exactAt(nowNanos: Long) = positionMs + (nowNanos - atNanos) / 1e6

    private companion object {
        const val MAX_DRIFT_MS = 80.0
        const val CORRECTION = 0.25
    }
}
