package com.ghostrip.downloader.car

import com.ghostrip.downloader.engine.BeamCancelSignal
import org.json.JSONObject
import java.io.BufferedInputStream
import java.io.Closeable
import java.io.IOException
import java.io.InputStream
import java.net.InetSocketAddress
import java.net.Socket

/** A phone that may answer. [newSocket] ties the connection to the Wi-Fi, also when the car has a SIM card of its own. */
internal class CarAddress(val host: String, val port: Int = CAR_PORT, val newSocket: () -> Socket)

/** The phone does not know this car (any more). */
internal class CarNotPairedException : IOException("Not paired")

internal class CarHttpException(val code: Int) : IOException("HTTP $code")

/** The questions of the car to the phone. All of them block; the signal ends them at once from another thread. */
internal object CarApi {
    /** A phone in the same room answers in a few milliseconds; a router that drops the packets must not hold up the search. */
    private const val CONNECT_TIMEOUT_MS = 1_500
    private const val READ_TIMEOUT_MS = 6_000

    /** The phone may have to read its whole APK first to know its hash. */
    private const val APK_TIMEOUT_MS = 15_000
    private const val MAX_JSON_BYTES = 64 * 1024
    private const val MAX_COVER_BYTES = 4 * 1024 * 1024
    private const val MAX_LYRICS_BYTES = 4 * 1024 * 1024

    /** Null when nobody or somebody else is there. */
    fun hello(address: CarAddress, signal: BeamCancelSignal): CarHello? = try {
        CarHello.parse(String(ask(address, "GET /car/hello", null, null, MAX_JSON_BYTES, signal)))
    } catch (_: IOException) {
        null
    }

    /** The token for all the next drives. A wrong PIN is a [CarHttpException] with 403, too many of them one with 429. */
    fun pair(address: CarAddress, pin: String, signal: BeamCancelSignal): Pair<CarHello, String> {
        val answer = String(ask(address, "POST /car/pair", null, JSONObject().put("pin", pin).toString(), MAX_JSON_BYTES, signal))
        val hello = CarHello.parse(answer)
        val token = parseObject(answer)?.text("token")
        if (hello == null || token == null) throw IOException("Not a Phazmo phone")
        return hello to token
    }

    fun cover(address: CarAddress, token: String, hash: String, signal: BeamCancelSignal): ByteArray =
        ask(address, "GET /car/cover/$hash", token, null, MAX_COVER_BYTES, signal)

    fun lyrics(address: CarAddress, token: String, hash: String, signal: BeamCancelSignal): ByteArray =
        ask(address, "GET /car/lyrics/$hash", token, null, MAX_LYRICS_BYTES, signal)

    fun send(address: CarAddress, token: String, command: CarCommand, signal: BeamCancelSignal) {
        ask(address, "POST /car/cmd", token, command.toJson(), MAX_JSON_BYTES, signal)
    }

    /** The connection that stays open while the car listens. */
    class Events(private val socket: Socket, private val input: InputStream) : Closeable {
        /** The next message, or null for one this version does not know. Throws when the phone is gone. */
        fun read(): CarMessage? = CarMessage.parse(input.readTextLine() ?: throw IOException("The phone closed the connection"))

        /** Silence for longer than this means the Wi-Fi is gone. */
        fun expectWithin(ms: Int) {
            socket.soTimeout = ms
        }

        @Synchronized
        fun ping(id: Int, nowMs: () -> Double) = socket.getOutputStream().writeText(CarMessage.Ping(id, nowMs()).toJson() + "\n")

        override fun close() = socket.close()
    }

    fun events(address: CarAddress, token: String, carName: String, app: CarApp, signal: BeamCancelSignal): Events {
        val (socket, input) = request(address, "GET ${CarHostServer.eventsPath(carName)}", token, null, signal, app.toHeaders())
        return Events(socket, input)
    }

    /** The Phazmo of the phone. [receive] gets the stream, its length and the hash that the content has to have. */
    fun apk(address: CarAddress, token: String, signal: BeamCancelSignal, receive: (InputStream, Int, String?) -> Unit) {
        val (socket, input, head) = request(address, "GET /car/apk", token, null, signal, timeoutMs = APK_TIMEOUT_MS)
        try {
            receive(input, head.contentLength, head.header(CarHostServer.APK_HASH_HEADER.lowercase())?.takeIf(::isCarHash))
        } finally {
            signal.detach(socket)
            socket.close()
        }
    }

    private fun ask(address: CarAddress, what: String, token: String?, json: String?, maxBytes: Int, signal: BeamCancelSignal): ByteArray {
        val (socket, input, head) = request(address, what, token, json, signal)
        return try {
            input.readBody(head.contentLength, maxBytes)
        } finally {
            signal.detach(socket)
            socket.close()
        }
    }

    private fun request(
        address: CarAddress,
        what: String,
        token: String?,
        json: String?,
        signal: BeamCancelSignal,
        headers: Map<String, String> = emptyMap(),
        timeoutMs: Int = READ_TIMEOUT_MS,
    ): Triple<Socket, InputStream, CarHttpHead> {
        val socket = address.newSocket()
        try {
            signal.attach(socket)
            socket.connect(InetSocketAddress(address.host, address.port), CONNECT_TIMEOUT_MS)
            socket.soTimeout = timeoutMs
            socket.tcpNoDelay = true
            val body = json?.toByteArray()
            val head = buildString {
                append("$what HTTP/1.1\r\nHost: ${address.host}:${address.port}\r\n")
                headers.forEach { (name, value) -> append("$name: $value\r\n") }
                if (token != null) append("Authorization: ${CarAuth.SCHEME}$token\r\n")
                if (body != null) append("Content-Type: application/json\r\nContent-Length: ${body.size}\r\n")
                append("\r\n")
            }
            socket.getOutputStream().apply {
                write(head.toByteArray() + (body ?: ByteArray(0)))
                flush()
            }
            val input = BufferedInputStream(socket.getInputStream())
            val answer = input.readHttpHead()
            val code = answer.start.takeIf { it.startsWith("HTTP/1.") }?.split(' ')?.getOrNull(1)?.toIntOrNull()
            when (code) {
                200 -> return Triple(socket, input, answer)
                401 -> throw CarNotPairedException()
                null -> throw IOException("This is not HTTP")
                else -> throw CarHttpException(code)
            }
        } catch (e: Throwable) {
            signal.detach(socket)
            socket.close()
            throw e
        }
    }
}
