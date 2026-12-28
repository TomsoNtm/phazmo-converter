package com.ghostrip.downloader.engine

import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder

data class ResolvedCatalogTrack(
    val displayTitle: String,
    val targetUrlOrQuery: String,
)

/** Playlist, album or artist link from a DRM catalog: it has no single matching song. */
class CollectionLinkException : Exception("Playlist and album links are not supported")

object UrlResolver {
    private val urlRegex = Regex("""https?://[^\s<>"']+""", RegexOption.IGNORE_CASE)
    private val videoIdRegex = Regex(""""videoId"\s*:\s*"([A-Za-z0-9_-]{11})"""")

    fun extractUrl(raw: String): String? {
        val match = urlRegex.find(raw.trim())?.value ?: return null
        return match.trimEnd('.', ',', ';', ')', ']', '>', '"', '\'')
    }

    fun isDrmCatalogUrl(url: String): Boolean {
        val lower = url.trim().lowercase()
        return lower.contains("open.spotify.com/") ||
            lower.contains("spotify.link/") ||
            lower.contains("music.apple.com/") ||
            lower.contains("tidal.com/") ||
            lower.contains("deezer.com/")
    }

    private val collectionSegments = setOf("playlist", "album", "artist", "show", "mix", "station", "prerelease")

    internal fun isCatalogCollectionUrl(url: String): Boolean {
        val lower = url.lowercase()
        // Apple Music links a single song as /album/<name>/<id>?i=<song id>
        if (lower.contains("music.apple.com/") && appleSongId(url) != null) return false
        val segments = lower.substringAfter("://").substringBefore('?').substringBefore('#').split('/').drop(1)
        return "track" !in segments && "song" !in segments && segments.any { it in collectionSegments }
    }

    private fun appleSongId(url: String): String? =
        Regex("""[?&]i=(\d+)""").find(url)?.groupValues?.get(1)

    /** Drop tracking params but keep the song id Apple Music stores in the query. */
    internal fun stripTracking(url: String): String {
        val base = url.substringBefore('?').trim()
        val songId = if (url.lowercase().contains("music.apple.com/")) appleSongId(url) else null
        return if (songId != null) "$base?i=$songId" else base
    }

    fun detectSupportedSourceKey(raw: String): String? {
        val url = extractUrl(raw)?.lowercase() ?: return null
        return when {
            url.contains("open.spotify.com/") || url.contains("spotify.link/") -> "spotify"
            url.contains("youtube.com/") || url.contains("youtu.be/") || url.contains("music.youtube.com/") -> "youtube"
            url.contains("soundcloud.com/") || url.contains("snd.sc/") -> "soundcloud"
            url.contains("bandcamp.com/") -> "bandcamp"
            url.contains("music.apple.com/") || url.contains("tidal.com/") || url.contains("deezer.com/") -> "music"
            else -> null
        }
    }

    /**
     * Resolves a Spotify / Apple Music / Tidal / Deezer link using the exact same strategy as
     * desktop GhostRip:
     * 1) Strip tracking params (?si=...) and query Spotify oEmbed with curl/8.0 UA.
     * 2) Fetch static SSR OpenGraph tags with curl/8.0 UA (browser UAs get JS shells on Spotify!).
     * 3) Try direct YouTube Music InnerTube official Songs search, falling back to ytsearch1:.
     */
    fun resolveCatalogTrack(rawUrl: String): ResolvedCatalogTrack? {
        val expandedUrl = if (rawUrl.lowercase().contains("spotify.link/")) {
            resolveRedirectUrl(rawUrl.trim())
        } else {
            rawUrl.trim()
        }
        if (isCatalogCollectionUrl(expandedUrl)) throw CollectionLinkException()
        val cleanUrl = stripTracking(expandedUrl)

        var oembedTitle: String? = null
        if (cleanUrl.lowercase().contains("open.spotify.com/")) {
            val encoded = URLEncoder.encode(cleanUrl, "UTF-8")
            val oeJson = fetchText("https://open.spotify.com/oembed?url=$encoded", userAgent = "curl/8.0")
            if (oeJson != null) {
                oembedTitle = runCatching {
                    JSONObject(oeJson).optString("title").trim().takeIf { it.isNotEmpty() }
                }.getOrNull()
            }
        }

        val html = fetchText(cleanUrl, userAgent = "curl/8.0").orEmpty()
        val parsed = extractQueryFromHtml(html, fallbackTitle = oembedTitle) ?: return null

        // Fast direct YouTube Music official song match (~0.35s)
        val ytmVideoId = searchYouTubeMusicVideoId(parsed.searchTerms)
        val target = if (ytmVideoId != null) {
            "https://music.youtube.com/watch?v=$ytmVideoId"
        } else {
            "ytsearch1:${parsed.searchTerms}"
        }
        return ResolvedCatalogTrack(
            displayTitle = parsed.displayTitle,
            targetUrlOrQuery = target,
        )
    }

    internal data class ParsedCatalogMeta(
        val displayTitle: String,
        val searchTerms: String,
    )

    internal fun extractQueryFromHtml(html: String, fallbackTitle: String? = null): ParsedCatalogMeta? {
        val title = extractMetaTag(html, "og:title")?.trim()?.takeIf { it.isNotEmpty() }
            ?: fallbackTitle?.trim()?.takeIf { it.isNotEmpty() }
            ?: return null

        val musician = extractMetaTag(html, "music:musician_description")?.trim()?.takeIf { it.isNotEmpty() }
        val desc = extractMetaTag(html, "og:description")?.trim().orEmpty()

        val artistFromDesc = desc
            .substringAfter("on Spotify.", desc)
            .split("·", "—", "|")
            .firstOrNull()
            ?.trim()
            ?.takeIf { it.isNotEmpty() && !it.equals(title, ignoreCase = true) }

        val artist = musician ?: artistFromDesc
        val display = if (artist != null && !title.contains(artist, ignoreCase = true)) {
            "$artist - $title"
        } else {
            title
        }
        return ParsedCatalogMeta(
            displayTitle = display,
            searchTerms = display,
        )
    }

    internal fun extractMetaTag(html: String, name: String): String? {
        val esc = Regex.escape(name)
        val p1 = Regex("""<meta[^>]+(?:property|name)=["']$esc["'][^>]+content=["']([^"']+)["']""", RegexOption.IGNORE_CASE)
        p1.find(html)?.groupValues?.getOrNull(1)?.let { return unescapeHtml(it) }
        val p2 = Regex("""<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["']$esc["']""", RegexOption.IGNORE_CASE)
        p2.find(html)?.groupValues?.getOrNull(1)?.let { return unescapeHtml(it) }
        return null
    }

    fun parseTitleFromYtDlpLine(line: String): String? {
        val destPrefix = "Destination: "
        val idx = line.indexOf(destPrefix)
        if (idx == -1) return null
        val path = line.substring(idx + destPrefix.length).trim()
        val fileName = path.substringAfterLast('/').substringAfterLast('\\')
        val stem = fileName.substringBeforeLast('.', fileName).trim()
        return stem.takeIf { it.isNotEmpty() }
    }

    private fun unescapeHtml(s: String): String = s
        .replace("&amp;", "&")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&#x27;", "'")
        .replace("&lt;", "<")
        .replace("&gt;", ">")

    private fun resolveRedirectUrl(url: String): String = runCatching {
        var current = url
        repeat(5) {
            val conn = (URL(current).openConnection() as HttpURLConnection).apply {
                requestMethod = "GET"
                connectTimeout = 6_000
                readTimeout = 6_000
                instanceFollowRedirects = false
                setRequestProperty("User-Agent", "curl/8.0")
            }
            try {
                val code = conn.responseCode
                val location = conn.getHeaderField("Location")
                if (code in 300..399 && !location.isNullOrBlank()) {
                    val resolved = runCatching { URL(URL(current), location) }.getOrNull()
                    if (resolved != null && (resolved.protocol == "http" || resolved.protocol == "https")) {
                        current = resolved.toString()
                    } else {
                        return@runCatching current
                    }
                } else {
                    return@runCatching current
                }
            } finally {
                conn.disconnect()
            }
        }
        current
    }.getOrDefault(url)

    private fun fetchText(url: String, userAgent: String): String? = runCatching {
        val conn = (URL(url).openConnection() as HttpURLConnection).apply {
            requestMethod = "GET"
            connectTimeout = 8_000
            readTimeout = 8_000
            instanceFollowRedirects = true
            setRequestProperty("User-Agent", userAgent)
            setRequestProperty("Accept", "text/html,application/json,*/*")
        }
        try {
            if (conn.responseCode in 200..299) {
                conn.inputStream.bufferedReader().use { it.readText().take(150_000) }
            } else {
                null
            }
        } finally {
            conn.disconnect()
        }
    }.getOrNull()

    private fun searchYouTubeMusicVideoId(query: String): String? = runCatching {
        val payload = JSONObject().apply {
            put(
                "context",
                JSONObject().put(
                    "client",
                    JSONObject()
                        .put("clientName", "WEB_REMIX")
                        .put("clientVersion", "1.20241201.01.00")
                        .put("hl", "pl")
                        .put("gl", "PL"),
                ),
            )
            put("query", query)
            put("params", "EgWKAQIIAWoKEAMQBBAJEAoQBQ==")
        }.toString()

        val conn = (URL("https://music.youtube.com/youtubei/v1/search?prettyPrint=false").openConnection() as HttpURLConnection).apply {
            requestMethod = "POST"
            doOutput = true
            connectTimeout = 6_000
            readTimeout = 6_000
            setRequestProperty("Content-Type", "application/json; charset=UTF-8")
            setRequestProperty("Origin", "https://music.youtube.com")
            setRequestProperty("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36")
        }
        try {
            conn.outputStream.use { it.write(payload.toByteArray(Charsets.UTF_8)) }
            if (conn.responseCode in 200..299) {
                val body = conn.inputStream.bufferedReader().use { it.readText() }
                pickBestYouTubeMusicVideoId(body, query)
            } else {
                null
            }
        } finally {
            conn.disconnect()
        }
    }.getOrNull()

    internal fun pickBestYouTubeMusicVideoId(body: String, query: String): String? {
        val queryLower = query.lowercase()
        val unwantedTerms = listOf(
            "remix",
            "slowed",
            "nightcore",
            "sped up",
            "speed up",
            "reverb",
            "8d audio",
            "karaoke",
            "instrumental",
        )
        val seen = LinkedHashSet<String>()
        var bestId: String? = null
        var bestScore = Int.MIN_VALUE

        for (match in videoIdRegex.findAll(body)) {
            val vid = match.groupValues.getOrNull(1) ?: continue
            if (!seen.add(vid)) continue
            if (seen.size > 12) break

            val start = (match.range.first - 260).coerceAtLeast(0)
            val end = (match.range.last + 260).coerceAtMost(body.length)
            val ctx = body.substring(start, end).lowercase()

            var score = 100 - (seen.size * 5)
            for (term in unwantedTerms) {
                if (!queryLower.contains(term) && ctx.contains(term)) {
                    score -= 60
                }
            }
            if (score > bestScore) {
                bestScore = score
                bestId = vid
            }
        }
        return bestId
    }
}
