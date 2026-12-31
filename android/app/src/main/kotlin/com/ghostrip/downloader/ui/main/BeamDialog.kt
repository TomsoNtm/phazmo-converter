package com.ghostrip.downloader.ui.main

import android.net.Uri
import android.text.format.Formatter
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.selection.triStateToggleable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CheckboxDefaults
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.material3.TriStateCheckbox
import androidx.compose.runtime.Composable
import androidx.compose.runtime.key
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.state.ToggleableState
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.ghostrip.downloader.R
import com.ghostrip.downloader.data.fileLabel
import com.ghostrip.downloader.data.readableFileName
import com.ghostrip.downloader.engine.BeamAddress
import com.ghostrip.downloader.ui.DarkmatterDialog
import com.ghostrip.downloader.ui.ScanCode
import com.ghostrip.downloader.ui.SectionLabel
import com.ghostrip.downloader.ui.theme.AccentOnOrange
import com.ghostrip.downloader.ui.theme.AccentOrange
import com.ghostrip.downloader.ui.theme.AccentOrangeSoft
import com.ghostrip.downloader.ui.theme.BorderSubtle
import com.ghostrip.downloader.ui.theme.DangerRed
import com.ghostrip.downloader.ui.theme.FgBright
import com.ghostrip.downloader.ui.theme.FgMuted
import com.ghostrip.downloader.ui.theme.FgNormal
import com.ghostrip.downloader.ui.theme.JetBrainsMono
import com.ghostrip.downloader.ui.theme.OkGreen
import com.ghostrip.downloader.ui.theme.RecessedDark

@Composable
internal fun BeamDialog(
    beam: BeamUiState,
    /** Null on a device without a camera. */
    onScan: (() -> Unit)?,
    onAddressChange: (String) -> Unit,
    onPinChange: (String) -> Unit,
    onCheck: () -> Unit,
    onToggleFile: (String) -> Unit,
    onToggleAll: () -> Unit,
    onReceive: () -> Unit,
    onClose: () -> Unit,
) {
    val files = beam.files
    DarkmatterDialog(
        title = stringResource(R.string.beam_title),
        onDismiss = onClose,
        confirmText = when {
            beam.loading -> stringResource(R.string.beam_connecting)
            files == null -> stringResource(R.string.beam_connect)
            beam.chosen.isEmpty() -> stringResource(R.string.beam_receive)
            else -> stringResource(R.string.beam_receive_count, beam.chosen.size)
        },
        confirmEnabled = if (files != null) beam.chosen.isNotEmpty() else !beam.loading && beam.address.isNotBlank(),
        onConfirm = if (files != null) onReceive else onCheck,
        dismissText = stringResource(R.string.btn_cancel),
        scrolls = files == null,
    ) {
        if (files != null) {
            BeamFileList(beam, files, onToggleFile, onToggleAll)
        } else {
            Column {
                Text(stringResource(R.string.beam_hint), color = FgNormal, fontSize = 14.sp)
                Spacer(Modifier.height(16.dp))
                if (onScan != null) {
                    ScanButton(onScan, enabled = !beam.loading)
                    Spacer(Modifier.height(18.dp))
                }
                SectionLabel(stringResource(R.string.beam_address_label), Modifier.padding(bottom = 6.dp))
                BeamTextField(beam.address, onAddressChange, stringResource(R.string.beam_address), KeyboardType.Uri)
                if (beam.needsPin) {
                    Spacer(Modifier.height(12.dp))
                    SectionLabel(stringResource(R.string.beam_pin_label), Modifier.padding(bottom = 6.dp))
                    BeamTextField(beam.pin, onPinChange, stringResource(R.string.beam_pin), KeyboardType.Number)
                }
                if (beam.error != null) {
                    Spacer(Modifier.height(10.dp))
                    Text(stringResource(beam.error), color = DangerRed, fontSize = 13.sp)
                }
            }
        }
    }
}

/** Everything the PC offers. What the phone already has is shown, but cannot be picked. */
@Composable
private fun BeamFileList(beam: BeamUiState, files: List<BeamListItem>, onToggleFile: (String) -> Unit, onToggleAll: () -> Unit) {
    val choosable = beam.choosable
    Column {
        if (choosable.isEmpty()) {
            Text(stringResource(R.string.beam_all_on_phone), color = FgNormal, fontSize = 14.sp)
        } else {
            val bytes = choosable.sumOf { if (it.file.downloadPath in beam.chosen) it.file.sizeBytes else 0L }
            val state = when (beam.chosen.size) {
                0 -> ToggleableState.Off
                choosable.size -> ToggleableState.On
                else -> ToggleableState.Indeterminate
            }
            BeamCheckRow(state, enabled = true, onClick = onToggleAll) {
                Text(
                    text = stringResource(if (state == ToggleableState.On) R.string.beam_select_none else R.string.beam_select_all),
                    color = AccentOrange,
                    fontSize = 14.sp,
                    fontWeight = FontWeight.SemiBold,
                )
                Text(
                    text = stringResource(
                        R.string.beam_selected,
                        beam.chosen.size,
                        choosable.size,
                        Formatter.formatShortFileSize(LocalContext.current, bytes),
                    ),
                    color = FgMuted,
                    fontSize = 12.sp,
                )
            }
        }
        Spacer(Modifier.height(8.dp))
        HorizontalDivider(color = BorderSubtle, thickness = 1.dp)
        LazyColumn {
            items(files, key = { it.file.downloadPath }) { item ->
                val path = item.file.downloadPath
                BeamFileRow(item, beam.source, isChosen = path in beam.chosen, onClick = { onToggleFile(path) })
            }
        }
    }
}

/** Looks like a track in the library: cover, title, artist, file. */
@Composable
private fun BeamFileRow(item: BeamListItem, source: BeamAddress?, isChosen: Boolean, onClick: () -> Unit) {
    val name = item.file.filename
    val preview = rememberBeamPreview(source, item.file)
    val title = preview?.info?.title ?: name?.let(::readableFileName) ?: stringResource(R.string.beam_not_audio)
    BeamCheckRow(
        state = ToggleableState(isChosen),
        enabled = item.canChoose,
        onClick = onClick,
        leading = { CoverTile(preview?.cover, 48.dp, Modifier.graphicsLayer { alpha = if (item.canChoose) 1f else 0.5f }) },
    ) {
        Text(
            text = title,
            color = if (item.canChoose) FgBright else FgMuted,
            fontSize = 14.sp,
            fontWeight = FontWeight.SemiBold,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
        preview?.info?.artist?.let {
            Text(it, color = if (item.canChoose) FgNormal else FgMuted, fontSize = 13.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
        if (item.isOnPhone) {
            Text(stringResource(R.string.beam_on_phone), color = OkGreen, fontSize = 12.sp, maxLines = 1)
        } else {
            Text(fileLabel(name.orEmpty(), item.file.sizeBytes), color = FgMuted, fontSize = 11.sp, fontFamily = JetBrainsMono, maxLines = 1)
        }
    }
}

@Composable
private fun BeamCheckRow(
    state: ToggleableState,
    enabled: Boolean,
    onClick: () -> Unit,
    leading: (@Composable () -> Unit)? = null,
    texts: @Composable ColumnScope.() -> Unit,
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(8.dp))
            .triStateToggleable(state, enabled = enabled, role = Role.Checkbox, onClick = onClick)
            // The same height with and without an artist, so the list does not jump while the tags come in
            .heightIn(min = if (leading != null) 72.dp else 56.dp)
            .padding(vertical = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (leading != null) {
            leading()
            Spacer(Modifier.width(12.dp))
        }
        Column(Modifier.weight(1f), content = texts)
        Spacer(Modifier.width(12.dp))
        TriStateCheckbox(
            state = state,
            onClick = null,
            enabled = enabled,
            colors = CheckboxDefaults.colors(
                checkedColor = AccentOrange,
                checkmarkColor = AccentOnOrange,
                uncheckedColor = FgMuted,
                disabledUncheckedColor = BorderSubtle,
            ),
            modifier = Modifier.padding(horizontal = 4.dp),
        )
    }
}

@Composable
private fun ScanButton(onClick: () -> Unit, enabled: Boolean) {
    OutlinedButton(
        onClick = onClick,
        enabled = enabled,
        shape = RoundedCornerShape(8.dp),
        border = BorderStroke(1.dp, AccentOrange.copy(alpha = 0.6f)),
        colors = ButtonDefaults.outlinedButtonColors(containerColor = AccentOrangeSoft, contentColor = AccentOrange),
        modifier = Modifier
            .fillMaxWidth()
            .height(52.dp),
    ) {
        Icon(Icons.Rounded.ScanCode, contentDescription = null, modifier = Modifier.size(24.dp))
        Spacer(Modifier.width(10.dp))
        Text(stringResource(R.string.beam_scan), fontSize = 14.sp, fontWeight = FontWeight.SemiBold)
    }
}

@Composable
private fun BeamTextField(value: String, onValueChange: (String) -> Unit, hint: String, keyboardType: KeyboardType) {
    Box(
        modifier = Modifier
            .fillMaxWidth()
            .height(48.dp)
            .clip(RoundedCornerShape(8.dp))
            .background(RecessedDark)
            .border(1.dp, BorderSubtle, RoundedCornerShape(8.dp))
            .padding(horizontal = 12.dp),
        contentAlignment = Alignment.CenterStart,
    ) {
        if (value.isEmpty()) {
            Text(text = hint, color = FgMuted, fontSize = 14.sp, fontFamily = JetBrainsMono, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
        BasicTextField(
            value = value,
            onValueChange = onValueChange,
            singleLine = true,
            textStyle = TextStyle(color = FgBright, fontSize = 14.sp, fontFamily = JetBrainsMono),
            cursorBrush = SolidColor(AccentOrange),
            keyboardOptions = KeyboardOptions(keyboardType = keyboardType),
            modifier = Modifier.fillMaxWidth(),
        )
    }
}

