package com.ghostrip.downloader.ui.main

/** When the music stops by itself. Times are in milliseconds of a clock that also runs while the phone sleeps. */
internal sealed interface SleepTimer {
    /** [minutes] is what the user has chosen. */
    data class At(val deadlineMs: Long, val minutes: Int) : SleepTimer

    /** Lets the track that plays now, or the one that plays then, come to its end. */
    data object EndOfTrack : SleepTimer

    companion object {
        val MINUTES = listOf(15, 30, 45, 60)

        fun after(minutes: Int, nowMs: Long): SleepTimer = At(nowMs + minutes * 60_000L, minutes)
    }
}

/** Null when the timer waits for the end of the track instead of a time. */
internal fun SleepTimer.remainingMs(nowMs: Long): Long? = (this as? SleepTimer.At)?.let { (it.deadlineMs - nowMs).coerceAtLeast(0L) }

internal fun SleepTimer.isOver(nowMs: Long): Boolean = remainingMs(nowMs) == 0L

/** A track has just ended: the timer decides before repeating or the next track does. */
internal fun SleepTimer?.stopsAfterTrack(nowMs: Long): Boolean = this != null && (this is SleepTimer.EndOfTrack || isOver(nowMs))

/** Minutes left for a small label; the last one counts as one until it is over. */
internal fun minutesLeft(remainingMs: Long): Int = ((remainingMs + 59_999L) / 60_000L).toInt()
