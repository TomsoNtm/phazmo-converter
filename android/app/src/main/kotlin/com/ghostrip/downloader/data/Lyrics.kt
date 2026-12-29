package com.ghostrip.downloader.data

import android.content.Context
import com.ghostrip.downloader.BuildConfig
import com.ghostrip.downloader.engine.TrackMatcher
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder
import java.security.MessageDigest
import kotlin.math.abs

/** [ms] from the start of the track; null in lyrics without times. */
data class LyricLine(val ms: Long?, val text: String)

/** Finds lyrics in the free public LRCLIB database, as the PC does, and keeps them for the next time. */
object Lyrics {
    private const val API = "https://lrclib.net/api"
    private const val USER_AGENT = "Phazmo/${BuildConfig.VERSION_NAME} (https://github.com/TomsoNtm/phazmo-converter)"
    private const val TIMEOUT_MS = 10_000

    /** The lines in the order they are sung, or null when nobody has written them down. Throws [IOException] when the database does not answer. */
    suspend fun find(context: Context, track: TrackInfo, durationMs: Long): List<LyricLine>? = withContext(Dispatchers.IO) {
        val file = File(File(context.cacheDir, "lyrics"), key(track, durationMs))
        val saved = runCatching { file.readText() }.getOrNull()
        val text = saved ?: lyricsSearches(track).firstNotNullOfOrNull { fetch(it, durationMs / 1000) }
        if (saved == null && text != null) {
            runCatching {
                file.parentFile?.mkdirs()
                file.writeText(text)
            }
        }
        text?.let(::parseLrc)?.takeIf { lines -> lines.any { it.text.isNotEmpty() } }
    }

    private fun key(track: TrackInfo, durationMs: Long): String =
        MessageDigest.getInstance("SHA-1").digest("${track.artist}|${track.title}|${durationMs / 1000}".toByteArray())
            .joinToString("", postfix = ".lrc") { "%02x".format(it) }

    private fun fetch(search: LyricsSearch, durationSec: Long): String? {
        val exact = ask("get", search.artist, search.title, durationSec)?.let { lyricsOf(JSONObject(it)) }
        if (exact?.isSynced == true) return exact.text
        // Not known under this exact name, or without times
        val results = ask("search", TrackMatcher.primaryArtist(search.artist), search.title, null)
        return results?.let { bestLyrics(JSONArray(it), durationSec) } ?: exact?.text
    }

    /** The answer, or null when there is none for this song. */
    private fun ask(method: String, artist: String, title: String, durationSec: Long?): String? {
        fun encode(text: String) = URLEncoder.encode(text, "UTF-8")
        val length = durationSec?.let { "&duration=$it" }.orEmpty()
        val conn = URL("$API/$method?artist_name=${encode(artist)}&track_name=${encode(title)}$length").openConnection() as HttpURLConnection
        return try {
            conn.connectTimeout = TIMEOUT_MS
            conn.readTimeout = TIMEOUT_MS
            conn.setRequestProperty("User-Agent", USER_AGENT)
            when (val code = conn.responseCode) {
                200 -> conn.inputStream.bufferedReader().use { it.readText() }
                404 -> null
                else -> throw IOException("HTTP $code")
            }
        } finally {
            conn.disconnect()
        }
    }
}

internal data class LyricsSearch(val artist: String, val title: String)

private val VIDEO_NOTE = Regex(
    """\s*[(\[][^)\]]*\b(official|video|audio|lyrics?|visuali[sz]er|teledysk|hd|hq|4k|remaster(ed)?|feat|ft|prod)\b[^)\]]*[)\]]""",
    RegexOption.IGNORE_CASE,
)
private val REMASTER = Regex("""\s+-\s+(\d{4}\s+)?remaster(ed)?\b.*$""", RegexOption.IGNORE_CASE)
private val CHANNEL_ENDING = Regex("""\s+-\s+Topic$|(?<=\S)VEVO$""")
private val DASH = Regex("""\s+[-–—]\s+""")

/** What to look for. YouTube puts "Artist - Title (Official Video)" into the title and the channel into the artist. */
internal fun lyricsSearches(track: TrackInfo): List<LyricsSearch> {
    val title = track.title.replace(VIDEO_NOTE, "").replace(REMASTER, "").trim()
    val artist = track.artist.orEmpty().replace(CHANNEL_ENDING, "").trim()
    val parts = title.split(DASH, limit = 2)
    val fromTitle = if (parts.size == 2) LyricsSearch(parts[0].trim(), parts[1].trim()) else null
    val fromTags = LyricsSearch(artist, title)
    val repeatsArtist = fromTitle != null && TrackMatcher.normalize(fromTitle.artist) == TrackMatcher.normalize(artist)
    return listOfNotNull(fromTags.takeIf { !repeatsArtist }, fromTitle).filter { it.artist.isNotEmpty() && it.title.isNotEmpty() }
}

internal class FoundLyrics(val isSynced: Boolean, val text: String)

internal fun lyricsOf(item: JSONObject): FoundLyrics? {
    fun text(key: String) = if (item.isNull(key)) null else item.optString(key).trim().takeIf { it.isNotEmpty() }
    return text("syncedLyrics")?.let { FoundLyrics(true, it) } ?: text("plainLyrics")?.let { FoundLyrics(false, it) }
}

/** The best result of the same length: a different length means another version of the song. */
internal fun bestLyrics(results: JSONArray, durationSec: Long): String? {
    val found = (0 until results.length()).mapNotNull(results::optJSONObject)
        .filter { abs(it.optDouble("duration", Double.MAX_VALUE) - durationSec) <= 3.0 }
        .mapNotNull(::lyricsOf)
    return (found.firstOrNull { it.isSynced } ?: found.firstOrNull())?.text
}

private val STAMP = Regex("""\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?]""")
private val WORD_STAMP = Regex("""<\d{1,3}:\d{1,2}(?:[.:]\d{1,3})?>""")
private val OFFSET = Regex("""^\[offset:\s*([+-]?\d+)\s*]""", setOf(RegexOption.IGNORE_CASE, RegexOption.MULTILINE))

/** "[ar:Artist]" and similar lines describe the file and are not sung. */
private val INFO_LINE = Regex("""^\[[a-z#]+:.*]$""", RegexOption.IGNORE_CASE)
private val SPACES = Regex("""\s+""")

/** Lines in the order they are sung. When some lines have times, those without them are left out. */
internal fun parseLrc(text: String): List<LyricLine> {
    val offsetMs = OFFSET.find(text)?.groupValues?.get(1)?.toLongOrNull() ?: 0L
    val timed = mutableListOf<LyricLine>()
    val plain = mutableListOf<LyricLine>()
    for (raw in text.removePrefix("\uFEFF").lineSequence()) {
        val line = raw.trim()
        val stamps = STAMP.findAll(line).toList()
        if (stamps.isEmpty()) {
            if (!INFO_LINE.matches(line)) plain += LyricLine(null, line)
            continue
        }
        // Some files also have a time before every word
        val words = line.replace(STAMP, "").replace(WORD_STAMP, "").replace(SPACES, " ").trim()
        for (stamp in stamps) {
            val (min, sec, fraction) = stamp.destructured
            val ms = (min.toLong() * 60 + sec.toLong()) * 1000 + fraction.padEnd(3, '0').toLong()
            timed += LyricLine((ms - offsetMs).coerceAtLeast(0L), words)
        }
    }
    if (timed.isNotEmpty()) return timed.sortedBy { it.ms }
    return plain.dropWhile { it.text.isEmpty() }.dropLastWhile { it.text.isEmpty() }
}

/** Index of the line that is sung at [ms]; -1 before the first one and in lyrics without times. */
internal fun lineAt(lines: List<LyricLine>, ms: Long): Int {
    var low = 0
    var high = lines.size
    while (low < high) {
        val mid = (low + high) / 2
        if ((lines[mid].ms ?: Long.MAX_VALUE) <= ms) low = mid + 1 else high = mid
    }
    return low - 1
}
