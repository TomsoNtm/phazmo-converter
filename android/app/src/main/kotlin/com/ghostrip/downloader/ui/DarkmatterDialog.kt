package com.ghostrip.downloader.ui

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import com.ghostrip.downloader.ui.theme.AccentOnOrange
import com.ghostrip.downloader.ui.theme.AccentOrange
import com.ghostrip.downloader.ui.theme.BorderHighlight
import com.ghostrip.downloader.ui.theme.DialogDark
import com.ghostrip.downloader.ui.theme.FgBright
import com.ghostrip.downloader.ui.theme.FgMuted
import com.ghostrip.downloader.ui.theme.FgNormal
import com.ghostrip.downloader.ui.theme.RecessedDark

/** The only dialog of the app: a dark panel with a title, the content and two buttons of the same size. */
@Composable
internal fun DarkmatterDialog(
    title: String,
    onDismiss: () -> Unit,
    confirmText: String,
    onConfirm: () -> Unit,
    dismissText: String,
    confirmEnabled: Boolean = true,
    confirmColor: Color = AccentOrange,
    /** For labels too long for half of the dialog: the buttons go one under the other. */
    stackButtons: Boolean = false,
    /** Width of the confirm button next to the other one, for a label that is longer. */
    confirmWeight: Float = 1f,
    /** A quiet third choice, centred below the buttons. */
    skipText: String? = null,
    onSkip: () -> Unit = {},
    /** False when the content has a list that scrolls by itself. */
    scrolls: Boolean = true,
    content: @Composable () -> Unit,
) {
    Dialog(onDismissRequest = onDismiss, properties = DialogProperties(usePlatformDefaultWidth = false)) {
        Surface(
            color = DialogDark,
            shape = RoundedCornerShape(14.dp),
            border = BorderStroke(1.dp, BorderHighlight),
            modifier = Modifier
                .padding(horizontal = 24.dp, vertical = 16.dp)
                .widthIn(max = 420.dp)
                // The window reaches under the system bars, so a long list must not fill it
                .heightIn(max = (LocalConfiguration.current.screenHeightDp * 0.82f).dp)
                .fillMaxWidth(),
        ) {
            // The quiet choice brings its own space with its touch target
            Column(modifier = Modifier.padding(start = 20.dp, top = 20.dp, end = 20.dp, bottom = if (skipText != null) 8.dp else 20.dp)) {
                Text(text = title, color = FgBright, fontSize = 17.sp, fontWeight = FontWeight.SemiBold)
                Spacer(Modifier.height(12.dp))
                Column(
                    modifier = Modifier
                        .weight(1f, fill = false)
                        .then(if (scrolls) Modifier.verticalScroll(rememberScrollState()) else Modifier),
                ) {
                    content()
                }
                Spacer(Modifier.height(20.dp))
                if (stackButtons) {
                    ConfirmButton(confirmText, onConfirm, confirmEnabled, confirmColor, Modifier.fillMaxWidth())
                    Spacer(Modifier.height(8.dp))
                    DismissButton(dismissText, onDismiss, Modifier.fillMaxWidth())
                } else {
                    Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                        DismissButton(dismissText, onDismiss, Modifier.weight(1f))
                        ConfirmButton(confirmText, onConfirm, confirmEnabled, confirmColor, Modifier.weight(confirmWeight))
                    }
                }
                if (skipText != null) {
                    Spacer(Modifier.height(4.dp))
                    TextButton(onClick = onSkip, modifier = Modifier.align(Alignment.CenterHorizontally)) {
                        Text(text = skipText, color = FgMuted, fontSize = 13.sp)
                    }
                }
            }
        }
    }
}

@Composable
private fun ConfirmButton(text: String, onClick: () -> Unit, enabled: Boolean, color: Color, modifier: Modifier) {
    Button(
        onClick = onClick,
        enabled = enabled,
        shape = RoundedCornerShape(8.dp),
        contentPadding = PaddingValues(horizontal = 8.dp),
        colors = ButtonDefaults.buttonColors(
            containerColor = color,
            contentColor = AccentOnOrange,
            disabledContainerColor = RecessedDark,
            disabledContentColor = FgMuted,
        ),
        modifier = modifier.height(48.dp),
    ) {
        DialogButtonText(text, FontWeight.SemiBold)
    }
}

@Composable
private fun DismissButton(text: String, onClick: () -> Unit, modifier: Modifier) {
    OutlinedButton(
        onClick = onClick,
        shape = RoundedCornerShape(8.dp),
        contentPadding = PaddingValues(horizontal = 8.dp),
        border = BorderStroke(1.dp, BorderHighlight),
        colors = ButtonDefaults.outlinedButtonColors(contentColor = FgNormal),
        modifier = modifier.height(48.dp),
    ) {
        DialogButtonText(text, FontWeight.Medium)
    }
}

@Composable
private fun DialogButtonText(text: String, weight: FontWeight) {
    Text(
        text = text,
        fontSize = 13.sp,
        fontWeight = weight,
        textAlign = TextAlign.Center,
        maxLines = 1,
        overflow = TextOverflow.Ellipsis,
    )
}
