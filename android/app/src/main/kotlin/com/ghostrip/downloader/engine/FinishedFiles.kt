package com.ghostrip.downloader.engine

import java.io.File
import java.io.RandomAccessFile

/**
 * Follows the list yt-dlp writes with [PRINT_TEMPLATE]: one line per track, only after conversion and tagging.
 * A half written file or one that is still being converted is never on it.
 */
internal class FinishedFiles(private val listFile: File) {
    data class Entry(val archiveId: String, val file: File)

    private var offset = 0L

    fun takeNew(): List<Entry> {
        val length = listFile.length()
        if (length <= offset) return emptyList()
        val bytes = ByteArray((length - offset).toInt())
        RandomAccessFile(listFile, "r").use {
            it.seek(offset)
            it.readFully(bytes)
        }
        // The last line may be written only in part
        val end = bytes.lastIndexOf('\n'.code.toByte()) + 1
        offset += end
        return String(bytes, 0, end, Charsets.UTF_8).lines().filter { SEPARATOR in it }.map { line ->
            val id = line.substringBefore(SEPARATOR)
            // yt-dlp writes the site name in lower case in its archive
            Entry(
                archiveId = id.substringBefore(' ').lowercase() + " " + id.substringAfter(' '),
                file = File(line.substringAfter(SEPARATOR).trimEnd('\r')),
            )
        }
    }

    companion object {
        private const val SEPARATOR = '\t'
        const val PRINT_TEMPLATE = "after_move:%(extractor_key)s %(id)s$SEPARATOR%(filepath)s"
    }
}
