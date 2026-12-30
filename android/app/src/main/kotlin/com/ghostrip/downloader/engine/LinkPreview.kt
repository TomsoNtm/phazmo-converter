package com.ghostrip.downloader.engine

import org.json.JSONObject
import java.net.URLEncoder

/** What a link points at, known long before its download starts. */
data class LinkPreview(
    val title: String,
    val artist: String? = null,
    val coverUrl: String? = null,
    /** How many songs a list has, when that is quick to find out. */
    val songCount: Int? = null,
) {
    /** "Artist - Title" */
    val fullTitle: String get() = UrlResolver.displayTitle(artist.orEmpty(), title)

    companion object {
        /** One or two small requests to the site of the link. Null when it does not answer or the link is not supported. */
        internal suspend fun read(rawUrl: String): LinkPreview? {
            val source = UrlResolver.detectSupportedSourceKey(rawUrl) ?: return null
            val url = UrlResolver.expandShortLink(UrlResolver.extractUrl(rawUrl) ?: return null)
            UrlResolver.spotifyCollectionRef(url)?.let { (kind, id) -> return readSpotifyList(kind, id) }
            return when (source) {
                "youtube" -> oEmbed("https://www.youtube.com/oembed", url)?.let(::parseOEmbed)
                "soundcloud" -> oEmbed("https://soundcloud.com/oembed", url)?.let(::parseOEmbed)
                "bandcamp" -> UrlResolver.fetchText(url, userAgent = USER_AGENT)?.let(::parseBandcamp)
                else -> if (UrlResolver.isCatalogCollectionUrl(url)) {
                    null
                } else {
                    UrlResolver.fetchText(UrlResolver.stripTracking(url), userAgent = USER_AGENT)?.let(::parseCatalog)
                }
            }
        }

        private suspend fun readSpotifyList(kind: String, id: String): LinkPreview? {
            val list = UrlResolver.readSpotifyEmbed(kind, id) ?: return null
            val token = list.accessToken
            val count = when {
                list.listedCount < UrlResolver.SPOTIFY_EMBED_LIMIT -> list.entries.size
                kind == "playlist" && token != null -> UrlResolver.readSpotifyPage(id, token, 0, 1)?.totalCount
                else -> null
            }
            return LinkPreview(list.name, coverUrl = list.coverUrl, songCount = count)
        }

        private fun oEmbed(service: String, url: String): String? =
            UrlResolver.fetchText("$service?format=json&url=" + URLEncoder.encode(url, "UTF-8"), userAgent = USER_AGENT)

        /** YouTube and SoundCloud answer in the same form. */
        internal fun parseOEmbed(json: String): LinkPreview? {
            val answer = runCatching { JSONObject(json) }.getOrNull() ?: return null
            val artist = UrlResolver.text(answer, "author_name")?.trim()?.removeSuffix(" - Topic")
            val title = UrlResolver.text(answer, "title")?.trim()
                // SoundCloud: "Song by Artist"
                ?.let { if (artist != null) it.removeSuffix(" by $artist") else it }
                ?.takeIf { it.isNotEmpty() }
                ?: return null
            return LinkPreview(title, artist, UrlResolver.text(answer, "thumbnail_url"))
        }

        /** "Song, by Artist" */
        internal fun parseBandcamp(html: String): LinkPreview? {
            val text = UrlResolver.extractMetaTag(html, "og:title")?.trim()?.takeIf { it.isNotEmpty() } ?: return null
            return LinkPreview(
                title = text.substringBeforeLast(", by "),
                artist = text.substringAfterLast(", by ", "").takeIf { it.isNotEmpty() },
                coverUrl = UrlResolver.extractMetaTag(html, "og:image"),
            )
        }

        internal fun parseCatalog(html: String): LinkPreview? {
            val track = UrlResolver.parseCatalogHtml(html) ?: return null
            return LinkPreview(
                title = track.title,
                artist = track.artist.takeIf { it.isNotEmpty() },
                // Spotify keeps the same cover in 640 and in 300 pixels, and the screen needs only a small one
                coverUrl = UrlResolver.extractMetaTag(html, "og:image")?.replace("/ab67616d0000b273", "/ab67616d00001e02"),
            )
        }

        private const val USER_AGENT = "curl/8.0"
    }
}
