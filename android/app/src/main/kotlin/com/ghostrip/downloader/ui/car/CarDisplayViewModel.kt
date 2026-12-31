package com.ghostrip.downloader.ui.car

import android.app.Application
import android.os.Build
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import com.ghostrip.downloader.car.CarAssets
import com.ghostrip.downloader.car.CarCommand
import com.ghostrip.downloader.car.CarDisplayClient
import com.ghostrip.downloader.car.CarDisplayState
import com.ghostrip.downloader.car.CarInstaller
import com.ghostrip.downloader.car.CarLink
import com.ghostrip.downloader.car.CarPairingCode
import com.ghostrip.downloader.car.CarPower
import com.ghostrip.downloader.car.CarUpdateError
import com.ghostrip.downloader.car.CarWifi
import com.ghostrip.downloader.car.carLatency
import com.ghostrip.downloader.car.carMonoMs
import com.ghostrip.downloader.car.ownCarApp
import com.ghostrip.downloader.data.AppPrefs
import com.ghostrip.downloader.engine.BeamClient
import com.ghostrip.downloader.ui.main.LyricsPlayer
import com.ghostrip.downloader.ui.main.PlayerControls
import com.ghostrip.downloader.ui.main.RepeatMode
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.File

private const val ASSETS_BYTES = 100L * 1024 * 1024

/**
 * The player of the phone, as the car sees it. There is no MediaPlayer, no audio focus and no media session behind it:
 * any of them would take the sound and the buttons on the steering wheel away from the Bluetooth of the car.
 */
@Stable
internal class CarPlayer(private val client: CarDisplayClient, private val state: () -> CarDisplayState) : PlayerControls {
    override val isPlaying: Boolean get() = state().anchor?.isPlaying == true
    override val durationMs: Long get() = state().track?.durationMs ?: 0L
    override val shuffle: Boolean get() = state().anchor?.shuffle == true
    override val repeatMode: RepeatMode get() = state().anchor?.repeatMode ?: RepeatMode.OFF
    override val hasNext: Boolean get() = state().anchor?.hasNext == true
    override var currentPositionMs by mutableLongStateOf(0L)
        private set

    override fun togglePlaying() = client.send(CarCommand.PlayPause)
    override fun next() = client.send(CarCommand.Next)
    override fun previous() = client.send(CarCommand.Previous)
    override fun toggleShuffle() = client.send(CarCommand.ToggleShuffle)
    override fun cycleRepeatMode() = client.send(CarCommand.CycleRepeat)

    override fun seekTo(positionMs: Long) {
        client.seekTo(positionMs)
        updatePosition()
    }

    private var heardPositionMs by mutableLongStateOf(0L)

    /** The same music, but as late as it comes out of the speakers. */
    val heard = object : LyricsPlayer {
        override val isPlaying: Boolean get() = this@CarPlayer.isPlaying
        override val currentPositionMs: Long get() = heardPositionMs
        override val smoothPositionMs: Long get() = client.heardPositionMs()
        override fun seekTo(positionMs: Long) = this@CarPlayer.seekTo(positionMs)
    }

    fun updatePosition() {
        currentPositionMs = client.positionMs()
        heardPositionMs = client.heardPositionMs()
    }
}

internal class CarDisplayViewModel(application: Application) : AndroidViewModel(application) {
    private val prefs = AppPrefs(application)
    private val wifi = CarWifi(application, prefs) { client.reconnect() }
    private val installer = CarInstaller(application)
    private val client: CarDisplayClient = CarDisplayClient(
        scope = viewModelScope,
        store = prefs.carPhone,
        network = wifi,
        assets = CarAssets(File(application.cacheDir, "car"), ASSETS_BYTES),
        carName = Build.MODEL,
        app = ownCarApp(),
        updates = installer.files,
        monoMs = ::carMonoMs,
    )
    private val power = CarPower(application) { isOn ->
        mutableIsAwake.value = isOn
        update()
    }

    var state by mutableStateOf(client.state.value)
        private set
    val player = CarPlayer(client) { state }

    /** The ignition is on. Only then the screen may be kept on. */
    private val mutableIsAwake = MutableStateFlow(true)
    val isAwake: StateFlow<Boolean> = mutableIsAwake.asStateFlow()
    private var isVisible = false

    var showsLyrics by mutableStateOf(prefs.getCarShowsLyrics())
        private set
    var isDimmed by mutableStateOf(prefs.getCarIsDimmed())
        private set
    var latencyMs by mutableIntStateOf(prefs.getCarLatencyMs())
        private set

    /** The panel with the update, over a song. */
    var isUpdateOpen by mutableStateOf(false)
        private set
    val manualHost: String get() = prefs.getCarManualHost().orEmpty()

    init {
        client.latencyMs = latencyMs
        installer.files.clear()
        power.start()
        viewModelScope.launch {
            client.state.collect {
                state = it
                if (it.link == CarLink.CONNECTED || it.link == CarLink.INCOMPATIBLE) mutablePhoneUpdate.value = it.update?.version
            }
        }
    }

    fun onVisibleChange(isVisible: Boolean) {
        this.isVisible = isVisible
        // Somebody looks at it, so the car is on even when the firmware has not said so
        if (isVisible) mutableIsAwake.value = true
        update()
    }

    private fun update() {
        if (isVisible && isAwake.value) {
            wifi.start()
            client.resume()
        } else {
            client.pause()
            wifi.stop()
        }
    }

    override fun onCleared() {
        client.pause()
        wifi.stop()
        power.stop()
    }

    fun toggleLyrics() {
        showsLyrics = !showsLyrics
        prefs.setCarShowsLyrics(showsLyrics)
    }

    fun toggleDimmed() {
        isDimmed = !isDimmed
        prefs.setCarIsDimmed(isDimmed)
    }

    fun changeLatency(byMs: Int) {
        latencyMs = carLatency(latencyMs + byMs)
        client.latencyMs = latencyMs
        prefs.setCarLatencyMs(latencyMs)
        player.updatePosition()
    }

    fun pair(pin: String) = client.pair(pin)

    fun pair(code: CarPairingCode) {
        // Only a phone that is not the router of this network has to be remembered by its address
        if (wifi.known().none { it.host == code.host }) prefs.setCarManualHost(code.host)
        client.pair(code.pin, code)
    }

    fun changeUpdateOpen(isOpen: Boolean) {
        isUpdateOpen = isOpen
    }

    fun startUpdate() = client.startUpdate { apk -> withContext(Dispatchers.IO) { installer.check(apk) } ?: installer.open(apk) }

    fun cancelUpdate() = client.cancelUpdate()

    fun refuseUpdate() = client.endUpdate(CarUpdateError.NOT_ALLOWED)

    fun clearPairError() = client.clearPairError()

    /** False when this is not an address of a local network. An empty one goes back to searching only. */
    fun changeManualHost(host: String): Boolean {
        if (host.isNotEmpty() && !BeamClient.isPrivateAddress(host)) return false
        prefs.setCarManualHost(host.ifEmpty { null })
        client.reconnect()
        return true
    }

    companion object {
        private val mutablePhoneUpdate = MutableStateFlow<String?>(null)

        /** The newer version the phone had when this device last met it, for the settings. */
        val phoneUpdate: StateFlow<String?> = mutablePhoneUpdate.asStateFlow()
    }
}
