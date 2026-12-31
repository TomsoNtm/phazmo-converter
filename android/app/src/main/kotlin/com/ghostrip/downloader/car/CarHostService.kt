package com.ghostrip.downloader.car

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.graphics.drawable.Icon
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import android.os.SystemClock
import android.util.Log
import androidx.core.content.ContextCompat
import com.ghostrip.downloader.AppLanguage
import com.ghostrip.downloader.MainActivity
import com.ghostrip.downloader.R
import com.ghostrip.downloader.data.AppPrefs
import kotlinx.coroutines.MainScope
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.launch

private const val TAG = "Phazmo"
private const val CHANNEL_CAR = "phazmo_car"
private const val NOTIF_ID_CAR = 1005
private const val WAKE_LOCK_LIMIT_MS = 10 * 60_000L
private const val WAKE_LOCK_RENEW_MS = 60_000L
private const val ACTION_TURN_OFF = "com.phazmo.downloader.CAR_HOST_OFF"

/** Keeps [CarHost] there for the next drive, also while the app is closed. */
class CarHostService : Service() {
    private val scope = MainScope()

    /** Only while a car listens, so that it gets its news with the screen of the phone off. */
    private val wakeLock by lazy(LazyThreadSafetyMode.NONE) {
        getSystemService(PowerManager::class.java).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "phazmo:car").apply { setReferenceCounted(false) }
    }

    private var renewWakeLockAtMs = 0L

    /** Every beat asks for it, so the lock only runs out by itself when the connection hangs. */
    private fun keepAwake() {
        val now = SystemClock.elapsedRealtime()
        if (wakeLock.isHeld && now < renewWakeLockAtMs) return
        wakeLock.acquire(WAKE_LOCK_LIMIT_MS)
        renewWakeLockAtMs = now + WAKE_LOCK_RENEW_MS
    }

    private fun letSleep() {
        if (wakeLock.isHeld) wakeLock.release()
    }

    override fun attachBaseContext(newBase: Context) = super.attachBaseContext(AppLanguage.wrap(newBase))

    override fun onCreate() {
        super.onCreate()
        CarHost.onBeat = ::keepAwake
        scope.launch {
            CarHost.state.map { it.copy(pin = "") }.distinctUntilChanged().collect { state ->
                if (state.cars.isNotEmpty()) keepAwake() else letSleep()
                getSystemService(NotificationManager::class.java).notify(NOTIF_ID_CAR, notification(state))
            }
        }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        // Android wants this after every startForegroundService, whatever happens next
        val isAllowed = goForeground()
        if (intent?.action == ACTION_TURN_OFF) AppPrefs(this).setCarHostEnabled(false)
        if (!isAllowed || !AppPrefs(this).getCarHostEnabled()) {
            stopSelf()
            return START_NOT_STICKY
        }
        CarHost.open(this)
        return START_STICKY
    }

    private fun carHostStatus(state: CarHostState): String = when {
        state.hasFailed -> getString(R.string.car_host_failed)
        state.cars.isEmpty() -> getString(R.string.car_host_waiting)
        else -> getString(R.string.car_host_connected, state.cars.joinToString())
    }

    private fun goForeground(): Boolean = try {
        val notification = notification(CarHost.state.value)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(NOTIF_ID_CAR, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE)
        } else {
            startForeground(NOTIF_ID_CAR, notification)
        }
        true
    } catch (e: IllegalStateException) {
        // After Android has restarted the service in the background; the next start of the app brings it back
        Log.w(TAG, "Android refused the car host", e)
        false
    }

    private fun notification(state: CarHostState): Notification {
        val builder = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val channel = NotificationChannel(CHANNEL_CAR, getString(R.string.car_host_title_plain), NotificationManager.IMPORTANCE_LOW)
            channel.setShowBadge(false)
            getSystemService(NotificationManager::class.java).createNotificationChannel(channel)
            Notification.Builder(this, CHANNEL_CAR)
        } else {
            @Suppress("DEPRECATION")
            Notification.Builder(this).setPriority(Notification.PRIORITY_LOW)
        }
        val open = PendingIntent.getActivity(
            this,
            NOTIF_ID_CAR,
            Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        val turnOff = PendingIntent.getService(
            this,
            0,
            Intent(this, CarHostService::class.java).setAction(ACTION_TURN_OFF),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        return builder
            .setSmallIcon(R.drawable.ic_media_play)
            .setContentTitle(getString(R.string.car_host_title_plain))
            .setContentText(carHostStatus(state))
            .setContentIntent(open)
            .setOngoing(true)
            .setShowWhen(false)
            .setOnlyAlertOnce(true)
            .addAction(Notification.Action.Builder(null as Icon?, getString(R.string.car_host_turn_off), turnOff).build())
            .build()
    }

    override fun onDestroy() {
        scope.cancel()
        CarHost.onBeat = null
        letSleep()
        CarHost.close()
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null

    internal companion object {
        /** Brings the service in line with the switch in the settings; from the screen, as Android does not allow it in the background. */
        fun update(context: Context) {
            val isEnabled = AppPrefs(context).getCarHostEnabled()
            if (!isEnabled && !CarHost.state.value.isRunning && !CarHost.state.value.hasFailed) return
            try {
                // The service also stops itself, since stopping one that has not started yet would crash the app
                ContextCompat.startForegroundService(context, Intent(context, CarHostService::class.java))
            } catch (e: IllegalStateException) {
                Log.w(TAG, "Android refused to start the car host", e)
            }
        }
    }
}
