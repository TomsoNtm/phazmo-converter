package com.ghostrip.downloader.car

import kotlin.math.abs
import kotlin.math.max
import kotlin.math.sign

/** The best answer of a round tells the difference between the two clocks; a slow one says little. */
private const val MAX_RTT_MS = 40.0

/** How far ahead the clock of the phone is, measured as NTP does. All times are in milliseconds since each device started. */
internal class CarClockSync {
    private class Sample(val offsetMs: Double, val rttMs: Double)

    private val round = mutableListOf<Sample>()
    private var isMeasured = false

    /** Phone time minus car time, or null before the first message. */
    @Volatile var offsetMs: Double? = null
        private set

    /** The first guess, as if the message had needed no time. */
    @Synchronized
    fun guess(phoneMs: Double, carMs: Double) {
        round.clear()
        isMeasured = false
        offsetMs = phoneMs - carMs
    }

    @Synchronized
    fun startRound() = round.clear()

    /** Returns true when this answer completed a round and [offsetMs] is new. */
    @Synchronized
    fun add(t1: Double, t2: Double, t3: Double, t4: Double): Boolean {
        round += Sample(offsetMs = ((t2 - t1) + (t3 - t4)) / 2, rttMs = (t4 - t1) - (t3 - t2))
        if (round.size < ROUND) return false
        val best = round.filter { it.rttMs >= 0 }.minByOrNull { it.rttMs }
        round.clear()
        // In a slow network the first round still beats the guess
        if (best == null || (isMeasured && best.rttMs > MAX_RTT_MS)) return false
        offsetMs = best.offsetMs
        isMeasured = best.rttMs <= MAX_RTT_MS
        return true
    }

    companion object {
        const val ROUND = 5
    }
}

/**
 * The place in the music between two anchors of the phone, for every frame. Small errors are not worth a move,
 * middle ones are evened out so slowly that nobody sees it, and a large one is a real jump. Safe to use from any thread.
 */
internal class CarPlaybackClock {
    private var anchor: CarAnchor? = null
    private var offsetMs = 0.0

    /** What is shown minus what the phone says. It shrinks to 0 from [errorAtMs] on while [isSlewing]. */
    private var errorMs = 0.0
    private var errorAtMs = 0.0
    private var isSlewing = false

    /** The speakers of the car only start here after a jump: until the sound has come through, the lyrics wait. */
    private var startMs = 0.0

    /** Anchors that left the phone before it knew about a jump from here are late news until this time. */
    private var seekUntilMs = 0.0

    @Synchronized
    fun clear() {
        anchor = null
        errorMs = 0.0
        seekUntilMs = 0.0
    }

    /** [offsetMs] is the one of [CarClockSync]. */
    @Synchronized
    fun update(next: CarAnchor, offsetMs: Double, nowMs: Double) {
        val before = anchor
        val shown = positionAt(nowMs)
        val target = next.targetAt(nowMs, offsetMs)
        val error = shown - target
        val isSameTrack = before != null && before.trackId == next.trackId
        if (isSameTrack && nowMs < seekUntilMs) {
            if (abs(error) > SNAP_MS) return
            seekUntilMs = 0.0
        }
        anchor = next
        this.offsetMs = offsetMs
        errorAtMs = nowMs
        if (!isSameTrack || !next.isMoving || !before.isMoving || abs(error) > SNAP_MS) {
            errorMs = 0.0
            // In the middle of a song that was playing before, there is nothing to wait for
            startMs = if (before == null) 0.0 else target
        } else {
            errorMs = error
            isSlewing = abs(error) >= IGNORE_MS
        }
    }

    /** A better measurement of the clocks, between two anchors. */
    @Synchronized
    fun changeOffset(offsetMs: Double, nowMs: Double) {
        anchor?.let { update(it, offsetMs, nowMs) }
    }

    /** Shows a jump at once instead of after the way to the phone and back. */
    @Synchronized
    fun seek(positionMs: Long, nowMs: Double) {
        val before = anchor ?: return
        anchor = before.copy(posMs = positionMs, phoneMonoMs = (nowMs + offsetMs).toLong())
        errorMs = 0.0
        startMs = positionMs.toDouble()
        seekUntilMs = nowMs + SEEK_MS
    }

    /** The place the phone plays now. */
    @Synchronized
    fun positionAt(nowMs: Double): Double {
        val anchor = anchor ?: return 0.0
        return max(0.0, anchor.targetAt(nowMs, offsetMs) + errorAt(nowMs))
    }

    /** The place that is heard in the car. [latencyMs] is negative when the sound comes later than the phone thinks. */
    @Synchronized
    fun heardAt(nowMs: Double, latencyMs: Int): Double {
        val position = positionAt(nowMs)
        // In a pause the sound has caught up
        if (anchor?.isMoving != true) return position
        val heard = position + latencyMs
        return if (latencyMs < 0) max(heard, minOf(startMs, position)) else heard
    }

    private fun CarAnchor.targetAt(nowMs: Double, offsetMs: Double): Double =
        posMs + if (isMoving) max(0.0, nowMs + offsetMs - phoneMonoMs) * speed else 0.0

    private fun errorAt(nowMs: Double): Double {
        if (!isSlewing) return errorMs
        val left = abs(errorMs) - (nowMs - errorAtMs) * SLEW_PER_MS
        return if (left > 0) left * sign(errorMs) else 0.0
    }

    private companion object {
        const val IGNORE_MS = 15.0
        const val SNAP_MS = 100.0

        /** A tenth of the time that passes: the music never seems to stop or to go back. */
        const val SLEW_PER_MS = 0.1
        const val SEEK_MS = 700.0
    }
}

internal const val CAR_LATENCY_DEFAULT_MS = -250
internal const val CAR_LATENCY_STEP_MS = 50
internal const val CAR_LATENCY_MAX_MS = 500

internal fun carLatency(ms: Int): Int = ms.coerceIn(-CAR_LATENCY_MAX_MS, CAR_LATENCY_MAX_MS)

/** The pause before the next try to connect, after [failed] ones in a row. */
internal fun carBackoffMs(failed: Int): Long = when {
    failed <= 0 -> 500L
    failed == 1 -> 1_000L
    failed == 2 -> 2_000L
    else -> 3_000L
}
