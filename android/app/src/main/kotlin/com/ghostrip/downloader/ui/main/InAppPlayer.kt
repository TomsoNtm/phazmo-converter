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
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.os.SystemClock
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.core.content.ContextCompat
import com.ghostrip.downloader.data.LibraryStore
import com.ghostrip.downloader.data.Place
import com.ghostrip.downloader.data.SongRef
import com.ghostrip.downloader.service.PlaybackSession

internal data class PlayerItem(val uri: Uri, val fileName: String, val mimeType: String?, val sizeBytes: Long)

/** Plays saved tracks one after another, also in the background. One for the whole app; for the main thread only. */
@Stable
internal class InAppPlayer private constructor(private val context: Context) : PlayerControls, LyricsPlayer {
    /** The track on the screen, null while nothing is loaded. */
    var current by mutableStateOf<PlayerItem?>(null)
        private set

    /** Stays true while the next track loads, so that the buttons do not pretend the music was paused. */
    override var isPlaying by mutableStateOf(false)
        private set

    /** The track that was asked for is still being read; [current] is the one before it. */
    var isLoading by mutableStateOf(false)
        private set

    /** Where [current] came from: 1 after a step forward, -1 after a step back, 0 when it was picked from a list. */
    var direction = 0
        private set
    override var currentPositionMs by mutableLongStateOf(0L)
        private set

    /** The place in the music for something drawn every frame; [currentPositionMs] only changes a few times a second. */
    override val smoothPositionMs: Long
        get() = if (isPlaying && isLoaded) clock.positionAt(System.nanoTime()).coerceAtMost(durationMs) else currentPositionMs
    override var durationMs by mutableLongStateOf(0L)
        private set
    var queue by mutableStateOf<PlayQueue<PlayerItem>?>(null)
        private set

    /** The list the queue was started from, null when it was put together from single tracks. */
    var source by mutableStateOf<Place?>(null)
        private set

    /** A track the user has added to the queue is not a part of [source]. */
    private var sourceUris: Set<Uri> = emptySet()

    /** Where the current track comes from; null for one that was added to the queue. */
    val currentSource: Place? get() = source?.takeIf { current?.uri in sourceUris }

    /** Turns the music off by itself; null while it is not set. */
    var sleepTimer by mutableStateOf<SleepTimer?>(null)
        private set

    /** Both stay for the next list that is started. */
    override var shuffle by mutableStateOf(false)
        private set
    override var repeatMode by mutableStateOf(RepeatMode.OFF)
        private set

    override val hasNext: Boolean get() = queue?.hasNext == true
    val hasPrevious: Boolean get() = queue?.hasPrevious == true

    private val clock = PlaybackClock()
    private var player: MediaPlayer? = null
    private var isLoaded = false
    private var startWhenReady = true
    private var isListening = false

    /** Paused by a call or another short sound; the music comes back after it. */
    private var isInterrupted = false
    private var volume = 1f
    private val sleepHandler = Handler(Looper.getMainLooper())
    private val audioManager = context.getSystemService(AudioManager::class.java)
    private val audioAttributes = AudioAttributes.Builder()
        .setUsage(AudioAttributes.USAGE_MEDIA)
        .setContentType(AudioAttributes.CONTENT_TYPE_MUSIC)
        .build()

    /** The controls outside the app; told about every change below. */
    val session = PlaybackSession(context, this)

    /** Also told about every change, a new order of the queue included. */
    var onChange: (() -> Unit)? = null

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
    fun play(items: List<PlayerItem>, index: Int, source: Place? = null, onFailure: (PlayerItem) -> Unit) {
        this.source = source
        sourceUris = items.mapTo(HashSet()) { it.uri }
        val inOrder = PlayQueue(items, index, repeatMode)
        val start = if (shuffle) inOrder.shuffled() else inOrder
        startWhenReady = true
        load(start, direction = 0) {
            stop()
            onFailure(start.current)
        }
    }

    fun startShuffled(items: List<PlayerItem>, source: Place?, onFailure: (PlayerItem) -> Unit) {
        shuffle = true
        play(items, items.indices.random(), source, onFailure)
    }

    /** Plays [items] right after the current track, or now when nothing is loaded. */
    fun playNext(items: List<PlayerItem>) = add(items) { it.addNext(items) }

    /** Plays [items] after everything else the user has added. */
    fun addToQueue(items: List<PlayerItem>) = add(items) { it.addQueued(items) }

    private fun add(items: List<PlayerItem>, change: (PlayQueue<PlayerItem>) -> PlayQueue<PlayerItem>) {
        if (items.isEmpty()) return
        if (queue == null) play(items, 0) {} else changeQueue(change)
    }

    /** Only for changes that leave the current track where it is. */
    fun changeQueue(change: (PlayQueue<PlayerItem>) -> PlayQueue<PlayerItem>) {
        queue = queue?.let(change)
        notifyChange()
    }

    /** Puts back what [changeQueue] did, unless the music has gone on since. */
    fun restoreQueue(before: PlayQueue<PlayerItem>, after: PlayQueue<PlayerItem>?) {
        if (queue === after) changeQueue { before }
    }

    fun startSleepTimer(timer: SleepTimer?) {
        sleepTimer = timer
        sleepHandler.removeCallbacksAndMessages(null)
        checkSleepTimer()
    }

    /** Asks the clock again instead of trusting one long delay, which stands still while the phone sleeps. */
    private fun checkSleepTimer() {
        val left = sleepTimer?.remainingMs(SystemClock.elapsedRealtime()) ?: return
        if (left == 0L) {
            sleepTimer = null
            pause()
        } else {
            sleepHandler.postDelayed(::checkSleepTimer, left.coerceAtMost(SLEEP_CHECK_MS))
        }
    }

    /** Titles and artists have changed, but not what plays. */
    fun onTagsChanged() {
        session.refreshTags()
        onChange?.invoke()
    }

    private fun notifyChange() {
        session.update()
        onChange?.invoke()
    }

    override fun next() {
        queue?.next()?.let { advance(it, forward = true) }
    }

    /** Goes back to the start of the track first, as players do. */
    override fun previous() {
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

    override fun toggleShuffle() {
        shuffle = !shuffle
        queue = queue?.let { if (shuffle) it.shuffled() else it.inListOrder() }
        onChange?.invoke()
    }

    override fun cycleRepeatMode() {
        repeatMode = repeatMode.next()
        queue = queue?.copy(repeatMode = repeatMode)
        onChange?.invoke()
    }

    override fun seekTo(positionMs: Long) {
        val mp = player?.takeIf { isLoaded } ?: return
        val target = positionMs.coerceIn(0L, durationMs)
        runCatching {
            // The plain seekTo jumps to the closest key frame before the place
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) mp.seekTo(target, MediaPlayer.SEEK_CLOSEST) else mp.seekTo(target.toInt())
        }
        currentPositionMs = target
        clock.start(target, System.nanoTime())
        notifyChange()
    }

    /** The file is gone: stops when it is the one playing, otherwise only takes it off the queue. */
    fun forget(uri: Uri) {
        val queue = queue ?: return
        if (queue.current.uri == uri) {
            stop()
        } else {
            var left: PlayQueue<PlayerItem> = queue
            // The same song may have been added more than once
            while (true) {
                val place = left.items.indexOfFirst { it.uri == uri }
                if (place < 0) break
                left = left.without(place)
            }
            this.queue = left
            onChange?.invoke()
        }
    }

    /** A track nobody asked for by name is passed over when it cannot be played, but not without end. */
    private fun advance(to: PlayQueue<PlayerItem>, forward: Boolean, failed: Int = 0, startsPlaying: Boolean = true) {
        if (failed == 0) startWhenReady = startsPlaying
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
        notifyChange()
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
            LibraryStore.get(context).update { library ->
                library.played(SongRef(wanted.current.uri.toString(), wanted.current.fileName), source.takeIf { wanted.current.uri in sourceUris })
            }
            notifyChange()
        }
        mp.setOnCompletionListener {
            currentPositionMs = 0L
            val sleeps = sleepTimer.stopsAfterTrack(SystemClock.elapsedRealtime())
            if (sleeps) startSleepTimer(null)
            val following = queue?.afterEnd()
            if (sleeps) {
                // Stands at the start of the next track, ready for the morning
                startWhenReady = false
                abandonFocus()
                if (following != null) advance(following, forward = true, startsPlaying = false) else notifyPaused()
            } else if (following != null) {
                advance(following, forward = true)
            } else {
                abandonFocus()
                notifyPaused()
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

    private fun notifyPaused() {
        isPlaying = false
        notifyChange()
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
        notifyChange()
    }

    fun resume() {
        if (isPlaying || queue == null) return
        startWhenReady = true
        // Starting a track that still loads would be an error for MediaPlayer; it starts by itself when it is ready
        isPlaying = isLoading || player?.let(::startPlayer) == true
        notifyChange()
    }

    override fun togglePlaying() = if (isPlaying) pause() else resume()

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
        source = null
        startSleepTimer(null)
        current = null
        currentPositionMs = 0L
        durationMs = 0L
        notifyChange()
    }

    fun updatePosition() {
        val mp = player?.takeIf { isLoaded } ?: return
        currentPositionMs = runCatching { mp.currentPosition.toLong() }.getOrDefault(currentPositionMs)
        clock.correct(currentPositionMs, System.nanoTime())
    }

    companion object {
        private const val RESTART_AFTER_MS = 3_000L
        private const val MAX_BROKEN_IN_A_ROW = 5
        private const val SLEEP_CHECK_MS = 15_000L
        private const val DUCKED_VOLUME = 0.2f

        private var instance: InAppPlayer? = null

        fun get(context: Context): InAppPlayer =
            instance ?: InAppPlayer(context.applicationContext).also { instance = it }

        /** Leaves the sound to others, without making a player just for that. */
        fun stopIfPlaying() {
            instance?.takeIf { it.queue != null }?.stop()
        }
    }
}
