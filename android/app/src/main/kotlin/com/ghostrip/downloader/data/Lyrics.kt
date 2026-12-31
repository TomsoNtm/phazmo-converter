package com.ghostrip.downloader.data

import android.content.Context
import android.net.Uri
import com.ghostrip.downloader.BuildConfig
import com.ghostrip.downloader.engine.TrackMatcher
import java.io.File
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder
import java.security.MessageDigest
import kotlin.math.abs
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject

/** A word, or a syllable when the file has times for them. [text] ends with the space after it, if there is one. */
data class LrcWord(val ms: Long, val endMs: Long, val text: String)

/** [ms] from the start of the track; null in lyrics without times. The [words] together give [text]; null when only the line has a time. */
data class LyricLine(val ms: Long?, val text: String, val words: List<LrcWord>? = null)

/** Lyrics that came with their songs from the PC. Unlike those from the internet they cannot be found again, so they are not in the cache. */
class ReceivedLyrics(private val dir: File) {
    /** [track] is the address of the saved file. */
    fun read(track: String): String? = runCatching { file(track).readText() }.getOrNull()

    fun save(track: String, text: String) {
        dir.mkdirs()
        // Never leaves half a file behind
        val part = File.createTempFile("new", null, dir)
        try {
            part.writeText(text)
            if (!part.renameTo(file(track))) part.copyTo(file(track), overwrite = true)
        } finally {
            part.delete()
        }
    }

    fun delete(track: String) {
        file(track).delete()
    }

    private fun file(track: String) = File(dir, lrcName(track))
}

private fun lrcName(key: String): String =
    MessageDigest.getInstance("SHA-1").digest(key.toByteArray()).joinToString("", postfix = ".lrc") { "%02x".format(it) }

/** Lyrics from the PC, or else from the free public LRCLIB database, as the PC finds them, kept for the next time. */
object Lyrics {
    private const val API = "https://lrclib.net/api"
    private const val USER_AGENT = "Phazmo/${BuildConfig.VERSION_NAME} (https://github.com/TomsoNtm/phazmo-converter)"
    private const val TIMEOUT_MS = 10_000

    fun received(context: Context) = ReceivedLyrics(File(context.filesDir, "lyrics"))

    /** The lines in the order they are sung, or null when nobody has written them down. Throws [IOException] when the database does not answer. */
    suspend fun find(context: Context, uri: Uri, track: TrackInfo, durationMs: Long, asksInternet: Boolean = true): List<LyricLine>? = withContext(Dispatchers.IO) {
        findText(context, uri, track, durationMs, asksInternet)?.let(::linesOf)
    }

    /** The same as the text of a `.lrc` file. Without [asksInternet] only what the phone already has. */
    suspend fun findText(context: Context, uri: Uri, track: TrackInfo, durationMs: Long, asksInternet: Boolean): String? = withContext(Dispatchers.IO) {
        received(context).read(uri.toString())?.takeIf { linesOf(it) != null }?.let { return@withContext it }
        val file = File(File(context.cacheDir, "lyrics"), key(track, durationMs))
        val saved = runCatching { file.readText() }.getOrNull()
        val searches = if (asksInternet) lyricsSearches(track) else emptyList()
        val text = saved ?: searches.firstNotNullOfOrNull { fetch(it, durationMs / 1000) }
        if (saved == null && text != null) {
            runCatching {
                file.parentFile?.mkdirs()
                file.writeText(text)
            }
        }
        text?.takeIf { linesOf(it) != null }
    }

    private fun linesOf(text: String) = parseLrc(text).takeIf { lines -> lines.any { it.text.isNotEmpty() } }

    private fun key(track: TrackInfo, durationMs: Long): String = lrcName("${track.artist}|${track.title}|${durationMs / 1000}")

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

private const val TIME = """(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?"""
private val LINE_STAMP = Regex("""\[$TIME\]""")

/** The times before the first word. A line that is sung again has more than one. */
private val LINE_START = Regex("""^(?:\[$TIME\][\s\p{Z}]*)+""")

/** Words have `<mm:ss.xx>`, or in some exports `[mm:ss.xx]`. */
private val WORD_STAMP = Regex("""<$TIME>|\[$TIME\]""")
private val OFFSET = Regex("""^\[offset:\s*([+-]?\d+)\s*\]""", setOf(RegexOption.IGNORE_CASE, RegexOption.MULTILINE))

/** "[ar:Artist]" and similar lines describe the file and are not sung. */
private val INFO_LINE = Regex("""^\[[a-z#]+:.*\]$""", RegexOption.IGNORE_CASE)
private val SPACES = Regex("""[\s\p{Z}]+""")

/** How long the last word of the song is sung when the file does not tell. */
private const val LAST_WORD_MS = 2_500L

/** Stands for the end of a word until the next word or line is known. */
private const val UNKNOWN = -1L

private fun toMs(min: String, sec: String, fraction: String) = (min.toLong() * 60 + sec.toLong()) * 1000 + fraction.padEnd(3, '0').toLong()

private fun lineMs(stamp: MatchResult): Long = stamp.destructured.let { (min, sec, fraction) -> toMs(min, sec, fraction) }

private fun hasSquareBrackets(stamp: MatchResult) = stamp.value.startsWith('[')

private fun wordMs(stamp: MatchResult): Long = stamp.groupValues.let { if (hasSquareBrackets(stamp)) toMs(it[4], it[5], it[6]) else toMs(it[1], it[2], it[3]) }

/** The words of one line. */
private fun readWords(body: String, stamps: List<MatchResult>, lineMs: Long): List<LrcWord> {
    val words = mutableListOf<LrcWord>()
    fun add(ms: Long, raw: String) {
        val text = raw.replace(SPACES, " ")
        words.lastOrNull()?.let { last ->
            val space = if (text.startsWith(" ") && !last.text.endsWith(" ")) " " else ""
            words[words.lastIndex] = LrcWord(last.ms, if (last.endMs == UNKNOWN) maxOf(last.ms, ms) else last.endMs, last.text + space)
        }
        // A time with no text after it only ends the word before
        if (text.isNotBlank()) words += LrcWord(ms, UNKNOWN, text.trimStart())
    }
    val before = body.substring(0, stamps.first().range.first)
    if (before.isNotBlank()) add(lineMs, before)
    stamps.forEachIndexed { i, stamp -> add(wordMs(stamp), body.substring(stamp.range.last + 1, stamps.getOrNull(i + 1)?.range?.first ?: body.length)) }
    words.lastOrNull()?.let { words[words.lastIndex] = it.copy(text = it.text.trimEnd()) }
    return words
}

/** The lines of one row of the file; none when it has no time. */
private fun readRow(row: String): List<LyricLine> {
    val start = LINE_START.find(row)?.value.orEmpty()
    val times = LINE_STAMP.findAll(start.ifEmpty { row }).map(::lineMs).distinct().toMutableList()
    if (times.isEmpty()) return emptyList()
    val body = row.substring(start.length)
    val stamps = if (start.isEmpty()) emptyList() else WORD_STAMP.findAll(body).toList()
    if (stamps.isEmpty()) {
        val text = body.replace(WORD_STAMP, "").replace(SPACES, " ").trim()
        return times.map { LyricLine(it, text) }
    }
    val firstMs = wordMs(stamps.first())
    // `[line][word]And [word]we`: the second time is the one of the first word, not of a repeated line
    val isWordFirst = hasSquareBrackets(stamps.first()) && times.size == 2 && times[0] < times[1] && times[1] <= firstMs
    val firstWordMs = if (isWordFirst) times.removeAt(1) else null
    // The words are timed for one of the repeats, the others get them moved
    val baseMs = times.filter { it <= firstMs }.maxOrNull() ?: times.min()
    val words = readWords(body, stamps, firstWordMs ?: baseMs)
    val text = words.joinToString("") { it.text }
    return times.map { ms -> LyricLine(ms, text, words.takeIf { it.isNotEmpty() }?.map { it.moved { time -> time + ms - baseMs } }) }
}

private fun LrcWord.moved(move: (Long) -> Long) = copy(ms = move(ms), endMs = if (endMs == UNKNOWN) UNKNOWN else move(endMs))

/**
 * Plain text, a time for every line, or Enhanced LRC with a time for every word or syllable; the same as `src/lrc.ts` on the PC.
 * The lines come in the order they are sung. When some have times, those without them are left out.
 */
internal fun parseLrc(text: String): List<LyricLine> {
    val clean = text.removePrefix("\uFEFF")
    val offsetMs = OFFSET.find(clean)?.groupValues?.get(1)?.toLongOrNull() ?: 0L
    val timed = mutableListOf<LyricLine>()
    val plain = mutableListOf<LyricLine>()
    for (raw in clean.lineSequence()) {
        val row = raw.trim()
        val lines = readRow(row)
        if (lines.isNotEmpty()) timed += lines else if (!INFO_LINE.matches(row)) plain += LyricLine(null, row)
    }
    if (timed.isEmpty()) return plain.dropWhile { it.text.isEmpty() }.dropLastWhile { it.text.isEmpty() }

    fun shift(ms: Long) = (ms - offsetMs).coerceAtLeast(0L)
    // One word in every line is only a line with an end
    val hasWordSync = timed.any { it.words.orEmpty().size > 1 }
    val sorted = timed
        .map { line -> LyricLine(shift(line.ms!!), line.text, line.words?.takeIf { hasWordSync }?.map { it.moved(::shift) }) }
        .sortedBy { it.ms }
    return sorted.mapIndexed { i, line ->
        val last = line.words?.last()
        if (last == null || last.endMs != UNKNOWN) return@mapIndexed line
        val nextMs = (i + 1..sorted.lastIndex).firstNotNullOfOrNull { next -> sorted[next].ms?.takeIf { it > last.ms } }
        line.copy(words = line.words.orEmpty().dropLast(1) + last.copy(endMs = nextMs ?: (last.ms + LAST_WORD_MS)))
    }
}

/** How much of the word is sung at [ms], from 0 to 1. */
internal fun wordProgress(word: LrcWord, ms: Long): Float = when {
    ms >= word.endMs -> 1f
    ms <= word.ms -> 0f
    else -> (ms - word.ms).toFloat() / (word.endMs - word.ms)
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

/** Like [lineAt], but a line comes up to [leadMs] sooner, unless the last word before it is still sung. */
internal fun lineSoonAt(lines: List<LyricLine>, ms: Long, leadMs: Long): Int {
    val soon = lineAt(lines, ms + leadMs)
    if (soon < 1 || lines[soon].ms!! <= ms) return soon
    val lastWord = lines[soon - 1].words?.last()
    return if (lastWord != null && lastWord.endMs > ms) soon - 1 else soon
}
