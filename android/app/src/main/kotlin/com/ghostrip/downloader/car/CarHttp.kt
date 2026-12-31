package com.ghostrip.downloader.car

import java.io.ByteArrayOutputStream
import java.io.EOFException
import java.io.IOException
import java.io.InputStream
import java.io.OutputStream

private const val MAX_HEAD_LINES = 64

/** Far more than any message has; a peer that sends no line end must not fill the memory. */
private const val MAX_LINE_BYTES = 64 * 1024

/** The first line and the headers of a request or an answer. */
internal class CarHttpHead(val start: String, private val headers: Map<String, String>) {
    fun header(name: String): String? = headers[name]
    val contentLength: Int get() = header("content-length")?.toIntOrNull() ?: -1
}

/** The next line without its end, or null when the other side has closed the connection. */
internal fun InputStream.readTextLine(): String? {
    val bytes = ByteArrayOutputStream()
    while (true) {
        val b = read()
        if (b < 0) return if (bytes.size() == 0) null else throw EOFException()
        if (b == '\n'.code) return bytes.toString("UTF-8").removeSuffix("\r")
        if (bytes.size() >= MAX_LINE_BYTES) throw IOException("The line is too long")
        bytes.write(b)
    }
}

internal fun InputStream.readHttpHead(): CarHttpHead {
    val start = readTextLine() ?: throw EOFException()
    val headers = mutableMapOf<String, String>()
    while (true) {
        val line = readTextLine() ?: throw EOFException()
        if (line.isEmpty()) return CarHttpHead(start, headers)
        if (headers.size >= MAX_HEAD_LINES) throw IOException("Too many headers")
        headers[line.substringBefore(':').trim().lowercase()] = line.substringAfter(':', "").trim()
    }
}

/** The body of a message that has told its length. */
internal fun InputStream.readBody(length: Int, maxBytes: Int): ByteArray {
    if (length !in 0..maxBytes) throw IOException("Unexpected length $length")
    val body = ByteArray(length)
    var have = 0
    while (have < length) {
        val n = read(body, have, length - have)
        if (n < 0) throw EOFException()
        have += n
    }
    return body
}

internal fun OutputStream.writeText(text: String) {
    write(text.toByteArray())
    flush()
}
