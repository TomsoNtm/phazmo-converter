package com.ghostrip.downloader.ui.theme

import androidx.compose.material3.Typography
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.Font
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.em
import androidx.compose.ui.unit.sp
import com.ghostrip.downloader.R

// Bundled, because some phones replace the system fonts and then even "monospace" is not monospaced
val Inter = FontFamily(
    Font(R.font.inter_regular, FontWeight.Normal),
    Font(R.font.inter_medium, FontWeight.Medium),
    Font(R.font.inter_semibold, FontWeight.SemiBold),
    Font(R.font.inter_bold, FontWeight.Bold),
)

val JetBrainsMono = FontFamily(
    Font(R.font.jetbrains_mono_medium, FontWeight.Medium),
    Font(R.font.jetbrains_mono_semibold, FontWeight.SemiBold),
    Font(R.font.jetbrains_mono_extrabold, FontWeight.ExtraBold),
)

/** Every text starts from this style; the size and weight are set where the text is used. Light text on dark looks thin, so Medium. */
private val Base = TextStyle(
    fontFamily = Inter,
    fontWeight = FontWeight.Medium,
    fontSize = 14.sp,
    lineHeight = 1.4.em,
    letterSpacing = 0.sp,
)

val Typography = Typography(
    bodyLarge = Base,
    bodyMedium = Base,
    bodySmall = Base.copy(fontSize = 12.sp),
    labelLarge = Base.copy(fontWeight = FontWeight.SemiBold),
)
