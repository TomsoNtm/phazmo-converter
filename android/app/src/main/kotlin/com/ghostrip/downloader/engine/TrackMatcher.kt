package com.ghostrip.downloader.engine

import java.text.Normalizer
import kotlin.math.abs
import kotlin.math.log10

data class MatchCandidate(
    val url: String,
    val title: String,
    val uploader: String,
    val durationSec: Double? = null,
    val isYtmSong: Boolean = false,
    val viewCount: Long = 0,
    /** Everybody who plays on the song, as YouTube Music names them; [uploader] is only the first. */
    val artists: String = "",
    val description: String = "",
)

/**
 * Picks the YouTube recording of a catalog song. The scoring is a port of `score_yt_music_candidate`
 * in src-tauri/src/universal/ytdlp.rs: keep the two and their test examples in step.
 */
object TrackMatcher {
    private const val SAFE_SCORE = 160

    /** The best candidate that is surely the wanted song, or null. */
    fun pickSafe(candidates: List<MatchCandidate>, artist: String, title: String, expectedSec: Double?): MatchCandidate? =
        candidates.filter { isSafe(it, artist, title, expectedSec) }
            .maxByOrNull { score(it, artist, title, expectedSec) }

    /** The same song with clearly another length is usually another version, so the search goes on. */
    fun isRightLength(candidate: MatchCandidate, expectedSec: Double?): Boolean {
        val got = candidate.durationSec ?: return true
        return expectedSec == null || abs(got - expectedSec) <= 5.0
    }

    /** The PC marks a doubtful match for review. There is no review on the phone, so it is refused here. */
    internal fun isSafe(candidate: MatchCandidate, artist: String, title: String, expectedSec: Double?): Boolean {
        val off = if (candidate.durationSec != null && expectedSec != null) abs(candidate.durationSec - expectedSec) else null
        if (off != null && off > 20.0) return false
        // Without the artist only the length can tell two songs with one title apart
        if (normalize(artist).isEmpty() && (off == null || off > 3.5)) return false
        if (versionMarks(candidate.title) != versionMarks(title)) return false
        val found = normalize(candidate.title)
        val wanted = normalize(title)
        if (REVIEW_WORDS.any { hasWord(found, it) && !hasWord(wanted, it) }) return false
        // YouTube Music names the real artist, so another one means a cover, even with the same length
        val uploader = normalize(candidate.uploader)
        val performers = normalize(candidate.artists)
        val artists = splitArtists(artist)
        if (candidate.isYtmSong && artists.isNotEmpty() && uploader.isAscii() == normalize(artist).isAscii() &&
            artists.none { containsName(uploader, it) || containsName(found, it) || containsName(performers, it) }
        ) {
            return false
        }
        return score(candidate, artist, title, expectedSec) >= SAFE_SCORE
    }

    fun primaryArtist(artist: String): String =
        artist.split(',', '&', ';').first().substringBefore(" feat.").substringBefore(" ft.").trim()

    internal fun score(candidate: MatchCandidate, targetArtist: String, targetTitle: String, expectedSec: Double?): Int {
        val title = normalize(candidate.title)
        val uploader = normalize(candidate.uploader)
        val performers = normalize(candidate.artists)
        val description = candidate.description.lowercase()
        val wantedTitle = normalize(targetTitle)
        val wantedArtist = normalize(targetArtist)
        val duration = candidate.durationSec
        var score = 0

        // 1. Title words (never accept an unrelated song)
        val titleWords = wantedTitle.split(' ').filter { it.utf8Size() >= 2 }
        val sameScript = title.isAscii() == wantedTitle.isAscii()
        if (titleWords.isNotEmpty()) {
            val ratio = titleWords.count { title.contains(it) }.toFloat() / titleWords.size
            score += when {
                title == wantedTitle -> 110
                ratio >= 0.99f -> 80
                ratio >= 0.6f -> 30
                sameScript -> -400 // another song, even by the same artist and with the same length
                else -> -100 // may be the same title written in another script
            }
        }

        // 2. Artist or official channel
        var artistMatched = false
        for (part in splitArtists(targetArtist)) {
            val points = when {
                uploader == part || uploader == "$part topic" -> 150
                containsName(uploader, part) -> 90
                containsName(title, part) || containsName(performers, part) -> 45
                else -> 0
            }
            if (points > 0) artistMatched = true
            score += points
        }
        val off = if (duration != null && expectedSec != null) abs(duration - expectedSec) else null
        // YouTube's collective channel for tracks without a known artist says nothing either way
        val noArtistChannel = uploader == "release topic"
        if (!artistMatched && wantedArtist.isNotEmpty() && !noArtistChannel) {
            score -= 90
            // Title and length alone are only enough when the length fits to the second
            if (off != null && off > 1.5 && uploader.isAscii() == wantedArtist.isAscii()) score -= 160
        }

        // "Death" is also contained in "Death Wasn't Your Type": count words that nothing explains
        val explained = (wantedTitle.split(' ') + wantedArtist.split(' ') + uploader.split(' ')).toSet()
        val extra = normalize(BRACKETS.replace(candidate.title, " ")).split(' ')
            .filter { it.isNotEmpty() && it !in UPLOAD_LABELS && it !in explained }
        // "Song 2" is not "Song"
        if (extra.lastOrNull() in SEQUEL_NUMBERS) score -= 400
        val otherTitle = sameScript && extra.size >= 2 && extra.size >= titleWords.size
        if (otherTitle) score -= 60

        // An official upload of another length is another version, so being official says nothing for it
        if (off == null || off <= 9.0) {
            if (!noArtistChannel && candidate.uploader.lowercase().endsWith(" - topic")) score += 90
            if (candidate.isYtmSong) score += 85
            if ("provided to youtube by" in description || "auto-generated by youtube" in description) score += 70
        }

        // 3. Length
        if (duration != null) {
            if (expectedSec != null && off != null) {
                when {
                    expectedSec > 45.0 && abs(duration - 30.0) <= 0.8 -> score -= 260
                    off <= 3.5 -> score += 120
                    off <= 8.5 -> score += 60
                    off <= 20.0 -> score -= 80
                    else -> score -= 140
                }
                // The length is off and so is the artist or the title: a different song
                if (off > 10.0 && (!artistMatched || otherTitle)) score -= 200
            } else if (duration in 45.0..720.0) {
                score += 20
            } else if (duration < 30.0 || duration > 1200.0) {
                score -= 60
            }
        }

        // 4. Edits and other versions, unless the wanted title names them
        for (word in JUNK_WORDS) {
            if (hasWord(title, word) && !hasWord(wantedTitle, word)) score -= 150
        }
        if (hasWord(title, "remix") && !hasWord(wantedTitle, "remix")) score -= 300
        if (hasWord(title, "cover") && !hasWord(wantedTitle, "cover")) score -= 70
        if (versionMarks(candidate.title) != versionMarks(targetTitle)) score -= 300
        if (VIDEO_TAGS.any { title.contains(it) && !wantedTitle.contains(it) }) score -= 80

        // Only breaks ties
        if (candidate.viewCount > 0) score += (log10(candidate.viewCount.toDouble()) * 1.5).toInt()
        return score
    }

    /** Lower case without accents and punctuation. */
    internal fun normalize(text: String): String {
        val out = StringBuilder(text.length)
        Normalizer.normalize(text, Normalizer.Form.NFKD).codePoints { raw ->
            val cp = if (raw == 'ł'.code || raw == 'Ł'.code) 'l'.code else raw
            when {
                Character.isAlphabetic(cp) || Character.isLetterOrDigit(cp) -> out.append(String(Character.toChars(cp)).lowercase())
                !isMark(cp) -> out.append(' ')
            }
        }
        return out.split(' ').filter { it.isNotEmpty() }.joinToString(" ")
    }

    private inline fun String.codePoints(action: (Int) -> Unit) {
        var i = 0
        while (i < length) {
            val cp = codePointAt(i)
            action(cp)
            i += Character.charCount(cp)
        }
    }

    private fun isMark(cp: Int): Boolean = when (Character.getType(cp).toByte()) {
        Character.NON_SPACING_MARK, Character.COMBINING_SPACING_MARK, Character.ENCLOSING_MARK -> true
        else -> false
    }

    /** Names in "A, B & C x D". A bare "x" never splits, or "Max" would break. */
    private fun splitArtists(artist: String): List<String> =
        artist.split(ARTIST_SPLIT).map(::normalize).filter { it.utf8Size() >= 2 }

    /** Spaces do not count: "U96" is "U 96". */
    private fun containsName(haystack: String, name: String): Boolean =
        haystack.contains(name) || (name.utf8Size() >= 3 && haystack.replace(" ", "").contains(name.replace(" ", "")))

    private fun hasWord(haystack: String, needle: String): Boolean =
        if (needle.contains(' ')) haystack.contains(needle) else haystack.split(' ').contains(needle)

    /** Which other recording a title names, e.g. "Song (Live In Texas)" is live. */
    private fun versionMarks(title: String): Set<String> {
        val text = PLAIN_MIX.replace(title, "")
        return VERSION_MARKS.filter { (_, regex) -> regex.containsMatchIn(text) }.map { it.first }.toSet()
    }

    // The PC counts UTF-8 bytes, so one letter outside ASCII is already a word
    private fun String.utf8Size(): Int = toByteArray(Charsets.UTF_8).size

    private fun String.isAscii(): Boolean = all { it.code < 128 }

    private val ARTIST_SPLIT = Regex("""\s*[,&;]\s*|\s+[x×]\s+""", RegexOption.IGNORE_CASE)
    private val BRACKETS = Regex("""\([^)]*\)|\[[^\]]*\]""")
    private val PLAIN_MIX = Regex("""\b(original|extended|album|single) mix\b""", RegexOption.IGNORE_CASE)

    // "live" and "mix" are also ordinary title words, so they only count in brackets or after a dash
    private val VERSION_MARKS = listOf(
        "live" to """[(\[|][^)\]]*\blive\b|\s[-–|]\s+live\b|\blive (at|in|from|on|performance|sessions?)\b|\bdscvr\b""",
        "mix" to """([(\[]|\s[-–]\s)[^)\]]*\bmix\b""",
        "instrumental" to """\binstrumental\b""",
        "no drums" to """\bdrumless\b""",
        "bass boost" to """\bbass ?boost(ed)?\b""",
        "pitch" to """\b\d{3} ?hz\b""",
        "tempo" to """\buptempo\b""",
        "playthrough" to """\bplaythrough\b|\bsound ?check\b""",
        "practice" to """\bdance practice\b""",
        "chiptune" to """\bmario paint\b|\b8[- ]?bit\b""",
        "acoustic" to """\bacoustic\b""",
        "a cappella" to """\ba ?cappella\b""",
        "alternate" to """[(\[][^)\]]*\balternate\b""",
    ).map { (name, pattern) -> name to Regex(pattern, RegexOption.IGNORE_CASE) }

    private val UPLOAD_LABELS = setOf(
        "official", "music", "video", "audio", "lyrics", "lyric", "visualizer", "feat", "ft", "prod", "hd", "hq", "4k", "x",
    )
    private val SEQUEL_NUMBERS = setOf("2", "3", "4", "5", "ii", "iii", "iv")
    private val JUNK_WORDS = listOf(
        "slowed", "reverb", "sped up", "nightcore", "8d audio", "karaoke", "instrumental", "down version", "top version",
        "reaction", "teaser", "snippet", "leak", "unreleased", "live at", "concert", "1 hour", "2 hour", "1h", "2h", "loop",
        "kwadrat", "mash", "mashup", "vixa", "bootleg", "hardstyle", "phonk", "ale to",
    )
    private val VIDEO_TAGS = listOf("official video", "music video", "teledysk", "official clip")
    private val REVIEW_WORDS = listOf(
        "remix", "cover", "karaoke", "slowed", "sped up", "nightcore", "mashup", "bootleg", "reverb",
    )
}
