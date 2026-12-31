package com.ghostrip.downloader.ui.main

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.ghostrip.downloader.BuildConfig
import com.ghostrip.downloader.R
import com.ghostrip.downloader.data.AppUpdate
import com.ghostrip.downloader.data.formatMegabytes
import com.ghostrip.downloader.engine.EngineVersion
import com.ghostrip.downloader.ui.DarkmatterDialog
import com.ghostrip.downloader.ui.theme.AccentOrange
import com.ghostrip.downloader.ui.theme.DangerRed
import com.ghostrip.downloader.ui.theme.FgBright
import com.ghostrip.downloader.ui.theme.FgMuted
import com.ghostrip.downloader.ui.theme.FgNormal
import com.ghostrip.downloader.ui.theme.JetBrainsMono

private const val OLD_ENGINE_DAYS = 90 // yt-dlp itself warns after 90 days

/** "yt-dlp 2026.12.12" */
@Composable
internal fun engineName(version: EngineVersion?): String = version?.let { stringResource(R.string.engine_version, it.name) } ?: "yt-dlp"

@Composable
private fun engineAge(days: Int): String =
    if (days == 0) stringResource(R.string.engine_age_today) else pluralStringResource(R.plurals.engine_age, days, days)

/** Engine status, version and the yt-dlp update. */
@Composable
internal fun EngineDialog(state: MainUiState, viewModel: MainScreenViewModel) {
    DarkmatterDialog(
        title = stringResource(R.string.engine_dialog_title),
        onDismiss = { viewModel.setEngineDialogVisible(false) },
        confirmText = stringResource(if (state.updatingYtDlp) R.string.settings_updating else R.string.engine_dialog_update),
        confirmEnabled = state.engineReady && !state.updatingYtDlp,
        onConfirm = viewModel::updateYtDlp,
        dismissText = stringResource(R.string.engine_dialog_close),
        stackButtons = true,
    ) {
        Column {
            Text(
                text = when {
                    state.engineInitError != null -> state.engineInitError
                    state.engineReady -> stringResource(R.string.engine_dialog_ready)
                    else -> stringResource(R.string.engine_dialog_loading)
                },
                color = if (state.engineInitError != null) DangerRed else FgNormal,
                fontSize = 14.sp,
            )
            state.engineVersion?.let { version ->
                val age = version.ageDays
                Spacer(Modifier.height(12.dp))
                Text(engineName(version), color = FgBright, fontSize = 14.sp, fontFamily = JetBrainsMono)
                if (age != null) Text(engineAge(age), color = FgMuted, fontSize = 13.sp)
                if (age != null && age > OLD_ENGINE_DAYS) {
                    Text(stringResource(R.string.engine_version_old), color = AccentOrange, fontSize = 13.sp)
                }
                if (version.isUpdated) {
                    TextButton(
                        enabled = !state.updatingYtDlp,
                        onClick = viewModel::restoreBuiltInYtDlp,
                        contentPadding = PaddingValues(0.dp),
                    ) {
                        Text(stringResource(R.string.engine_restore), color = FgMuted, fontSize = 13.sp)
                    }
                }
            }
            state.statusBanner?.let {
                Spacer(Modifier.height(12.dp))
                Text(it, color = AccentOrange, fontSize = 14.sp)
            }
        }
    }
}

/** A new version of Phazmo itself. */
@Composable
internal fun UpdateDialog(update: AppUpdate, onDownload: () -> Unit, onLater: () -> Unit, onSkip: () -> Unit) {
    DarkmatterDialog(
        title = stringResource(R.string.update_title, update.version),
        onDismiss = onLater,
        confirmText = stringResource(R.string.update_download),
        onConfirm = onDownload,
        dismissText = stringResource(R.string.update_later),
        confirmWeight = 2f,
        // Large letters would cut the label of a button that is only a part of the row
        stackButtons = LocalDensity.current.fontScale > 1.1f,
        skipText = stringResource(R.string.update_skip),
        onSkip = onSkip,
    ) {
        Column {
            val details = listOf("v${BuildConfig.VERSION_NAME} → v${update.version}", formatMegabytes(update.sizeBytes))
            Text(
                text = details.filter { it.isNotEmpty() }.joinToString(" · "),
                color = FgMuted,
                fontSize = 13.sp,
                fontFamily = JetBrainsMono,
            )
            Spacer(Modifier.height(12.dp))
            update.notes.ifEmpty { listOf(stringResource(R.string.update_no_notes)) }.forEach { note ->
                Text(
                    text = if (update.notes.isEmpty()) note else "•  $note",
                    color = FgNormal,
                    fontSize = 14.sp,
                    modifier = Modifier.padding(bottom = 4.dp),
                )
            }
            if (update.sizeBytes > 0) {
                Spacer(Modifier.height(8.dp))
                Text(stringResource(R.string.update_hint), color = FgMuted, fontSize = 13.sp)
            }
        }
    }
}

