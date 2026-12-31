package com.ghostrip.downloader

import android.Manifest
import android.animation.ValueAnimator
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.SystemBarStyle
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.activity.viewModels
import androidx.compose.ui.geometry.Offset
import androidx.core.content.ContextCompat
import androidx.core.splashscreen.SplashScreen.Companion.installSplashScreen
import com.ghostrip.downloader.car.CarHostService
import com.ghostrip.downloader.data.AppPrefs
import com.ghostrip.downloader.ui.car.CarDisplayActivity
import com.ghostrip.downloader.ui.library.LibraryViewModel
import com.ghostrip.downloader.ui.main.BootSplashState
import com.ghostrip.downloader.ui.main.MainScreen
import com.ghostrip.downloader.ui.main.MainScreenViewModel
import com.ghostrip.downloader.ui.theme.GhostRipTheme

/** Only Android 9 and older ask before an app may save to the shared folders. */
internal fun Context.needsStoragePermission(): Boolean =
    Build.VERSION.SDK_INT <= Build.VERSION_CODES.P &&
        ContextCompat.checkSelfPermission(this, Manifest.permission.WRITE_EXTERNAL_STORAGE) != PackageManager.PERMISSION_GRANTED

class MainActivity : ComponentActivity() {
    private val viewModel: MainScreenViewModel by viewModels()
    private val libraryModel: LibraryViewModel by viewModels()

    private var lastClipTimestamp = -1L

    private val permissionLauncher = registerForActivityResult(
        ActivityResultContracts.RequestMultiplePermissions(),
    ) { /* User decision handled gracefully by system */ }

    override fun attachBaseContext(newBase: Context) = super.attachBaseContext(AppLanguage.wrap(newBase))

    override fun onCreate(savedInstanceState: Bundle?) {
        val splashScreen = installSplashScreen()
        val playStart = savedInstanceState == null && !startPlayed && !intent.hasExtra(EXTRA_BEAM_ADDRESS) && animationsEnabled()
        startPlayed = true
        val bootSplash = BootSplashState(playStart)
        if (playStart) {
            // The first frame below shows the same picture in the same place, so the splash screen can go at once
            splashScreen.setOnExitAnimationListener { splash ->
                val icon = runCatching { splash.iconView }.getOrNull()?.takeIf { it.width > 0 && it.height > 0 }
                if (icon != null) {
                    val at = IntArray(2).also(icon::getLocationInWindow)
                    bootSplash.takeOver(
                        center = Offset(at[0] + icon.width / 2f, at[1] + icon.height / 2f),
                        iconStartedMs = splash.iconAnimationStartMillis,
                    )
                } else {
                    bootSplash.skip() // The system showed no ghost, so there is nothing to go on from
                }
                splash.remove()
            }
        }

        super.onCreate(savedInstanceState)

        if (savedInstanceState == null && opensAsCarDisplay()) {
            CarDisplayActivity.open(this)
            finish()
            return
        }
        if (savedInstanceState == null) CarHostService.update(this)

        enableEdgeToEdge(
            statusBarStyle = SystemBarStyle.dark(android.graphics.Color.TRANSPARENT),
            navigationBarStyle = SystemBarStyle.dark(android.graphics.Color.TRANSPARENT),
        )

        requestRuntimePermissionsIfNeeded()
        if (savedInstanceState == null) openSharedBeam(intent)

        setContent {
            GhostRipTheme {
                MainScreen(viewModel = viewModel, libraryModel = libraryModel, bootSplash = bootSplash)
            }
        }
    }

    /** Only for a start from the launcher: a shared address has to reach this screen. */
    private fun opensAsCarDisplay(): Boolean =
        !intent.hasExtra(EXTRA_SKIP_CAR) && !intent.hasExtra(EXTRA_BEAM_ADDRESS) && AppPrefs(this).getStartInCarDisplay()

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

    private fun animationsEnabled(): Boolean =
        Build.VERSION.SDK_INT < Build.VERSION_CODES.O || ValueAnimator.areAnimatorsEnabled()

    companion object {
        /** The start animation plays once in the life of the process: not after a rotation, nor on the way back to the app. */
        private var startPlayed = false

        const val EXTRA_BEAM_ADDRESS = "extra_beam_address"

        /** Shows this screen even when Phazmo starts as the car display. */
        const val EXTRA_SKIP_CAR = "extra_skip_car"
    }
}
