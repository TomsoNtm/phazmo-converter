package com.ghostrip.downloader.ui.car

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.ghostrip.downloader.R
import com.ghostrip.downloader.car.CAR_PORT
import com.ghostrip.downloader.car.CarDiscovery
import com.ghostrip.downloader.car.CarHost
import com.ghostrip.downloader.car.CarHostService
import com.ghostrip.downloader.car.CarHostState
import com.ghostrip.downloader.car.CarPairingCode
import com.ghostrip.downloader.data.AppPrefs
import com.ghostrip.downloader.ui.AppButton
import com.ghostrip.downloader.ui.AppSheet
import com.ghostrip.downloader.ui.ButtonLook
import com.ghostrip.downloader.ui.Download
import com.ghostrip.downloader.ui.Panel
import com.ghostrip.downloader.ui.SectionLabel
import com.ghostrip.downloader.ui.SettingRow
import com.ghostrip.downloader.ui.SettingSwitch
import com.ghostrip.downloader.ui.theme.AccentOrange
import com.ghostrip.downloader.ui.theme.BgDark
import com.ghostrip.downloader.ui.theme.DangerRed
import com.ghostrip.downloader.ui.theme.FgBright
import com.ghostrip.downloader.ui.theme.FgMuted
import com.ghostrip.downloader.ui.theme.FgNormal
import com.ghostrip.downloader.ui.theme.JetBrainsMono
import com.ghostrip.downloader.ui.theme.OkGreen
import com.google.zxing.BarcodeFormat
import com.google.zxing.EncodeHintType
import com.google.zxing.qrcode.QRCodeWriter
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext

private const val ADDRESS_CHECK_MS = 2_000L

/** The part of the settings about the car: this device as the phone that plays, and as the display in the car. */
@Composable
internal fun CarSettings() {
    val context = LocalContext.current
    val prefs = remember { AppPrefs(context) }
    val phoneUpdate by CarDisplayViewModel.phoneUpdate.collectAsStateWithLifecycle()
    var startsAsDisplay by remember { mutableStateOf(prefs.getStartInCarDisplay()) }

    CarHostControls()
    SettingRow(stringResource(R.string.car_display_title), stringResource(R.string.car_display_hint), { CarDisplayActivity.open(context) })
    phoneUpdate?.let { version ->
        SettingRow(stringResource(R.string.car_update_button, version), stringResource(R.string.car_update_hint), { CarDisplayActivity.open(context, showsUpdate = true) }) {
            Icon(Icons.Rounded.Download, contentDescription = null, tint = AccentOrange, modifier = Modifier.size(22.dp))
        }
    }
    SettingSwitch(stringResource(R.string.car_start_title), stringResource(R.string.car_start_hint), startsAsDisplay) {
        startsAsDisplay = it
        prefs.setStartInCarDisplay(it)
    }
}

/** The switch of the car host with everything about it: who is connected, the PIN and the QR code. */
@Composable
internal fun CarHostControls() {
    val context = LocalContext.current
    val prefs = remember { AppPrefs(context) }
    val host by CarHost.state.collectAsStateWithLifecycle()
    // The button of the notification can turn it off too
    var isHost by remember(host.isRunning) { mutableStateOf(prefs.getCarHostEnabled()) }

    SettingSwitch(stringResource(R.string.car_host_title), stringResource(R.string.car_host_hint), isHost) {
        isHost = it
        prefs.setCarHostEnabled(it)
        CarHostService.update(context)
    }
    if (isHost && host.isRunning || host.hasFailed) {
        Box(Modifier.padding(start = 16.dp, end = 16.dp, bottom = 8.dp)) { CarHostPanel(host) }
    }
}

/** What the car button of the full player opens. */
@Composable
internal fun CarHostSheet(onClose: () -> Unit) {
    AppSheet(onClose) { CarHostControls() }
}

/** The PIN and the QR code for a new car, and who is connected. */
@Composable
private fun CarHostPanel(state: CarHostState) {
    // The hotspot may be switched on while this is open
    val addresses by produceState(emptyList<String>()) {
        while (true) {
            value = withContext(Dispatchers.IO) { CarDiscovery.localAddresses() }
            delay(ADDRESS_CHECK_MS)
        }
    }
    CarHostDetails(state, addresses, onForget = CarHost::forgetCars)
}

@Composable
internal fun CarHostDetails(state: CarHostState, addresses: List<String>, onForget: () -> Unit) {
    Panel {
        Column(Modifier.padding(14.dp)) {
            val isConnected = state.cars.isNotEmpty()
            Text(
                text = when {
                    state.hasFailed -> stringResource(R.string.car_host_failed)
                    isConnected -> stringResource(R.string.car_host_connected, state.cars.joinToString())
                    else -> stringResource(R.string.car_host_waiting)
                },
                color = if (state.hasFailed) DangerRed else if (isConnected) OkGreen else FgNormal,
                fontSize = 14.sp,
                fontWeight = FontWeight.SemiBold,
            )
            if (state.hasFailed) return@Column
            if (state.canUpdateCar) {
                Spacer(Modifier.height(6.dp))
                Text(stringResource(R.string.car_host_update), color = FgNormal, fontSize = 13.sp)
            }
            Spacer(Modifier.height(12.dp))
            Row(verticalAlignment = Alignment.CenterVertically) {
                addresses.firstOrNull()?.let { address ->
                    QrCode(CarPairingCode(address, CAR_PORT, state.pin).text)
                    Spacer(Modifier.width(16.dp))
                }
                Column(Modifier.weight(1f)) {
                    SectionLabel(stringResource(R.string.beam_pin_label))
                    Text(
                        text = "${state.pin.take(3)} ${state.pin.drop(3)}",
                        color = FgBright,
                        fontSize = 26.sp,
                        fontFamily = JetBrainsMono,
                        fontWeight = FontWeight.ExtraBold,
                    )
                    Spacer(Modifier.height(6.dp))
                    Text(
                        text = if (addresses.isEmpty()) stringResource(R.string.car_host_no_network) else addresses.joinToString("\n"),
                        color = FgMuted,
                        fontSize = 13.sp,
                        fontFamily = if (addresses.isEmpty()) null else JetBrainsMono,
                    )
                }
            }
            Spacer(Modifier.height(12.dp))
            Text(stringResource(R.string.car_host_steps), color = FgMuted, fontSize = 13.sp)
            Spacer(Modifier.height(10.dp))
            AppButton(stringResource(R.string.car_host_forget), onForget, look = ButtonLook.QUIET, height = 44.dp)
        }
    }
}

@Composable
private fun QrCode(text: String) {
    val code = remember(text) { QRCodeWriter().encode(text, BarcodeFormat.QR_CODE, 0, 0, mapOf(EncodeHintType.MARGIN to 0)) }
    val description = stringResource(R.string.cd_car_code)
    Box(
        Modifier
            .size(132.dp)
            .clip(RoundedCornerShape(8.dp))
            .background(Color.White)
            // The empty edge belongs to the code: cameras need it
            .padding(12.dp)
            .semantics { contentDescription = description },
    ) {
        Canvas(Modifier.fillMaxSize()) {
            val cell = size.width / code.width
            for (y in 0 until code.height) {
                for (x in 0 until code.width) {
                    // A little larger, so that no thin lines show between the squares
                    if (code[x, y]) drawRect(BgDark, Offset(x * cell, y * cell), Size(cell + 0.5f, cell + 0.5f))
                }
            }
        }
    }
}
