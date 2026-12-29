package com.ghostrip.downloader.engine

import android.media.MediaDataSource
import java.io.IOException

/**
 * A file that is still on the PC, for reading its tags and cover. Only the parts that are asked for come over
 * the Wi-Fi, and never more than [MAX_BYTES].
 */
class BeamMediaSource(private val file: BeamFile, private val read: (first: Long, last: Long) -> ByteArray) : MediaDataSource() {
    private val blocks = HashMap<Long, ByteArray>()

    override fun getSize(): Long = file.sizeBytes

    override fun readAt(position: Long, buffer: ByteArray, offset: Int, size: Int): Int {
        if (size == 0) return 0
        if (position < 0 || position >= file.sizeBytes) return -1
        val index = position / BLOCK_BYTES
        val block = blocks.getOrPut(index) {
            if ((blocks.size + 1L) * BLOCK_BYTES > MAX_BYTES) throw IOException("The tags are too far in the file")
            val first = index * BLOCK_BYTES
            read(first, minOf(first + BLOCK_BYTES, file.sizeBytes) - 1)
        }
        val start = (position % BLOCK_BYTES).toInt()
        // The file may have become shorter in the meantime
        if (start >= block.size) return -1
        val count = minOf(size, block.size - start)
        block.copyInto(buffer, offset, start, start + count)
        return count
    }

    override fun close() = blocks.clear()

    companion object {
        internal const val BLOCK_BYTES = 128 * 1024L
        internal const val MAX_BYTES = 6 * 1024 * 1024L
    }
}
