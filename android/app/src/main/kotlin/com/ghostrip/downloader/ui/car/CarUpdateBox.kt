package com.ghostrip.downloader.ui.car

import android.content.ActivityNotFoundException
import android.os.Build
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.ghostrip.downloader.R
import com.ghostrip.downloader.car.CarDisplayState
import com.ghostrip.downloader.car.CarLink
import com.ghostrip.downloader.car.CarUpdateError
import com.ghostrip.downloader.car.installPermissionSettings
import com.ghostrip.downloader.car.mayInstallApps
import com.ghostrip.downloader.ui.theme.AccentOrange
import com.ghostrip.downloader.ui.theme.BorderHighlight
import com.ghostrip.downloader.ui.theme.DangerRed
import com.ghostrip.downloader.ui.theme.DialogDark
import com.ghostrip.downloader.ui.theme.FgBright
import com.ghostrip.downloader.ui.theme.FgMuted
import com.ghostrip.downloader.ui.theme.RecessedDark

/** Starts the update, after the user has let Phazmo install apps. */
@Composable
internal fun rememberUpdateStart(viewModel: CarDisplayViewModel): () -> Unit {
    val context = LocalContext.current
    val settings = rememberLauncherForActivityResult(ActivityResultContracts.StartActivityForResult()) {
        if (context.mayInstallApps()) viewModel.startUpdate() else viewModel.refuseUpdate()
    }
    return {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O || context.mayInstallApps()) {
            viewModel.startUpdate()
        } else {
            try {
                settings.launch(installPermissionSettings(context))
            } catch (_: ActivityNotFoundException) {
                viewModel.startUpdate() // The installer asks for it too
            }
        }
    }
}

/** The button for the newer Phazmo of the phone, then how far the download is. Nothing when there is none. */
@Composable
internal fun CarUpdateBox(state: CarDisplayState, onStart: () -> Unit, onCancel: () -> Unit, modifier: Modifier = Modifier) {
    val offer = state.offer ?: return
    val progress = state.updateProgress
    val error = when (state.updateError) {
        CarUpdateError.UNREACHABLE -> stringResource(R.string.car_update_unreachable)
        CarUpdateError.DAMAGED -> stringResource(R.string.car_update_damaged)
        CarUpdateError.OTHER_SIGNATURE -> stringResource(R.string.car_update_signature)
        CarUpdateError.NOT_ALLOWED -> stringResource(R.string.car_update_not_allowed)
        CarUpdateError.NO_INSTALLER -> stringResource(R.string.car_update_no_installer)
        null -> null
    }
    Column(modifier, horizontalAlignment = Alignment.CenterHorizontally) {
        if (progress == null) {
            CarKey(
                text = stringResource(R.string.car_update_button, offer.version),
                isText = true,
                isMain = state.link == CarLink.INCOMPATIBLE,
                onClick = onStart,
            )
            if (error != null) {
                Spacer(Modifier.height(8.dp))
                Text(error, color = DangerRed, fontSize = 14.sp, textAlign = TextAlign.Center)
            }
        } else {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Column(Modifier.weight(1f)) {
                    Text(
                        text = stringResource(if (progress < 100) R.string.car_update_loading else R.string.car_update_opening, progress),
                        color = FgBright,
                        fontSize = 15.sp,
                        fontWeight = FontWeight.SemiBold,
                        maxLines = 1,
                    )
                    Spacer(Modifier.height(8.dp))
                    Box(Modifier.fillMaxWidth().height(6.dp).clip(CircleShape).background(RecessedDark)) {
                        Box(Modifier.fillMaxWidth(progress / 100f).fillMaxHeight().background(AccentOrange))
                    }
                }
                Spacer(Modifier.width(12.dp))
                CarKey(stringResource(R.string.car_update_cancel), isText = true, onClick = onCancel)
            }
        }
    }
}

/** The same over the song, where it only opens after a tap. */
@Composable
internal fun CarUpdatePanel(state: CarDisplayState, onStart: () -> Unit, onCancel: () -> Unit) {
    val shape = RoundedCornerShape(14.dp)
    Column(
        Modifier
            .padding(top = 4.dp)
            .width(340.dp)
            .clip(shape)
            .background(DialogDark)
            .border(1.dp, BorderHighlight, shape)
            .padding(12.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        CarUpdateBox(state, onStart, onCancel)
        Spacer(Modifier.height(8.dp))
        Text(stringResource(R.string.car_update_hint), color = FgMuted, fontSize = 13.sp, textAlign = TextAlign.Center)
    }
}
