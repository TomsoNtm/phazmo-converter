package com.ghostrip.downloader.ui

import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.InteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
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

/** The last value that was not null, for a part of the screen that still has to show it while it goes away. */
@Composable
internal fun <T : Any> rememberLast(value: T?): T? {
    val last = remember { mutableStateOf(value) }
    if (value != null) last.value = value
    return last.value
}

/** A button gives way a little under the finger. */
@Composable
internal fun Modifier.pressScale(interactionSource: InteractionSource): Modifier {
    val isPressed by interactionSource.collectIsPressedAsState()
    val scale = animateFloatAsState(if (isPressed) 0.96f else 1f, tween(100), label = "press")
    return graphicsLayer {
        scaleX = scale.value
        scaleY = scale.value
    }
}

/** Small header in capitals above a list or a group of settings. */
@Composable
internal fun SectionLabel(text: String, modifier: Modifier = Modifier, color: Color = FgMuted) {
    Text(
        text = text,
        color = color,
        fontSize = 12.sp,
        fontFamily = JetBrainsMono,
        fontWeight = FontWeight.ExtraBold,
        letterSpacing = 0.8.sp,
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

/** All formats in one row. [showsHint] adds a line about the chosen one below. */
@Composable
internal fun FormatPills(selected: AudioFormat, onSelect: (AudioFormat) -> Unit, showsHint: Boolean) {
    Column {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .height(44.dp)
                .clip(RoundedCornerShape(10.dp))
                .background(RecessedDark)
                .selectableGroup(),
        ) {
            AudioFormat.entries.forEach { format ->
                FormatPill(format, format == selected, { onSelect(format) }, Modifier.weight(1f))
            }
        }
        if (showsHint) {
            Spacer(Modifier.height(8.dp))
            Text(
                text = "${selected.title} · ${stringResource(selected.subtitle)}",
                color = FgMuted,
                fontSize = 13.sp,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
    }
}

@Composable
private fun FormatPill(format: AudioFormat, selected: Boolean, onClick: () -> Unit, modifier: Modifier) {
    val background by animateColorAsState(
        if (selected) AccentOrangeSoft else AccentOrangeSoft.copy(alpha = 0f),
        tween(FORMAT_MS),
        label = "pillBackground",
    )
    val color by animateColorAsState(if (selected) AccentOrange else FgMuted, tween(FORMAT_MS), label = "pillText")
    // The whole height takes the touch, the light of the chosen one is a little smaller
    Box(
        modifier = modifier
            .fillMaxHeight()
            .selectable(selected = selected, role = Role.RadioButton, onClick = onClick)
            .padding(4.dp)
            .clip(RoundedCornerShape(7.dp))
            .background(background),
        contentAlignment = Alignment.Center,
    ) {
        Text(
            text = format.name,
            color = color,
            fontSize = 13.sp,
            fontWeight = FontWeight.ExtraBold,
            fontFamily = JetBrainsMono,
            maxLines = 1,
        )
    }
}

private const val FORMAT_MS = 120

@Composable
private fun FormatCard(format: AudioFormat, selected: Boolean, onClick: () -> Unit, textGap: Dp, modifier: Modifier) {
    val background by animateColorAsState(if (selected) AccentOrangeSoft else RecessedDark, tween(FORMAT_MS), label = "formatBackground")
    val border by animateColorAsState(if (selected) AccentOrange else BorderSubtle, tween(FORMAT_MS), label = "formatBorder")
    val titleColor by animateColorAsState(if (selected) AccentOrange else FgBright, tween(FORMAT_MS), label = "formatTitle")
    val subtitleColor by animateColorAsState(if (selected) FgNormal else FgMuted, tween(FORMAT_MS), label = "formatSubtitle")
    Surface(
        color = background,
        shape = RoundedCornerShape(8.dp),
        border = BorderStroke(1.dp, border),
        modifier = modifier
            .clip(RoundedCornerShape(8.dp))
            .clickable(onClick = onClick),
    ) {
        Column(modifier = Modifier.padding(horizontal = 11.dp, vertical = 9.dp)) {
            Text(
                text = format.title,
                color = titleColor,
                fontSize = 14.sp,
                fontWeight = FontWeight.ExtraBold,
                fontFamily = JetBrainsMono,
                maxLines = 1,
            )
            Spacer(Modifier.height(textGap))
            Text(
                text = stringResource(format.subtitle),
                color = subtitleColor,
                fontSize = 12.sp,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
    }
}
