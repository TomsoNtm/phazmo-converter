package com.ghostrip.downloader.ui.car

import android.Manifest
import android.content.pm.PackageManager
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.LocalIndication
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.content.ContextCompat
import com.ghostrip.downloader.R
import com.ghostrip.downloader.car.CarDisplayState
import com.ghostrip.downloader.car.CarLink
import com.ghostrip.downloader.car.CarPairError
import com.ghostrip.downloader.car.CarPairingCode
import com.ghostrip.downloader.ui.Close
import com.ghostrip.downloader.ui.main.BeamScanner
import com.ghostrip.downloader.ui.main.SpinningAsciiCd
import com.ghostrip.downloader.ui.pressScale
import com.ghostrip.downloader.ui.theme.AccentOnOrange
import com.ghostrip.downloader.ui.theme.AccentOrange
import com.ghostrip.downloader.ui.theme.BorderSubtle
import com.ghostrip.downloader.ui.theme.DangerRed
import com.ghostrip.downloader.ui.theme.FgBright
import com.ghostrip.downloader.ui.theme.FgMuted
import com.ghostrip.downloader.ui.theme.FgNormal
import com.ghostrip.downloader.ui.theme.JetBrainsMono
import com.ghostrip.downloader.ui.theme.RecessedDark

private const val PIN_LENGTH = 6
private const val MAX_ADDRESS = 15

/** Until there is a song: what is missing, and the pairing with a new phone. */
@Composable
internal fun CarWaitingScreen(viewModel: CarDisplayViewModel, onUpdate: () -> Unit, onClose: () -> Unit) {
    val context = LocalContext.current
    var isScanning by rememberSaveable { mutableStateOf(false) }
    val hasCamera = remember { context.packageManager.hasSystemFeature(PackageManager.FEATURE_CAMERA_ANY) }
    val cameraPermission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { isScanning = it }
    val startScan = {
        val isAllowed = ContextCompat.checkSelfPermission(context, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED
        if (isAllowed) isScanning = true else cameraPermission.launch(Manifest.permission.CAMERA)
    }
    CarWaiting(
        state = viewModel.state,
        savedAddress = viewModel.manualHost,
        onPin = viewModel::pair,
        onPinEdit = viewModel::clearPairError,
        onAddress = viewModel::changeManualHost,
        onScan = startScan.takeIf { hasCamera },
        onUpdate = onUpdate,
        onUpdateCancel = viewModel::cancelUpdate,
        onClose = onClose,
    )
    if (isScanning) {
        BeamScanner(
            onFound = { text ->
                isScanning = false
                CarPairingCode.parse(text)?.let(viewModel::pair)
            },
            onFailure = { isScanning = false },
            onClose = { isScanning = false },
            accepts = { CarPairingCode.parse(it) != null },
            title = R.string.car_scan_title,
            aim = R.string.car_scan_aim,
            wrong = R.string.car_scan_wrong,
        )
    }
}

@Composable
internal fun CarWaiting(
    state: CarDisplayState,
    savedAddress: String,
    onPin: (String) -> Unit,
    onPinEdit: () -> Unit,
    onAddress: (String) -> Boolean,
    /** Null without a camera. */
    onScan: (() -> Unit)?,
    onUpdate: () -> Unit,
    onUpdateCancel: () -> Unit,
    onClose: () -> Unit,
) {
    var isEnteringAddress by rememberSaveable { mutableStateOf(false) }
    Box(Modifier.fillMaxSize().padding(12.dp)) {
        when {
            isEnteringAddress -> AddressPad(savedAddress, onDone = { onAddress(it).also { isValid -> if (isValid) isEnteringAddress = false } })
            state.link == CarLink.NEEDS_PAIRING -> PinPad(state, onPin, onPinEdit)
            else -> CarMessage(state, onUpdate, onUpdateCancel)
        }
        Row(Modifier.align(Alignment.TopEnd)) {
            CarIconButton(Icons.Rounded.Close, stringResource(if (isEnteringAddress) R.string.cd_car_back else R.string.cd_car_close), isOn = false) {
                if (isEnteringAddress) isEnteringAddress = false else onClose()
            }
        }
        if (!isEnteringAddress && state.link != CarLink.CONNECTED && state.link != CarLink.INCOMPATIBLE) {
            Row(Modifier.align(Alignment.BottomStart), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                if (onScan != null) CarKey(stringResource(R.string.beam_scan), Modifier.padding(0.dp), isText = true, onClick = onScan)
                CarKey(stringResource(R.string.car_enter_address), isText = true) { isEnteringAddress = true }
            }
        }
    }
}

@Composable
private fun CarMessage(state: CarDisplayState, onUpdate: () -> Unit, onUpdateCancel: () -> Unit) {
    val phone = state.hostName?.takeIf { it.isNotEmpty() } ?: stringResource(R.string.car_phone)
    val (title, hint) = when {
        state.link == CarLink.CONNECTED -> stringResource(R.string.car_idle_title) to stringResource(R.string.car_idle_hint, phone)
        state.link == CarLink.INCOMPATIBLE -> stringResource(R.string.car_incompatible_title) to when {
            state.isPhoneTooOld -> stringResource(R.string.car_incompatible_phone, phone)
            state.offer != null -> stringResource(R.string.car_incompatible_update)
            else -> stringResource(R.string.car_incompatible_car)
        }
        state.link == CarLink.NO_WIFI -> stringResource(R.string.car_no_wifi_title) to stringResource(R.string.car_no_wifi_hint)
        state.isPaired -> stringResource(R.string.car_searching_title, phone) to stringResource(R.string.car_searching_hint)
        else -> stringResource(R.string.car_new_title) to stringResource(R.string.car_new_hint)
    }
    Column(
        Modifier.fillMaxSize().padding(bottom = 60.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.Center,
    ) {
        SpinningAsciiCd(Modifier.weight(1f, fill = false).size(170.dp))
        Spacer(Modifier.height(12.dp))
        Text(title, color = FgBright, fontSize = 24.sp, fontWeight = FontWeight.Bold, lineHeight = 30.sp, textAlign = TextAlign.Center)
        Spacer(Modifier.height(8.dp))
        Text(hint, color = FgNormal, fontSize = 16.sp, lineHeight = 23.sp, textAlign = TextAlign.Center, modifier = Modifier.widthIn(max = 560.dp))
        CarUpdateBox(state, onUpdate, onUpdateCancel, Modifier.padding(top = 14.dp).widthIn(max = 420.dp))
    }
}

@Composable
private fun PinPad(state: CarDisplayState, onPin: (String) -> Unit, onEdit: () -> Unit) {
    var pin by rememberSaveable { mutableStateOf("") }
    val error = when (state.pairError) {
        CarPairError.WRONG_PIN -> stringResource(R.string.car_pin_wrong)
        CarPairError.LOCKED -> stringResource(R.string.car_pin_locked)
        CarPairError.UNREACHABLE -> stringResource(R.string.car_pin_unreachable)
        null -> null
    }
    CarPad(
        title = stringResource(R.string.car_pair_title, state.hostName.orEmpty()),
        hint = stringResource(if (state.isPairing) R.string.car_pairing else R.string.car_pair_hint),
        error = error,
        extraKey = null,
        onKey = { key ->
            if (state.isPairing) return@CarPad
            onEdit()
            pin = if (key == null) pin.dropLast(1) else (pin + key).take(PIN_LENGTH)
            if (key != null && pin.length == PIN_LENGTH) {
                onPin(pin)
                pin = ""
            }
        },
    ) {
        val description = stringResource(R.string.beam_pin)
        Row(Modifier.semantics { contentDescription = description }, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            repeat(PIN_LENGTH) { i ->
                Box(
                    Modifier
                        .size(width = 40.dp, height = 50.dp)
                        .clip(RoundedCornerShape(8.dp))
                        .background(RecessedDark)
                        .border(1.dp, if (i == pin.length) AccentOrange else BorderSubtle, RoundedCornerShape(8.dp)),
                    contentAlignment = Alignment.Center,
                ) { Text(pin.getOrNull(i)?.toString().orEmpty(), color = FgBright, fontSize = 22.sp, fontFamily = JetBrainsMono, fontWeight = FontWeight.SemiBold) }
            }
        }
    }
}

@Composable
private fun AddressPad(saved: String, onDone: (String) -> Boolean) {
    var address by rememberSaveable { mutableStateOf(saved) }
    var isWrong by remember { mutableStateOf(false) }
    CarPad(
        title = stringResource(R.string.car_enter_address),
        hint = stringResource(R.string.car_address_hint),
        error = if (isWrong) stringResource(R.string.car_address_wrong) else null,
        extraKey = '.',
        onKey = { key ->
            isWrong = false
            address = if (key == null) address.dropLast(1) else (address + key).take(MAX_ADDRESS)
        },
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Box(
                Modifier
                    .weight(1f)
                    .height(CarTouch)
                    .clip(RoundedCornerShape(8.dp))
                    .background(RecessedDark)
                    .border(1.dp, BorderSubtle, RoundedCornerShape(8.dp))
                    .padding(horizontal = 12.dp),
                contentAlignment = Alignment.CenterStart,
            ) {
                Text(
                    text = address.ifEmpty { "192.168.…" },
                    color = if (address.isEmpty()) FgMuted else FgBright,
                    fontSize = 18.sp,
                    fontFamily = JetBrainsMono,
                    maxLines = 1,
                )
            }
            Spacer(Modifier.width(8.dp))
            CarKey(stringResource(R.string.car_address_save), isText = true, isMain = true) { isWrong = !onDone(address) }
        }
    }
}

/** Big keys of its own: the keyboard of the head unit would cover most of the low screen. */
@Composable
private fun CarPad(title: String, hint: String, error: String?, extraKey: Char?, onKey: (Char?) -> Unit, field: @Composable () -> Unit) {
    BoxWithConstraints(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
        val texts = @Composable { modifier: Modifier ->
            Column(modifier) {
                Text(title, color = FgBright, fontSize = 22.sp, fontWeight = FontWeight.Bold, lineHeight = 28.sp)
                Spacer(Modifier.height(6.dp))
                Text(hint, color = FgNormal, fontSize = 15.sp, lineHeight = 21.sp)
                Spacer(Modifier.height(14.dp))
                field()
                Spacer(Modifier.height(10.dp))
                Text(error.orEmpty(), color = DangerRed, fontSize = 14.sp)
            }
        }
        if (maxWidth > maxHeight) {
            Row(Modifier.widthIn(max = 820.dp).padding(end = CarTouch), verticalAlignment = Alignment.CenterVertically) {
                texts(Modifier.weight(1f))
                Spacer(Modifier.width(24.dp))
                Keys(extraKey, onKey)
            }
        } else {
            Column(Modifier.verticalScroll(rememberScrollState()).padding(top = CarTouch, bottom = 72.dp), horizontalAlignment = Alignment.CenterHorizontally) {
                texts(Modifier.fillMaxWidth())
                Keys(extraKey, onKey)
            }
        }
    }
}

@Composable
private fun Keys(extraKey: Char?, onKey: (Char?) -> Unit) {
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        for (row in listOf("123", "456", "789")) {
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) { row.forEach { key -> CarKey(key.toString(), Modifier.width(72.dp)) { onKey(key) } } }
        }
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            if (extraKey != null) CarKey(extraKey.toString(), Modifier.width(72.dp)) { onKey(extraKey) } else Spacer(Modifier.width(72.dp))
            CarKey("0", Modifier.width(72.dp)) { onKey('0') }
            CarKey("⌫", Modifier.width(72.dp), description = stringResource(R.string.cd_car_delete)) { onKey(null) }
        }
    }
}

@Composable
internal fun CarKey(
    text: String,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    /** A word instead of a digit. */
    isText: Boolean = false,
    isMain: Boolean = false,
    description: String? = null,
    onClick: () -> Unit,
) {
    val interaction = remember { MutableInteractionSource() }
    val color = when {
        !enabled -> FgMuted.copy(alpha = 0.4f)
        isMain -> AccentOnOrange
        else -> FgBright
    }
    Box(
        modifier
            .pressScale(interaction)
            .height(CarTouch)
            .clip(RoundedCornerShape(10.dp))
            .background(if (isMain) AccentOrange else Color(0x14FFFFFF))
            .clickable(interaction, LocalIndication.current, enabled = enabled, role = Role.Button, onClick = onClick)
            .then(if (description != null) Modifier.semantics { contentDescription = description } else Modifier)
            .padding(horizontal = if (isText) 16.dp else 0.dp),
        contentAlignment = Alignment.Center,
    ) {
        Text(
            text = text,
            color = color,
            fontSize = if (isText) 15.sp else 20.sp,
            fontFamily = if (isText) null else JetBrainsMono,
            fontWeight = FontWeight.SemiBold,
            maxLines = 1,
        )
    }
}
