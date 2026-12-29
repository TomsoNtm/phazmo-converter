package com.ghostrip.downloader.ui.main

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.media.AudioManager
import android.media.MediaPlayer
import android.net.Uri
import android.os.Build
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.core.content.ContextCompat

internal data class PlayerItem(val uri: Uri, val fileName: String, val mimeType: String?, val sizeBytes: Long)

/** Plays saved tracks one after another while the app is open. For the main thread only. */
@Stable
internal class InAppPlayer(private val context: Context) {
    /** The track on the screen, null while nothing is loaded. */
    var current by mutableStateOf<PlayerItem?>(null)
        private set

    /** Stays true while the next track loads, so that the buttons do not pretend the music was paused. */
    var isPlaying by mutableStateOf(false)
        private set

    /** The track that was asked for is still being read; [current] is the one before it. */
    var isLoading by mutableStateOf(false)
        private set

    /** Where [current] came from: 1 after a step forward, -1 after a step back, 0 when it was picked from a list. */
    var direction = 0
        private set
    var currentPositionMs by mutableLongStateOf(0L)
        private set
    var durationMs by mutableLongStateOf(0L)
        private set
    var queue by mutableStateOf<PlayQueue<PlayerItem>?>(null)
        private set

    /** Both stay for the next list that is started. */
    var shuffle by mutableStateOf(false)
        private set
    var repeatMode by mutableStateOf(RepeatMode.OFF)
        private set

    val hasNext: Boolean get() = queue?.hasNext == true
    val hasPrevious: Boolean get() = queue?.hasPrevious == true

    private var player: MediaPlayer? = null
    private var isLoaded = false
    private var startWhenReady = true
    private var isListening = false

    /** Unplugged headphones must not send the music to the loudspeaker. */
    private val noisyReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) {
            if (intent.action == AudioManager.ACTION_AUDIO_BECOMING_NOISY) pause()
        }
    }

    /** [onFailure] is called when Android cannot play the track that was asked for. */
    fun play(items: List<PlayerItem>, index: Int, onFailure: (PlayerItem) -> Unit) {
        val inOrder = PlayQueue(items, index, repeatMode)
        val start = if (shuffle) inOrder.shuffled() else inOrder
        startWhenReady = true
        load(start, direction = 0) {
            stop()
            onFailure(start.current)
        }
    }

    fun next() {
        queue?.next()?.let { advance(it, forward = true) }
    }

    /** Goes back to the start of the track first, as players do. */
    fun previous() {
        updatePosition()
        val before = queue?.previous()
        if (currentPositionMs > RESTART_AFTER_MS || before == null) seekTo(0) else advance(before, forward = false)
    }

    /** Goes to the track before this one, wherever this one is. */
    fun previousTrack() {
        queue?.previous()?.let { advance(it, forward = false) }
    }

    fun toggleShuffle() {
        shuffle = !shuffle
        queue = queue?.let { if (shuffle) it.shuffled() else it.inListOrder() }
    }

    fun cycleRepeatMode() {
        repeatMode = repeatMode.next()
        queue = queue?.copy(repeatMode = repeatMode)
    }

    fun seekTo(positionMs: Long) {
        val mp = player?.takeIf { isLoaded } ?: return
        val target = positionMs.coerceIn(0L, durationMs)
        runCatching {
            // The plain seekTo jumps to the closest key frame before the place
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) mp.seekTo(target, MediaPlayer.SEEK_CLOSEST) else mp.seekTo(target.toInt())
        }
        currentPositionMs = target
    }

    /** The file is gone: stops when it is the one playing, otherwise only takes it off the queue. */
    fun forget(uri: Uri) {
        val queue = queue ?: return
        if (queue.current.uri == uri) {
            stop()
        } else {
            this.queue = queue.without(queue.items.indexOfFirst { it.uri == uri })
        }
    }

    /** A track nobody asked for by name is passed over when it cannot be played, but not without end. */
    private fun advance(to: PlayQueue<PlayerItem>, forward: Boolean, failed: Int = 0) {
        if (failed == 0) startWhenReady = true
        load(to, direction = if (forward) 1 else -1) {
            val following = if (forward) to.next() else to.previous()
            if (following != null && failed < MAX_BROKEN_IN_A_ROW) advance(following, forward, failed + 1) else stop()
        }
    }

    private fun load(wanted: PlayQueue<PlayerItem>, direction: Int, onFailure: () -> Unit) {
        // The last track stays on the screen until the new one is ready, so that it does not flicker
        player?.release()
        isLoaded = false
        isLoading = true
        isPlaying = startWhenReady
        queue = wanted
        listenForUnplugging()
        val mp = MediaPlayer()
        player = mp
        mp.setOnPreparedListener {
            isLoaded = true
            isLoading = false
            this.direction = direction
            current = wanted.current
            currentPositionMs = 0L
            durationMs = it.duration.coerceAtLeast(0).toLong()
            if (startWhenReady) it.start()
            isPlaying = startWhenReady
        }
        mp.setOnCompletionListener {
            currentPositionMs = 0L
            val following = queue?.afterEnd()
            if (following != null) advance(following, forward = true) else isPlaying = false
        }
        mp.setOnErrorListener { _, _, _ ->
            val wasLoaded = isLoaded
            if (!wasLoaded) onFailure()
            !wasLoaded // after the start Android then reports the end of the track
        }
        try {
            mp.setDataSource(context, wanted.current.uri)
            // Reading the file may take a while, e.g. from an SD card
            mp.prepareAsync()
        } catch (_: Exception) {
            onFailure()
        }
    }

    private fun listenForUnplugging() {
        if (isListening) return
        ContextCompat.registerReceiver(
            context,
            noisyReceiver,
            IntentFilter(AudioManager.ACTION_AUDIO_BECOMING_NOISY),
            ContextCompat.RECEIVER_NOT_EXPORTED,
        )
        isListening = true
    }

    private fun pause() {
        startWhenReady = false
        if (isLoading) isPlaying = false
        val mp = player?.takeIf { isLoaded && isPlaying } ?: return
        runCatching { mp.pause() }
        isPlaying = false
    }

    fun togglePlaying() {
        if (isLoading) {
            // Pressing play on a track that still loads would be an error for MediaPlayer
            startWhenReady = !startWhenReady
            isPlaying = startWhenReady
            return
        }
        val mp = player?.takeIf { isLoaded } ?: return
        runCatching { if (isPlaying) mp.pause() else mp.start() }
        isPlaying = !isPlaying
    }

    fun stop() {
        if (isListening) {
            context.unregisterReceiver(noisyReceiver)
            isListening = false
        }
        player?.release()
        player = null
        isLoaded = false
        isLoading = false
        isPlaying = false
        queue = null
        current = null
        currentPositionMs = 0L
        durationMs = 0L
    }

    fun updatePosition() {
        val mp = player?.takeIf { isLoaded } ?: return
        currentPositionMs = runCatching { mp.currentPosition.toLong() }.getOrDefault(currentPositionMs)
    }

    private companion object {
        const val RESTART_AFTER_MS = 3_000L
        const val MAX_BROKEN_IN_A_ROW = 5
    }
}
