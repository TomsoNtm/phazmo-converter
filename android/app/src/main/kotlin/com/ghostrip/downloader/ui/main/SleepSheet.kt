package com.ghostrip.downloader.ui.main

import android.os.SystemClock
import androidx.compose.material.icons.Icons
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.produceState
import androidx.compose.ui.res.stringResource
import com.ghostrip.downloader.R
import com.ghostrip.downloader.ui.AppSheet
import com.ghostrip.downloader.ui.Close
import com.ghostrip.downloader.ui.OptionRow
import com.ghostrip.downloader.ui.SheetHeader
import com.ghostrip.downloader.ui.SheetRow
import kotlinx.coroutines.delay

/** "28 min", counting down, or a word about the end of the track. */
@Composable
internal fun sleepLabel(timer: SleepTimer): String {
    val minutes by produceState(timer.remainingMs(SystemClock.elapsedRealtime())?.let(::minutesLeft), timer) {
        while (true) {
            value = timer.remainingMs(SystemClock.elapsedRealtime())?.let(::minutesLeft)
            delay(1_000L)
        }
    }
    return minutes?.let { stringResource(R.string.sleep_minutes, it) } ?: stringResource(R.string.sleep_end_short)
}

/** When the music stops by itself. A tap sets the timer and closes the sheet. */
@Composable
internal fun SleepSheet(player: InAppPlayer, onClose: () -> Unit) {
    val timer = player.sleepTimer
    fun set(to: SleepTimer?) {
        player.startSleepTimer(to)
        onClose()
    }
    AppSheet(onClose) {
        SheetHeader(
            title = stringResource(R.string.sleep_title),
            subtitle = when (timer) {
                null -> stringResource(R.string.sleep_hint)
                SleepTimer.EndOfTrack -> stringResource(R.string.sleep_stops_after_track)
                is SleepTimer.At -> stringResource(R.string.sleep_stops_in, sleepLabel(timer))
            },
        )
        SleepTimer.MINUTES.forEach { minutes ->
            OptionRow(stringResource(R.string.sleep_minutes, minutes), (timer as? SleepTimer.At)?.minutes == minutes, { set(SleepTimer.after(minutes, SystemClock.elapsedRealtime())) })
        }
        OptionRow(stringResource(R.string.sleep_end), timer == SleepTimer.EndOfTrack, { set(SleepTimer.EndOfTrack) })
        if (timer != null) SheetRow(stringResource(R.string.sleep_off), Icons.Rounded.Close, { set(null) })
    }
}
