package com.ghostrip.downloader.ui

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.ghostrip.downloader.engine.AudioFormat
import com.ghostrip.downloader.ui.theme.AccentOrange
import com.ghostrip.downloader.ui.theme.AccentOrangeSoft
import com.ghostrip.downloader.ui.theme.BorderSubtle
import com.ghostrip.downloader.ui.theme.FgBright
import com.ghostrip.downloader.ui.theme.FgMuted
import com.ghostrip.downloader.ui.theme.FgNormal
import com.ghostrip.downloader.ui.theme.JetBrainsMono
import com.ghostrip.downloader.ui.theme.PanelDark
import com.ghostrip.downloader.ui.theme.RecessedDark

@Composable
internal fun Panel(
    modifier: Modifier = Modifier,
    borderColor: Color = BorderSubtle,
    content: @Composable () -> Unit,
) {
    Surface(
        color = PanelDark,
        shape = RoundedCornerShape(10.dp),
        border = BorderStroke(1.dp, borderColor),
        modifier = modifier.fillMaxWidth(),
        content = content,
    )
}

/** Small header in capitals above a list or a group of settings. */
@Composable
internal fun SectionLabel(text: String, modifier: Modifier = Modifier) {
    Text(
        text = text,
        color = FgMuted,
        fontSize = 10.sp,
        fontFamily = JetBrainsMono,
        letterSpacing = 1.2.sp,
        modifier = modifier,
    )
}

/** All formats, two in a row. */
@Composable
internal fun FormatPicker(selected: AudioFormat, onSelect: (AudioFormat) -> Unit, textGap: Dp = 2.dp) {
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        AudioFormat.entries.chunked(2).forEach { formats ->
            Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                formats.forEach { format ->
                    FormatCard(
                        format = format,
                        selected = format == selected,
                        onClick = { onSelect(format) },
                        textGap = textGap,
                        modifier = Modifier.weight(1f),
                    )
                }
            }
        }
    }
}

@Composable
private fun FormatCard(format: AudioFormat, selected: Boolean, onClick: () -> Unit, textGap: Dp, modifier: Modifier) {
    Surface(
        color = if (selected) AccentOrangeSoft else RecessedDark,
        shape = RoundedCornerShape(8.dp),
        border = BorderStroke(1.dp, if (selected) AccentOrange else BorderSubtle),
        modifier = modifier
            .clip(RoundedCornerShape(8.dp))
            .clickable(onClick = onClick),
    ) {
        Column(modifier = Modifier.padding(horizontal = 11.dp, vertical = 9.dp)) {
            Text(
                text = format.title,
                color = if (selected) AccentOrange else FgBright,
                fontSize = 12.sp,
                fontWeight = FontWeight.Bold,
                fontFamily = JetBrainsMono,
                maxLines = 1,
            )
            Spacer(Modifier.height(textGap))
            Text(
                text = stringResource(format.subtitle),
                color = if (selected) FgNormal else FgMuted,
                fontSize = 10.sp,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
    }
}
