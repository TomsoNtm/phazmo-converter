package com.ghostrip.downloader.car

import com.ghostrip.downloader.engine.BeamClient
import java.io.Closeable
import java.io.IOException
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.Inet4Address
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.NetworkInterface
import java.net.SocketTimeoutException
import kotlin.concurrent.thread

/** A route of the Wi-Fi, without the classes of Android. */
internal class CarRoute(val isDefault: Boolean, val gateway: InetAddress?)

/** The address of the router. When the car uses the hotspot of the phone, this is the phone itself, whatever address it got today. */
internal fun gatewayOf(routes: List<CarRoute>): String? = routes
    .filter { it.isDefault }
    .mapNotNull { it.gateway as? Inet4Address }
    .firstNotNullOfOrNull { address -> address.hostAddress?.takeIf(BeamClient::isPrivateAddress) }

/** The address that reaches every device of the network, like 192.168.1.255. Hotspots often drop 255.255.255.255. */
internal fun broadcastOf(address: InetAddress, prefixLength: Int): InetAddress? {
    if (address !is Inet4Address || prefixLength !in 8..30) return null
    val bytes = address.address
    for (bit in prefixLength until 32) bytes[bit / 8] = (bytes[bit / 8].toInt() or (0x80 shr bit % 8)).toByte()
    return InetAddress.getByAddress(bytes)
}

/** For a car and a phone in the same home network, where the router is neither of them. */
internal object CarDiscovery {
    private const val QUESTION = "PHAZMO_CAR?"
    private const val TRIES = 3
    private const val WAIT_MS = 250
    private const val MAX_BYTES = 1024

    /** Asks with [socket] and closes it; the addresses of the phones that answered. */
    fun ask(
        socket: DatagramSocket,
        broadcast: InetAddress,
        port: Int = CAR_DISCOVERY_PORT,
        isCancelled: () -> Boolean = { false },
    ): List<String> = socket.use {
        val found = linkedSetOf<String>()
        try {
            it.broadcast = true
            it.soTimeout = WAIT_MS
            val question = QUESTION.toByteArray()
            repeat(TRIES) { _ ->
                it.send(DatagramPacket(question, question.size, broadcast, port))
                try {
                    while (true) {
                        val answer = DatagramPacket(ByteArray(MAX_BYTES), MAX_BYTES)
                        it.receive(answer)
                        if (CarHello.parse(answer.text()) == null) continue
                        answer.address.takeIf(CarHostServer::isLocalPeer)?.hostAddress?.let(found::add)
                    }
                } catch (_: SocketTimeoutException) {
                    // Nobody else
                }
                if (found.isNotEmpty() || isCancelled()) return@use found.toList()
            }
        } catch (_: IOException) {
            // Closed on purpose, or the network does not allow it
        }
        found.toList()
    }

    /** Answers the question above on the phone. */
    class Responder(private val hello: CarHello, private val port: Int = CAR_DISCOVERY_PORT) : Closeable {
        private var socket: DatagramSocket? = null
        val localPort: Int get() = socket?.localPort ?: -1

        fun start() {
            val opened = DatagramSocket(null)
            try {
                opened.reuseAddress = true
                opened.bind(InetSocketAddress(InetAddress.getByAddress(ByteArray(4)), port))
            } catch (e: IOException) {
                opened.close()
                throw e
            }
            socket = opened
            val answer = hello.toJson().toByteArray()
            thread(name = "car-discovery", isDaemon = true) {
                while (!opened.isClosed) {
                    try {
                        val question = DatagramPacket(ByteArray(MAX_BYTES), MAX_BYTES)
                        opened.receive(question)
                        if (question.text() != QUESTION || !CarHostServer.isLocalPeer(question.address)) continue
                        opened.send(DatagramPacket(answer, answer.size, question.socketAddress))
                    } catch (_: IOException) {
                        if (!opened.isClosed) Thread.sleep(WAIT_MS.toLong())
                    }
                }
            }
        }

        override fun close() {
            socket?.close()
        }
    }

    private fun DatagramPacket.text() = String(data, offset, length)

    /** Where a car can reach this phone, the hotspot first. The address of the mobile network does not help it. */
    fun localAddresses(): List<String> = try {
        NetworkInterface.getNetworkInterfaces()?.asSequence().orEmpty()
            .filter { it.isUp && !it.isLoopback && !isMobile(it.name) }
            .sortedBy { if (isHotspot(it.name)) 0 else 1 }
            .flatMap { it.inetAddresses.asSequence() }
            .mapNotNull { (it as? Inet4Address)?.hostAddress }
            .filter(BeamClient::isPrivateAddress)
            .toList()
    } catch (_: IOException) {
        emptyList()
    }

    private fun isMobile(name: String) = MOBILE.any(name::startsWith)
    private fun isHotspot(name: String) = HOTSPOT.any(name::startsWith)
    private val MOBILE = listOf("rmnet", "ccmni", "v4-", "clat", "pdp", "tun", "ppp", "ipsec", "seth")
    private val HOTSPOT = listOf("ap", "swlan", "softap", "wlan1", "wlan2")
}
