package com.ghostrip.downloader

import android.Manifest
import android.animation.AnimatorSet
import android.animation.ObjectAnimator
import android.animation.ValueAnimator
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import android.view.View
import android.view.animation.PathInterpolator
import androidx.activity.ComponentActivity
import androidx.activity.SystemBarStyle
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.activity.viewModels
import androidx.compose.ui.geometry.Rect
import androidx.core.animation.doOnEnd
import androidx.core.content.ContextCompat
import androidx.core.splashscreen.SplashScreen.Companion.installSplashScreen
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.lifecycle.lifecycleScope
import com.ghostrip.downloader.ui.main.MainScreen
import com.ghostrip.downloader.ui.main.MainScreenViewModel
import com.ghostrip.downloader.ui.theme.GhostRipTheme
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/** Only Android 9 and older ask before an app may save to the shared folders. */
internal fun Context.needsStoragePermission(): Boolean =
    Build.VERSION.SDK_INT <= Build.VERSION_CODES.P &&
        ContextCompat.checkSelfPermission(this, Manifest.permission.WRITE_EXTERNAL_STORAGE) != PackageManager.PERMISSION_GRANTED

class MainActivity : ComponentActivity() {
    private val viewModel: MainScreenViewModel by viewModels()

    private var lastClipTimestamp = -1L

    @Volatile
    private var headerLogoBounds: Rect? = null

    private val permissionLauncher = registerForActivityResult(
        ActivityResultContracts.RequestMultiplePermissions(),
    ) { /* User decision handled gracefully by system */ }

    override fun onCreate(savedInstanceState: Bundle?) {
        val splashScreen = installSplashScreen()
        var keepSplash = true
        splashScreen.setKeepOnScreenCondition { keepSplash }
        splashScreen.setOnExitAnimationListener { splashView ->
            val iconView = runCatching { splashView.iconView }.getOrNull()
            if (iconView == null || iconView.width <= 0 || iconView.height <= 0) {
                splashView.remove()
            } else {
                animateSplashDockToHeader(splashView.view, iconView) {
                    splashView.remove()
                }
            }
        }

        super.onCreate(savedInstanceState)

        lifecycleScope.launch {
            delay(850L)
            keepSplash = false
        }

        enableEdgeToEdge(
            statusBarStyle = SystemBarStyle.dark(android.graphics.Color.TRANSPARENT),
            navigationBarStyle = SystemBarStyle.dark(android.graphics.Color.TRANSPARENT),
        )

        requestRuntimePermissionsIfNeeded()
        if (savedInstanceState == null) openSharedBeam(intent)

        setContent {
            GhostRipTheme {
                MainScreen(
                    viewModel = viewModel,
                    onHeaderLogoBounds = { bounds -> headerLogoBounds = bounds },
                )
            }
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        openSharedBeam(intent)
    }

    /** A Beam address from Share -> Phazmo. */
    private fun openSharedBeam(intent: Intent?) {
        // The recent apps list starts the activity with the old intent again
        if (intent == null || intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY != 0) return
        intent.getStringExtra(EXTRA_BEAM_ADDRESS)?.let(viewModel::openBeam)
    }

    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        if (hasFocus) {
            val cm = getSystemService(ClipboardManager::class.java)
            // The description is free to check; read the content once per newly copied text only
            val desc = cm?.primaryClipDescription ?: return
            if (!desc.hasMimeType("text/*")) return
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                if (desc.timestamp == lastClipTimestamp) return
                lastClipTimestamp = desc.timestamp
            }
            val clipText = runCatching {
                cm.primaryClip?.getItemAt(0)?.coerceToText(this)?.toString()
            }.getOrNull()
            viewModel.checkClipboardText(clipText)
        }
    }

    private fun requestRuntimePermissionsIfNeeded() {
        val needed = mutableListOf<String>()
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS)
            != PackageManager.PERMISSION_GRANTED
        ) {
            needed.add(Manifest.permission.POST_NOTIFICATIONS)
        }
        if (needsStoragePermission()) {
            needed.add(Manifest.permission.WRITE_EXTERNAL_STORAGE)
        }
        if (needed.isNotEmpty()) {
            permissionLauncher.launch(needed.toTypedArray())
        }
    }

    private fun animateSplashDockToHeader(
        rootView: View,
        iconView: View,
        onComplete: () -> Unit,
    ) {
        val density = resources.displayMetrics.density
        val measured = headerLogoBounds

        val targetCenterX: Float
        val targetCenterY: Float
        val targetWidthPx: Float
        if (measured != null) {
            targetCenterX = measured.center.x
            targetCenterY = measured.center.y
            targetWidthPx = measured.width
        } else {
            val statusBarTop = ViewCompat.getRootWindowInsets(rootView)
                ?.getInsets(WindowInsetsCompat.Type.statusBars())
                ?.top ?: (32f * density).toInt()
            targetCenterX = 30f * density
            targetCenterY = statusBarTop + 29f * density
            targetWidthPx = 28f * density
        }

        val iconLoc = IntArray(2)
        iconView.getLocationInWindow(iconLoc)
        val iconCenterX = iconLoc[0] + iconView.width / 2f
        val iconCenterY = iconLoc[1] + iconView.height / 2f

        val dx = targetCenterX - iconCenterX
        val dy = targetCenterY - iconCenterY

        val visibleMascotPx = (iconView.width.coerceAtLeast(1) * (136f / 288f))
        val targetScale = (targetWidthPx / visibleMascotPx).coerceIn(0.12f, 0.50f)

        val studioEase = PathInterpolator(0.22f, 1f, 0.36f, 1f)

        val bgDrawable = rootView.background?.mutate()
        val bgFade = ValueAnimator.ofInt(255, 0).apply {
            duration = 300L
            interpolator = studioEase
            addUpdateListener { anim ->
                bgDrawable?.alpha = anim.animatedValue as Int
            }
        }

        val moveX = ObjectAnimator.ofFloat(iconView, View.TRANSLATION_X, 0f, dx).apply {
            duration = 420L
            interpolator = studioEase
        }
        val moveY = ObjectAnimator.ofFloat(iconView, View.TRANSLATION_Y, 0f, dy).apply {
            duration = 420L
            interpolator = studioEase
        }
        val scaleX = ObjectAnimator.ofFloat(iconView, View.SCALE_X, 1f, targetScale).apply {
            duration = 420L
            interpolator = studioEase
        }
        val scaleY = ObjectAnimator.ofFloat(iconView, View.SCALE_Y, 1f, targetScale).apply {
            duration = 420L
            interpolator = studioEase
        }
        val iconFade = ObjectAnimator.ofFloat(iconView, View.ALPHA, 1f, 0f).apply {
            startDelay = 340L
            duration = 100L
        }

        AnimatorSet().apply {
            playTogether(bgFade, moveX, moveY, scaleX, scaleY, iconFade)
            doOnEnd { onComplete() }
            start()
        }
    }

    companion object {
        const val EXTRA_BEAM_ADDRESS = "extra_beam_address"
    }
}
