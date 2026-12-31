package com.ghostrip.downloader.ui.car

import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.Bundle
import android.view.WindowManager
import androidx.activity.ComponentActivity
import androidx.activity.SystemBarStyle
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.viewModels
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.lifecycle.lifecycleScope
import com.ghostrip.downloader.AppLanguage
import com.ghostrip.downloader.MainActivity
import com.ghostrip.downloader.ui.main.InAppPlayer
import com.ghostrip.downloader.ui.theme.GhostRipTheme
import kotlinx.coroutines.launch

/** Full screen for the head unit of a car: what the phone plays, with its cover, lyrics and buttons. Without any sound of its own. */
class CarDisplayActivity : ComponentActivity() {
    private val viewModel: CarDisplayViewModel by viewModels()

    override fun attachBaseContext(newBase: Context) = super.attachBaseContext(AppLanguage.wrap(newBase))

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if (savedInstanceState == null && intent.getBooleanExtra(EXTRA_SHOW_UPDATE, false)) viewModel.changeUpdateOpen(true)
        // Music of this device would push the Bluetooth of the car aside
        InAppPlayer.stopIfPlaying()
        enableEdgeToEdge(
            statusBarStyle = SystemBarStyle.dark(android.graphics.Color.TRANSPARENT),
            navigationBarStyle = SystemBarStyle.dark(android.graphics.Color.TRANSPARENT),
        )
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            window.attributes = window.attributes.apply {
                layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES
            }
        }
        // Not in the interface below: without a new frame it would keep the screen on after the ignition is off
        lifecycleScope.launch {
            viewModel.isAwake.collect { isAwake ->
                val keepOn = WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON
                if (isAwake) window.addFlags(keepOn) else window.clearFlags(keepOn)
            }
        }
        setContent {
            BackHandler(onBack = ::close)
            GhostRipTheme { CarDisplayScreen(viewModel, onClose = ::close) }
        }
    }

    override fun onStart() {
        super.onStart()
        viewModel.onVisibleChange(true)
    }

    override fun onStop() {
        viewModel.onVisibleChange(false)
        super.onStop()
    }

    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        // Before Android 11 the bars come back after a dialog or another window
        if (hasFocus) hideSystemBars()
    }

    private fun hideSystemBars() {
        WindowCompat.getInsetsController(window, window.decorView).apply {
            systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
            hide(WindowInsetsCompat.Type.systemBars())
        }
    }

    private fun close() {
        // When Phazmo starts as the car display, the rest of the app is not below it
        if (isTaskRoot) startActivity(Intent(this, MainActivity::class.java).putExtra(MainActivity.EXTRA_SKIP_CAR, true))
        finish()
    }

    companion object {
        private const val EXTRA_SHOW_UPDATE = "extra_show_update"

        fun open(context: Context, showsUpdate: Boolean = false) =
            context.startActivity(Intent(context, CarDisplayActivity::class.java).putExtra(EXTRA_SHOW_UPDATE, showsUpdate))
    }
}
