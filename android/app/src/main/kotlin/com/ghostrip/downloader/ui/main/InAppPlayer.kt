package com.ghostrip.downloader.ui.main

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.media.MediaPlayer
import android.net.Uri
import android.os.Build
import android.os.PowerManager
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.core.content.ContextCompat
import com.ghostrip.downloader.service.PlaybackSession

internal data class PlayerItem(val uri: Uri, val fileName: String, val mimeType: String?, val sizeBytes: Long)

/** Plays saved tracks one after another, also in the background. One for the whole app; for the main thread only. */
@Stable
internal class InAppPlayer private constructor(private val context: Context) {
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

    /** The place in the music for something drawn every frame; [currentPositionMs] only changes a few times a second. */
    val smoothPositionMs: Long
        get() = if (isPlaying && isLoaded) clock.positionAt(System.nanoTime()).coerceAtMost(durationMs) else currentPositionMs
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

    private val clock = PlaybackClock()
    private var player: MediaPlayer? = null
    private var isLoaded = false
    private var startWhenReady = true
    private var isListening = false

    /** Paused by a call or another short sound; the music comes back after it. */
    private var isInterrupted = false
    private var volume = 1f
    private val audioManager = context.getSystemService(AudioManager::class.java)
    private val audioAttributes = AudioAttributes.Builder()
        .setUsage(AudioAttributes.USAGE_MEDIA)
        .setContentType(AudioAttributes.CONTENT_TYPE_MUSIC)
        .build()

    /** The controls outside the app; told about every change below. */
    val session = PlaybackSession(context, this)

    /** Music plays or will come back by itself, so Android must not put the app to sleep. */
    val holdsPlayback: Boolean get() = isPlaying || isInterrupted

    private val focusListener = AudioManager.OnAudioFocusChangeListener { change ->
        when (change) {
            AudioManager.AUDIOFOCUS_LOSS -> pause()
            AudioManager.AUDIOFOCUS_LOSS_TRANSIENT -> if (isPlaying) {
                isInterrupted = true
                pausePlayer()
            }
            // From Android 8 on the system turns the music down by itself
            AudioManager.AUDIOFOCUS_LOSS_TRANSIENT_CAN_DUCK -> changeVolume(DUCKED_VOLUME)
            AudioManager.AUDIOFOCUS_GAIN -> {
                changeVolume(1f)
                if (isInterrupted) resume()
            }
        }
    }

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

    /** Plays the track on [position] of the queue; the current one is only started again when it is paused. */
    fun jumpTo(position: Int) {
        val queue = queue ?: return
        if (position == queue.position) resume() else advance(queue.at(position), forward = position > queue.position)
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
        clock.start(target, System.nanoTime())
        session.update()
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
        session.update()
        listenForUnplugging()
        val mp = MediaPlayer()
        player = mp
        mp.setAudioAttributes(audioAttributes)
        // The next track has to start with the screen off too
        mp.setWakeMode(context, PowerManager.PARTIAL_WAKE_LOCK)
        mp.setOnPreparedListener {
            isLoaded = true
            isLoading = false
            this.direction = direction
            current = wanted.current
            currentPositionMs = 0L
            durationMs = it.duration.coerceAtLeast(0).toLong()
            isPlaying = startWhenReady && startPlayer(it)
            session.update()
        }
        mp.setOnCompletionListener {
            currentPositionMs = 0L
            val following = queue?.afterEnd()
            if (following != null) {
                advance(following, forward = true)
            } else {
                isPlaying = false
                abandonFocus()
                session.update()
            }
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

    fun pause() {
        isInterrupted = false
        pausePlayer()
        abandonFocus()
    }

    private fun pausePlayer() {
        startWhenReady = false
        updatePosition()
        if (isPlaying && isLoaded) runCatching { player?.pause() }
        isPlaying = false
        session.update()
    }

    fun resume() {
        if (isPlaying || queue == null) return
        startWhenReady = true
        // Starting a track that still loads would be an error for MediaPlayer; it starts by itself when it is ready
        isPlaying = isLoading || player?.let(::startPlayer) == true
        session.update()
    }

    fun togglePlaying() = if (isPlaying) pause() else resume()

    /** False when something more important, like a call, has the sound. */
    private fun startPlayer(mp: MediaPlayer): Boolean {
        isInterrupted = false
        if (!requestFocus()) return false
        mp.setVolume(volume, volume)
        clock.start(currentPositionMs, System.nanoTime())
        return runCatching { mp.start() }.isSuccess
    }

    private fun changeVolume(to: Float) {
        volume = to
        if (isLoaded) player?.setVolume(to, to)
    }

    private val focusRequest by lazy(LazyThreadSafetyMode.NONE) {
        AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN)
            .setAudioAttributes(audioAttributes)
            .setOnAudioFocusChangeListener(focusListener)
            .build()
    }

    private fun requestFocus(): Boolean {
        val answer = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            audioManager.requestAudioFocus(focusRequest)
        } else {
            @Suppress("DEPRECATION")
            audioManager.requestAudioFocus(focusListener, AudioManager.STREAM_MUSIC, AudioManager.AUDIOFOCUS_GAIN)
        }
        return answer == AudioManager.AUDIOFOCUS_REQUEST_GRANTED
    }

    private fun abandonFocus() {
        volume = 1f
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            audioManager.abandonAudioFocusRequest(focusRequest)
        } else {
            @Suppress("DEPRECATION")
            audioManager.abandonAudioFocus(focusListener)
        }
    }

    fun stop() {
        isInterrupted = false
        abandonFocus()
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
        session.update()
    }

    fun updatePosition() {
        val mp = player?.takeIf { isLoaded } ?: return
        currentPositionMs = runCatching { mp.currentPosition.toLong() }.getOrDefault(currentPositionMs)
        clock.correct(currentPositionMs, System.nanoTime())
    }

    companion object {
        private const val RESTART_AFTER_MS = 3_000L
        private const val MAX_BROKEN_IN_A_ROW = 5
        private const val DUCKED_VOLUME = 0.2f

        private var instance: InAppPlayer? = null

        fun get(context: Context): InAppPlayer =
            instance ?: InAppPlayer(context.applicationContext).also { instance = it }
    }
}
