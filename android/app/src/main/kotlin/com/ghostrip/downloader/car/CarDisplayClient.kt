package com.ghostrip.downloader.car

import com.ghostrip.downloader.data.LyricLine
import com.ghostrip.downloader.data.parseLrc
import com.ghostrip.downloader.engine.BeamCancelSignal
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.asExecutor
import kotlinx.coroutines.cancel
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.job
import kotlinx.coroutines.launch
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import java.io.File
import java.io.IOException

internal enum class CarLink {
    /** The car is off or the screen is not visible: no sockets, no tries. */
    ASLEEP,
    NO_WIFI,
    SEARCHING,

    /** A phone is there that does not know this car. */
    NEEDS_PAIRING,
    CONNECTED,

    /** The paired phone is there, but one of the two is too old for the other. */
    INCOMPATIBLE,
    ;

    companion object {
        /** After a try that found no phone, or lost it. */
        fun afterMiss(hasNetwork: Boolean): CarLink = if (hasNetwork) SEARCHING else NO_WIFI
    }
}

internal enum class CarPairError { WRONG_PIN, LOCKED, UNREACHABLE }

internal class CarCover(val hash: String, val bytes: ByteArray)

/** [lines] is empty when they could not be loaded. */
internal class CarLyrics(val hash: String, val lines: List<LyricLine>)

internal data class CarDisplayState(
    val link: CarLink = CarLink.ASLEEP,
    val isPaired: Boolean = false,
    /** The phone that is connected, or the one that can be paired now. */
    val hostName: String? = null,
    val track: CarTrack? = null,
    val anchor: CarAnchor? = null,
    val cover: CarCover? = null,
    val lyrics: CarLyrics? = null,
    val isPairing: Boolean = false,
    val pairError: CarPairError? = null,
    /** The newer Phazmo of the phone. */
    val update: CarUpdate? = null,
    /** In percent, while it is on the way. */
    val updateProgress: Int? = null,
    val updateError: CarUpdateError? = null,
    /** While they are [CarLink.INCOMPATIBLE]: the phone is the one that is too old. */
    val isPhoneTooOld: Boolean = false,
) {
    /** The update that can be had now, or that is on the way. */
    val offer: CarUpdate?
        get() = update?.takeIf { updateProgress != null || link == CarLink.CONNECTED || link == CarLink.INCOMPATIBLE }

    /** The lines of the track that plays; null while there are none. */
    val lines: List<LyricLine>?
        get() = lyrics?.takeIf { it.hash == track?.lrcHash && track.trackId == anchor?.trackId }?.lines?.takeIf { it.isNotEmpty() }

    /** Lyrics may still come, so the screen keeps their place. */
    val isWaitingForLyrics: Boolean
        get() = track != null && (track.trackId != anchor?.trackId || track.isLyricsPending || (track.lrcHash != null && track.lrcHash != lyrics?.hash))

    val hasLyrics: Boolean get() = lines != null || isWaitingForLyrics
}

/** What the car remembers from one drive to the next. */
internal interface CarDisplayStore {
    val token: String?
    val hostId: String?
    val hostName: String?
    fun savePhone(token: String, hostId: String, hostName: String)
}

internal interface CarNetwork {
    /** Something is there that a phone could be on. */
    val isAvailable: Boolean

    /** The addresses that are known without asking around, the most likely one first. */
    fun known(): List<CarAddress>

    /** Asks the whole network. Blocks for a moment. */
    fun discover(signal: BeamCancelSignal): List<CarAddress>
    fun address(host: String, port: Int): CarAddress
}

/**
 * The car's side: finds the phone, stays connected and knows what plays. It never touches the sound of the car.
 * Its functions are for one thread, the main one of the app; the positions can be asked for from anywhere.
 */
internal class CarDisplayClient(
    private val scope: CoroutineScope,
    private val store: CarDisplayStore,
    private val network: CarNetwork,
    private val assets: CarAssets,
    private val carName: String,
    private val app: CarApp,
    private val updates: CarUpdateFiles,
    private val monoMs: () -> Double,
) {
    private val mutableState = MutableStateFlow(CarDisplayState(isPaired = store.token != null, hostName = store.hostName))
    val state: StateFlow<CarDisplayState> = mutableState.asStateFlow()

    /** See [CarPlaybackClock.heardAt]. */
    @Volatile var latencyMs: Int = CAR_LATENCY_DEFAULT_MS

    private val clock = CarPlaybackClock()
    private val sync = CarClockSync()

    /** Everything that uses the network; null while the car sleeps. */
    private var work: CoroutineScope? = null

    /** The connection that may change the state; what an older one still says does not count. */
    private var session: CoroutineScope? = null
    private val sessionLock = Any()
    private var assetsJob: Job? = null
    private var updateJob: Job? = null

    /** What to do with the APK; null while nobody has asked for it. */
    private var installUpdate: (suspend (File) -> CarUpdateError?)? = null
    @Volatile private var phone: CarAddress? = null
    @Volatile private var lastHeardMs = Double.NEGATIVE_INFINITY

    /** Where the music is, for the seek bar. */
    fun positionMs(): Long = clock.positionAt(monoMs()).toLong().coerceAtMost(durationMs())

    /** Where the music is that is heard now, for the lyrics. */
    fun heardPositionMs(): Long = clock.heardAt(monoMs(), latencyMs).toLong().coerceAtMost(durationMs())

    private fun durationMs() = state.value.track?.durationMs?.takeIf { it > 0 } ?: Long.MAX_VALUE

    /** Connects, or tries again at once when there is no connection yet. */
    fun resume() {
        if (work == null || state.value.link != CarLink.CONNECTED) reconnect()
    }

    /** Tries again at once, without the pause that grows from try to try. */
    fun reconnect() {
        end()
        // A pairing that was under way has ended with the old connections
        mutableState.update { it.copy(link = CarLink.afterMiss(network.isAvailable), isPairing = false) }
        work = CoroutineScope(scope.coroutineContext + SupervisorJob(scope.coroutineContext.job)).also { it.launch { connectForever() } }
    }

    /** Closes every connection before it returns: the car cuts the power a few seconds after it was switched off. */
    fun pause() {
        end()
        installUpdate = null
        mutableState.update { it.copy(link = CarLink.ASLEEP, isPairing = false, updateProgress = null) }
    }

    private fun end() {
        synchronized(sessionLock) { session = null }
        work?.cancel()
        work = null
    }

    private suspend fun connectForever() {
        var failed = 0
        while (true) {
            val wasConnected = connect()
            if (wasConnected) failed = 0
            // A short gap in the Wi-Fi keeps the song on the screen, the music goes on over Bluetooth
            if (monoMs() - lastHeardMs > KEEP_TRACK_MS) forgetTrack()
            delay(carBackoffMs(failed++))
        }
    }

    /** Returns after the connection has ended; true when there was one. */
    private suspend fun connect(): Boolean {
        val (address, hello) = findPhone() ?: run {
            mutableState.update { it.copy(link = CarLink.afterMiss(network.isAvailable), hostName = store.hostName) }
            return false
        }
        phone = address
        val token = store.token?.takeIf { store.hostId == hello.hostId }
        if (token == null) {
            needPairing(hello)
            return false
        }
        mutableState.update { it.copy(update = hello.updateFor(app)) }
        if (!hello.app.speaksWith(app)) {
            mutableState.update {
                it.copy(link = CarLink.INCOMPATIBLE, isPaired = true, hostName = hello.name, isPhoneTooOld = hello.app.protocol < app.protocol)
            }
            loadUpdate()
            return false
        }
        var wasConnected = false
        try {
            coroutineScope {
                synchronized(sessionLock) { session = this }
                withSignal { signal ->
                    CarApi.events(address, token, carName, app, signal).use { events ->
                        launch(Dispatchers.IO) { ping(events) }
                        while (true) {
                            val message = events.read() ?: continue
                            synchronized(sessionLock) {
                                if (session !== this) throw IOException("Not needed any more")
                                handle(message, address, token, events)
                            }
                            wasConnected = true
                        }
                    }
                }
            }
        } catch (_: CarNotPairedException) {
            needPairing(hello)
        } catch (_: IOException) {
            // Out of range or the hotspot is off
        }
        mutableState.update { if (it.link == CarLink.CONNECTED) it.copy(link = CarLink.SEARCHING) else it }
        return wasConnected
    }

    private fun needPairing(hello: CarHello) {
        mutableState.update { it.copy(link = CarLink.NEEDS_PAIRING, hostName = hello.name) }
    }

    /** The paired phone, or else the first one there is. */
    private suspend fun findPhone(): Pair<CarAddress, CarHello>? {
        if (!network.isAvailable) return null
        var other: Pair<CarAddress, CarHello>? = null
        suspend fun look(addresses: List<CarAddress>): Pair<CarAddress, CarHello>? {
            for (address in addresses) {
                val hello = withSignal { CarApi.hello(address, it) } ?: continue
                if (hello.hostId == store.hostId) return address to hello
                if (other == null) other = address to hello
            }
            return null
        }
        look(network.known())?.let { return it }
        // An unpaired car takes the phone whose hotspot it is on
        if (store.token == null && other != null) return other
        return look(withSignal(network::discover)) ?: other
    }

    /** A burst measures the clocks; the single ones between them only show that the car is still there. */
    private suspend fun ping(events: CarApi.Events) {
        try {
            var beat = 0
            while (true) {
                if (beat++ % BEATS_PER_ROUND == 0) {
                    sync.startRound()
                    repeat(CarClockSync.ROUND) {
                        events.ping(CLOCK_PING, monoMs)
                        delay(PING_GAP_MS)
                    }
                } else {
                    events.ping(ALIVE_PING, monoMs)
                }
                delay(BEAT_MS)
            }
        } catch (_: IOException) {
            // The reader notices it too
        }
    }

    private fun handle(message: CarMessage, address: CarAddress, token: String, events: CarApi.Events) {
        val now = monoMs()
        lastHeardMs = now
        when (message) {
            is CarMessage.Hello -> {
                message.phoneMonoMs?.let { sync.guess(it.toDouble(), now) }
                mutableState.update {
                    it.copy(
                        link = CarLink.CONNECTED,
                        isPaired = true,
                        hostName = message.hello.name,
                        pairError = null,
                        update = message.hello.updateFor(app),
                    )
                }
                session?.launch { loadUpdate() }
            }
            is CarMessage.Track -> showTrack(message.track, address, token)
            is CarMessage.Anchor -> {
                events.expectWithin(if (message.anchor.isMoving) SILENCE_PLAYING_MS else SILENCE_PAUSED_MS)
                clock.update(message.anchor, sync.offsetMs ?: return, now)
                mutableState.update { it.copy(anchor = message.anchor) }
            }
            is CarMessage.Pong -> if (message.id == CLOCK_PING && sync.add(message.t1, message.t2, message.t3, now)) {
                clock.changeOffset(sync.offsetMs ?: return, now)
            }
            is CarMessage.Ping -> Unit
        }
    }

    private fun forgetTrack() {
        clock.clear()
        mutableState.update { it.copy(track = null, anchor = null, cover = null, lyrics = null) }
    }

    private fun showTrack(track: CarTrack?, address: CarAddress, token: String) {
        assetsJob?.cancel()
        if (track == null) return forgetTrack()
        mutableState.update { it.copy(track = track, cover = it.cover?.takeIf { track.coverHash != null }) }
        // The old cover stays until the new one is there
        assetsJob = session?.launch {
            launch {
                val hash = track.coverHash ?: return@launch
                if (state.value.cover?.hash == hash) return@launch
                val bytes = load(hash) { CarApi.cover(address, token, hash, it) }
                mutableState.update { if (it.track?.coverHash == hash) it.copy(cover = bytes?.let { CarCover(hash, bytes) }) else it }
            }
            launch {
                val hash = track.lrcHash ?: return@launch
                if (state.value.lyrics?.hash == hash) return@launch
                val text = load(hash) { CarApi.lyrics(address, token, hash, it) }
                val lines = withContext(Dispatchers.Default) { text?.let { parseLrc(String(it)) }.orEmpty() }
                mutableState.update { if (it.track?.lrcHash == hash) it.copy(lyrics = CarLyrics(hash, lines)) else it }
            }
        }
    }

    private suspend fun load(hash: String, fetch: (BeamCancelSignal) -> ByteArray): ByteArray? {
        withSignal { assets.read(hash) }?.let { return it }
        repeat(ASSET_TRIES) {
            try {
                return withSignal { signal -> fetch(signal).takeIf { assets.save(hash, it) } ?: throw IOException("Damaged") }
            } catch (_: IOException) {
                delay(ASSET_PAUSE_MS)
            }
        }
        return null
    }

    /** Lost commands are not repeated: a tap that works seconds later would surprise the driver. */
    fun send(command: CarCommand) {
        val address = phone ?: return
        val token = store.token ?: return
        if (state.value.link != CarLink.CONNECTED) return
        work?.launch {
            try {
                withSignal { CarApi.send(address, token, command, it) }
            } catch (_: IOException) {
                // The stream notices when the phone is gone
            }
        }
    }

    fun seekTo(positionMs: Long) {
        val current = state.value
        if (current.link != CarLink.CONNECTED) return
        clock.seek(positionMs, monoMs())
        send(CarCommand.SeekTo(positionMs, current.anchor?.trackId))
    }

    /**
     * Gets the APK of the phone and gives it to [install], which says what went wrong with it. While the phone is out
     * of reach this waits for it: Android may just have come back from its settings to this app.
     */
    fun startUpdate(install: suspend (File) -> CarUpdateError?) {
        if (installUpdate != null) return
        installUpdate = install
        mutableState.update { it.copy(updateProgress = 0, updateError = null) }
        if (state.value.link == CarLink.CONNECTED || state.value.link == CarLink.INCOMPATIBLE) loadUpdate()
    }

    fun cancelUpdate() {
        updateJob?.cancel()
        endUpdate(null)
    }

    /** The update could not even start. */
    fun endUpdate(error: CarUpdateError?) {
        installUpdate = null
        mutableState.update { it.copy(updateProgress = null, updateError = error) }
    }

    /** Only while the paired phone is there: nobody else may see the token. */
    private fun loadUpdate() {
        val install = installUpdate ?: return
        if (updateJob?.isActive == true) return
        val address = phone
        val token = store.token
        val update = state.value.update
        if (address == null || token == null || update == null) return endUpdate(CarUpdateError.UNREACHABLE)
        updateJob = work?.launch {
            val error = try {
                val file = withSignal { signal ->
                    updates.load(address, token, update, signal) { percent ->
                        mutableState.update { if (it.updateProgress != null) it.copy(updateProgress = percent) else it }
                    }
                }
                install(file)
            } catch (_: CarDamagedException) {
                CarUpdateError.DAMAGED
            } catch (_: IOException) {
                CarUpdateError.UNREACHABLE
            }
            endUpdate(error)
        }
    }

    /** With the PIN of the phone that was found, or of the one in the QR code. */
    fun pair(pin: String, code: CarPairingCode? = null) {
        val work = work ?: return
        if (state.value.isPairing) return
        val addresses = listOfNotNull(code?.let { network.address(it.host, it.port) }, phone).ifEmpty { return }
        mutableState.update { it.copy(isPairing = true, pairError = null) }
        work.launch {
            var error: CarPairError? = CarPairError.UNREACHABLE
            for (address in addresses) {
                error = tryPair(address, pin)
                if (error != CarPairError.UNREACHABLE) break
            }
            mutableState.update { it.copy(isPairing = false, pairError = error, isPaired = store.token != null) }
            if (error == null) reconnect()
        }
    }

    private suspend fun tryPair(address: CarAddress, pin: String): CarPairError? = try {
        val (hello, token) = withSignal { CarApi.pair(address, pin, it) }
        store.savePhone(token, hello.hostId, hello.name)
        null
    } catch (e: CarHttpException) {
        when (e.code) {
            403 -> CarPairError.WRONG_PIN
            429 -> CarPairError.LOCKED
            else -> CarPairError.UNREACHABLE
        }
    } catch (_: IOException) {
        CarPairError.UNREACHABLE
    }

    fun clearPairError() = mutableState.update { it.copy(pairError = null) }

    private companion object {
        const val KEEP_TRACK_MS = 10_000.0
        const val SILENCE_PLAYING_MS = 6_000
        const val SILENCE_PAUSED_MS = 12_000
        const val BEAT_MS = 5_000L
        const val BEATS_PER_ROUND = 6
        const val PING_GAP_MS = 40L
        const val ALIVE_PING = 0
        const val CLOCK_PING = 1
        const val ASSET_TRIES = 3
        const val ASSET_PAUSE_MS = 1_000L
    }
}

/** Runs a blocking transfer; when the coroutine is cancelled, its socket is closed at once instead of after a timeout. */
internal suspend fun <T> withSignal(block: (BeamCancelSignal) -> T): T = suspendCancellableCoroutine { waiting ->
    val signal = BeamCancelSignal()
    waiting.invokeOnCancellation { signal.cancel() }
    Dispatchers.IO.asExecutor().execute { waiting.resumeWith(runCatching { block(signal) }) }
}
