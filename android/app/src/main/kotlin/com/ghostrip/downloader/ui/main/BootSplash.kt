package com.ghostrip.downloader.ui.main

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.LinearGradient
import android.graphics.Paint
import android.graphics.Path
import android.graphics.RadialGradient
import android.graphics.RectF
import android.graphics.Shader
import android.graphics.Typeface
import android.view.animation.PathInterpolator
import androidx.compose.foundation.Canvas
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.nativeCanvas
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.core.content.ContextCompat
import androidx.core.content.res.ResourcesCompat
import com.ghostrip.downloader.R
import kotlinx.coroutines.delay

// The animation the system plays, see res/animator/blink_eye.xml and glow_in.xml
private const val BLINK_START_MS = 220f
private const val BLINK_CLOSED_MS = 310f
private const val INTRO_END_MS = 500f
private const val GLOW_END_MS = 360f
private const val EYE_CLOSED = 0.08f

// The part played here, counted from the moment the system lets go
private const val PULSE_END_MS = 460f
private const val LETTER_MS = 240f
private const val LETTER_STEP_MS = 24f
private const val TRACKING_END_MS = 460f
private const val LEAVE_MS = 420f
private const val REVEAL_MS = 480f
private const val LOGO_GONE_MS = 540f
private const val END_MS = 680f

/** A slow frame during a cold start must not swallow a piece of the animation. */
private const val MAX_FRAME_MS = 32f

/** How long the system may take to hand over its splash screen. Some launches never show or report one. */
private const val HANDOVER_LIMIT_MS = 500L

private const val HOME_SCALE = 0.985f

/** The same curve as fast_out_slow_in in the animator files. */
private val standard by lazy { PathInterpolator(0.4f, 0f, 0.2f, 1f) }
private val decelerate by lazy { PathInterpolator(0.16f, 1f, 0.3f, 1f) }

/** How far [time] is between [from] and [to], from 0 to 1. */
internal fun progress(time: Float, from: Float, to: Float): Float = ((time - from) / (to - from)).coerceIn(0f, 1f)

/**
 * The start animation. The system shows the ghost, which blinks while a light comes up behind it. From that very picture
 * one ring of light leaves the ghost, the name rises below it and the home screen fades in. Plays once, on a cold start.
 */
@Stable
internal class BootSplashState(play: Boolean) {
    var isRunning by mutableStateOf(play)
        private set

    /** True from the moment the home screen starts to show. */
    var isRevealing by mutableStateOf(!play)
        private set

    /** Center of the ghost in window pixels; null while the system still shows its own picture. */
    internal var center by mutableStateOf<Offset?>(null)
        private set
    internal val timeMs = mutableFloatStateOf(0f)

    /** How much of its animation the system has already played. */
    internal var introMs = 0f
        private set

    /** The system splash screen goes away now. [iconStartedMs] is 0 when its animation did not run. */
    fun takeOver(center: Offset, iconStartedMs: Long) {
        if (this.center != null) return
        if (iconStartedMs > 0) introMs = (System.currentTimeMillis() - iconStartedMs).toFloat().coerceIn(0f, INTRO_END_MS)
        this.center = center
    }

    /** Goes straight to the home screen. */
    fun skip() {
        timeMs.floatValue = END_MS
        isRevealing = true
        isRunning = false
    }

    internal suspend fun run() {
        var last = withFrameNanos { it }
        while (timeMs.floatValue < END_MS) {
            withFrameNanos { now ->
                timeMs.floatValue += ((now - last) / 1_000_000f).coerceAtMost(MAX_FRAME_MS)
                last = now
            }
            if (timeMs.floatValue >= REVEAL_MS) isRevealing = true
        }
        isRunning = false
    }
}

/** The home screen settles into its full size while the splash screen fades. */
internal fun Modifier.bootReveal(state: BootSplashState): Modifier = graphicsLayer {
    if (!state.isRunning) return@graphicsLayer
    val scale = HOME_SCALE + (1f - HOME_SCALE) * decelerate.getInterpolation(progress(state.timeMs.floatValue, REVEAL_MS, END_MS))
    scaleX = scale
    scaleY = scale
}

@Composable
internal fun BootSplash(state: BootSplashState, modifier: Modifier = Modifier) {
    if (!state.isRunning) return
    val context = LocalContext.current
    val density = LocalDensity.current.density
    val picture = remember(density) { BootSplashPicture(context, density) }

    LaunchedEffect(state) {
        delay(HANDOVER_LIMIT_MS)
        state.takeOver(Offset.Unspecified, 0L)
    }
    LaunchedEffect(state.center != null) {
        if (state.center != null) state.run()
    }

    Canvas(modifier) {
        val center = state.center?.takeIf { it != Offset.Unspecified } ?: this.center
        val canvas = drawContext.canvas.nativeCanvas
        val time = state.timeMs.floatValue
        canvas.drawColor(BootSplashPicture.background(time))
        canvas.save()
        canvas.translate(center.x, center.y)
        // Always 288 dp. The view of the splash screen cannot be asked: from Android 12 on it is 192 dp and draws past its edges
        canvas.scale(density, density)
        picture.draw(canvas, time, state.introMs + time)
        canvas.restore()
    }
}

/** How far the eyes are open, [introMs] after the start of the blink. */
internal fun eyeOpen(introMs: Float): Float = if (introMs < BLINK_CLOSED_MS) {
    1f - (1f - EYE_CLOSED) * standard.getInterpolation(progress(introMs, BLINK_START_MS, BLINK_CLOSED_MS))
} else {
    EYE_CLOSED + (1f - EYE_CLOSED) * standard.getInterpolation(progress(introMs, BLINK_CLOSED_MS, INTRO_END_MS))
}

/** Draws in dp round the center of the ghost, which is the point 144,144 of ic_splash_ghost_vector. A frame creates no objects. */
private class BootSplashPicture(context: Context, density: Float) {
    private val ghost: Bitmap = (2 * ICON_HALF * density).toInt().let { px ->
        Bitmap.createBitmap(px, px, Bitmap.Config.ARGB_8888).also { bitmap ->
            ContextCompat.getDrawable(context, R.drawable.ic_splash_ghost_vector)?.apply {
                setBounds(0, 0, px, px)
                draw(Canvas(bitmap))
            }
        }
    }
    private val ghostPaint = Paint(Paint.FILTER_BITMAP_FLAG or Paint.ANTI_ALIAS_FLAG)
    private val glowPaint = Paint(Paint.ANTI_ALIAS_FLAG or Paint.DITHER_FLAG).apply {
        shader = RadialGradient(
            0f, 0f, GLOW_RADIUS,
            intArrayOf(AMBER_RGB or (0x4D shl 24), AMBER_RGB or (0x40 shl 24), AMBER_RGB or (0x14 shl 24), AMBER_RGB),
            floatArrayOf(0f, 0.7f, 0.86f, 1f),
            Shader.TileMode.CLAMP,
        )
    }
    private val ringPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.STROKE
        color = AMBER_RGB or (0xFF shl 24)
    }
    private val bodyPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        // The body of the ghost, from y 118 to 212 in the picture
        shader = LinearGradient(
            0f, -26f, 0f, 68f,
            intArrayOf(0xFFFFFCF9.toInt(), 0xFFFFF5EC.toInt(), 0xFFFDE3D1.toInt()),
            floatArrayOf(0f, 0.68f, 1f),
            Shader.TileMode.CLAMP,
        )
    }
    private val eyePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = 0xFF2D211B.toInt() }
    private val eye = Path().apply {
        moveTo(0f, -8f)
        cubicTo(3.8f, -8f, 6.2f, -4.5f, 6.2f, 0f)
        cubicTo(6.2f, 4.5f, 3.8f, 8f, 0f, 8f)
        cubicTo(-3.8f, 8f, -6.2f, 4.5f, -6.2f, 0f)
        cubicTo(-6.2f, -4.5f, -3.8f, -8f, 0f, -8f)
        close()
    }
    private val namePaint = Paint(Paint.ANTI_ALIAS_FLAG or Paint.SUBPIXEL_TEXT_FLAG or Paint.LINEAR_TEXT_FLAG).apply {
        typeface = runCatching { ResourcesCompat.getFont(context, R.font.jetbrains_mono_semibold) }.getOrNull() ?: Typeface.MONOSPACE
        textAlign = Paint.Align.CENTER
        textSize = NAME_SIZE
        color = 0xFFEEE7D8.toInt()
    }
    private val name = context.getString(R.string.brand_upper).toCharArray()
    private val letterWidth = namePaint.measureText("M")
    private val box = RectF()

    fun draw(canvas: Canvas, time: Float, introMs: Float) {
        val visible = 1f - standard.getInterpolation(progress(time, LEAVE_MS, LOGO_GONE_MS))
        if (visible <= 0f) return
        // The logo comes slightly closer as it goes, while the home screen settles behind it
        val leave = 1f + 0.03f * standard.getInterpolation(progress(time, LEAVE_MS, LOGO_GONE_MS))
        canvas.scale(leave, leave)

        glowPaint.alpha = (255 * visible * standard.getInterpolation(progress(introMs, 0f, GLOW_END_MS))).toInt()
        canvas.drawCircle(0f, 0f, GLOW_RADIUS, glowPaint)
        drawPulse(canvas, time)
        ghostPaint.alpha = (255 * visible).toInt()
        box.set(-ICON_HALF, -ICON_HALF, ICON_HALF, ICON_HALF)
        canvas.drawBitmap(ghost, null, box, ghostPaint)
        if (introMs > BLINK_START_MS && introMs < INTRO_END_MS) {
            val open = eyeOpen(introMs)
            drawEye(canvas, -13f, 8f, open)
            drawEye(canvas, 13f, -8f, open)
        }
        drawName(canvas, time, visible)
    }

    /** One line of light that leaves the edge of the ghost. */
    private fun drawPulse(canvas: Canvas, time: Float) {
        val p = progress(time, 0f, PULSE_END_MS)
        if (p <= 0f || p >= 1f) return
        val out = PULSE_REACH * decelerate.getInterpolation(p)
        val half = GHOST_HALF + out
        ringPaint.strokeWidth = 2f - p
        ringPaint.alpha = (230 * (1f - p) * (1f - p)).toInt()
        box.set(-half, -half, half, half)
        canvas.drawRoundRect(box, GHOST_CORNER + out, GHOST_CORNER + out, ringPaint)
    }

    /** The picture has open eyes: cover one with the body and draw it as far open as the blink has got. */
    private fun drawEye(canvas: Canvas, x: Float, tilt: Float, open: Float) {
        box.set(x - 7.5f, EYE_Y - 9f, x + 7.5f, EYE_Y + 9f)
        canvas.drawOval(box, bodyPaint)
        canvas.save()
        canvas.translate(x, EYE_Y)
        canvas.rotate(tilt)
        canvas.scale(1f, open)
        canvas.drawPath(eye, eyePaint)
        canvas.restore()
    }

    /** The letters rise one after another from behind an invisible edge and move apart. */
    private fun drawName(canvas: Canvas, time: Float, visible: Float) {
        if (time <= 0f) return
        val gap = NAME_SIZE * (0.12f + 0.26f * decelerate.getInterpolation(progress(time, 0f, TRACKING_END_MS)))
        val step = letterWidth + gap
        canvas.save()
        canvas.clipRect(-ICON_HALF, NAME_BASELINE - NAME_SIZE, ICON_HALF, NAME_BASELINE + 1f)
        for (i in name.indices) {
            val from = i * LETTER_STEP_MS
            val rise = decelerate.getInterpolation(progress(time, from, from + LETTER_MS))
            namePaint.alpha = (255 * visible * rise).toInt()
            canvas.drawText(name, i, 1, (i - (name.size - 1) / 2f) * step, NAME_BASELINE + NAME_SIZE * (1f - rise), namePaint)
        }
        canvas.restore()
    }

    companion object {
        private const val ICON_HALF = 144f
        private const val GHOST_HALF = 68f
        private const val GHOST_CORNER = 32f
        private const val GLOW_RADIUS = 96f
        private const val EYE_Y = 9f
        private const val PULSE_REACH = 28f
        private const val NAME_SIZE = 24f
        private const val NAME_BASELINE = 132f
        private const val AMBER_RGB = 0xE78A53
        private const val BACKGROUND_RGB = 0x0D0C10

        /** The dark background, which lets the home screen through at the end. */
        fun background(time: Float): Int {
            val alpha = 255 * (1f - standard.getInterpolation(progress(time, REVEAL_MS, END_MS)))
            return BACKGROUND_RGB or (alpha.toInt() shl 24)
        }
    }
}
