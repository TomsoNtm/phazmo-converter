package com.ghostrip.downloader.engine

import java.io.BufferedInputStream
import java.io.InputStream
import java.util.Calendar
import java.util.GregorianCalendar
import java.util.TimeZone
import java.util.zip.ZipInputStream

data class EngineVersion(
    val name: String,
    val ageDays: Int?,
    /** False while the yt-dlp that came with the app is in use. */
    val isUpdated: Boolean,
) {
    companion object {
        private val versionLine = Regex("""__version__\s*=\s*['"]([^'"]+)['"]""")
        private val datePart = Regex("""^(\d{4})\.(\d{1,2})\.(\d{1,2})""")

        /** yt-dlp is a zip with a "#!" line in front of it, which the Android ZipFile refuses to open. */
        fun readName(ytDlp: InputStream): String? {
            val input = BufferedInputStream(ytDlp)
            input.mark(1)
            if (input.read() == '#'.code) {
                while (true) {
                    val b = input.read()
                    if (b == -1 || b == '\n'.code) break
                }
            } else {
                input.reset()
            }
            val zip = ZipInputStream(input)
            while (true) {
                val entry = zip.nextEntry ?: return null
                if (entry.name == "yt_dlp/version.py") {
                    return versionLine.find(zip.readBytes().toString(Charsets.UTF_8))?.groupValues?.get(1)
                }
            }
        }

        fun ageDays(name: String, nowMs: Long): Int? {
            val (year, month, day) = datePart.find(name)?.destructured ?: return null
            val released = GregorianCalendar(TimeZone.getTimeZone("UTC")).apply {
                clear()
                set(Calendar.YEAR, year.toInt())
                set(Calendar.MONTH, month.toInt() - 1)
                set(Calendar.DAY_OF_MONTH, day.toInt())
            }
            return ((nowMs - released.timeInMillis) / 86_400_000L).toInt().coerceAtLeast(0)
        }
    }
}
