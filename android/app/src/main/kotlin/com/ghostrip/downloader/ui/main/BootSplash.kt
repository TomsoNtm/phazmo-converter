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
import android.view.animation.PathInterpolator
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.gestures.awaitFirstDown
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
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.nativeCanvas
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.boundsInWindow
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.core.content.ContextCompat
import androidx.core.graphics.drawable.toBitmap
import com.ghostrip.downloader.R
import kotlinx.coroutines.delay

// The animation the system plays, see res/animator/blink_eye.xml and glow_in.xml
private const val BLINK_START_MS = 220f
private const val BLINK_CLOSED_MS = 310f
private const val INTRO_END_MS = 500f
private const val GLOW_END_MS = 360f
private const val EYE_CLOSED = 0.08f

// The part played here, counted from the moment the system lets go
private const val GLOW_GONE_MS = 200f
private const val REVEAL_END_MS = 260f
private const val SWAP_START_MS = 180f
private const val SWAP_END_MS = 270f
private const val FLIGHT_MS = 320f

/** A slow frame during a cold start must not swallow a piece of the animation. */
private const val MAX_FRAME_MS = 32f

/** How long the system may take to hand over its splash screen. Some launches never show or report one. */
private const val HANDOVER_LIMIT_MS = 500L

/** The same curve as fast_out_slow_in in the animator files. */
private val standard by lazy { PathInterpolator(0.4f, 0f, 0.2f, 1f) }

/** How far [time] is between [from] and [to], from 0 to 1. */
internal fun progress(time: Float, from: Float, to: Float): Float = ((time - from) / (to - from)).coerceIn(0f, 1f)

/**
 * The start animation. The system shows the ghost, which blinks while a light comes up behind it. From that very picture
 * the ghost flies to its place in the header, while the home screen fades in. Plays once, on a cold start.
 */
@Stable
internal class BootSplashState(play: Boolean) {
    /** Also decides who shows the ghost: the splash screen while true, the header from the very frame it turns false. */
    var isRunning by mutableStateOf(play)
        private set

    /** Center of the ghost in window pixels; null while the system still shows its own picture. */
    internal var center by mutableStateOf<Offset?>(null)
        private set

    /** The logo in the header, in window pixels. */
    internal var slot by mutableStateOf<Rect?>(null)
    internal val timeMs = mutableFloatStateOf(0f)

    /** How much of its animation the system has already played. */
    internal var introMs = 0f
        private set

    /** True from the moment the home screen starts to show. */
    val isRevealing: Boolean get() = !isRunning || center != null

    /** The system splash screen goes away now. [iconStartedMs] is 0 when its animation did not run. */
    fun takeOver(center: Offset, iconStartedMs: Long) {
        if (this.center != null) return
        if (iconStartedMs > 0) introMs = (System.currentTimeMillis() - iconStartedMs).toFloat().coerceIn(0f, INTRO_END_MS)
        this.center = center
    }

    /** Goes straight to the home screen. */
    fun skip() {
        isRunning = false
    }

    internal suspend fun run() {
        var last = withFrameNanos { it }
        while (isRunning) {
            withFrameNanos { now ->
                timeMs.floatValue += ((now - last) / 1_000_000f).coerceAtMost(MAX_FRAME_MS)
                last = now
                // Inside the frame, so that the ghost never shows twice or not at all
                if (timeMs.floatValue >= FLIGHT_MS) skip()
            }
        }
    }
}

/** The logo in the header: where the ghost lands. It stays hidden until then. */
internal fun Modifier.bootSplashSlot(state: BootSplashState): Modifier = this
    .onGloballyPositioned { if (state.isRunning) state.slot = it.boundsInWindow() }
    .graphicsLayer { alpha = if (state.isRunning) 0f else 1f }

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

    // The first touch ends the animation and goes no further: the buttons below may still be invisible
    val skipOnTouch = Modifier.pointerInput(state) {
        awaitPointerEventScope {
            awaitFirstDown(requireUnconsumed = false).consume()
            state.skip()
        }
    }
    Canvas(modifier.then(skipOnTouch)) {
        if (!state.isRunning) return@Canvas
        val from = state.center?.takeIf { it != Offset.Unspecified } ?: this.center
        picture.draw(drawContext.canvas.nativeCanvas, from, state.slot, state.timeMs.floatValue, state.introMs)
    }
}

/** How far the eyes are open, [introMs] after the start of the blink. */
internal fun eyeOpen(introMs: Float): Float = if (introMs < BLINK_CLOSED_MS) {
    1f - (1f - EYE_CLOSED) * standard.getInterpolation(progress(introMs, BLINK_START_MS, BLINK_CLOSED_MS))
} else {
    EYE_CLOSED + (1f - EYE_CLOSED) * standard.getInterpolation(progress(introMs, BLINK_CLOSED_MS, INTRO_END_MS))
}

/** Draws in dp round the center of the ghost, which is the point 144,144 of ic_splash_ghost_vector. */
private class BootSplashPicture(context: Context, private val density: Float) {
    private val ghost: Bitmap = (2 * ICON_HALF * density).toInt().let { px ->
        Bitmap.createBitmap(px, px, Bitmap.Config.ARGB_8888).also { bitmap ->
            ContextCompat.getDrawable(context, R.drawable.ic_splash_ghost_vector)?.apply {
                setBounds(0, 0, px, px)
                draw(Canvas(bitmap))
            }
            bitmap.setHasMipMap(true) // Stays smooth while it shrinks
        }
    }

    /** The picture in the header, which is painted a little differently. */
    private val logo: Bitmap? = ContextCompat.getDrawable(context, R.drawable.ic_ghostrip)?.toBitmap()
    private val logoPaint = Paint(Paint.FILTER_BITMAP_FLAG or Paint.ANTI_ALIAS_FLAG)
    private val logoClip = Path()
    private val ghostPaint = Paint(Paint.FILTER_BITMAP_FLAG or Paint.ANTI_ALIAS_FLAG)
    private val glowPaint = Paint(Paint.ANTI_ALIAS_FLAG or Paint.DITHER_FLAG).apply {
        shader = RadialGradient(
            0f, 0f, GLOW_RADIUS,
            intArrayOf(AMBER_RGB or (0x4D shl 24), AMBER_RGB or (0x40 shl 24), AMBER_RGB or (0x14 shl 24), AMBER_RGB),
            floatArrayOf(0f, 0.7f, 0.86f, 1f),
            Shader.TileMode.CLAMP,
        )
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
    private val box = RectF()

    /** The ghost on its way [from] the middle of the screen to the [slot] in the header, [time] after the system let go. */
    fun draw(canvas: Canvas, from: Offset, slot: Rect?, time: Float, introMs: Float) {
        canvas.drawColor(background(time))
        val flight = if (slot == null) 0f else standard.getInterpolation(progress(time, 0f, FLIGHT_MS))
        val to = slot?.center ?: from
        val endScale = if (slot == null) density else slot.width * LOGO_FILL / (2 * GHOST_HALF)
        // Always starts at 288 dp. The view of the splash screen cannot be asked: from Android 12 on it is 192 dp and draws past its edges
        val scale = density + (endScale - density) * flight
        canvas.save()
        canvas.translate(from.x + (to.x - from.x) * flight, from.y + (to.y - from.y) * flight)
        canvas.scale(scale, scale)

        val glow = standard.getInterpolation(progress(introMs, 0f, GLOW_END_MS)) *
            (1f - standard.getInterpolation(progress(time, 0f, GLOW_GONE_MS)))
        glowPaint.alpha = (255 * glow).toInt()
        canvas.drawCircle(0f, 0f, GLOW_RADIUS, glowPaint)

        val swap = if (slot == null) 0f else progress(time, SWAP_START_MS, SWAP_END_MS)
        if (swap < 1f) {
            box.set(-ICON_HALF, -ICON_HALF, ICON_HALF, ICON_HALF)
            canvas.drawBitmap(ghost, null, box, ghostPaint)
            // Only finishes a blink the system has begun; a new one would not end before the landing
            val blink = introMs + time
            if (introMs > BLINK_START_MS && blink < INTRO_END_MS) {
                val open = eyeOpen(blink)
                drawEye(canvas, -13f, 8f, open)
                drawEye(canvas, 13f, -8f, open)
            }
        }
        if (swap > 0f) drawLogo(canvas, swap)
        canvas.restore()
    }

    /** Fades into the picture of the header, clipped like there, so that the landing changes nothing. */
    private fun drawLogo(canvas: Canvas, opacity: Float) {
        val half = GHOST_HALF / LOGO_FILL
        box.set(-half, -half, half, half)
        logoClip.rewind()
        logoClip.addRoundRect(box, half / 2, half / 2, Path.Direction.CW) // 7 dp of 28 dp
        canvas.clipPath(logoClip)
        logoPaint.alpha = (255 * opacity).toInt()
        logo?.let { canvas.drawBitmap(it, null, box, logoPaint) }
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

    companion object {
        private const val ICON_HALF = 144f
        private const val GHOST_HALF = 68f
        private const val GLOW_RADIUS = 96f
        private const val EYE_Y = 9f

        /** ic_ghostrip.png is 256 px wide and has 2 clear pixels on each side. */
        private const val LOGO_FILL = 252f / 256f
        private const val AMBER_RGB = 0xE78A53
        private const val BACKGROUND_RGB = 0x121215

        /** The dark background, which lets the home screen through during the flight. */
        fun background(time: Float): Int {
            val alpha = 255 * (1f - standard.getInterpolation(progress(time, 0f, REVEAL_END_MS)))
            return BACKGROUND_RGB or (alpha.toInt() shl 24)
        }
    }
}
