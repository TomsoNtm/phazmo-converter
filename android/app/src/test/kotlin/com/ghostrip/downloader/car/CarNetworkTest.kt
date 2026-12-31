package com.ghostrip.downloader.car

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.net.DatagramSocket
import java.net.InetAddress

class CarNetworkTest {
    @get:Rule
    val temp = TemporaryFolder()

    private fun ip(text: String) = InetAddress.getByName(text)

    @Test
    fun thePhoneIsTheGatewayOfItsHotspot() {
        val routes = listOf(
            CarRoute(isDefault = false, gateway = ip("192.168.7.1")),
            CarRoute(isDefault = true, gateway = null),
            CarRoute(isDefault = true, gateway = ip("fe80::1")),
            CarRoute(isDefault = true, gateway = ip("0.0.0.0")),
            CarRoute(isDefault = true, gateway = ip("10.112.34.56")),
        )
        assertEquals("10.112.34.56", gatewayOf(routes))
        assertNull(gatewayOf(routes.dropLast(1)))
        assertNull(gatewayOf(listOf(CarRoute(isDefault = true, gateway = ip("8.8.8.8")))))
    }

    @Test
    fun findsTheBroadcastAddress() {
        assertEquals(ip("192.168.1.255"), broadcastOf(ip("192.168.1.17"), 24))
        assertEquals(ip("10.0.3.255"), broadcastOf(ip("10.0.1.17"), 22))
        assertEquals(ip("172.20.10.15"), broadcastOf(ip("172.20.10.2"), 28))
        assertNull(broadcastOf(ip("fe80::1"), 64))
        assertNull(broadcastOf(ip("192.168.1.17"), 32))
    }

    @Test
    fun onlyTheLocalNetworkMayAsk() {
        for (host in listOf("127.0.0.1", "192.168.1.2", "10.0.0.2", "172.16.0.2")) assertTrue(host, CarHostServer.isLocalPeer(ip(host)))
        for (host in listOf("8.8.8.8", "100.64.0.1", "2001:db8::1")) assertFalse(host, CarHostServer.isLocalPeer(ip(host)))
    }

    @Test
    fun aPhoneAnswersTheQuestionOfTheCar() {
        CarDiscovery.Responder(CarHello("id", "Phone"), port = 0).use { responder ->
            responder.start()
            val found = CarDiscovery.ask(DatagramSocket(), ip("127.0.0.1"), responder.localPort)
            assertEquals(listOf("127.0.0.1"), found)
        }
        val nobody = DatagramSocket(0).use { it.localPort }
        assertEquals(emptyList<String>(), CarDiscovery.ask(DatagramSocket(), ip("127.0.0.1"), nobody, isCancelled = { true }))
    }

    @Test
    fun theFirmwareTellsWhenTheCarIsOff() {
        for (action in listOf("com.qf.action.ACC_OFF", "com.qf.action.READY_GO_SLEEP_PRE", "android.intent.action.SCREEN_OFF")) {
            assertEquals(action, false, isCarAwake(action))
        }
        for (action in listOf("com.qf.action.ACC_ON", "android.intent.action.SCREEN_ON")) assertEquals(action, true, isCarAwake(action))
        assertNull(isCarAwake("com.qf.action.BT_STATE"))
        assertNull(isCarAwake(null))
    }

    @Test
    fun keepsWhatWasUsedLast() {
        val dir = File(temp.root, "car")
        val assets = CarAssets(dir, maxBytes = 25)
        val (a, b, c) = listOf("a", "b", "c").map { it.repeat(10).toByteArray() }
        assertNull(assets.read(carHash(a)))
        assertFalse("Cut off on the way", assets.save(carHash(a), a.copyOf(5)))
        assertTrue(assets.save(carHash(a), a))
        assertTrue(assets.save(carHash(b), b))
        File(dir, carHash(a)).setLastModified(1_000_000)
        File(dir, carHash(b)).setLastModified(2_000_000)
        assertEquals("aaaaaaaaaa", String(assets.read(carHash(a))!!)) // now the newer one
        assertTrue(assets.save(carHash(c), c))
        assertNull(assets.read(carHash(b)))
        assertEquals(setOf(carHash(a), carHash(c)), dir.list()!!.toSet())
        assertNull(assets.read("../secret"))

        // The clock of the car was ahead when the others were saved
        for (old in dir.listFiles()!!) old.setLastModified(System.currentTimeMillis() + 3_600_000)
        assertTrue(assets.save(carHash(b), b))
        assertEquals("bbbbbbbbbb", String(assets.read(carHash(b))!!))
    }
}
