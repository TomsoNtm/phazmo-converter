package com.ghostrip.downloader.ui.main

import android.app.Activity
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.ghostrip.downloader.AppLanguage
import com.ghostrip.downloader.BuildConfig
import com.ghostrip.downloader.R
import com.ghostrip.downloader.data.MusicLibrary
import com.ghostrip.downloader.engine.AudioFormat
import com.ghostrip.downloader.ui.AppSheet
import com.ghostrip.downloader.ui.AppTextField
import com.ghostrip.downloader.ui.ChevronDown
import com.ghostrip.downloader.ui.ChoiceChip
import com.ghostrip.downloader.ui.OptionRow
import com.ghostrip.downloader.ui.SettingRow
import com.ghostrip.downloader.ui.SettingSwitch
import com.ghostrip.downloader.ui.SheetHeader
import com.ghostrip.downloader.ui.car.CarSettings
import com.ghostrip.downloader.ui.library.UNDER_PLAYER
import com.ghostrip.downloader.ui.library.songCount
import com.ghostrip.downloader.ui.theme.AccentOrange
import com.ghostrip.downloader.ui.theme.BorderSubtle
import com.ghostrip.downloader.ui.theme.FgBright
import com.ghostrip.downloader.ui.theme.FgMuted
import java.util.Locale

private val FILENAME_PRESETS = listOf("{artist} - {title}", "{title}", "{title} - {artist}")

private enum class SettingsSheet { QUALITY, FILES, LANGUAGE, FORMAT }

/** "1.4" gigabytes with the decimal mark of the language. */
internal fun gigabytes(bytes: Long, locale: Locale): String = String.format(locale, "%.1f", bytes / 1_000_000_000.0)

/** What people really change stands in the open; what only a few need is folded away at the end. */
@Composable
internal fun SettingsTab(state: MainUiState, library: MusicLibrary, viewModel: MainScreenViewModel, topBar: @Composable () -> Unit, onPickFolder: () -> Unit) {
    var sheet by remember { mutableStateOf<SettingsSheet?>(null) }
    var showsAdvanced by rememberSaveable { mutableStateOf(false) }
    val folder = state.customFolderLabel ?: stringResource(R.string.folder_default)

    Column(Modifier.fillMaxSize()) {
        topBar()
        Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(bottom = UNDER_PLAYER)) {
            SettingRow(stringResource(R.string.quality_title), stringResource(state.format.title), { sheet = SettingsSheet.QUALITY })
            SettingSwitch(
                title = stringResource(R.string.settings_wifi_title),
                subtitle = stringResource(if (state.wifiOnly) R.string.settings_wifi_on else R.string.settings_wifi_off),
                isOn = state.wifiOnly,
                onChange = viewModel::onWifiOnlyChange,
            )
            val size = gigabytes(library.songs.sumOf { it.sizeBytes }, Locale.getDefault())
            SettingRow(
                title = stringResource(R.string.settings_files),
                subtitle = if (state.customFolderAvailable) {
                    stringResource(R.string.settings_files_details, folder, songCount(library.songs.size), size)
                } else {
                    stringResource(R.string.settings_files_missing, folder)
                },
                onClick = { sheet = SettingsSheet.FILES },
            )
            SettingSwitch(stringResource(R.string.settings_lyrics_title), stringResource(R.string.settings_lyrics_hint), state.showLyrics, viewModel::onShowLyricsChange)

            CarSettings()

            SettingRow(stringResource(R.string.settings_language), AppLanguage.current(LocalContext.current).label, { sheet = SettingsSheet.LANGUAGE })
            SettingRow(
                title = stringResource(R.string.settings_updates),
                subtitle = stringResource(R.string.app_version, BuildConfig.VERSION_NAME),
                onClick = viewModel::checkAppUpdate,
            ) {
                if (state.checkingAppUpdate) {
                    CircularProgressIndicator(Modifier.size(20.dp), color = AccentOrange, strokeWidth = 2.dp)
                } else {
                    Text(stringResource(R.string.settings_check), color = AccentOrange, fontSize = 14.sp, fontWeight = FontWeight.SemiBold)
                }
            }

            HorizontalDivider(Modifier.padding(top = 8.dp), color = BorderSubtle)
            AdvancedHeader(showsAdvanced) { showsAdvanced = !showsAdvanced }
            AnimatedVisibility(showsAdvanced) {
                Column {
                    val isRare = state.format == AudioFormat.FLAC || state.format == AudioFormat.OPUS
                    SettingRow(
                        title = stringResource(R.string.settings_format),
                        subtitle = if (isRare) stringResource(R.string.settings_format_now, state.format.name) else stringResource(R.string.settings_format_hint),
                        onClick = { sheet = SettingsSheet.FORMAT },
                    )
                    FileName(state, viewModel)
                    SettingRow(
                        title = stringResource(R.string.settings_engine),
                        subtitle = state.engineInitError ?: if (state.engineReady) engineName(state.engineVersion) + ", FFmpeg" else stringResource(R.string.engine_dialog_loading),
                        onClick = { viewModel.setEngineDialogVisible(true) },
                    )
                }
            }
        }
    }

    val close = { sheet = null }
    when (sheet) {
        SettingsSheet.QUALITY -> QualityChoice(state.format, viewModel::onFormatChange, close)
        SettingsSheet.FORMAT -> QualitySheet(state.format, viewModel::onFormatChange, close, showsAll = true)
        SettingsSheet.FILES -> FolderSheet(state, onPickFolder, viewModel::onResetFolder, close)
        SettingsSheet.LANGUAGE -> LanguageSheet(close)
        null -> {}
    }
}

@Composable
private fun AdvancedHeader(isOpen: Boolean, onClick: () -> Unit) {
    val turn by animateFloatAsState(if (isOpen) 180f else 0f, label = "advanced")
    val description = stringResource(if (isOpen) R.string.cd_expanded else R.string.cd_collapsed)
    Row(
        Modifier
            .fillMaxWidth()
            .clickable(role = Role.Button, onClick = onClick)
            .semantics { stateDescription = description }
            .heightIn(min = 60.dp)
            .padding(horizontal = 16.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(stringResource(R.string.settings_advanced), color = FgBright, fontSize = 16.sp, fontWeight = FontWeight.Medium, modifier = Modifier.weight(1f))
        Icon(Icons.Rounded.ChevronDown, contentDescription = null, tint = FgMuted, modifier = Modifier.size(20.dp).graphicsLayer { rotationZ = turn })
    }
}

/** Two answers to one question; the other formats are among the advanced settings. */
@Composable
private fun QualityChoice(format: AudioFormat, onSelect: (AudioFormat) -> Unit, onClose: () -> Unit) {
    AppSheet(onClose) {
        SheetHeader(stringResource(R.string.quality_title))
        listOf(AudioFormat.M4A, AudioFormat.MP3).forEach {
            OptionRow(stringResource(it.title), it == format, {
                onSelect(it)
                onClose()
            }, stringResource(it.subtitle))
        }
    }
}

@Composable
private fun FolderSheet(state: MainUiState, onPick: () -> Unit, onReset: () -> Unit, onClose: () -> Unit) {
    AppSheet(onClose) {
        SheetHeader(stringResource(R.string.settings_files), stringResource(R.string.folder_question))
        OptionRow(stringResource(R.string.folder_phone), state.customFolderLabel == null, {
            onReset()
            onClose()
        }, stringResource(R.string.folder_default))
        OptionRow(stringResource(R.string.folder_other), state.customFolderLabel != null, {
            onClose()
            onPick()
        }, state.customFolderLabel ?: stringResource(R.string.folder_other_hint))
    }
}

@Composable
private fun LanguageSheet(onClose: () -> Unit) {
    val context = LocalContext.current
    val now = AppLanguage.current(context)
    AppSheet(onClose) {
        SheetHeader(stringResource(R.string.settings_language))
        AppLanguage.entries.forEach {
            OptionRow(it.label, it == now, {
                onClose()
                if (it != now) (context as? Activity)?.let(it::use)
            })
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun FileName(state: MainUiState, viewModel: MainScreenViewModel) {
    Column(Modifier.padding(horizontal = 16.dp, vertical = 10.dp)) {
        Text(stringResource(R.string.settings_filename), color = FgBright, fontSize = 16.sp, fontWeight = FontWeight.Medium)
        Text(stringResource(R.string.settings_filename_hint), color = FgMuted, fontSize = 14.sp)
        AppTextField(state.filenameTemplate, viewModel::onFilenameTemplateChange, FILENAME_PRESETS.first(), Modifier.padding(vertical = 10.dp))
        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            FILENAME_PRESETS.forEach { ChoiceChip(it, state.filenameTemplate.trim() == it, { viewModel.onFilenameTemplateChange(it) }) }
        }
    }
}
