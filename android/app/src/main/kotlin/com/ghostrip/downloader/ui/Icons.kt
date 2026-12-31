package com.ghostrip.downloader.ui

import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.materialIcon
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.graphics.vector.addPathNodes

/**
 * The few Material icons that are not in material-icons-core. The library with all of them
 * (material-icons-extended) would add 4 MB to the APK and 22 MB of code.
 * The icons of the player are drawn here too, heavier and rounder than the Material ones, to match the ghost.
 */
private fun roundedIcon(pathData: String): Lazy<ImageVector> = lazy(LazyThreadSafetyMode.NONE) {
    materialIcon(name = "Rounded") {
        addPath(pathData = addPathNodes(pathData), fill = SolidColor(Color.Black))
    }
}

/** One line of an icon with round ends and corners. [isFilled] also fills the shape it goes round. */
private class Line(val pathData: String, val width: Float, val isFilled: Boolean = false)

private fun lineIcon(vararg lines: Line): Lazy<ImageVector> = lazy(LazyThreadSafetyMode.NONE) {
    materialIcon(name = "Line") {
        val black = SolidColor(Color.Black)
        lines.fold(this) { icon, it ->
            icon.addPath(
                pathData = addPathNodes(it.pathData),
                fill = if (it.isFilled) black else null,
                stroke = black,
                strokeLineWidth = it.width,
                strokeLineCap = StrokeCap.Round,
                strokeLineJoin = StrokeJoin.Round,
            )
        }
    }
}

val Icons.Rounded.ContentPaste: ImageVector by roundedIcon(
    "M19,2h-4.18C14.4,0.84,13.3,0,12,0S9.6,0.84,9.18,2L5,2c-1.1,0,-2,0.9,-2,2v16c0,1.1,0.9,2,2,2h14c1.1,0,2,-0.9,2,-2L21,4" +
    "c0,-1.1,-0.9,-2,-2,-2ZM12,2c0.55,0,1,0.45,1,1s-0.45,1,-1,1s-1,-0.45,-1,-1s0.45,-1,1,-1ZM18,20L6,20c-0.55,0,-1,-0.45,-1,-1L5,5" +
    "c0,-0.55,0.45,-1,1,-1h1v1c0,1.1,0.9,2,2,2h6c1.1,0,2,-0.9,2,-2L17,4h1c0.55,0,1,0.45,1,1v14c0,0.55,-0.45,1,-1,1Z",
)

val Icons.Rounded.Download: ImageVector by roundedIcon(
    "M16.59,9H15V4c0,-0.55,-0.45,-1,-1,-1h-4c-0.55,0,-1,0.45,-1,1v5H7.41c-0.89,0,-1.34,1.08,-0.71,1.71l4.59,4.59" +
    "c0.39,0.39,1.02,0.39,1.41,0l4.59,-4.59c0.63,-0.63,0.19,-1.71,-0.7,-1.71ZM5,19c0,0.55,0.45,1,1,1h12c0.55,0,1,-0.45,1,-1" +
    "s-0.45,-1,-1,-1H6c-0.55,0,-1,0.45,-1,1Z",
)

/** The outlined pair of an icon belongs to a tab that is not open. */
val Icons.Outlined.Download: ImageVector by roundedIcon(
    "M19,9h-4V3H9v6H5l7,7l7,-7ZM11,11V5h2v6h1.17L12,13.17L9.83,11H11ZM5,18h14v2H5Z",
)

val Icons.Outlined.LibraryMusic: ImageVector by roundedIcon(
    "M20,2H8c-1.1,0,-2,0.9,-2,2v12c0,1.1,0.9,2,2,2h12c1.1,0,2,-0.9,2,-2V4c0,-1.1,-0.9,-2,-2,-2ZM20,16H8V4h12V16Z" +
        "M12.5,15c1.38,0,2.5,-1.12,2.5,-2.5V7h3V5h-4v5.51c-0.42,-0.32,-0.93,-0.51,-1.5,-0.51c-1.38,0,-2.5,1.12,-2.5,2.5" +
        "S11.12,15,12.5,15ZM4,6H2v14c0,1.1,0.9,2,2,2h14v-2H4V6Z",
)

val Icons.Rounded.LibraryMusic: ImageVector by roundedIcon(
    "M20,2L8,2c-1.1,0,-2,0.9,-2,2v12c0,1.1,0.9,2,2,2h12c1.1,0,2,-0.9,2,-2L22,4c0,-1.1,-0.9,-2,-2,-2ZM17,7h-2v5.37" +
    "c0,1.27,-0.9,2.44,-2.16,2.6c-1.69,0.23,-3.11,-1.25,-2.8,-2.95c0.2,-1.1,1.18,-1.95,2.3,-2.02c0.63,-0.04,1.2,0.16,1.66,0.51L14,6" +
    "c0,-0.55,0.45,-1,1,-1h2c0.55,0,1,0.45,1,1s-0.45,1,-1,1ZM3,6c-0.55,0,-1,0.45,-1,1v13c0,1.1,0.9,2,2,2h13c0.55,0,1,-0.45,1,-1" +
    "s-0.45,-1,-1,-1L5,20c-0.55,0,-1,-0.45,-1,-1L4,7c0,-0.55,-0.45,-1,-1,-1Z",
)

val Icons.Rounded.MusicNote: ImageVector by roundedIcon(
    "M12,5v8.55c-0.94,-0.54,-2.1,-0.75,-3.33,-0.32c-1.34,0.48,-2.37,1.67,-2.61,3.07c-0.46,2.74,1.86,5.08,4.59,4.65" +
    "c1.96,-0.31,3.35,-2.11,3.35,-4.1V7h2c1.1,0,2,-0.9,2,-2s-0.9,-2,-2,-2h-2c-1.1,0,-2,0.9,-2,2Z",
)

val Icons.Rounded.Lyrics: ImageVector by lineIcon(Line("M4,6.5h16M4,12h11M4,17.5h7", 2.5f))

/** Lines of lyrics with a clock. */
val Icons.Rounded.LyricsTiming: ImageVector by lineIcon(
    Line("M4,6h16M4,11.5h6M4,17h5", 2.5f),
    Line("M16.5,11a4.75,4.75,0,1,0,0.01,0ZM16.5,13.5v2.4l1.6,1", 2f),
)

val Icons.Rounded.Moon: ImageVector by lineIcon(Line("M19.5,14.2A8,8,0,1,1,9.8,4.5a6.3,6.3,0,0,0,9.7,9.7Z", 2.5f))

val Icons.Rounded.Queue: ImageVector by lineIcon(
    Line("M4,6.5h16M4,12h7.5M4,17.5h7.5", 2.5f),
    Line("M16,12.5L20.5,15.25L16,18Z", 2.5f, isFilled = true),
)

val Icons.Rounded.PlayArrow: ImageVector by lineIcon(Line("M8.5,5.75L19,12L8.5,18.25Z", 3.5f, isFilled = true))

val Icons.Rounded.Pause: ImageVector by lineIcon(
    Line("M7.25,6.25h1.75v11.5h-1.75ZM15,6.25h1.75v11.5h-1.75Z", 3.5f, isFilled = true),
)

val Icons.Rounded.SkipNext: ImageVector by lineIcon(
    Line("M5.25,6.75L13.5,12L5.25,17.25Z", 3f, isFilled = true),
    Line("M18.75,6.5V17.5", 3.5f),
)

val Icons.Rounded.SkipPrevious: ImageVector by lineIcon(
    Line("M18.75,6.75L10.5,12L18.75,17.25Z", 3f, isFilled = true),
    Line("M5.25,6.5V17.5", 3.5f),
)

val Icons.Rounded.Shuffle: ImageVector by lineIcon(
    Line(
        "M3.5,7h2.6c1.7,0,3.2,0.9,4.2,2.3l3.4,5.4c1,1.4,2.5,2.3,4.2,2.3H20M3.5,17h2.6c1.7,0,3.2,-0.9,4.2,-2.3l3.4,-5.4" +
            "c1,-1.4,2.5,-2.3,4.2,-2.3H20M17.75,4.25L20.5,7L17.75,9.75M17.75,14.25L20.5,17L17.75,19.75",
        2.5f,
    ),
)

private val repeatArrows = Line(
    "M4,11V9.5a3.5,3.5,0,0,1,3.5,-3.5H19M16.5,3.25L19.25,6L16.5,8.75M20,13v1.5a3.5,3.5,0,0,1,-3.5,3.5H5M7.5,15.25L4.75,18L7.5,20.75",
    2.5f,
)

val Icons.Rounded.Repeat: ImageVector by lineIcon(repeatArrows)

val Icons.Rounded.RepeatOne: ImageVector by lineIcon(repeatArrows, Line("M11.1,10.6L12.5,9.9V14.1", 2f))

val Icons.Rounded.Close: ImageVector by lineIcon(Line("M6.5,6.5L17.5,17.5M17.5,6.5L6.5,17.5", 3f))

val Icons.Rounded.ChevronDown: ImageVector by lineIcon(Line("M6.5,9.5L12,15L17.5,9.5", 3f))

/** A computer with a phone next to it. */
val Icons.Rounded.Devices: ImageVector by roundedIcon(
    "M4,6h18V4H4c-1.1,0,-2,0.9,-2,2v11H0v3h14v-3H4V6ZM23,8h-6c-0.55,0,-1,0.45,-1,1v10c0,0.55,0.45,1,1,1h6" +
    "c0.55,0,1,-0.45,1,-1V9c0,-0.55,-0.45,-1,-1,-1ZM22,17h-4v-7h4v7Z",
)

/** Four corners round a QR code. */
val Icons.Rounded.ScanCode: ImageVector by lineIcon(
    Line(
        "M4,8V5.5a1.5,1.5,0,0,1,1.5,-1.5H8M16,4h2.5a1.5,1.5,0,0,1,1.5,1.5V8M20,16v2.5a1.5,1.5,0,0,1,-1.5,1.5H16" +
            "M8,20H5.5a1.5,1.5,0,0,1,-1.5,-1.5V16",
        2.2f,
    ),
    Line("M8.6,8.6h1.8v1.8h-1.8ZM13.6,8.6h1.8v1.8h-1.8ZM8.6,13.6h1.8v1.8h-1.8Z", 1.2f, isFilled = true),
    Line("M14.5,14.5h0.01", 2.6f),
)

/** A car from the front; the button of Car Display. */
val Icons.Rounded.Car: ImageVector by lineIcon(
    Line("M5,11.5L6.6,6.9a1.6,1.6,0,0,1,1.5,-1.1h7.8a1.6,1.6,0,0,1,1.5,1.1L19,11.5M4,18.2V13.3a1.8,1.8,0,0,1,1.8,-1.8h12.4a1.8,1.8,0,0,1,1.8,1.8v4.9ZM6,18.5v1.4M18,18.5v1.4", 2.2f),
    Line("M7.7,14.9h0.01M16.3,14.9h0.01", 2.6f),
)

/** Two lines to hold a row by. */
val Icons.Rounded.DragHandle: ImageVector by lineIcon(Line("M5,9.25h14M5,14.75h14", 2.3f))

val Icons.Rounded.Sort: ImageVector by lineIcon(Line("M4,7h16M4,12h11M4,17h6", 2.3f))

val Icons.Rounded.Disc: ImageVector by lineIcon(
    Line("M12,3.75a8.25,8.25,0,1,0,0.01,0Z", 2.3f),
    Line("M12,11.2a0.8,0.8,0,1,0,0.01,0Z", 2.3f),
)

val Icons.Rounded.History: ImageVector by lineIcon(Line("M12,3.75a8.25,8.25,0,1,0,0.01,0ZM12,7.5V12l3,2", 2.3f))

/** A track that goes right after the current one. */
val Icons.Rounded.PlayNext: ImageVector by lineIcon(
    Line("M4,6h8M4,18h16M4,12h8", 2.3f),
    Line("M16,4.5L20.5,7.5L16,10.5Z", 2f, isFilled = true),
)

/** Takes a track off a list, unlike Delete, which removes the file. */
val Icons.Rounded.TakeOff: ImageVector by lineIcon(Line("M4,6.5h16M4,12h9M4,17.5h6M15.5,17.5h5", 2.3f))

val Icons.Rounded.Select: ImageVector by lineIcon(Line("M12,3.75a8.25,8.25,0,1,0,0.01,0ZM8.4,12.2l2.5,2.5l4.8,-5", 2.3f))
