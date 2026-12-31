package com.ghostrip.downloader.car

import com.ghostrip.downloader.engine.BeamClient
import org.json.JSONObject
import java.io.BufferedInputStream
import java.io.Closeable
import java.io.IOException
import java.io.InputStream
import java.io.OutputStream
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.ServerSocket
import java.net.Socket
import java.net.URLDecoder
import java.net.URLEncoder
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.locks.ReentrantLock
import kotlin.concurrent.thread
import kotlin.concurrent.withLock

internal fun newCarToken(random: SecureRandom = SecureRandom()): String =
    ByteArray(32).also(random::nextBytes).joinToString("") { "%02x".format(it) }

internal fun newCarPin(random: SecureRandom = SecureRandom()): String = random.nextInt(1_000_000).toString().padStart(6, '0')

/**
 * Lets a car in: once with the PIN from the screen of the phone, later with the token it got for it.
 * Five wrong PINs lock the pairing for a while, so that nobody can try them all.
 */
internal class CarAuth(
    token: String,
    pin: String,
    private val monoMs: () -> Long,
    /** A PIN works once; this is the next one. */
    private val onNewPin: (String) -> Unit,
) {
    sealed interface Pairing {
        data class Paired(val token: String) : Pairing
        data object WrongPin : Pairing
        data object Locked : Pairing
    }

    @Volatile private var token = token
    private var pin = pin
    private var wrong = 0
    private var lockedUntilMs = Long.MIN_VALUE

    /** [header] is the value of Authorization. */
    fun allows(header: String?): Boolean {
        val shown = header?.takeIf { it.startsWith(SCHEME) }?.removePrefix(SCHEME) ?: return false
        return isSame(shown, token)
    }

    @Synchronized
    fun pair(shownPin: String): Pairing {
        if (monoMs() < lockedUntilMs) return Pairing.Locked
        if (!isSame(shownPin, pin)) {
            if (++wrong >= MAX_WRONG) {
                wrong = 0
                lockedUntilMs = monoMs() + LOCK_MS
            }
            return Pairing.WrongPin
        }
        wrong = 0
        pin = newCarPin()
        onNewPin(pin)
        return Pairing.Paired(token)
    }

    /** Cars that were paired before have to do it again. */
    fun replaceToken(new: String) {
        token = new
    }

    private fun isSame(shown: String, real: String) = MessageDigest.isEqual(shown.toByteArray(), real.toByteArray())

    companion object {
        const val SCHEME = "Bearer "
        const val MAX_WRONG = 5
        const val LOCK_MS = 30_000L
    }
}

/** What the server tells and asks the app. Called from the threads of the server. */
internal interface CarHostListener {
    fun cover(hash: String): ByteArray?
    fun lyrics(hash: String): String?
    fun onCommand(command: CarCommand)

    /** The cars that listen now. */
    fun onCarsChanged(cars: List<CarPeer>)
}

internal data class CarPeer(
    val name: String,
    /** Its Phazmo is older and can take the one of this phone. */
    val canUpdate: Boolean = false,
)

/**
 * Tells cars on the local network what plays and takes their commands. Plain HTTP over a [ServerSocket], for the same
 * reason as [BeamClient]. The answer to /car/events never ends: one JSON message on every line, and the car sends its
 * pings the other way over the same connection.
 */
internal class CarHostServer(
    private val hello: CarHello,
    private val auth: CarAuth,
    private val listener: CarHostListener,
    private val monoMs: () -> Double,
    private val port: Int = CAR_PORT,
    /** Null when this phone cannot give its Phazmo away. */
    private val apk: CarApkSource? = null,
) : Closeable {
    private var server: ServerSocket? = null
    private val open = AtomicInteger()
    private val sockets = CopyOnWriteArrayList<Socket>()
    private val streams = CopyOnWriteArrayList<CarStream>()

    /** The newest state, for the car that connects next. */
    @Volatile private var track: CarMessage.Track = CarMessage.Track(null)
    @Volatile private var anchor: CarMessage.Anchor? = null

    val localPort: Int get() = server?.localPort ?: -1

    /** Throws when another app has the port. */
    fun start() {
        val socket = ServerSocket()
        try {
            socket.reuseAddress = true
            socket.bind(InetSocketAddress(InetAddress.getByAddress(ByteArray(4)), port))
        } catch (e: IOException) {
            socket.close()
            throw e
        }
        server = socket
        thread(name = "car-host", isDaemon = true) {
            while (!socket.isClosed) {
                val client = try {
                    socket.accept()
                } catch (_: IOException) {
                    if (socket.isClosed) break
                    Thread.sleep(ACCEPT_PAUSE_MS) // e.g. too many open files; not in a tight loop
                    continue
                }
                if (open.get() >= MAX_CONNECTIONS || !isLocalPeer(client.inetAddress)) {
                    runCatching { client.close() }
                    continue
                }
                open.incrementAndGet()
                sockets += client
                thread(name = "car-host-client", isDaemon = true) {
                    try {
                        client.use(::serve)
                    } catch (_: IOException) {
                        // The car is gone; it connects again by itself
                    } finally {
                        sockets -= client
                        open.decrementAndGet()
                    }
                }
            }
        }
    }

    fun publish(track: CarTrack?) {
        val message = CarMessage.Track(track)
        this.track = message
        streams.forEach { it.offer(track = message) }
    }

    fun publish(anchor: CarAnchor) {
        val message = CarMessage.Anchor(anchor)
        this.anchor = message
        streams.forEach { it.offer(anchor = message) }
    }

    /** Ends the streams, e.g. after the token has changed. */
    fun disconnectAll() = sockets.forEach { runCatching { it.close() } }

    override fun close() {
        runCatching { server?.close() }
        disconnectAll()
    }

    private fun serve(socket: Socket) {
        socket.soTimeout = REQUEST_TIMEOUT_MS
        socket.tcpNoDelay = true
        val input = BufferedInputStream(socket.getInputStream())
        val output = socket.getOutputStream()
        val head = input.readHttpHead()
        val (method, target) = head.start.split(' ').takeIf { it.size == 3 && it[2].startsWith("HTTP/1.") }
            ?: return answer(output, 400)
        val path = target.substringBefore('?')
        when ("$method $path") {
            "GET /car/hello" -> {
                answerJson(output, 200, helloWithApk().toJson())
                apk?.prepare() // A car is near, so it may ask for it soon
                return
            }
            "POST /car/pair" -> return pair(input, output, head)
        }
        if (!auth.allows(head.header("authorization"))) return answer(output, 401)
        when {
            method == "GET" && path == "/car/events" -> stream(socket, input, output, carName(target), CarApp.parse(head))
            method == "GET" && path.startsWith("/car/cover/") -> {
                val cover = path.removePrefix("/car/cover/").takeIf(::isCarHash)?.let(listener::cover)
                if (cover != null) answer(output, 200, cover, "image/jpeg") else answer(output, 404)
            }
            method == "GET" && path.startsWith("/car/lyrics/") -> {
                val lyrics = path.removePrefix("/car/lyrics/").takeIf(::isCarHash)?.let(listener::lyrics)
                if (lyrics != null) answer(output, 200, lyrics.toByteArray(), "text/plain; charset=utf-8") else answer(output, 404)
            }
            method == "GET" && path == "/car/apk" -> if (apk != null) sendApk(output, apk) else answer(output, 404)
            method == "POST" && path == "/car/cmd" -> {
                val command = CarCommand.parse(String(input.readBody(head.contentLength, MAX_REQUEST_BYTES)))
                if (command == null) return answer(output, 400)
                listener.onCommand(command)
                answerJson(output, 200, """{"ok":true}""")
            }
            else -> answer(output, 404)
        }
    }

    private fun helloWithApk() = hello.copy(apk = apk?.info())

    /** Far too big for the memory, so it goes out piece by piece. */
    private fun sendApk(output: OutputStream, apk: CarApkSource) {
        val sha256 = apk.sha256
        apk.file.inputStream().use { file ->
            output.write(
                ("HTTP/1.1 200 OK\r\nContent-Type: $APK_TYPE\r\nContent-Length: ${file.channel.size()}\r\n" +
                    "$APK_HASH_HEADER: $sha256\r\nConnection: close\r\n\r\n").toByteArray(),
            )
            file.copyTo(output, APK_BUFFER_BYTES)
        }
        output.flush()
    }

    private fun pair(input: InputStream, output: OutputStream, head: CarHttpHead) {
        val pin = parseObject(String(input.readBody(head.contentLength, MAX_REQUEST_BYTES)))?.optString("pin").orEmpty()
        when (val result = auth.pair(pin)) {
            is CarAuth.Pairing.Paired -> answerJson(output, 200, JSONObject(hello.toJson()).put("token", result.token).toString())
            CarAuth.Pairing.WrongPin -> answer(output, 403)
            CarAuth.Pairing.Locked -> answer(output, 429)
        }
    }

    private fun carName(target: String): String {
        val name = target.substringAfter("?name=", "").substringBefore('&')
        return runCatching { URLDecoder.decode(name, "UTF-8") }.getOrDefault("")
            .filter { !it.isISOControl() }.trim().take(MAX_NAME).ifEmpty { "?" }
    }

    private fun answerJson(output: OutputStream, code: Int, json: String) = answer(output, code, json.toByteArray(), "application/json")

    private fun answer(output: OutputStream, code: Int, body: ByteArray = ByteArray(0), type: String = "text/plain") {
        output.write(
            "HTTP/1.1 $code ${if (code == 200) "OK" else "Error"}\r\nContent-Type: $type\r\nContent-Length: ${body.size}\r\nConnection: close\r\n\r\n"
                .toByteArray(),
        )
        output.write(body)
        output.flush()
    }

    private fun stream(socket: Socket, input: InputStream, output: OutputStream, name: String, app: CarApp?) {
        output.writeText("HTTP/1.1 200 OK\r\nContent-Type: application/x-ndjson\r\nConnection: close\r\n\r\n")
        // A car that is silent for longer has lost the Wi-Fi; this also ends a write that hangs
        socket.soTimeout = SILENCE_MS
        val hello = helloWithApk()
        val stream = CarStream(CarPeer(name, canUpdate = app != null && hello.updateFor(app) != null), output, monoMs)
        output.writeText(CarMessage.Hello(hello, monoMs().toLong()).toJson() + "\n")
        streams += stream
        stream.offer(track, anchor)
        tellCars()
        val writer = thread(name = "car-host-writer", isDaemon = true) {
            try {
                stream.writeForever()
            } catch (_: IOException) {
                runCatching { socket.close() } // Wakes the reader below
            }
        }
        try {
            while (true) {
                val line = input.readTextLine() ?: break
                val receivedMs = monoMs()
                val ping = CarMessage.parse(line) as? CarMessage.Ping ?: continue
                stream.answer(ping, receivedMs)
            }
        } finally {
            streams -= stream
            stream.finish()
            runCatching { socket.close() } // Also ends a write that hangs
            writer.join(WRITER_END_MS)
            tellCars()
        }
    }

    private fun tellCars() = listener.onCarsChanged(streams.map { it.car }.distinct())

    companion object {
        private const val MAX_CONNECTIONS = 16
        private const val MAX_REQUEST_BYTES = 4 * 1024
        private const val MAX_NAME = 40
        private const val REQUEST_TIMEOUT_MS = 5_000
        private const val SILENCE_MS = 15_000
        private const val WRITER_END_MS = 1_000L
        private const val ACCEPT_PAUSE_MS = 200L
        private const val APK_BUFFER_BYTES = 64 * 1024
        const val APK_HASH_HEADER = "X-Phazmo-Sha256"

        fun eventsPath(carName: String): String = "/car/events?name=${URLEncoder.encode(carName, "UTF-8")}"

        /** The port is open on every network of the phone, also on the one of the mobile operator. */
        internal fun isLocalPeer(address: InetAddress): Boolean =
            address.isLoopbackAddress || BeamClient.isPrivateAddress(address.hostAddress.orEmpty())
    }
}

/**
 * One car. Only the newest state waits for it, so a slow network never builds up a queue. Everything goes out from
 * [writeForever] alone: the reader of the pings never waits for the network.
 */
internal class CarStream(val car: CarPeer, private val output: OutputStream, private val monoMs: () -> Double) {
    private class Question(val ping: CarMessage.Ping, val receivedMs: Double)

    private val lock = ReentrantLock()
    private val news = lock.newCondition()
    private val questions = ArrayDeque<Question>()
    private var track: CarMessage.Track? = null
    private var anchor: CarMessage.Anchor? = null
    private var isFinished = false

    fun offer(track: CarMessage.Track? = null, anchor: CarMessage.Anchor? = null) = lock.withLock {
        if (track != null) this.track = track
        if (anchor != null) this.anchor = anchor
        news.signalAll()
    }

    /** The answer goes out before all news, as the car measures the clock and the connection with it. */
    fun answer(ping: CarMessage.Ping, receivedMs: Double) = lock.withLock {
        if (questions.size >= MAX_QUESTIONS) questions.removeFirst()
        questions.addLast(Question(ping, receivedMs))
        news.signalAll()
    }

    fun finish() = lock.withLock {
        isFinished = true
        news.signalAll()
    }

    fun writeForever() {
        while (true) {
            var question: Question? = null
            var message: CarMessage? = null
            lock.withLock {
                while (questions.isEmpty() && track == null && anchor == null && !isFinished) news.await()
                if (isFinished) return
                // One at a time, so that a ping never waits for more than the message that is on its way
                question = questions.removeFirstOrNull()
                if (question == null) {
                    message = track ?: anchor
                    if (track != null) track = null else anchor = null
                }
            }
            // The time of the answer is taken when nothing is in its way any more
            val next = question?.let { CarMessage.Pong(it.ping.id, it.ping.t1, it.receivedMs, monoMs()) } ?: message ?: continue
            output.writeText(next.toJson() + "\n")
        }
    }

    private companion object {
        /** A car that asks for more without reading the answers has given up on the oldest. */
        const val MAX_QUESTIONS = 16
    }
}
