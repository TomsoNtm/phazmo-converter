package com.ghostrip.downloader.engine

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import org.json.JSONArray
import org.json.JSONObject
import java.io.Reader
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder
import java.util.concurrent.atomic.AtomicInteger

data class CatalogTrack(
    val displayTitle: String,
    /** Empty when the page does not name the artist. */
    val artist: String,
    val title: String,
    val durationSec: Double?,
)

/** One song of a Spotify playlist or album. */
data class SpotifyEntry(
    /** The Spotify track id. */
    val id: String,
    val track: CatalogTrack,
)

/** One part of a long Spotify playlist. */
internal data class SpotifyPage(val entries: List<SpotifyEntry>, val rowCount: Int, val totalCount: Int)

/** A Spotify playlist or album as far as it could be read. */
data class SpotifyCollection(
    val name: String,
    val entries: List<SpotifyEntry>,
    /** Rows that were read; also counts podcast episodes. The embed page stops at [UrlResolver.SPOTIFY_EMBED_LIMIT]. */
    val listedCount: Int,
    /** Songs in the whole list, when it is known to be longer than [listedCount]. */
    val totalCount: Int? = null,
    /** The list goes on after what was read, or may do so. */
    val isCut: Boolean = false,
    val coverUrl: String? = null,
    /** Opens the rest of the list, see [UrlResolver.readSpotifyPage]. */
    internal val accessToken: String? = null,
)

/** Playlist, album or artist link from a DRM catalog: it has no single matching song. */
class CollectionLinkException : Exception("Playlist and album links are not supported")

object UrlResolver {
    private val urlRegex = Regex("""https?://[^\s<>"']+""", RegexOption.IGNORE_CASE)
    private val jsonLdRegex = Regex("""<script[^>]*application/ld\+json[^>]*>([\s\S]*?)</script>""", RegexOption.IGNORE_CASE)
    private val isoDurationRegex = Regex("""PT(?:(\d+)H)?(?:(\d+)M)?(?:([\d.]+)S)?""")
    private val spotifyCollectionRegex = Regex(
        """open\.spotify\.com/(?:intl-[a-z-]+/)?(?:embed/)?(?:user/[^/]+/)?(playlist|album)/([A-Za-z0-9]+)""",
        RegexOption.IGNORE_CASE,
    )
    private val youtubePlaylistRegex =
        Regex("""youtube\.com/playlist\?(?:[^#]*&)?list=([A-Za-z0-9_-]+)""", RegexOption.IGNORE_CASE)

    /** What yt-dlp calls the videos of a playlist that are not there any more. */
    private val goneVideos = setOf("[Private video]", "[Deleted video]")
    const val YOUTUBE_LIST_FIELDS = "%(.{id,title,uploader,channel,playlist_title})j"

    private val nextDataRegex = Regex("""<script id="__NEXT_DATA__" type="application/json">([\s\S]+?)</script>""")
    private val songCountRegex = Regex("""·\s*(\d+)\s+(?:songs|items)\b""")

    const val SPOTIFY_EMBED_LIMIT = 100

    /** The query of the Spotify web player, the same one the desktop app uses. */
    private const val SPOTIFY_PAGES_URL = "https://api-partner.spotify.com/pathfinder/v1/query"
    private const val SPOTIFY_PAGES_HASH = "7982b11e21535cd2594badc40030b745671b61a1fa66766e569d45e6364f3422"
    private const val SPOTIFY_PAGES_AT_ONCE = 4
    private val SPOTIFY_RETRY_DELAYS_MS = longArrayOf(0L, 700L, 2_000L)

    private const val PAGE_LIMIT = 150_000

    /** A full embed page with 100 songs is already longer than [PAGE_LIMIT], and cut off JSON cannot be read. */
    private const val EMBED_LIMIT = 4_000_000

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
     * Reads title, artist and length of a Spotify / Apple Music / Tidal / Deezer link the same way as the desktop app:
     * 1) Strip tracking params (?si=...) and query Spotify oEmbed with curl/8.0 UA.
     * 2) Fetch static SSR OpenGraph tags with curl/8.0 UA (browser UAs get JS shells on Spotify!).
     */
    fun readCatalogTrack(rawUrl: String): CatalogTrack? {
        val expandedUrl = expandShortLink(rawUrl)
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
        return parseCatalogHtml(html, fallbackTitle = oembedTitle)
    }

    /** A spotify.link address says nothing about what it points at until the redirect is followed. */
    fun expandShortLink(rawUrl: String): String =
        if (rawUrl.lowercase().contains("spotify.link/")) resolveRedirectUrl(rawUrl.trim()) else rawUrl.trim()

    /** "playlist" or "album" and its id, for a Spotify list this app can download. */
    internal fun spotifyCollectionRef(url: String): Pair<String, String>? {
        val match = spotifyCollectionRegex.find(url.substringBefore('?').substringBefore('#')) ?: return null
        return match.groupValues[1].lowercase() to match.groupValues[2]
    }

    /** The first songs of a Spotify list. Null when Spotify does not answer with them. */
    internal fun readSpotifyEmbed(kind: String, id: String): SpotifyCollection? =
        parseSpotifyEmbed(fetchText("https://open.spotify.com/embed/$kind/$id", userAgent = "curl/8.0", limit = EMBED_LIMIT).orEmpty())

    /**
     * All songs of a Spotify list, read like the desktop app does. Null when Spotify does not answer with them.
     * [onRead] tells how far a long list is.
     */
    suspend fun readSpotifyCollection(
        kind: String,
        id: String,
        onRead: (read: Int, total: Int) -> Unit = { _, _ -> },
    ): SpotifyCollection? {
        val collection = readSpotifyEmbed(kind, id) ?: return null
        if (collection.listedCount < SPOTIFY_EMBED_LIMIT) return collection
        val token = collection.accessToken
        if (kind == "playlist" && token != null) {
            readSpotifyPages(id, token, onRead)?.let {
                return it.copy(name = collection.name, coverUrl = collection.coverUrl)
            }
        }
        // Only the public page says how long the whole list is
        val total = parseSpotifySongCount(fetchText("https://open.spotify.com/$kind/$id", userAgent = "curl/8.0").orEmpty())
        return collection.copy(
            totalCount = total?.takeIf { it > collection.listedCount },
            isCut = total == null || total > collection.listedCount,
        )
    }

    /** Every page of a playlist, a few at a time. Null when not even the first one can be read. */
    @OptIn(ExperimentalCoroutinesApi::class)
    private suspend fun readSpotifyPages(id: String, token: String, onRead: (read: Int, total: Int) -> Unit): SpotifyCollection? =
        coroutineScope {
            val first = readSpotifyPage(id, token, 0, SPOTIFY_EMBED_LIMIT) ?: return@coroutineScope null
            val total = first.totalCount
            val read = AtomicInteger(first.rowCount)
            onRead(first.rowCount, total)
            val io = Dispatchers.IO.limitedParallelism(SPOTIFY_PAGES_AT_ONCE)
            val rest = (SPOTIFY_EMBED_LIMIT until total step SPOTIFY_EMBED_LIMIT).map { offset ->
                async(io) {
                    readSpotifyPage(id, token, offset, SPOTIFY_EMBED_LIMIT)?.also { onRead(read.addAndGet(it.rowCount), total) }
                }
            }.awaitAll()
            SpotifyCollection(
                name = "",
                entries = (listOf(first) + rest.filterNotNull()).flatMap { it.entries }.distinctBy { it.id },
                listedCount = read.get(),
                totalCount = total.takeIf { it > read.get() },
                isCut = total > read.get(),
            )
        }

    internal suspend fun readSpotifyPage(id: String, token: String, offset: Int, limit: Int): SpotifyPage? {
        val variables = JSONObject().put("uri", "spotify:playlist:$id").put("offset", offset).put("limit", limit)
        val extensions = JSONObject().put("persistedQuery", JSONObject().put("version", 1).put("sha256Hash", SPOTIFY_PAGES_HASH))
        val url = "$SPOTIFY_PAGES_URL?operationName=fetchPlaylistContents" +
            "&variables=${URLEncoder.encode(variables.toString(), "UTF-8")}" +
            "&extensions=${URLEncoder.encode(extensions.toString(), "UTF-8")}"
        val headers = mapOf("Authorization" to "Bearer $token", "app-platform" to "WebPlayer")
        for (pause in SPOTIFY_RETRY_DELAYS_MS) {
            delay(pause)
            fetchText(url, userAgent = "Mozilla/5.0", limit = EMBED_LIMIT, headers = headers)?.let(::parseSpotifyPage)?.let { return it }
        }
        return null
    }

    internal fun parseSpotifyPage(json: String): SpotifyPage? {
        val content = runCatching {
            JSONObject(json).getJSONObject("data").getJSONObject("playlistV2").getJSONObject("content")
        }.getOrNull() ?: return null
        val rows = content.optJSONArray("items") ?: return null
        val entries = objects(rows).mapNotNull { row ->
            val track = row.optJSONObject("itemV2")?.optJSONObject("data") ?: return@mapNotNull null
            val artists = track.optJSONObject("artists")?.optJSONArray("items")?.let(::objects).orEmpty()
                .mapNotNull { artist -> artist.optJSONObject("profile")?.let { text(it, "name") } }
            spotifyEntry(
                uri = text(track, "uri"),
                title = text(track, "name"),
                artist = artists.joinToString(", "),
                durationMs = track.optJSONObject("trackDuration")?.optLong("totalMilliseconds") ?: 0L,
            )
        }
        return SpotifyPage(entries, rows.length(), content.optInt("totalCount", rows.length()))
    }

    /** Null for a row without a song, e.g. a podcast episode or a file from somebody's computer. */
    private fun spotifyEntry(uri: String?, title: String?, artist: String, durationMs: Long): SpotifyEntry? {
        val trackId = uri?.takeIf { it.startsWith("spotify:track:") }?.removePrefix("spotify:track:")?.takeIf { it.isNotEmpty() }
        val name = title?.trim()?.takeIf { it.isNotEmpty() }
        if (trackId == null || name == null) return null
        // Spotify puts a no-break space between the artists
        val by = artist.replace('\u00a0', ' ').trim()
        return SpotifyEntry(trackId, CatalogTrack(displayTitle(by, name), by, name, durationMs.takeIf { it > 0 }?.let { it / 1000.0 }))
    }

    private fun objects(array: JSONArray): List<JSONObject> = (0 until array.length()).mapNotNull(array::optJSONObject)

    internal fun parseSpotifyEmbed(html: String): SpotifyCollection? {
        val json = nextDataRegex.find(html)?.groupValues?.get(1) ?: return null
        val state = runCatching {
            JSONObject(json).getJSONObject("props").getJSONObject("pageProps").getJSONObject("state")
        }.getOrNull() ?: return null
        val entity = state.optJSONObject("data")?.optJSONObject("entity") ?: return null
        val rows = entity.optJSONArray("trackList") ?: return null
        val listArtist = text(entity, "subtitle").orEmpty()
        val entries = objects(rows).mapNotNull { row ->
            spotifyEntry(text(row, "uri"), text(row, "title"), text(row, "subtitle") ?: listArtist, row.optLong("duration"))
        }.distinctBy { it.id }
        val name = (text(entity, "name") ?: text(entity, "title")).orEmpty().trim()
        return SpotifyCollection(
            name = name.ifEmpty { "Spotify" },
            entries = entries,
            listedCount = rows.length(),
            coverUrl = entity.optJSONObject("coverArt")?.optJSONArray("sources")?.let(::objects)?.firstNotNullOfOrNull { text(it, "url") },
            accessToken = state.optJSONObject("settings")?.optJSONObject("session")?.let { text(it, "accessToken") },
        )
    }

    /** A SoundCloud set or a Bandcamp album: many songs behind one link that yt-dlp reads by itself. */
    internal fun isTrackSet(url: String): Boolean {
        val lower = url.lowercase()
        return (lower.contains("soundcloud.com/") && lower.contains("/sets/")) || lower.contains("bandcamp.com/album/")
    }

    /** The id of a YouTube playlist. A video that was opened from a playlist stays a single song. */
    internal fun youtubePlaylistId(url: String): String? =
        youtubePlaylistRegex.find(url.substringBefore('#'))?.groupValues?.get(1)

    /** Lines of yt-dlp with [YOUTUBE_LIST_FIELDS]. Null when there is no list in them. */
    internal fun parseYouTubeList(output: String): TrackList? {
        val rows = output.lineSequence().filter { it.startsWith("{") }
            .mapNotNull { line -> runCatching { JSONObject(line) }.getOrNull() }.toList()
        if (rows.isEmpty()) return null
        val items = rows.mapNotNull { row ->
            val id = text(row, "id") ?: return@mapNotNull null
            val title = text(row, "title")?.takeIf { it !in goneVideos } ?: return@mapNotNull null
            val artist = (text(row, "uploader") ?: text(row, "channel")).orEmpty().removeSuffix(" - Topic")
            ListItem(
                archiveId = "youtube $id",
                title = if (" - " in title) title else displayTitle(artist, title),
                url = "https://www.youtube.com/watch?v=$id",
            )
        }.distinctBy { it.archiveId }
        return TrackList(rows.firstNotNullOfOrNull { text(it, "playlist_title") } ?: "YouTube", items)
    }

    internal fun parseSpotifySongCount(html: String): Int? =
        extractMetaTag(html, "music:song_count")?.trim()?.toIntOrNull()
            ?: extractMetaTag(html, "og:description")?.let { songCountRegex.find(it)?.groupValues?.get(1)?.toIntOrNull() }

    fun youtubeSearchUrl(query: String): String =
        "https://www.youtube.com/results?search_query=" + URLEncoder.encode(query, "UTF-8")

    internal fun parseCatalogHtml(html: String, fallbackTitle: String? = null): CatalogTrack? {
        parseAppleSong(html)?.let { return it }

        val ogTitle = extractMetaTag(html, "og:title")?.trim()?.takeIf { it.isNotEmpty() }
        var title = ogTitle ?: fallbackTitle?.trim()?.takeIf { it.isNotEmpty() } ?: return null
        val desc = extractMetaTag(html, "og:description")?.trim().orEmpty()

        // Spotify: "Artist · Album · Song · 2011"
        val artistFromDesc = desc
            .substringAfter("on Spotify.", desc)
            .split("·", "—", "|")
            .takeIf { it.size > 1 }
            ?.first()
            ?.trim()
            ?.takeIf { it.isNotEmpty() && !it.equals(title, ignoreCase = true) }

        var artist = extractMetaTag(html, "music:musician_description")?.trim()?.takeIf { it.isNotEmpty() }
            // Deezer
            ?: extractMetaTag(html, "twitter:audio:artist_name")?.trim()?.takeIf { it.isNotEmpty() }
            ?: artistFromDesc
        // Tidal: "Artist - Title"
        if (artist == null && ogTitle != null && " - " in ogTitle) {
            artist = ogTitle.substringBefore(" - ").trim()
            title = ogTitle.substringAfter(" - ").trim()
        }
        return CatalogTrack(
            displayTitle = displayTitle(artist.orEmpty(), title),
            artist = artist.orEmpty(),
            title = title,
            durationSec = extractMetaTag(html, "music:duration")?.trim()?.toDoubleOrNull()?.takeIf { it > 0 },
        )
    }

    /** Apple Music translates its title tag ("X by Y on Apple Music"), but not the data block. */
    private fun parseAppleSong(html: String): CatalogTrack? {
        for (match in jsonLdRegex.findAll(html)) {
            val song = runCatching { JSONObject(match.groupValues[1]).optJSONObject("audio") }.getOrNull() ?: continue
            val title = song.optString("name").trim().takeIf { it.isNotEmpty() } ?: continue
            val artists = song.optJSONArray("byArtist") ?: continue
            val artist = (0 until artists.length())
                .mapNotNull { artists.optJSONObject(it)?.optString("name")?.trim()?.takeIf(String::isNotEmpty) }
                .joinToString(", ")
            return CatalogTrack(displayTitle(artist, title), artist, title, parseIsoDuration(song.optString("duration")))
        }
        return null
    }

    internal fun displayTitle(artist: String, title: String): String =
        if (artist.isNotEmpty() && !title.contains(artist, ignoreCase = true)) "$artist - $title" else title

    /** "PT4M3S" */
    internal fun parseIsoDuration(text: String): Double? {
        val (h, m, s) = isoDurationRegex.matchEntire(text)?.destructured ?: return null
        val total = (h.toIntOrNull() ?: 0) * 3600 + (m.toIntOrNull() ?: 0) * 60 + (s.toDoubleOrNull() ?: 0.0)
        return total.takeIf { it > 0 }
    }

    internal fun extractMetaTag(html: String, name: String): String? {
        val esc = Regex.escape(name)
        // The value ends at the quote that opened it, so "Don't Stop Me Now" stays whole
        val value = """content=(?:"([^"]+)"|'([^']+)')"""
        val patterns = listOf(
            """<meta[^>]+(?:property|name)=["']$esc["'][^>]+$value""",
            """<meta[^>]+$value[^>]+(?:property|name)=["']$esc["']""",
        )
        for (pattern in patterns) {
            val groups = Regex(pattern, RegexOption.IGNORE_CASE).find(html)?.groupValues ?: continue
            return unescapeHtml(groups[1].ifEmpty { groups[2] })
        }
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

    internal fun fetchText(
        url: String,
        userAgent: String,
        limit: Int = PAGE_LIMIT,
        headers: Map<String, String> = emptyMap(),
    ): String? = runCatching {
        val conn = (URL(url).openConnection() as HttpURLConnection).apply {
            requestMethod = "GET"
            connectTimeout = 8_000
            readTimeout = 8_000
            instanceFollowRedirects = true
            setRequestProperty("User-Agent", userAgent)
            setRequestProperty("Accept", "text/html,application/json,*/*")
            headers.forEach(::setRequestProperty)
        }
        try {
            if (conn.responseCode in 200..299) {
                conn.inputStream.bufferedReader().use { readUpTo(it, limit) }
            } else {
                null
            }
        } finally {
            conn.disconnect()
        }
    }.getOrNull()

    /** Stops reading at [limit], because a link may lead to a file of any size. */
    internal fun readUpTo(reader: Reader, limit: Int): String {
        val out = StringBuilder()
        val buffer = CharArray(8 * 1024)
        while (out.length < limit) {
            val n = reader.read(buffer, 0, minOf(buffer.size, limit - out.length))
            if (n < 0) break
            out.append(buffer, 0, n)
        }
        return out.toString()
    }

    /** Official songs from YouTube Music (~0.35s). Empty when it does not answer. */
    fun searchYouTubeMusic(query: String): List<MatchCandidate> = runCatching {
        val payload = JSONObject().apply {
            put(
                "context",
                JSONObject().put(
                    "client",
                    JSONObject()
                        .put("clientName", "WEB_REMIX")
                        .put("clientVersion", "1.20260707.12.00")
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
                parseYouTubeMusicSongs(conn.inputStream.bufferedReader().use { it.readText() })
            } else {
                emptyList()
            }
        } finally {
            conn.disconnect()
        }
    }.getOrDefault(emptyList())

    internal fun parseYouTubeMusicSongs(body: String): List<MatchCandidate> {
        val songs = mutableListOf<MatchCandidate>()
        collectSongs(JSONObject(body), songs)
        return songs.take(8)
    }

    private fun collectSongs(node: Any?, out: MutableList<MatchCandidate>) {
        when (node) {
            is JSONObject -> {
                node.optJSONObject("musicResponsiveListItemRenderer")?.let { parseSong(it)?.let(out::add) }
                for (key in node.keys()) collectSongs(node.opt(key), out)
            }
            is JSONArray -> for (i in 0 until node.length()) collectSongs(node.opt(i), out)
        }
    }

    private fun parseSong(row: JSONObject): MatchCandidate? {
        val videoId = row.optJSONObject("playlistItemData")?.optString("videoId").orEmpty()
        val title = columnRuns(row, 0).joinToString("") { it.optString("text") }
        if (videoId.isEmpty() || title.isEmpty()) return null
        val runs = columnRuns(row, 1)
        val details = runs.map { it.optString("text").trim() }.filter { it.isNotEmpty() && it != "•" && it != "·" }
        return MatchCandidate(
            url = "https://music.youtube.com/watch?v=$videoId",
            title = title,
            uploader = details.firstOrNull { it.lowercase() !in songTypeLabels && parseClock(it) == null }
                .orEmpty().replace(" oraz ", ", "),
            durationSec = details.asReversed().firstNotNullOfOrNull(::parseClock),
            isYtmSong = true,
            // The names of the artists are links to their pages
            artists = runs.filter { run ->
                run.optJSONObject("navigationEndpoint")?.optJSONObject("browseEndpoint")?.optString("browseId").orEmpty().startsWith("UC")
            }.joinToString(", ") { it.optString("text") },
        )
    }

    private fun columnRuns(row: JSONObject, column: Int): List<JSONObject> {
        val runs = row.optJSONArray("flexColumns")?.optJSONObject(column)
            ?.optJSONObject("musicResponsiveListItemFlexColumnRenderer")
            ?.optJSONObject("text")
            ?.optJSONArray("runs")
            ?: return emptyList()
        return (0 until runs.length()).mapNotNull(runs::optJSONObject)
    }

    /** "4:03" or "1:02:03" */
    private fun parseClock(text: String): Double? {
        val parts = text.split(':').map { it.toIntOrNull() ?: return null }
        if (parts.size !in 2..3) return null
        return parts.fold(0) { total, part -> total * 60 + part }.toDouble()
    }

    // YouTube Music puts one of these before the artist
    private val songTypeLabels = setOf("utwór", "utwor", "song", "wideo", "video", "teledysk", "singiel", "single")

    /** Lines of `yt-dlp --flat-playlist --dump-json "ytsearch8:..."`. */
    internal fun parseYtDlpSearch(output: String): List<MatchCandidate> =
        output.lineSequence().filter { it.startsWith("{") }.mapNotNull { line ->
            val entry = runCatching { JSONObject(line) }.getOrNull() ?: return@mapNotNull null
            val url = text(entry, "webpage_url") ?: text(entry, "url") ?: return@mapNotNull null
            MatchCandidate(
                url = url,
                title = text(entry, "title") ?: return@mapNotNull null,
                uploader = text(entry, "uploader") ?: text(entry, "channel") ?: "",
                durationSec = entry.optDouble("duration").takeIf { it > 0 },
                viewCount = entry.optLong("view_count"),
                description = text(entry, "description").orEmpty(),
            )
        }.toList()

    // optString turns a JSON null into the word "null"
    internal fun text(entry: JSONObject, key: String): String? =
        if (entry.isNull(key)) null else entry.optString(key).takeIf { it.isNotEmpty() }
}
