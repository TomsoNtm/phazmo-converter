package com.ghostrip.downloader.ui.main

import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.animate
import androidx.compose.animation.core.spring
import androidx.compose.runtime.Composable
import androidx.compose.runtime.MutableState
import androidx.compose.runtime.Stable
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.platform.LocalDensity
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch

/** How much of the way a slow drag has to go before the player does not return to where it was. */
private const val COMMIT_PART = 0.2f

/** A faster finger decides by its direction alone, in dp per second. */
private const val FLING_DP = 500f

/** Whether the player ends open after the finger lets go. [upVelocityDp] is positive on the way up. */
internal fun settlesOpen(wasOpen: Boolean, progress: Float, upVelocityDp: Float): Boolean = when {
    upVelocityDp > FLING_DP -> true
    upVelocityDp < -FLING_DP -> false
    wasOpen -> progress > 1f - COMMIT_PART
    else -> progress > COMMIT_PART
}

/** The bar above the tabs and the full player are one object; this is how far it is unfolded. */
@Stable
internal class PlayerSheetState(savedIsOpen: MutableState<Boolean>, private val density: Float, private val scope: CoroutineScope) {
    /** Where the player is or goes to. */
    var isOpen by savedIsOpen
        private set

    /** From 0, the bar, to 1, the full player. Read it only while drawing: it changes with every frame. */
    var progress by mutableFloatStateOf(if (savedIsOpen.value) 1f else 0f)
        private set

    val isVisible by derivedStateOf { isOpen || progress > 0f }
    val coversScreen by derivedStateOf { progress == 1f }

    /** The bar and its cover, in the pixels of the screen. */
    var bar by mutableStateOf(Rect.Zero)
    var barCover by mutableStateOf(Rect.Zero)

    /** The cover of the full player, where it ends up when the player is open. */
    var fullCover by mutableStateOf(Rect.Zero)

    private var settling: Job? = null

    /** The edge of the player keeps up with the finger. */
    private val travelPx: Float get() = bar.top.coerceAtLeast(200f * density)

    fun dragBy(deltaPx: Float) {
        settling?.cancel()
        progress = (progress - deltaPx / travelPx).coerceIn(0f, 1f)
    }

    /** [velocityPx] is the speed of the finger, positive on the way down. */
    fun release(velocityPx: Float) = settle(settlesOpen(isOpen, progress, -velocityPx / density), velocityPx)

    fun open() = settle(open = true, velocityPx = 0f)

    fun close() = settle(open = false, velocityPx = 0f)

    private fun settle(open: Boolean, velocityPx: Float) {
        settling?.cancel()
        isOpen = open
        val target = if (open) 1f else 0f
        if (progress == target) return
        settling = scope.launch {
            animate(
                initialValue = progress,
                targetValue = target,
                initialVelocity = -velocityPx / travelPx,
                animationSpec = spring(Spring.DampingRatioNoBouncy, stiffness = 380f, visibilityThreshold = 0.0005f),
            ) { value, _ -> progress = value.coerceIn(0f, 1f) }
            progress = target
        }
    }
}

@Composable
internal fun rememberPlayerSheetState(): PlayerSheetState {
    val savedIsOpen = rememberSaveable { mutableStateOf(false) }
    val density = LocalDensity.current.density
    val scope = rememberCoroutineScope()
    return remember(density) { PlayerSheetState(savedIsOpen, density, scope) }
}
