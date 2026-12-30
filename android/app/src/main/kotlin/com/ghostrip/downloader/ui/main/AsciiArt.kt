package com.ghostrip.downloader.ui.main

import android.graphics.Paint
import android.graphics.Typeface
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.nativeCanvas
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.unit.dp
import com.ghostrip.downloader.ui.theme.AccentOrange
import com.ghostrip.downloader.ui.theme.TealSecondary
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.roundToInt
import kotlin.math.sin

/** Characters only change now and then, so both pictures are drawn less often than the screen refreshes. */
private const val CD_FRAME_MS = 32L

/** After this time all waves of the backdrop are back where they started. */
private const val BACKDROP_LOOP_MS = 167_552
private const val BACKDROP_FRAMES = BACKDROP_LOOP_MS / 50

private fun asciiPaint(alpha: Int, red: Int, green: Int, blue: Int) = Paint(Paint.ANTI_ALIAS_FLAG).apply {
    typeface = Typeface.MONOSPACE
    setARGB(alpha, red, green, blue)
}

private fun cdPaint(alpha: Int, red: Int, green: Int, blue: Int) = asciiPaint(alpha, red, green, blue).apply {
    typeface = Typeface.create(Typeface.MONOSPACE, Typeface.BOLD)
    textAlign = Paint.Align.CENTER
}

/** The turning CD as a grid of characters with a brightness each. */
internal class AsciiCd {
    private val depth = FloatArray(MAX_COLS * MAX_ROWS)
    private val light = FloatArray(MAX_COLS * MAX_ROWS)

    var cellX = 0f
        private set
    var cellY = 0f
        private set
    var cols = 0
        private set
    var rows = 0
        private set

    /** Brightness from 0 to 1, or a negative number where there is no CD. */
    fun light(col: Int, row: Int): Float = (row * cols + col).let { if (depth[it] == EMPTY) -1f else light[it] }

    fun render(timeMs: Float, width: Float, height: Float) {
        cellX = (min(width, height) / 28f).coerceIn(14f, 28f)
        cellY = cellX * 1.22f
        cols = (width / cellX).toInt().coerceIn(1, MAX_COLS)
        rows = (height / cellY).toInt().coerceIn(1, MAX_ROWS)
        depth.fill(EMPTY, 0, cols * rows)

        val spin = timeMs * 0.00075f
        val tiltX = 0.88f + sin(timeMs * 0.00055f) * 0.14f
        val tiltY = sin(timeMs * 0.0008f) * 0.26f
        val cosX = cos(tiltX)
        val sinX = sin(tiltX)
        val cosY = cos(tiltY)
        val sinY = sin(tiltY)
        val centerX = width * 0.5f
        val centerY = height * 0.5f
        val scale = min(width, height) * 0.44f

        for (ring in 0..RINGS) {
            val r = 0.18f + (ring.toFloat() / RINGS) * 0.82f
            val isInner = r < 0.34f
            val isRim = ring == RINGS || ring == 0
            val groove = 0.5f + 0.5f * sin(r * 28f - spin * 1.6f)
            for (step in 0 until ANGLES) {
                val x = r * COS[step]
                val y = r * SIN[step]
                val z1 = -x * sinY
                val y2 = y * cosX - z1 * sinX
                val z2 = y * sinX + z1 * cosX
                val perspective = 2.6f / (2.6f - z2 * 0.75f)
                val col = ((centerX + x * cosY * scale * perspective) / cellX).roundToInt()
                val row = ((centerY + y2 * scale * perspective) / cellY).roundToInt()
                if (col !in 0 until cols || row !in 0 until rows) continue

                val cell = row * cols + col
                if (z2 <= depth[cell]) continue
                val theta = ANGLE[step]
                val sheen1 = (0.5f + 0.5f * cos(2f * (theta - spin))).pow(2.4f)
                val sheen2 = (0.5f + 0.5f * cos(2f * (theta + spin * 0.4f + 1.2f))).pow(3.0f) * 0.45f
                var brightness = 0.18f + sheen1 * 0.62f + sheen2 * 0.24f + groove * 0.10f
                if (isInner) brightness *= 0.5f
                if (isRim) brightness = min(1f, brightness + 0.25f)
                depth[cell] = z2
                light[cell] = brightness
            }
        }
    }

    private companion object {
        const val MAX_COLS = 64
        const val MAX_ROWS = 48
        const val RINGS = 16
        const val ANGLES = 60
        const val EMPTY = -999f
        val ANGLE = FloatArray(ANGLES) { (it.toFloat() / ANGLES) * (2f * PI.toFloat()) }
        val COS = FloatArray(ANGLES) { cos(ANGLE[it]) }
        val SIN = FloatArray(ANGLES) { sin(ANGLE[it]) }
    }
}

private const val CD_RAMP = " .:-=+*#%@"

internal fun cdChar(light: Float): Char = CD_RAMP[(light * (CD_RAMP.length - 1)).toInt().coerceIn(1, CD_RAMP.length - 1)]

@Composable
internal fun SpinningAsciiCd(modifier: Modifier = Modifier) {
    var timeMs by remember { mutableLongStateOf(0L) }
    LaunchedEffect(Unit) {
        // No frames come while the app is not visible
        val startNanos = withFrameNanos { it }
        while (true) {
            withFrameNanos { now ->
                val ms = (now - startNanos) / 1_000_000L
                if (ms - timeMs >= CD_FRAME_MS) timeMs = ms
            }
        }
    }

    val cd = remember { AsciiCd() }
    val brightPaint = remember { cdPaint(235, 255, 232, 214) }
    val amberPaint = remember { cdPaint(215, 231, 138, 83) }
    val tealPaint = remember { cdPaint(175, 95, 135, 135) }

    Canvas(modifier = modifier) {
        if (size.width <= 0f || size.height <= 0f) return@Canvas
        cd.render(timeMs.toFloat(), size.width, size.height)
        for (paint in arrayOf(brightPaint, amberPaint, tealPaint)) paint.textSize = cd.cellY * 0.88f

        val canvas = drawContext.canvas.nativeCanvas
        val char = CharArray(1)
        for (row in 0 until cd.rows) {
            for (col in 0 until cd.cols) {
                val light = cd.light(col, row)
                if (light < 0f) continue
                val paint = when {
                    light > 0.78f -> brightPaint
                    light > 0.52f -> amberPaint
                    else -> tealPaint
                }
                char[0] = cdChar(light)
                canvas.drawText(char, 0, 1, (col + 0.5f) * cd.cellX, (row + 0.5f) * cd.cellY, paint)
            }
        }
    }
}

private const val BACKDROP_RAMP = ".·:-=+*"
private const val BACKDROP_CELL_X = 16
private const val BACKDROP_CELL_Y = 18

/** The ribbons of characters behind the window of the desktop app (drawAmbient in src/asciiArt.ts), in its colours and pace. */
@Composable
internal fun SubtleAsciiBackdrop(modifier: Modifier = Modifier, bright: Color = AccentOrange, quiet: Color = TealSecondary) {
    val position = rememberInfiniteTransition(label = "bgAscii").animateFloat(
        initialValue = 0f,
        targetValue = BACKDROP_FRAMES.toFloat(),
        animationSpec = infiniteRepeatable(tween(durationMillis = BACKDROP_LOOP_MS, easing = LinearEasing)),
        label = "phase",
    )
    // Read only while drawing: a new frame redraws the picture and does not run the composables again
    val frame by remember { derivedStateOf { position.value.toInt() } }
    val tealPaint = remember { asciiPaint(255, 95, 135, 135).apply { textAlign = Paint.Align.CENTER } }
    val amberPaint = remember { asciiPaint(255, 231, 138, 83).apply { textAlign = Paint.Align.CENTER } }

    Canvas(modifier = modifier) {
        val time = frame * (BACKDROP_LOOP_MS / BACKDROP_FRAMES) * 0.00075f
        val cellX = BACKDROP_CELL_X.dp.toPx()
        val cellY = BACKDROP_CELL_Y.dp.toPx()
        val cols = (size.width / cellX).toInt() + 1
        val rows = (size.height / cellY).toInt() + 1
        tealPaint.textSize = 11.dp.toPx()
        amberPaint.textSize = 11.dp.toPx()
        tealPaint.color = quiet.toArgb()
        amberPaint.color = bright.toArgb()
        val canvas = drawContext.canvas.nativeCanvas
        val char = CharArray(1)
        for (row in 0 until rows) {
            val y = row.toFloat() / rows
            val wobble = cos(y * 3.4f + time * 0.6f)
            // Stronger towards the bottom
            val fade = 0.35f + y * 0.65f
            for (col in 0 until cols) {
                val x = col.toFloat() / cols
                val ribbon = sin(x * 5.2f - time * 1.15f + wobble)
                val light = ((ribbon + cos(x * 3.1f + y * 4.2f + time * 0.8f)) * 0.25f + 0.5f - 0.42f) / 0.58f
                if (light < 0f) continue
                char[0] = BACKDROP_RAMP[(light * BACKDROP_RAMP.length).toInt().coerceAtMost(BACKDROP_RAMP.length - 1)]
                val paint = if (ribbon > 0.25f) amberPaint else tealPaint
                paint.alpha = (255 * (0.04f + light * 0.13f) * fade).toInt()
                canvas.drawText(char, 0, 1, (col + 0.5f) * cellX, (row + 0.7f) * cellY, paint)
            }
        }
    }
}
