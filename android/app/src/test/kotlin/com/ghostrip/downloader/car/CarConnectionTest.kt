package com.ghostrip.downloader.car

import com.ghostrip.downloader.data.parseLrc
import com.ghostrip.downloader.engine.BeamCancelSignal
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.asCoroutineDispatcher
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.EOFException
import java.io.File
import java.io.RandomAccessFile
import java.net.ServerSocket
import java.net.Socket
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.Executors
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream
import kotlin.concurrent.thread

/** The phone and the car talk to each other over the loopback of this computer. */
class CarConnectionTest {
    @get:Rule
    val temp = TemporaryFolder()

    private val cover = ByteArray(5_000) { it.toByte() }
    private val lyrics = "[00:01.00]<00:01.00>Hello <00:01.50>world\n[00:05.00]Second"
    private val track = CarTrack("t1", "Title", "Artist", 200_000, carHash(cover), carHash(lyrics.toByteArray()))

    /** The phone. Its clock is 1000 s ahead of the car. */
    private inner class Phone(hostId: String = "phone", token: String = "a".repeat(64), pin: String = "123456", port: Int = 0, app: CarApp = CarApp(), apk: CarApkSource? = null) : CarHostListener {
        val commands = LinkedBlockingQueue<CarCommand>()
        val cars = LinkedBlockingQueue<List<String>>()
        @Volatile var canUpdateCar = false
        val asked = CopyOnWriteArrayList<String>()
        val pins = CopyOnWriteArrayList<String>()
        var nowMs = 0L
        val auth = CarAuth(token, pin, { nowMs }, pins::add)
        val server = CarHostServer(CarHello(hostId, "Pixel", app), auth, this, { monoMs() + 1_000_000 }, port, apk)

        init {
            server.start()
            running += server
        }

        val address get() = CarAddress("127.0.0.1", server.localPort) { Socket() }
        override fun cover(hash: String) = cover.takeIf { hash == carHash(it) }.also { asked += "cover" }
        override fun lyrics(hash: String) = lyrics.takeIf { hash == carHash(it.toByteArray()) }.also { asked += "lyrics" }
        override fun onCommand(command: CarCommand) { commands += command }
        override fun onCarsChanged(cars: List<CarPeer>) {
            canUpdateCar = cars.any { it.canUpdate }
            this.cars += cars.map { it.name }
        }

        fun play(posMs: Long, seq: Long = 1) = server.publish(CarAnchor(seq, "t1", true, false, posMs, (monoMs() + 1_000_000).toLong(), hasNext = true))
    }

    private class Store(override var token: String? = null, override var hostId: String? = null) : CarDisplayStore {
        override var hostName: String? = null
        override fun savePhone(token: String, hostId: String, hostName: String) {
            this.token = token
            this.hostId = hostId
            this.hostName = hostName
        }
    }

    private class Network : CarNetwork {
        @Volatile override var isAvailable = true
        @Volatile var addresses = emptyList<CarAddress>()
        @Volatile var discovered = emptyList<CarAddress>()
        override fun known() = addresses
        override fun discover(signal: BeamCancelSignal) = discovered
        override fun address(host: String, port: Int) = CarAddress(host, port) { Socket() }
    }

    private val running = CopyOnWriteArrayList<CarHostServer>()
    private val main = Executors.newSingleThreadExecutor()
    private val scope = CoroutineScope(main.asCoroutineDispatcher() + Job())
    private val network = Network()

    private fun monoMs() = System.nanoTime() / 1e6

    private val updatesDir by lazy { File(temp.root, "updates") }
    private val oldCar = CarApp(version = "0.8.0", versionCode = 9, abis = listOf("arm64-v8a", "armeabi-v7a"), sdk = 29)
    private val newPhone = oldCar.copy(version = "0.9.0", versionCode = 10, sdk = 35)

    private fun client(store: CarDisplayStore, app: CarApp = oldCar) = CarDisplayClient(
        scope, store, network, CarAssets(temp.newFolder(), 1_000_000), "ROCO K706", app, CarUpdateFiles(updatesDir), ::monoMs,
    )

    /** An APK as far as anybody here looks into it. */
    private fun apkFile(sizeBytes: Int = 700_000): File = temp.newFile().also { file ->
        ZipOutputStream(file.outputStream()).use { zip ->
            zip.setLevel(0)
            zip.putNextEntry(ZipEntry("lib/arm64-v8a/libpython.zip.so"))
            zip.write(ByteArray(sizeBytes) { (it * 31).toByte() })
            zip.putNextEntry(ZipEntry("lib/readme.txt"))
            zip.putNextEntry(ZipEntry("classes.dex"))
        }
    }

    /** The functions of the client belong to one thread. */
    private fun onMain(block: () -> Unit) = main.submit(block).get(5, TimeUnit.SECONDS)

    private fun CarDisplayClient.await(what: String, condition: (CarDisplayState) -> Boolean): CarDisplayState = runBlocking {
        try {
            withTimeout(8_000) { state.first(condition) }
        } catch (e: Exception) {
            throw AssertionError("Never happened: $what, still ${state.value}", e)
        }
    }

    @After
    fun stop() {
        scope.cancel()
        running.forEach { it.close() }
        main.shutdown()
    }

    private fun raw(phone: Phone, request: String): String = Socket("127.0.0.1", phone.server.localPort).use { socket ->
        socket.soTimeout = 5_000
        socket.getOutputStream().writeText(request)
        socket.getInputStream().readHttpHead().start
    }

    @Test
    fun onlyAPairedCarGetsAnything() {
        val phone = Phone()
        assertEquals("HTTP/1.1 200 OK", raw(phone, "GET /car/hello HTTP/1.1\r\n\r\n"))
        for (path in listOf("/car/events", "/car/cover/${carHash(cover)}", "/car/lyrics/x", "/car/apk", "/", "/car/unknown")) {
            assertEquals(path, "HTTP/1.1 401 Error", raw(phone, "GET $path HTTP/1.1\r\n\r\n"))
            assertEquals(path, "HTTP/1.1 401 Error", raw(phone, "GET $path HTTP/1.1\r\nAuthorization: Bearer ${"b".repeat(64)}\r\n\r\n"))
        }
        assertEquals("HTTP/1.1 401 Error", raw(phone, "POST /car/cmd HTTP/1.1\r\nContent-Length: 14\r\n\r\n{\"cmd\":\"NEXT\"}"))
        val token = "Authorization: Bearer ${"a".repeat(64)}\r\n"
        assertEquals("HTTP/1.1 404 Error", raw(phone, "GET /car/cover/../../etc HTTP/1.1\r\n$token\r\n"))
        assertEquals("HTTP/1.1 400 Error", raw(phone, "POST /car/cmd HTTP/1.1\r\n${token}Content-Length: 2\r\n\r\n{}"))
        assertEquals("HTTP/1.1 400 Error", raw(phone, "hello\r\n\r\n"))
        assertTrue(phone.commands.isEmpty())
        assertEquals("HTTP/1.1 200 OK", raw(phone, "POST /car/cmd HTTP/1.1\r\n${token}Content-Length: 14\r\n\r\n{\"cmd\":\"NEXT\"}"))
        assertEquals(CarCommand.Next, phone.commands.poll(1, TimeUnit.SECONDS))
    }

    @Test
    fun aPinWorksOnceAndCannotBeGuessed() {
        val phone = Phone()
        val signal = BeamCancelSignal()
        val (hello, token) = CarApi.pair(phone.address, "123456", signal)
        assertEquals("phone" to "a".repeat(64), hello.hostId to token)
        val next = phone.pins.single()
        assertNotEquals("123456", next)

        fun codeFor(pin: String) = assertThrows(CarHttpException::class.java) { CarApi.pair(phone.address, pin, signal) }.code
        val wrong = if (next == "000000") "000001" else "000000"
        repeat(CarAuth.MAX_WRONG) { assertEquals(403, codeFor(wrong)) }
        assertEquals("Even the right one has to wait", 429, codeFor(next))
        phone.nowMs = CarAuth.LOCK_MS
        assertEquals(token, CarApi.pair(phone.address, next, signal).second)
    }

    @Test
    fun pairsOnceThenShowsTheSongAndSendsCommands() {
        val phone = Phone()
        val store = Store()
        network.addresses = listOf(phone.address)
        val client = client(store)
        assertEquals(CarLink.ASLEEP, client.state.value.link)
        onMain(client::resume)
        assertEquals("Pixel", client.await("a phone to pair") { it.link == CarLink.NEEDS_PAIRING }.hostName)
        onMain { client.pair("999999") }
        client.await("the wrong PIN") { it.pairError == CarPairError.WRONG_PIN && !it.isPairing }
        assertNull(store.token)
        phone.server.publish(track)
        phone.play(60_000)
        onMain { client.pair("123456") }

        val state = client.await("the song") { it.cover != null && it.lines != null }
        assertEquals(CarLink.CONNECTED, state.link)
        assertEquals("a".repeat(64), store.token)
        assertEquals(track, state.track)
        assertArrayEquals(cover, state.cover!!.bytes)
        assertEquals(listOf("Hello ", "world"), state.lines!!.first().words!!.map { it.text })
        assertTrue("${client.positionMs()}", client.positionMs() in 59_990..62_000)
        assertTrue(client.positionMs() - client.heardPositionMs() in 150..350)
        assertEquals(listOf("ROCO K706"), phone.cars.poll(1, TimeUnit.SECONDS))

        onMain { client.send(CarCommand.PlayPause) }
        assertEquals(CarCommand.PlayPause, phone.commands.poll(2, TimeUnit.SECONDS))
        onMain { client.seekTo(100_000) }
        assertTrue(client.positionMs() in 100_000..101_000)
        assertEquals(CarCommand.SeekTo(100_000, "t1"), phone.commands.poll(2, TimeUnit.SECONDS))
    }

    @Test
    fun comesBackByItselfAndAsksForNothingTwice() {
        val first = Phone()
        network.addresses = listOf(first.address)
        val client = client(Store("a".repeat(64), "phone"))
        first.server.publish(track)
        first.play(1_000)
        onMain(client::resume)
        client.await("the song") { it.cover != null && it.lines != null }

        first.server.close()
        val lost = client.await("the loss") { it.link == CarLink.SEARCHING }
        assertEquals("The song stays on the screen for a while", track, lost.track)
        // Another drive, another address
        val second = Phone()
        second.server.publish(track)
        second.play(5_000, seq = 1)
        network.addresses = listOf(second.address)
        client.await("the phone again") { it.link == CarLink.CONNECTED }
        assertEquals(listOf("ROCO K706"), second.cars.poll(2, TimeUnit.SECONDS))
        assertTrue(second.asked.isEmpty())
    }

    @Test
    fun sleepsWithTheCarAndWakesUpWithIt() {
        val phone = Phone()
        network.addresses = listOf(phone.address)
        val client = client(Store("a".repeat(64), "phone"))
        onMain(client::resume)
        client.await("the connection") { it.link == CarLink.CONNECTED }
        assertEquals(1, phone.cars.poll(2, TimeUnit.SECONDS)!!.size)

        onMain(client::pause)
        assertEquals(CarLink.ASLEEP, client.state.value.link)
        assertEquals("The phone notices at once", emptyList<String>(), phone.cars.poll(2, TimeUnit.SECONDS))
        assertNull("No tries while the car is off", phone.cars.poll(1_500, TimeUnit.MILLISECONDS))
        assertEquals(CarLink.ASLEEP, client.state.value.link)

        onMain(client::resume)
        client.await("the connection again") { it.link == CarLink.CONNECTED }
    }

    @Test
    fun aNewWifiDoesNotLeaveThePairingHanging() {
        // Takes the connection and never answers
        ServerSocket(0).use { silent ->
            network.addresses = listOf(Phone().address)
            val client = client(Store())
            onMain(client::resume)
            client.await("a phone to pair") { it.link == CarLink.NEEDS_PAIRING }
            onMain { client.pair("123456", CarPairingCode("127.0.0.1", silent.localPort, "123456")) }
            assertTrue(client.state.value.isPairing)
            onMain(client::reconnect)
            assertEquals(false, client.state.value.isPairing)
            client.await("the phone again") { it.link == CarLink.NEEDS_PAIRING }
        }
    }

    @Test
    fun saysWhatIsMissing() {
        network.isAvailable = false
        val client = client(Store("a".repeat(64), "phone"))
        onMain(client::resume)
        client.await("no Wi-Fi") { it.link == CarLink.NO_WIFI }
        network.isAvailable = true
        onMain(client::reconnect)
        client.await("the search") { it.link == CarLink.SEARCHING }
        // At home the router answers nothing, but the phone is somewhere in the network
        val phone = Phone()
        network.discovered = listOf(phone.address)
        client.await("the phone at home") { it.link == CarLink.CONNECTED }
        // All cars were unpaired on the phone
        phone.auth.replaceToken("c".repeat(64))
        phone.server.disconnectAll()
        client.await("pairing again") { it.link == CarLink.NEEDS_PAIRING }
    }

    @Test
    fun theOwnPhoneWinsAndOthersNeverSeeTheToken() {
        val stranger = Phone(hostId = "stranger")
        val own = Phone()
        network.addresses = listOf(stranger.address)
        val client = client(Store("a".repeat(64), "phone"))
        onMain(client::resume)
        assertEquals("Pixel", client.await("the stranger") { it.link == CarLink.NEEDS_PAIRING }.hostName)
        assertTrue(stranger.cars.isEmpty())
        network.discovered = listOf(own.address)
        client.await("the own phone") { it.link == CarLink.CONNECTED }
        assertTrue(stranger.cars.isEmpty())
    }

    @Test
    fun theCarTakesTheNewerPhazmoOfThePhone() {
        val apk = apkFile()
        val phone = Phone(app = newPhone, apk = CarApkSource(apk, 24))
        network.addresses = listOf(phone.address)
        val client = client(Store("a".repeat(64), "phone"))
        onMain(client::resume)
        val offer = client.await("the offer") { it.link == CarLink.CONNECTED && it.offer != null }.offer!!
        assertEquals("0.9.0" to apk.length(), offer.version to offer.sizeBytes)
        phone.cars.poll(2, TimeUnit.SECONDS)
        assertTrue(phone.canUpdateCar)

        val installed = LinkedBlockingQueue<File>()
        onMain { client.startUpdate { file -> null.also { installed += file } } }
        val file = installed.poll(8, TimeUnit.SECONDS)!!
        assertArrayEquals(apk.readBytes(), file.readBytes())
        assertEquals(listOf("phazmo-update.apk"), updatesDir.list()!!.toList())
        val done = client.await("the end") { it.updateProgress == null }
        assertNull(done.updateError)
        assertEquals("The installer was closed, so it can be tried again", "0.9.0", done.offer?.version)

        // Once installed, the next start tidies up
        CarUpdateFiles(updatesDir).clear()
        assertFalse(updatesDir.exists())
    }

    @Test
    fun anUpdateWaitsForThePhoneAndEndsWithTheCar() {
        val apk = CarApkSource(apkFile(), 24)
        val phone = Phone(app = newPhone, apk = apk)
        network.addresses = listOf(phone.address)
        val client = client(Store("a".repeat(64), "phone"))
        val installed = LinkedBlockingQueue<File>()
        val install: suspend (File) -> CarUpdateError? = { file -> null.also { installed += file } }
        // Back from the settings of Android, before the Wi-Fi is there again
        onMain {
            client.resume()
            client.startUpdate(install)
            client.reconnect()
        }
        assertTrue(installed.poll(8, TimeUnit.SECONDS)!!.isFile)
        client.await("the end") { it.updateProgress == null }

        onMain {
            client.startUpdate(install)
            client.pause()
        }
        assertNull(client.state.value.updateProgress)
        onMain(client::resume)
        client.await("the phone again") { it.link == CarLink.CONNECTED }
        assertNull("Nobody has asked for it again", installed.poll(700, TimeUnit.MILLISECONDS))

        onMain {
            client.startUpdate(install)
            client.cancelUpdate()
        }
        assertNull(client.state.value.updateProgress)
        assertNull(client.state.value.updateError)
    }

    @Test
    fun aDamagedUpdateIsNeverInstalled() {
        val apk = apkFile()
        val source = CarApkSource(apk, 24)
        source.prepare()
        // One byte changes on the way, the length does not
        RandomAccessFile(apk, "rw").use { file ->
            file.seek(apk.length() / 2)
            val old = file.read()
            file.seek(apk.length() / 2)
            file.write(old xor 1)
        }
        val phone = Phone(app = newPhone, apk = source)
        network.addresses = listOf(phone.address)
        val client = client(Store("a".repeat(64), "phone"))
        onMain(client::resume)
        client.await("the offer") { it.offer?.sha256 != null }
        val installed = LinkedBlockingQueue<File>()
        onMain { client.startUpdate { file -> null.also { installed += file } } }
        client.await("the error") { it.updateError == CarUpdateError.DAMAGED && it.updateProgress == null }
        assertTrue(installed.isEmpty())
        assertEquals("Nothing is left of it", emptyList<String>(), updatesDir.list()!!.toList())
    }

    @Test
    fun anUpdateThatIsCutOffIsNeverInstalled() {
        // Says 1000 bytes and sends 10
        ServerSocket(0).use { server ->
            thread(isDaemon = true) {
                server.accept().use { socket ->
                    socket.getInputStream().readHttpHead()
                    socket.getOutputStream().writeText("HTTP/1.1 200 OK\r\nContent-Length: 1000\r\n${CarHostServer.APK_HASH_HEADER}: ${"a".repeat(64)}\r\n\r\n0123456789")
                }
            }
            val address = CarAddress("127.0.0.1", server.localPort) { Socket() }
            assertThrows(EOFException::class.java) {
                CarUpdateFiles(updatesDir).load(address, "token", CarUpdate("0.9.0", 1000, null), BeamCancelSignal()) {}
            }
            assertEquals(emptyList<String>(), updatesDir.list()!!.toList())
        }
    }

    @Test
    fun anOldCarCanStillUpdateItself() {
        val phone = Phone(app = newPhone.copy(protocol = 5, minProtocol = 4), apk = CarApkSource(apkFile(), 24))
        network.addresses = listOf(phone.address)
        val store = Store()
        val client = client(store)
        onMain(client::resume)
        client.await("a phone to pair") { it.link == CarLink.NEEDS_PAIRING }
        onMain { client.pair("123456") }
        val state = client.await("the wrong version") { it.link == CarLink.INCOMPATIBLE }
        assertFalse(state.isPhoneTooOld)
        val installed = LinkedBlockingQueue<File>()
        onMain { client.startUpdate { file -> null.also { installed += file } } }
        assertTrue(installed.poll(8, TimeUnit.SECONDS)!!.isFile)
        assertTrue("It never listens to what it does not understand", phone.cars.isEmpty())
    }

    @Test
    fun saysWhenThePhoneIsTooOldAndTakesAnyOtherVersion() {
        val phone = Phone()
        network.addresses = listOf(phone.address)
        val strict = client(Store("a".repeat(64), "phone"), oldCar.copy(protocol = 3, minProtocol = 2))
        onMain(strict::resume)
        assertTrue(strict.await("the wrong version") { it.link == CarLink.INCOMPATIBLE }.isPhoneTooOld)
        assertNull(strict.state.value.offer)
        onMain(strict::pause)
        // Newer, but it still speaks the old protocol
        val tolerant = client(Store("a".repeat(64), "phone"), oldCar.copy(protocol = 3, minProtocol = 1))
        onMain(tolerant::resume)
        assertNull(tolerant.await("the connection") { it.link == CarLink.CONNECTED }.offer)
    }

    @Test
    fun aPhoneWithoutAnApkOffersNothing() {
        val phone = Phone(app = newPhone)
        assertEquals("HTTP/1.1 404 Error", raw(phone, "GET /car/apk HTTP/1.1\r\nAuthorization: Bearer ${"a".repeat(64)}\r\n\r\n"))
        network.addresses = listOf(phone.address)
        val client = client(Store("a".repeat(64), "phone"))
        onMain(client::resume)
        assertNull(client.await("the connection") { it.link == CarLink.CONNECTED }.offer)
    }

    @Test
    fun aStreamGoesOnAfterMessagesOfTheFuture() {
        ServerSocket(0).use { server ->
            val hello = """{"app":"phazmo-car","protocol":1,"protocolVer":7,"minProtocolVer":1,"hostId":"phone","name":"Pixel","new":[{}]"""
            thread(isDaemon = true) {
                while (!server.isClosed) {
                    val socket = runCatching { server.accept() }.getOrNull() ?: break
                    thread(isDaemon = true) {
                        socket.use {
                            val isHello = it.getInputStream().readHttpHead().start.startsWith("GET /car/hello")
                            val out = it.getOutputStream()
                            if (isHello) {
                                out.writeText("HTTP/1.1 200 OK\r\nX-New: 1\r\nContent-Length: ${hello.length + 1}\r\n\r\n$hello}")
                            } else {
                                out.writeText("HTTP/1.1 200 OK\r\n\r\n$hello,\"type\":\"HELLO\"}\n")
                                out.writeText("{\"type\":\"WEATHER\",\"sky\":{\"clouds\":[1,2]}}\nnot json\n\n")
                                out.writeText("{\"type\":\"TRACK_META\",\"trackId\":\"t\",\"title\":\"Song\",\"mood\":null}\n")
                                it.getInputStream().read()
                                Thread.sleep(5_000)
                            }
                        }
                    }
                }
            }
            network.addresses = listOf(CarAddress("127.0.0.1", server.localPort) { Socket() })
            val client = client(Store("a".repeat(64), "phone"))
            onMain(client::resume)
            val state = client.await("the song") { it.track != null }
            assertEquals(CarLink.CONNECTED, state.link)
            assertEquals(CarTrack("t", "Song", null, 0), state.track)
        }
    }

    @Test
    fun showsLyricsOnlyWithTheirSong() {
        val lines = parseLrc(lyrics)
        val found = CarLyrics(track.lrcHash!!, lines)
        val anchor = CarAnchor(1, "t1", true, false, 0, 0)
        val state = CarDisplayState(track = track, anchor = anchor, lyrics = found)
        assertEquals(lines, state.lines)
        assertEquals(false, state.isWaitingForLyrics)
        val nextSong = state.copy(anchor = anchor.copy(trackId = "t2"))
        assertNull(nextSong.lines)
        assertTrue(nextSong.isWaitingForLyrics)
        val none = state.copy(track = track.copy(lrcHash = null))
        assertNull(none.lines)
        assertEquals(false, none.isWaitingForLyrics)
        assertTrue(none.copy(track = none.track!!.copy(isLyricsPending = true)).isWaitingForLyrics)
        assertTrue(state.copy(lyrics = null).isWaitingForLyrics)
    }
}
