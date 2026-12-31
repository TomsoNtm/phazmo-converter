package com.ghostrip.downloader.engine

import com.ghostrip.downloader.data.AppPrefs
import com.ghostrip.downloader.data.LibraryTrackItem
import org.json.JSONObject
import java.io.BufferedInputStream
import java.io.ByteArrayOutputStream
import java.io.Closeable
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.io.InputStream
import java.net.InetSocketAddress
import java.net.Socket
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference

data class BeamAddress(val host: String, val port: Int, val pin: String?) {
    val url: String get() = "http://$host:$port/" + if (pin != null) "?token=$pin" else ""
}

data class BeamFile(
    /** Cleaned name that is safe to create, or null when the file is not audio. */
    val filename: String?,
    val sizeBytes: Long,
    val downloadPath: String,
    /** Older versions of Phazmo on the PC do not tell. */
    val hasLyrics: Boolean = false,
    /** Null when the PC does not say it; then it is next to [downloadPath]. */
    val lyricsPath: String? = null,
)

class BeamPinException : IOException("Wrong PIN")

class NotBeamException : IOException("This is not a Phazmo Beam address")

class BeamHttpException(val code: Int) : IOException("HTTP $code")

/**
 * Stops one Beam transfer at once. Closing the socket ends a connect or read that would otherwise sit there until
 * its timeout. [cancel] may be called from any thread, and a signal cannot be used again afterwards.
 */
class BeamCancelSignal {
    private val cancelled = CountDownLatch(1)
    private val socket = AtomicReference<Socket?>()

    val isCancelled: Boolean get() = cancelled.count == 0L

    fun cancel() {
        cancelled.countDown()
        socket.getAndSet(null)?.let { runCatching { it.close() } }
    }

    internal fun attach(active: Socket) {
        socket.set(active)
        // Cancelled in the meantime, and cancel() may not have seen this socket
        if (isCancelled) cancel()
    }

    internal fun detach(finished: Socket) {
        socket.compareAndSet(finished, null)
    }

    /** Waits between two tries; true when the wait ended because of [cancel]. */
    internal fun pause(millis: Long): Boolean = cancelled.await(millis, TimeUnit.MILLISECONDS)
}

/**
 * Receives files from Phazmo Beam on the PC. Beam speaks plain HTTP, so this talks over a socket and only to
 * private Wi-Fi addresses. The app keeps usesCleartextTraffic="false": Android cannot limit that flag to an
 * address range, it would open plain HTTP for the whole app.
 */
object BeamClient {
    private const val CONNECT_TIMEOUT_MS = 6_000
    private const val READ_TIMEOUT_MS = 15_000
    private const val MAX_MANIFEST_BYTES = 16 * 1024 * 1024
    private const val MAX_LYRICS_BYTES = 4 * 1024 * 1024
    private const val MAX_HEADER_BYTES = 16 * 1024
    private const val MAX_TRIES = 4
    private const val MAX_STEM_BYTES = 200

    private val addressRegex = Regex(
        """(?:^|\s)(?:http://)?(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}):(\d{1,5})(?:/(?:api/manifest)?)?(?:\?(\S*))?(?=\s|$)""",
        RegexOption.IGNORE_CASE,
    )
    private val pinRegex = Regex("""\d{6}""")
    private val pathRegex = Regex("""/[\x21-\x7e]*""")
    private val copyMark = Regex(""" \(\d+\)$|_\d+$""")

    /** Beam address in pasted or shared text, or null when there is none on the local network. */
    fun parseAddress(raw: String): BeamAddress? {
        val (host, port, query) = addressRegex.find(raw)?.destructured ?: return null
        if (!isPrivateAddress(host)) return null
        val portNumber = port.toInt().takeIf { it in 1..65535 } ?: return null
        val pin = query.split('&').firstOrNull { it.startsWith("token=") }?.removePrefix("token=")
        return BeamAddress(host, portNumber, pin?.takeIf(::isPin))
    }

    fun isPin(text: String): Boolean = pinRegex.matches(text)

    internal fun isPrivateAddress(host: String): Boolean {
        val parts = host.split('.')
        // "010" is octal for some resolvers
        if (parts.size != 4 || parts.any { it.length > 1 && it.startsWith('0') }) return false
        val (a, b, c, d) = parts.map { it.toIntOrNull() ?: return false }
        if (listOf(a, b, c, d).any { it !in 0..255 }) return false
        return a == 10 || (a == 172 && b in 16..31) || (a == 192 && b == 168)
    }

    fun fetchManifest(address: BeamAddress, signal: BeamCancelSignal = BeamCancelSignal()): List<BeamFile> =
        request(address, "/api/manifest?token=${address.pin.orEmpty()}", signal).use { response ->
            if (response.code != 200) throw BeamHttpException(response.code)
            parseManifest(readText(response, MAX_MANIFEST_BYTES))
        }

    /** The `.lrc` text of a file, as the PC has it; null when it has none. */
    fun fetchLyrics(address: BeamAddress, file: BeamFile, signal: BeamCancelSignal = BeamCancelSignal()): String? =
        request(address, file.lyricsPath ?: file.downloadPath.replaceFirst("/file/", "/lyrics/"), signal).use { response ->
            when (response.code) {
                200 -> readText(response, MAX_LYRICS_BYTES).takeIf { it.isNotBlank() }
                404 -> null
                else -> throw BeamHttpException(response.code)
            }
        }

    private fun readText(response: Response, maxBytes: Int): String {
        val out = ByteArrayOutputStream()
        val buffer = ByteArray(16 * 1024)
        while (true) {
            val n = response.body.read(buffer)
            if (n < 0) break
            out.write(buffer, 0, n)
            if (out.size() > maxBytes) throw IOException("The answer is too big")
        }
        if (out.size() < response.contentLength) throw IOException("The PC closed the connection")
        return out.toString("UTF-8")
    }

    internal fun parseManifest(json: String): List<BeamFile> {
        val files = runCatching { JSONObject(json).getJSONArray("files") }.getOrNull()
            ?: throw NotBeamException()
        return (0 until files.length()).mapNotNull { files.optJSONObject(it) }.mapNotNull { item ->
            // Anything but a plain path could add its own header lines to the request
            val path = item.optString("downloadPath").takeIf { pathRegex.matches(it) } ?: return@mapNotNull null
            BeamFile(
                filename = safeFileName(item.optString("filename")),
                sizeBytes = item.optLong("sizeBytes").coerceAtLeast(0L),
                downloadPath = path,
                hasLyrics = item.optBoolean("hasLyrics"),
                lyricsPath = item.optString("lyricsPath").takeIf { pathRegex.matches(it) },
            )
        }
    }

    /** The name comes from the network: no folders, no control characters, audio files only. */
    internal fun safeFileName(raw: String): String? {
        val clean = raw.map { if (it in "/\\:*?\"<>|" || it.isISOControl()) '_' else it }.joinToString("")
        val extension = clean.substringAfterLast('.', "").lowercase()
        if (AppPrefs.audioMime(clean) == null) return null
        var stem = clean.substringBeforeLast('.').trim().trimStart('.').trim()
        // Android shortens longer names on its own, and the next Beam would not know them
        while (stem.toByteArray(Charsets.UTF_8).size > MAX_STEM_BYTES) {
            stem = stem.dropLast(if (stem.last().isLowSurrogate()) 2 else 1)
        }
        return stem.trimEnd('.', ' ').takeIf { it.isNotEmpty() }?.let { "$it.$extension" }
    }

    /** Same name and size. */
    internal fun isAlreadySaved(filename: String, sizeBytes: Long, savedNamesBySize: Map<Long, List<String>>): Boolean =
        savedNamesBySize[sizeBytes].orEmpty().any { isSameName(filename, it) }

    /** The files of the phone that [isAlreadySaved] finds. */
    fun savedCopies(file: BeamFile, tracks: List<LibraryTrackItem>): List<LibraryTrackItem> {
        val name = file.filename ?: return emptyList()
        return tracks.filter { it.sizeBytes == file.sizeBytes && isSameName(name, it.displayName) }
    }

    /**
     * The extension does not count, because Android may save .opus as .ogg, and neither does the "(1)" it adds
     * when another file already has the name.
     */
    private fun isSameName(filename: String, saved: String): Boolean {
        val stem = filename.substringBeforeLast('.')
        val savedStem = saved.substringBeforeLast('.')
        return savedStem.equals(stem, ignoreCase = true) || copyMark.replace(savedStem, "").equals(stem, ignoreCase = true)
    }

    /** A part of a file, both ends included. The PC does not count it as sent, the same as listening on its web page. */
    fun readPart(address: BeamAddress, file: BeamFile, first: Long, last: Long): ByteArray =
        request(address, "${file.downloadPath}&inline=1", BeamCancelSignal(), first, last = last).use { response ->
            if (response.code != 206) throw BeamHttpException(response.code)
            val part = ByteArray((last - first + 1).toInt())
            var have = 0
            while (have < part.size) {
                val n = response.body.read(part, have, part.size - have)
                if (n < 0) throw IOException("The PC closed the connection")
                have += n
            }
            part
        }

    /** The files of the phone in the form [isAlreadySaved] reads. */
    fun namesBySize(tracks: List<LibraryTrackItem>): Map<Long, List<String>> = tracks.groupBy({ it.sizeBytes }, { it.displayName })

    /** Downloads to [dest] and continues where it stopped when the Wi-Fi drops for a moment. */
    fun download(
        address: BeamAddress,
        file: BeamFile,
        dest: File,
        retryPauseMs: Long = 1_000L,
        isCancelled: () -> Boolean,
        signal: BeamCancelSignal = BeamCancelSignal(),
        onBytes: (Long) -> Unit,
    ) {
        fun stopped() = signal.isCancelled || isCancelled()
        dest.delete()
        var knownTotal = -1L
        var etag: String? = null
        var tries = 0
        while (true) {
            try {
                val have = dest.length()
                request(address, file.downloadPath, signal, have, etag).use { response ->
                    val total: Long
                    when (response.code) {
                        200 -> total = response.contentLength.takeIf { it >= 0 } ?: file.sizeBytes
                        206 -> {
                            total = resumedTotal(response.contentRange, have)
                            if (knownTotal >= 0 && total != knownTotal) {
                                dest.delete()
                                throw IOException("The file changed on the PC")
                            }
                        }
                        416 -> {
                            dest.delete()
                            throw IOException("Could not continue the file")
                        }
                        else -> throw BeamHttpException(response.code)
                    }
                    knownTotal = total
                    etag = response.etag
                    copy(response, dest, append = response.code == 206, total = total, isCancelled = ::stopped, onBytes = onBytes)
                }
                return
            } catch (e: BeamHttpException) {
                throw e
            } catch (e: BeamPinException) {
                throw e
            } catch (e: IOException) {
                val diskFull = YtDlpErrors.classify(e.message.orEmpty()) == ErrorKind.NO_SPACE
                if (stopped() || diskFull || ++tries >= MAX_TRIES) throw e
                if (signal.pause(retryPauseMs * tries)) throw e
            }
        }
    }

    private fun copy(
        response: Response,
        dest: File,
        append: Boolean,
        total: Long,
        isCancelled: () -> Boolean,
        onBytes: (Long) -> Unit,
    ) {
        FileOutputStream(dest, append).use { out ->
            var have = if (append) dest.length() else 0L
            val buffer = ByteArray(64 * 1024)
            while (have < total) {
                if (isCancelled()) throw IOException("Cancelled")
                val n = response.body.read(buffer, 0, minOf(buffer.size.toLong(), total - have).toInt())
                if (n < 0) throw IOException("The PC closed the connection")
                out.write(buffer, 0, n)
                have += n
                onBytes(have)
            }
        }
    }

    /** Full size from "bytes 100-199/200". */
    private fun resumedTotal(contentRange: String?, expectedStart: Long): Long {
        val match = Regex("""bytes (\d+)-\d+/(\d+)""").find(contentRange.orEmpty())
        if (match == null || match.groupValues[1].toLongOrNull() != expectedStart) {
            throw IOException("Could not continue the file")
        }
        return match.groupValues[2].toLong()
    }

    private class Response(
        private val socket: Socket,
        private val signal: BeamCancelSignal,
        val code: Int,
        val contentLength: Long,
        val contentRange: String?,
        val etag: String?,
        val body: InputStream,
    ) : Closeable {
        override fun close() {
            signal.detach(socket)
            socket.close()
        }
    }

    private fun request(
        address: BeamAddress,
        path: String,
        signal: BeamCancelSignal,
        offset: Long = 0L,
        etag: String? = null,
        last: Long? = null,
    ): Response {
        val socket = Socket()
        try {
            signal.attach(socket)
            socket.connect(InetSocketAddress(address.host, address.port), CONNECT_TIMEOUT_MS)
            socket.soTimeout = READ_TIMEOUT_MS
            val head = buildString {
                append("GET $path HTTP/1.1\r\nHost: ${address.host}:${address.port}\r\nConnection: close\r\n")
                if (offset > 0 || last != null) append("Range: bytes=$offset-${last ?: ""}\r\n")
                // A file that was changed on the PC in the meantime comes whole, even when its size is the same
                if (offset > 0 && etag != null) append("If-Range: $etag\r\n")
                append("\r\n")
            }
            socket.getOutputStream().apply {
                write(head.toByteArray(Charsets.US_ASCII))
                flush()
            }
            val body = BufferedInputStream(socket.getInputStream(), 64 * 1024)
            val lines = readHead(body)
            val code = lines.firstOrNull()?.takeIf { it.startsWith("HTTP/1.") }?.split(' ')?.getOrNull(1)?.toIntOrNull()
                ?: throw NotBeamException()
            if (code == 403) throw BeamPinException()
            val headers = lines.drop(1).associate { it.substringBefore(':').trim().lowercase() to it.substringAfter(':').trim() }
            if ("transfer-encoding" in headers) throw NotBeamException()
            return Response(
                socket = socket,
                signal = signal,
                code = code,
                contentLength = headers["content-length"]?.toLongOrNull() ?: -1L,
                contentRange = headers["content-range"],
                etag = headers["etag"],
                body = body,
            )
        } catch (e: Throwable) {
            signal.detach(socket)
            socket.close()
            throw e
        }
    }

    private fun readHead(input: InputStream): List<String> {
        val bytes = ByteArrayOutputStream()
        while (true) {
            val b = input.read()
            if (b < 0) throw IOException("The PC closed the connection")
            bytes.write(b)
            if (bytes.size() > MAX_HEADER_BYTES) throw NotBeamException()
            if (b == '\n'.code && bytes.toString("ISO-8859-1").endsWith("\r\n\r\n")) {
                return bytes.toString("ISO-8859-1").split("\r\n").filter { it.isNotEmpty() }
            }
        }
    }
}
