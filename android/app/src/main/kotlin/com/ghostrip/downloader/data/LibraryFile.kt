package com.ghostrip.downloader.data

import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import org.json.JSONException

/**
 * [UserLibrary] on the disk. The state before the last change stays next to it as ".bak", which AtomicFile of Android
 * does not do: it only has a copy while it writes, and since Android 11 none at all. A ".bak" left behind by it, from a
 * write that was cut off, is read here too.
 */
internal class LibraryFile(private val file: File, private val warn: (String, Exception?) -> Unit) {
    private val backup = File("${file.path}.bak")
    private val damaged = File("${file.path}.bad")
    private val next = File("${file.path}.new")

    /** [file] is known to be good, so it may take the place of the backup. */
    private var isWhole = false
    private var hasKeptDamaged = false

    /** False when something that could not be read or copied would be lost by a write. Holds until the next start. */
    var canWrite = true
        private set

    fun read(): UserLibrary {
        load(file)?.let {
            isWhole = true
            return it
        }
        return load(backup) ?: UserLibrary()
    }

    private fun load(source: File): UserLibrary? {
        if (!source.exists()) return null
        return try {
            val decoded = UserLibrary.decodeWhatFits(source.readText())
            if (decoded.isPartial) keepDamaged(source)
            decoded.library
        } catch (e: IOException) {
            warn("${source.name} cannot be read, so nothing is written this time", e)
            canWrite = false
            null
        } catch (e: JSONException) {
            warn("${source.name} is damaged", e)
            keepDamaged(source)
            null
        }
    }

    /** The next change would write over it. */
    private fun keepDamaged(source: File) {
        if (hasKeptDamaged) return
        try {
            source.copyTo(damaged, overwrite = true)
            hasKeptDamaged = true
        } catch (e: IOException) {
            warn("${source.name} cannot be copied, so nothing is written this time", e)
            canWrite = false
        }
    }

    fun write(library: UserLibrary) {
        if (!canWrite) return warn("The library is not written, see above", null)
        try {
            FileOutputStream(next).use { out ->
                out.write(library.encode().toByteArray())
                out.fd.sync()
            }
            if (isWhole) move(file, backup)
            isWhole = false
            move(next, file)
            isWhole = true
        } catch (e: IOException) {
            warn("The library cannot be written", e)
        }
    }

    private fun move(from: File, to: File) {
        if (from.renameTo(to)) return
        // Some file systems do not replace a file
        to.delete()
        if (!from.renameTo(to)) throw IOException("Cannot rename ${from.name} to ${to.name}")
    }
}
