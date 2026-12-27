package com.ghostrip.downloader.ui.theme

import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.Composable

private val GhostRipColorScheme = darkColorScheme(
    primary = AccentOrange,
    onPrimary = AccentOnOrange,
    secondary = AccentOrange,
    onSecondary = AccentOnOrange,
    background = BgDark,
    onBackground = FgBright,
    surface = PanelDark,
    onSurface = FgBright,
    surfaceVariant = RecessedDark,
    onSurfaceVariant = FgMuted,
    outline = BorderSubtle,
    error = DangerRed,
    onError = AccentOnOrange,
)

@Composable
fun GhostRipTheme(content: @Composable () -> Unit) {
    MaterialTheme(
        colorScheme = GhostRipColorScheme,
        typography = Typography,
        content = content,
    )
}
