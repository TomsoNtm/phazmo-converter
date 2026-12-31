package com.ghostrip.downloader.car

import android.content.Context
import android.graphics.Bitmap
import android.os.Build
import android.os.SystemClock
import android.util.Log
import android.util.LruCache
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.graphics.toArgb
import androidx.core.graphics.scale
import com.ghostrip.downloader.data.AppPrefs
import com.ghostrip.downloader.data.Lyrics
import com.ghostrip.downloader.data.SongEdit
import com.ghostrip.downloader.data.TrackInfo
import com.ghostrip.downloader.data.TrackTags
import com.ghostrip.downloader.ui.main.InAppPlayer
import com.ghostrip.downloader.ui.main.PlayerItem
import com.ghostrip.downloader.ui.main.coverGlow
import java.io.ByteArrayOutputStream
import java.io.IOException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.MainScope
import kotlinx.coroutines.async
import kotlinx.coroutines.cancel
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

private const val TAG = "Phazmo"
private const val COVER_PX = 512
private const val COVER_QUALITY = 88

/** How often a car hears where the music is, also when nothing changes. */
private const val PLAYING_BEAT_MS = 1_500L
private const val PAUSED_BEAT_MS = 5_000L
private const val LYRICS_TRIES = 4
private const val LYRICS_PAUSE_MS = 15_000L

internal data class CarHostState(
    val isRunning: Boolean = false,
    /** Another app has the port. */
    val hasFailed: Boolean = false,
    val pin: String = "",
    /** The names of the cars that listen now. */
    val cars: List<String> = emptyList(),
    /** One of them has an older Phazmo and can take the one of this phone. */
    val canUpdateCar: Boolean = false,
)

/** Shows the player of this phone to the car. Lives as long as [CarHostService]; for the main thread only. */
internal object CarHost {
    private val mutableState = MutableStateFlow(CarHostState())
    val state: StateFlow<CarHostState> = mutableState.asStateFlow()

    /** Called with every beat while a car listens. */
    var onBeat: (() -> Unit)? = null

    private var running: Running? = null

    /** One for the life of the process, which ends with every update: its hash is only counted once. */
    private var apk: CarApkSource? = null

    fun open(context: Context) {
        if (running != null) return
        val prefs = AppPrefs(context)
        val apk = apk ?: carApkSource(context.applicationInfo)?.also { apk = it }
        val opened = Running(context.applicationContext, prefs, apk)
        val hasStarted = opened.start()
        if (hasStarted) running = opened else opened.close()
        mutableState.value = CarHostState(isRunning = hasStarted, hasFailed = !hasStarted, pin = prefs.getCarHostPin())
    }

    fun close() {
        running?.close()
        running = null
        mutableState.value = CarHostState()
    }

    /** Every car has to be paired again. */
    fun forgetCars() {
        running?.forgetCars()
    }

    private class Running(private val context: Context, private val prefs: AppPrefs, apk: CarApkSource?) : CarHostListener {
        private val scope = MainScope()
        private val player = InAppPlayer.get(context)
        private val hello = CarHello(prefs.getCarHostId(), Build.MODEL, ownCarApp())
        private val auth = CarAuth(prefs.getCarHostToken(), prefs.getCarHostPin(), SystemClock::elapsedRealtime) { pin ->
            prefs.setCarHostPin(pin)
            mutableState.update { it.copy(pin = pin) }
        }
        private val server = CarHostServer(hello, auth, this, monoMs = ::carMonoMs, apk = apk)
        private val discovery = CarDiscovery.Responder(hello)

        /** What the car may ask for. A new track replaces the old one before the car has got everything. */
        private val covers = LruCache<String, ByteArray>(4)
        private val lyrics = LruCache<String, String>(8)
        private var shownItem: PlayerItem? = null
        private var shownEdit: SongEdit? = null
        private var trackJob: Job? = null
        private var beatJob: Job? = null
        private var seq = 0L

        fun start(): Boolean {
            try {
                server.start()
            } catch (e: IOException) {
                Log.w(TAG, "The port of the car host is taken", e)
                return false
            }
            try {
                discovery.start()
            } catch (e: IOException) {
                Log.w(TAG, "The car can only find this phone as a hotspot", e)
            }
            player.onChange = ::publish
            publish()
            return true
        }

        fun close() {
            player.onChange = null
            scope.cancel()
            server.close()
            discovery.close()
        }

        fun forgetCars() {
            val token = newCarToken()
            prefs.setCarHostToken(token)
            auth.replaceToken(token)
            server.disconnectAll()
        }

        override fun cover(hash: String): ByteArray? = covers.get(hash)

        override fun lyrics(hash: String): String? = lyrics.get(hash)

        override fun onCommand(command: CarCommand) {
            scope.launch {
                when (command) {
                    CarCommand.PlayPause -> player.togglePlaying()
                    CarCommand.Next -> player.next()
                    CarCommand.Previous -> player.previous()
                    is CarCommand.SeekTo -> if (command.trackId == null || command.trackId == player.current?.trackId()) player.seekTo(command.positionMs)
                    CarCommand.ToggleShuffle -> player.toggleShuffle()
                    CarCommand.CycleRepeat -> player.cycleRepeatMode()
                }
            }
        }

        override fun onCarsChanged(cars: List<CarPeer>) {
            scope.launch {
                mutableState.update { state -> state.copy(cars = cars.map { it.name }.distinct(), canUpdateCar = cars.any { it.canUpdate }) }
                if (cars.isEmpty()) {
                    beatJob?.cancel()
                } else if (beatJob?.isActive != true) {
                    beatJob = launch { beat() }
                }
            }
        }

        private suspend fun beat() {
            while (true) {
                // The screen of the phone may be off, and then nobody else asks the player
                player.updatePosition()
                publishAnchor()
                onBeat?.invoke()
                delay(if (player.isPlaying) PLAYING_BEAT_MS else PAUSED_BEAT_MS)
            }
        }

        private fun publish() {
            val item = player.current
            val edit = item?.let { TrackTags.edits[it.uri.toString()] }
            if (item != shownItem || edit != shownEdit) {
                shownItem = item
                shownEdit = edit
                trackJob?.cancel()
                if (item == null) server.publish(track = null) else trackJob = scope.launch { publishTrack(item, player.durationMs) }
            }
            publishAnchor()
        }

        private fun publishAnchor() {
            val queue = player.queue
            server.publish(
                CarAnchor(
                    seq = ++seq,
                    trackId = player.current?.trackId(),
                    isPlaying = player.isPlaying,
                    isLoading = player.isLoading,
                    posMs = player.smoothPositionMs,
                    phoneMonoMs = SystemClock.elapsedRealtime(),
                    shuffle = player.shuffle,
                    repeatMode = player.repeatMode,
                    hasNext = player.hasNext,
                    hasPrevious = player.hasPrevious,
                    queuePos = queue?.position ?: 0,
                    queueSize = queue?.items?.size ?: 0,
                ),
            )
        }

        /** The title and the cover go out together, the lyrics follow as they may come from the internet. */
        private suspend fun publishTrack(item: PlayerItem, durationMs: Long) = coroutineScope {
            val reading = async { TrackTags.info(context, item.uri, item.sizeBytes, item.fileName) }
            val picture = TrackTags.cover(context, item.uri, item.sizeBytes, large = true)
            val small = TrackTags.cover(context, item.uri, item.sizeBytes, large = false)
            val info = reading.await()
            val cover = picture?.let { withContext(Dispatchers.Default) { carCover(it) } }
            val coverHash = cover?.let(::carHash)
            if (coverHash != null) covers.put(coverHash, cover)
            val track = CarTrack(
                trackId = item.trackId(),
                title = info.title,
                artist = info.artist,
                durationMs = durationMs,
                coverHash = coverHash,
                isLyricsPending = true,
                accentColorArgb = coverGlow(small).toArgb(),
            )
            server.publish(track)
            val lrcHash = findLyrics(item, info, durationMs)?.let { text -> carHash(text.toByteArray()).also { lyrics.put(it, text) } }
            server.publish(track.copy(lrcHash = lrcHash, isLyricsPending = false))
        }

        private suspend fun findLyrics(item: PlayerItem, info: TrackInfo, durationMs: Long): String? {
            repeat(LYRICS_TRIES) {
                try {
                    return Lyrics.findText(context, item.uri, info, durationMs, asksInternet = prefs.getShowLyrics())
                } catch (_: IOException) {
                    // The mobile network comes and goes on the road
                    delay(LYRICS_PAUSE_MS)
                }
            }
            return null
        }
    }
}

/** The clock that both sides compare: it never jumps, unlike the time of the day. */
internal fun carMonoMs(): Double = SystemClock.elapsedRealtimeNanos() / 1e6

private fun PlayerItem.trackId(): String = carHash("$uri|$sizeBytes".toByteArray()).take(16)

/** The middle square of the cover as a small JPEG. */
private fun carCover(picture: ImageBitmap): ByteArray {
    val bitmap = picture.asAndroidBitmap()
    val side = minOf(bitmap.width, bitmap.height)
    val square = Bitmap.createBitmap(bitmap, (bitmap.width - side) / 2, (bitmap.height - side) / 2, side, side)
    val small = if (side > COVER_PX) square.scale(COVER_PX, COVER_PX) else square
    return ByteArrayOutputStream().also { small.compress(Bitmap.CompressFormat.JPEG, COVER_QUALITY, it) }.toByteArray()
}
