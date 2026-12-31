package com.ghostrip.downloader.car

import android.content.Context
import android.net.ConnectivityManager
import android.net.LinkProperties
import android.net.Network
import android.net.NetworkCapabilities
import android.net.NetworkRequest
import android.os.Handler
import android.os.Looper
import com.ghostrip.downloader.data.AppPrefs
import com.ghostrip.downloader.engine.BeamCancelSignal
import java.io.IOException
import java.net.DatagramSocket
import java.net.Socket

/** The Wi-Fi of the car. All connections go through it, even when the internet comes from a SIM card. */
internal class CarWifi(context: Context, private val prefs: AppPrefs, private val onChange: () -> Unit) : CarNetwork {
    private class Wifi(val network: Network, val properties: LinkProperties?) {
        val gateway = gatewayOf(properties?.routes.orEmpty().map { CarRoute(it.isDefaultRoute, it.gateway) })
    }

    private val manager = context.getSystemService(ConnectivityManager::class.java)
    private val main = Handler(Looper.getMainLooper())
    private var isWatching = false

    @Volatile private var wifi: Wifi? = null

    private val callback = object : ConnectivityManager.NetworkCallback() {
        override fun onAvailable(network: Network) = show(Wifi(network, manager.getLinkProperties(network)))

        // The address of the phone comes a moment after the network
        override fun onLinkPropertiesChanged(network: Network, properties: LinkProperties) = show(Wifi(network, properties))

        override fun onLost(network: Network) {
            if (wifi?.network == network) main.post { if (isWatching && wifi?.network == network) set(null) }
        }
    }

    private fun show(new: Wifi) {
        main.post { if (isWatching) set(new) }
    }

    private fun set(new: Wifi?) {
        val old = wifi
        wifi = new
        if (old?.network != new?.network || old?.gateway != new?.gateway) onChange()
    }

    fun start() {
        if (isWatching) return
        isWatching = true
        // A hotspot without mobile data has no internet and is still the right one
        val request = NetworkRequest.Builder()
            .addTransportType(NetworkCapabilities.TRANSPORT_WIFI)
            .removeCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
            .build()
        manager.registerNetworkCallback(request, callback)
    }

    fun stop() {
        if (!isWatching) return
        isWatching = false
        manager.unregisterNetworkCallback(callback)
        wifi = null
    }

    override val isAvailable: Boolean get() = wifi != null || prefs.getCarManualHost() != null

    override fun known(): List<CarAddress> =
        listOfNotNull(wifi?.gateway, prefs.getCarManualHost()).distinct().map { address(it, CAR_PORT) }

    override fun discover(signal: BeamCancelSignal): List<CarAddress> {
        val wifi = wifi ?: return emptyList()
        val broadcast = wifi.properties?.linkAddresses.orEmpty().firstNotNullOfOrNull { broadcastOf(it.address, it.prefixLength) }
            ?: return emptyList()
        val socket = DatagramSocket()
        try {
            wifi.network.bindSocket(socket)
        } catch (_: IOException) {
            socket.close()
            return emptyList()
        }
        return CarDiscovery.ask(socket, broadcast, isCancelled = signal::isCancelled).map { address(it, CAR_PORT) }
    }

    override fun address(host: String, port: Int): CarAddress {
        val network = wifi?.network
        return CarAddress(host, port) { network?.socketFactory?.createSocket() ?: Socket() }
    }
}
