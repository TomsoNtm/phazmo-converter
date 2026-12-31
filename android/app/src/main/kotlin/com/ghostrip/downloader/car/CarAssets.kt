package com.ghostrip.downloader.car

import java.io.File
import java.io.IOException

/**
 * Covers and lyrics the car has already got, by their hash, so that a song that comes again needs no Wi-Fi.
 * The files that were not used for the longest time go first.
 */
internal class CarAssets(private val dir: File, private val maxBytes: Long) {
    @Synchronized
    fun read(hash: String): ByteArray? {
        if (!isCarHash(hash)) return null
        val file = File(dir, hash)
        val bytes = try {
            file.readBytes()
        } catch (_: IOException) {
            return null
        }
        file.setLastModified(System.currentTimeMillis())
        return bytes
    }

    /** False when the content is not what its hash says, e.g. because it was cut off. */
    @Synchronized
    fun save(hash: String, bytes: ByteArray): Boolean {
        if (carHash(bytes) != hash) return false
        try {
            dir.mkdirs()
            // The car may lose its power at any moment
            val part = File(dir, "$hash.part")
            part.writeBytes(bytes)
            val file = File(dir, hash)
            part.renameTo(file)
            file.setLastModified(System.currentTimeMillis())
            trim(newest = file)
        } catch (_: IOException) {
            // No space: the car asks again next time
        }
        return true
    }

    /** Many file systems only keep whole seconds, and the clock of a car may jump: the time alone could take [newest] away. */
    private fun trim(newest: File) {
        val files = dir.listFiles().orEmpty().map { it to it.lastModified() }
            .sortedWith(compareBy({ it.first != newest }, { -it.second }, { it.first.name })).map { it.first }
        var total = 0L
        for (file in files) {
            total += file.length()
            if (total > maxBytes) file.delete()
        }
    }
}
