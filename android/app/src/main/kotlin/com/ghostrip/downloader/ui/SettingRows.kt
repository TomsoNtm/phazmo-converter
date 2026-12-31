package com.ghostrip.downloader.ui

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.selection.toggleable
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.KeyboardArrowRight
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.ghostrip.downloader.ui.theme.FgBright
import com.ghostrip.downloader.ui.theme.FgMuted

/** One setting. All of it takes the tap; [onClick] is null for something that can only be read. */
@Composable
internal fun SettingRow(title: String, subtitle: String?, onClick: (() -> Unit)?, trailing: @Composable () -> Unit = { SettingArrow() }) {
    SettingFrame(if (onClick != null) Modifier.clickable(role = Role.Button, onClick = onClick) else Modifier, title, subtitle, trailing)
}

/** One thing that is on or off. */
@Composable
internal fun SettingSwitch(title: String, subtitle: String, isOn: Boolean, onChange: (Boolean) -> Unit) {
    SettingFrame(Modifier.toggleable(isOn, role = Role.Switch, onValueChange = onChange), title, subtitle) { AppSwitch(isOn) }
}

@Composable
private fun SettingFrame(modifier: Modifier, title: String, subtitle: String?, trailing: @Composable () -> Unit) {
    Row(
        Modifier
            .fillMaxWidth()
            .then(modifier)
            .heightIn(min = 68.dp)
            .padding(horizontal = 16.dp, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(Modifier.weight(1f)) {
            Text(title, color = FgBright, fontSize = 16.sp, fontWeight = FontWeight.Medium)
            if (subtitle != null) Text(subtitle, color = FgMuted, fontSize = 14.sp)
        }
        Spacer(Modifier.width(14.dp))
        trailing()
    }
}

@Composable
internal fun SettingArrow() {
    Icon(Icons.AutoMirrored.Rounded.KeyboardArrowRight, contentDescription = null, tint = FgMuted, modifier = Modifier.size(22.dp))
}
