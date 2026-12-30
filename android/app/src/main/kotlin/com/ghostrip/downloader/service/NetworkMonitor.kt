package com.ghostrip.downloader.service

import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import kotlinx.coroutines.channels.awaitClose
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.callbackFlow
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map

/** What a download needs from the network. */
internal enum class NetworkNeed {
    /** A PC on the same Wi-Fi; no internet. */
    LAN,
    WIFI_INTERNET,

    /** Over any transport. */
    INTERNET,
    ;

    /** [isWifi] is also true for a cable, [isOnline] when the internet answers. */
    fun isMet(isWifi: Boolean, isOnline: Boolean): Boolean = when (this) {
        LAN -> isWifi
        WIFI_INTERNET -> isWifi && isOnline
        INTERNET -> isOnline
    }
}

/** Whether the default network can be used. */
internal class NetworkMonitor(context: Context) {
    private val connectivity = context.getSystemService(ConnectivityManager::class.java)

    fun isOnline(need: NetworkNeed): Boolean = meets(current(), need)

    fun online(need: NetworkNeed): Flow<Boolean> = capabilities().map { meets(it, need) }.distinctUntilChanged()

    /** There is a network, but it is not Wi-Fi: mobile data. */
    fun isMobile(): Boolean = isMobile(current())

    fun mobile(): Flow<Boolean> = capabilities().map(::isMobile).distinctUntilChanged()

    private fun current() = connectivity.activeNetwork?.let(connectivity::getNetworkCapabilities)

    /** Null while there is no network. */
    private fun capabilities(): Flow<NetworkCapabilities?> = callbackFlow {
        val callback = object : ConnectivityManager.NetworkCallback() {
            override fun onCapabilitiesChanged(network: Network, capabilities: NetworkCapabilities) {
                trySend(capabilities)
            }

            override fun onLost(network: Network) {
                trySend(null)
            }
        }
        connectivity.registerDefaultNetworkCallback(callback)
        awaitClose { connectivity.unregisterNetworkCallback(callback) }
    }

    private fun meets(capabilities: NetworkCapabilities?, need: NetworkNeed): Boolean =
        capabilities != null && need.isMet(
            isWifi = isWifi(capabilities),
            isOnline = capabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET) &&
                capabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED),
        )

    private fun isMobile(capabilities: NetworkCapabilities?): Boolean = capabilities != null && !isWifi(capabilities)

    private fun isWifi(capabilities: NetworkCapabilities): Boolean =
        capabilities.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) ||
            capabilities.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET)
}
