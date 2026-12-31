package com.ghostrip.downloader.car

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.ByteArrayOutputStream
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlin.concurrent.thread

class CarStreamTest {
    /** A network that takes nothing until [opened]. */
    private class Jam : ByteArrayOutputStream() {
        val reached = CountDownLatch(1)
        val opened = CountDownLatch(1)

        override fun write(b: ByteArray, off: Int, len: Int) {
            reached.countDown()
            opened.await()
            super.write(b, off, len)
        }
    }

    @Test(timeout = 10_000)
    fun aPingNeverWaitsForTheNetworkAndIsAnsweredBeforeTheNews() {
        val jam = Jam()
        val answered = CountDownLatch(2)
        val stream = CarStream(CarPeer("car"), jam) { 50.0.also { answered.countDown() } }
        val writer = thread(isDaemon = true) { stream.writeForever() }
        stream.offer(track = CarMessage.Track(null))
        assertTrue(jam.reached.await(5, TimeUnit.SECONDS))
        stream.offer(CarMessage.Track(null), CarMessage.Anchor(CarAnchor(7, "t", true, false, 0, 0)))
        // Would hang here if it had to write by itself
        stream.answer(CarMessage.Ping(1, 10.0), 20.0)
        stream.answer(CarMessage.Ping(2, 11.0), 21.0)
        jam.opened.countDown()

        fun lines() = jam.toString("UTF-8").lines().filter { it.isNotEmpty() }
        while (lines().size < 5) Thread.sleep(5)
        val messages = lines().map { CarMessage.parse(it) }
        assertEquals(listOf(CarMessage.Pong(1, 10.0, 20.0, 50.0), CarMessage.Pong(2, 11.0, 21.0, 50.0)), messages.subList(1, 3))
        assertTrue(messages[3] is CarMessage.Track && messages[4] is CarMessage.Anchor)

        stream.finish()
        writer.join(5_000)
        assertFalse(writer.isAlive)
    }
}
