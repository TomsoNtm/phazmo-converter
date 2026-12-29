package com.ghostrip.downloader.ui

import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.materialIcon
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.graphics.vector.addPathNodes

/**
 * The few Material icons that are not in material-icons-core. The library with all of them
 * (material-icons-extended) would add 4 MB to the APK and 22 MB of code.
 */
private fun roundedIcon(pathData: String): Lazy<ImageVector> = lazy(LazyThreadSafetyMode.NONE) {
    materialIcon(name = "Rounded") {
        addPath(pathData = addPathNodes(pathData), fill = SolidColor(Color.Black))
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

val Icons.Rounded.FolderOpen: ImageVector by roundedIcon(
    "M20,6h-8l-1.41,-1.41C10.21,4.21,9.7,4,9.17,4L4,4c-1.1,0,-1.99,0.9,-1.99,2L2,18c0,1.1,0.9,2,2,2h16c1.1,0,2,-0.9,2,-2L22,8" +
    "c0,-1.1,-0.9,-2,-2,-2ZM19,18L5,18c-0.55,0,-1,-0.45,-1,-1L4,9c0,-0.55,0.45,-1,1,-1h14c0.55,0,1,0.45,1,1v8c0,0.55,-0.45,1,-1,1Z",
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

val Icons.Rounded.Pause: ImageVector by roundedIcon(
    "M8,19c1.1,0,2,-0.9,2,-2L10,7c0,-1.1,-0.9,-2,-2,-2s-2,0.9,-2,2v10c0,1.1,0.9,2,2,2ZM14,7v10c0,1.1,0.9,2,2,2s2,-0.9,2,-2L18,7" +
    "c0,-1.1,-0.9,-2,-2,-2s-2,0.9,-2,2Z",
)

val Icons.Rounded.SkipNext: ImageVector by roundedIcon(
    "M7.58,16.89l5.77,-4.07c0.56,-0.4,0.56,-1.24,0,-1.63L7.58,7.11C6.91,6.65,6,7.12,6,7.93v8.14c0,0.81,0.91,1.28,1.58,0.82Z" +
    "M16,7v10c0,0.55,0.45,1,1,1s1,-0.45,1,-1V7c0,-0.55,-0.45,-1,-1,-1s-1,0.45,-1,1Z",
)

val Icons.Rounded.SkipPrevious: ImageVector by roundedIcon(
    "M7,6c0.55,0,1,0.45,1,1v10c0,0.55,-0.45,1,-1,1s-1,-0.45,-1,-1V7c0,-0.55,0.45,-1,1,-1ZM10.42,12.82l5.77,4.07" +
    "c0.66,0.47,1.58,-0.01,1.58,-0.82V7.93c0,-0.81,-0.91,-1.28,-1.58,-0.82l-5.77,4.07c-0.57,0.4,-0.57,1.24,0,1.64Z",
)

val Icons.Rounded.Shuffle: ImageVector by roundedIcon(
    "M10.59,9.17L5.41,4L4,5.41l5.17,5.17l1.42,-1.41ZM14.5,4l2.04,2.04L4,18.59L5.41,20L17.96,7.46L20,9.5V4h-5.5Z" +
    "M14.83,13.41l-1.41,1.41l3.13,3.13L14.5,20H20v-5.5l-2.04,2.04l-3.13,-3.13Z",
)

private const val REPEAT_ARROWS = "M7,7h10v3l4,-4l-4,-4v3H5v6h2V7ZM17,17H7v-3l-4,4l4,4v-3h12v-6h-2v4Z"

val Icons.Rounded.Repeat: ImageVector by roundedIcon(REPEAT_ARROWS)

val Icons.Rounded.RepeatOne: ImageVector by roundedIcon(REPEAT_ARROWS + "M13,15V9h-1l-2,1v1h1.5v4H13Z")

/** A computer with a phone next to it. */
val Icons.Rounded.Devices: ImageVector by roundedIcon(
    "M4,6h18V4H4c-1.1,0,-2,0.9,-2,2v11H0v3h14v-3H4V6ZM23,8h-6c-0.55,0,-1,0.45,-1,1v10c0,0.55,0.45,1,1,1h6" +
    "c0.55,0,1,-0.45,1,-1V9c0,-0.55,-0.45,-1,-1,-1ZM22,17h-4v-7h4v7Z",
)
