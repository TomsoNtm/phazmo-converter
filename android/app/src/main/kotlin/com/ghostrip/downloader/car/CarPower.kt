package com.ghostrip.downloader.car

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import androidx.core.content.ContextCompat

private const val QF_ACC_ON = "com.qf.action.ACC_ON"
private const val QF_ACC_OFF = "com.qf.action.ACC_OFF"
private const val QF_SLEEP_SOON = "com.qf.action.READY_GO_SLEEP_PRE"

/** Whether the car is on after [action], or null when it says nothing about that. */
internal fun isCarAwake(action: String?): Boolean? = when (action) {
    QF_ACC_ON, Intent.ACTION_SCREEN_ON -> true
    QF_ACC_OFF, QF_SLEEP_SOON, Intent.ACTION_SCREEN_OFF -> false
    else -> null
}

/**
 * The ignition of the car. Head units with the QF firmware (ROCO K706) tell about it and go to sleep 11 seconds
 * after it was switched off; an open connection at that time can keep them awake and empty the battery.
 */
internal class CarPower(private val context: Context, private val onChange: (isAwake: Boolean) -> Unit) {
    private var isRegistered = false

    private val receiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) {
            isCarAwake(intent.action)?.let(onChange)
        }
    }

    fun start() {
        if (isRegistered) return
        val filter = IntentFilter().apply {
            listOf(QF_ACC_ON, QF_ACC_OFF, QF_SLEEP_SOON, Intent.ACTION_SCREEN_ON, Intent.ACTION_SCREEN_OFF).forEach(::addAction)
        }
        // The firmware is another app
        ContextCompat.registerReceiver(context, receiver, filter, ContextCompat.RECEIVER_EXPORTED)
        isRegistered = true
    }

    fun stop() {
        if (!isRegistered) return
        isRegistered = false
        context.unregisterReceiver(receiver)
    }
}
