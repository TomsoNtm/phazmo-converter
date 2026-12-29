package com.ghostrip.downloader.ui.main

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.LinearGradient
import android.graphics.Paint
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
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.graphics.nativeCanvas
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.dp
import androidx.core.content.ContextCompat
import com.ghostrip.downloader.R
import kotlinx.coroutines.delay
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.min
import kotlin.math.sin
import kotlin.random.Random

private const val BURST_END_MS = 180f
private const val LOCK_MS = 460f
private const val END_MS = 700f

/** Length of the ring animation in res/animator/close_ring.xml. */
private const val RING_CLOSE_MS = 360f

/** How long the system may take to hand over its splash screen. Some launches never show or report one. */
private const val HANDOVER_LIMIT_MS = 700L

/** The splash picture is 288 wide: the ghost takes 136 of it and the ring has a radius of 91. */
private const val ICON_UNITS = 288f
private const val GHOST_UNITS = 136f
private const val RING_UNITS = 91f

/** How the system splash screen has left the picture; the center is in window pixels. */
internal class SplashIcon(val center: Offset, val ringClosed: Float) {
    /** After a very fast start the rest of the ring still has to close; it does so faster than the system would. */
    val preludeMs: Float = (1f - ringClosed) * RING_CLOSE_MS * 0.4f
}

/**
 * The start animation "Signal Lock". The ring round the ghost breaks into characters that turn like a CD and settle in the
 * background, while the ghost flies to the header and a scan line uncovers the screen. Plays once, on a cold start.
 */
@Stable
internal class SignalLockState(play: Boolean) {
    var isRunning by mutableStateOf(play)
        private set

    /** True from the moment the ghost has reached the header: the logo and the engine light are on. */
    var isLocked by mutableStateOf(!play)
        private set

    var logoBounds: Rect? = null
    internal var icon by mutableStateOf<SplashIcon?>(null)
        private set
    internal val timeMs = mutableFloatStateOf(0f)

    /** The system splash screen goes away now. [ringStartedMs] is 0 when its animation did not run. */
    fun takeOver(center: Offset, ringStartedMs: Long) {
        if (icon != null) return
        val closed = if (ringStartedMs > 0) (System.currentTimeMillis() - ringStartedMs) / RING_CLOSE_MS else 1f
        val taken = SplashIcon(center, closed.coerceIn(0f, 1f))
        timeMs.floatValue = -taken.preludeMs
        icon = taken
    }

    internal suspend fun run(icon: SplashIcon) {
        val preludeMs = icon.preludeMs
        val startNanos = withFrameNanos { it }
        while (timeMs.floatValue < END_MS) {
            withFrameNanos { now ->
                timeMs.floatValue = (now - startNanos) / 1_000_000f - preludeMs
            }
            if (timeMs.floatValue >= LOCK_MS) isLocked = true
        }
        isRunning = false
    }
}

@Composable
internal fun SignalLock(state: SignalLockState, modifier: Modifier = Modifier) {
    if (!state.isRunning) return
    val context = LocalContext.current
    val density = LocalDensity.current
    val picture = remember { SignalLockPicture(context, density.density) }
    // Always 288 dp. The view of the splash screen cannot be asked: from Android 12 on it is 192 dp and draws past its edges
    val iconWidthPx = with(density) { ICON_UNITS.dp.toPx() }

    LaunchedEffect(state) {
        delay(HANDOVER_LIMIT_MS)
        state.takeOver(Offset.Unspecified, 0L)
    }
    LaunchedEffect(state.icon) {
        state.icon?.let { state.run(it) }
    }

    Canvas(modifier) {
        val icon = state.icon
        val center = icon?.center?.takeIf { it != Offset.Unspecified } ?: this.center
        picture.prepare(size.width, size.height, center.x, center.y, iconWidthPx, state.logoBounds)
        picture.draw(drawContext.canvas.nativeCanvas, state.timeMs.floatValue, icon)
    }
}

/** Everything is worked out before the first frame; drawing a frame creates no objects. */
private class SignalLockPicture(context: Context, private val density: Float) {
    private val angle = FloatArray(GLYPHS)
    private val spread = FloatArray(GLYPHS)
    private val delayMs = FloatArray(GLYPHS)
    private val targetX = FloatArray(GLYPHS)
    private val targetY = FloatArray(GLYPHS)
    private val tint = IntArray(GLYPHS)
    private val flyingChar = CharArray(GLYPHS)
    private val settledChar = CharArray(GLYPHS)

    private val ghost: Bitmap = (ICON_UNITS * density).toInt().let { px ->
        Bitmap.createBitmap(px, px, Bitmap.Config.ARGB_8888).also { bitmap ->
            ContextCompat.getDrawable(context, R.drawable.ic_splash_ghost_vector)?.apply {
                setBounds(0, 0, px, px)
                draw(Canvas(bitmap))
            }
        }
    }

    private val ease = PathInterpolator(0.22f, 1f, 0.36f, 1f)
    private val easeBoth = PathInterpolator(0.45f, 0f, 0.2f, 1f)
    private val background = Paint().apply { color = BACKGROUND }
    private val ghostPaint = Paint(Paint.FILTER_BITMAP_FLAG or Paint.ANTI_ALIAS_FLAG)
    private val ringPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.STROKE
        strokeCap = Paint.Cap.ROUND
        color = AMBER
    }
    private val scanPaint = Paint().apply { color = AMBER }
    private val scanGlow = SCAN_GLOW_DP * density
    private val scanGlowPaint = Paint().apply {
        shader = LinearGradient(0f, -scanGlow, 0f, 0f, AMBER and 0xFFFFFF, (AMBER and 0xFFFFFF) or (0x40 shl 24), Shader.TileMode.CLAMP)
    }
    private val glyphPaints = Array(COLORS.size) { i ->
        Paint(Paint.ANTI_ALIAS_FLAG).apply {
            typeface = Typeface.MONOSPACE
            textAlign = Paint.Align.CENTER
            color = COLORS[i]
        }
    }
    private val box = RectF()

    private var width = 0f
    private var height = 0f
    private var centerX = 0f
    private var centerY = 0f
    private var iconWidth = 0f
    private var logoX = 0f
    private var logoY = 0f
    private var logoWidth = 0f

    init {
        val random = Random(SEED)
        for (i in 0 until GLYPHS) {
            val a = i * TURN / GLYPHS
            angle[i] = a
            spread[i] = 0.78f + random.nextFloat() * 0.85f
            delayMs[i] = random.nextFloat() * 60f
            // Two bright streaks, like light on a CD
            val sheen = 0.5f + 0.5f * cos(2f * (a - 0.6f))
            tint[i] = if (sheen > 0.8f) 0 else if (sheen > 0.35f) 1 else 2
            flyingChar[i] = RAMP[random.nextInt(RAMP.length)]
        }
    }

    fun prepare(width: Float, height: Float, centerX: Float, centerY: Float, iconWidth: Float, logo: Rect?) {
        this.centerX = centerX
        this.centerY = centerY
        this.iconWidth = iconWidth
        logoX = logo?.center?.x ?: (30f * density)
        logoY = logo?.center?.y ?: (60f * density)
        logoWidth = logo?.width ?: (28f * density)
        if (this.width == width && this.height == height) return
        this.width = width
        this.height = height

        // The same grid as in SubtleAsciiBackdrop, with the characters spread evenly over it
        val cell = BACKDROP_CELL_DP * density
        val cols = (width / cell).toInt() + 1
        val cells = cols * ((height / cell).toInt() + 1)
        for (i in 0 until GLYPHS) {
            // Neighbours on the ring must not become neighbours in the grid, or it would look like a comb
            val place = ((i * SCATTER % GLYPHS).toLong() * cells / GLYPHS).toInt()
            val col = place % cols
            val row = place / cols
            targetX[i] = (col + 0.4f) * cell
            targetY[i] = (row + 0.7f) * cell
            settledChar[i] = backdropChar(backdropLight(col, row, 0f))
        }
    }

    fun draw(canvas: Canvas, timeMs: Float, icon: SplashIcon?) {
        val time = timeMs.coerceAtLeast(0f)
        val flight = ((time - BURST_END_MS) / (LOCK_MS - BURST_END_MS)).coerceIn(0f, 1f)
        drawCurtain(canvas, flight)
        drawRing(canvas, time, if (icon != null && timeMs < 0f) 1f + timeMs / icon.preludeMs * (1f - icon.ringClosed) else 1f)
        if (time > 0f) drawGlyphs(canvas, time)
        drawGhost(canvas, time, flight)
        if (time > LOCK_MS) drawLockFlash(canvas, (time - LOCK_MS) / (END_MS - LOCK_MS))
    }

    /** Hides the screen below the scan line. */
    private fun drawCurtain(canvas: Canvas, flight: Float) {
        val y = easeBoth.getInterpolation(flight) * height
        if (y >= height) return
        canvas.drawRect(0f, y, width, height, background)
        if (flight <= 0f) return
        canvas.save()
        canvas.translate(0f, y)
        canvas.drawRect(0f, -scanGlow, width, 0f, scanGlowPaint)
        canvas.drawRect(0f, 0f, width, 1.5f * density, scanPaint)
        canvas.restore()
    }

    private fun drawRing(canvas: Canvas, time: Float, closed: Float) {
        val fade = 1f - (time / 110f).coerceIn(0f, 1f)
        if (fade <= 0f) return
        val radius = ringRadius() * (1f + 0.05f * (1f - fade))
        ringPaint.strokeWidth = 3f * iconWidth / ICON_UNITS
        ringPaint.alpha = (255 * fade).toInt()
        box.set(centerX - radius, centerY - radius, centerX + radius, centerY + radius)
        canvas.drawArc(box, -90f, 360f * closed, false, ringPaint)
    }

    private fun ringRadius() = iconWidth * RING_UNITS / ICON_UNITS

    private fun drawGlyphs(canvas: Canvas, time: Float) {
        val burst = ease.getInterpolation((time / BURST_END_MS).coerceIn(0f, 1f))
        val drift = ((time - BURST_END_MS) / (LOCK_MS - BURST_END_MS)).coerceIn(0f, 1f)
        val turn = burst * TURN / 4f + drift * TURN / 10f
        val appear = (time / 50f).coerceIn(0f, 1f)
        val vanish = 1f - ((time - LOCK_MS) / (END_MS - LOCK_MS)).coerceIn(0f, 1f)
        val radius = ringRadius()
        for (i in 0 until GLYPHS) {
            val settle = easeBoth.getInterpolation(((time - BURST_END_MS - delayMs[i]) / SETTLE_MS).coerceIn(0f, 1f))
            val r = radius * (1f + (spread[i] - 1f) * burst)
            val a = angle[i] + turn
            val discX = centerX + cos(a) * r
            val discY = centerY + sin(a) * r
            // A few fixed sizes, so that the characters come from the glyph cache
            val step = (settle * SIZE_STEPS).toInt()
            val paint = glyphPaints[tint[i]]
            paint.textSize = FLYING_SP * density + (SETTLED_PX - FLYING_SP * density) * step / SIZE_STEPS
            paint.alpha = (255 * appear * vanish * (1f - 0.86f * settle)).toInt()
            val chars = if (settle > 0.5f) settledChar else flyingChar
            canvas.drawText(chars, i, 1, discX + (targetX[i] - discX) * settle, discY + (targetY[i] - discY) * settle, paint)
        }
    }

    private fun drawGhost(canvas: Canvas, time: Float, flight: Float) {
        val fade = 1f - ((time - LOCK_MS) / 90f).coerceIn(0f, 1f)
        if (fade <= 0f) return
        val move = easeBoth.getInterpolation(flight)
        val x = centerX + (logoX - centerX) * move
        val y = centerY + (logoY - centerY) * move
        val endWidth = logoWidth * ICON_UNITS / GHOST_UNITS
        val half = (iconWidth + (endWidth - iconWidth) * move) / 2f
        box.set(x - half, y - half, x + half, y + half)
        ghostPaint.alpha = (255 * fade).toInt()
        canvas.drawBitmap(ghost, null, box, ghostPaint)
    }

    private fun drawLockFlash(canvas: Canvas, progress: Float) {
        val half = logoWidth / 2f + ease.getInterpolation(min(1f, progress)) * 14f * density
        val corner = half * 0.5f
        ringPaint.strokeWidth = 2f * density
        ringPaint.alpha = (220 * (1f - min(1f, progress))).toInt()
        box.set(logoX - half, logoY - half, logoX + half, logoY + half)
        canvas.drawRoundRect(box, corner, corner, ringPaint)
    }

    private companion object {
        const val GLYPHS = 240
        const val SEED = 71
        const val SCATTER = 97 // has no common divisor with GLYPHS
        const val TURN = 2f * PI.toFloat()
        const val SETTLE_MS = 220f
        const val FLYING_SP = 13f
        const val SETTLED_PX = 24f
        const val SIZE_STEPS = 5
        const val SCAN_GLOW_DP = 72f
        const val RAMP = ".:-=+*#%@"
        val BACKGROUND = 0xFF0D0C10.toInt()
        val AMBER = 0xFFE78A53.toInt()
        val COLORS = intArrayOf(0xFFEEE7D8.toInt(), AMBER, 0xFF5F8787.toInt())
    }
}
