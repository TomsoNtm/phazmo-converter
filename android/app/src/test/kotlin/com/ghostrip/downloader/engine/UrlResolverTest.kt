package com.ghostrip.downloader.engine

import com.ghostrip.downloader.data.AppPrefs
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class UrlResolverTest {
    @Test
    fun extractsUrlFromSharedText() {
        val shared = "Check out this track https://open.spotify.com/track/1cBxA123?si=xyz"
        assertEquals("https://open.spotify.com/track/1cBxA123?si=xyz", UrlResolver.extractUrl(shared))
        assertNull(UrlResolver.extractUrl("no links here"))
    }

    @Test
    fun detectsDrmCatalogUrls() {
        assertTrue(UrlResolver.isDrmCatalogUrl("https://open.spotify.com/track/123"))
        assertTrue(UrlResolver.isDrmCatalogUrl("https://spotify.link/abc"))
        assertTrue(UrlResolver.isDrmCatalogUrl("https://music.apple.com/pl/album/xyz"))
        assertFalse(UrlResolver.isDrmCatalogUrl("https://soundcloud.com/artist/track"))
        assertFalse(UrlResolver.isDrmCatalogUrl("https://youtu.be/dQw4w9WgXcQ"))
    }

    @Test
    fun buildsQueryFromSpotifyOpenGraphAndMusician() {
        val html = """
            <html><head>
            <meta property="og:title" content="Midnight City" />
            <meta name="music:musician_description" content="M83" />
            <meta property="og:description" content="M83 · Hurry Up, We're Dreaming · Song · 2011" />
            </head></html>
        """.trimIndent()
        val track = UrlResolver.parseCatalogHtml(html.replace("</head>", """<meta name="music:duration" content="241"/></head>"""))
        assertEquals(CatalogTrack("M83 - Midnight City", "M83", "Midnight City", 241.0), track)
        assertNull(UrlResolver.parseCatalogHtml(html)?.durationSec)
    }

    @Test
    fun readsOtherCatalogPages() {
        val deezer = """<meta property="og:title" content="One More Time"><meta property="og:description" content="Daft Punk - song - 2001">
            <meta name="twitter:audio:artist_name" content="Daft Punk"><meta property="music:duration" content="320">"""
        assertEquals(CatalogTrack("Daft Punk - One More Time", "Daft Punk", "One More Time", 320.0), UrlResolver.parseCatalogHtml(deezer))

        val tidal = """<meta property="og:description" content="Listen to One More Time on TIDAL"><meta property="og:title" content="Daft Punk - One More Time">"""
        assertEquals(CatalogTrack("Daft Punk - One More Time", "Daft Punk", "One More Time", null), UrlResolver.parseCatalogHtml(tidal))

        val apple = """<meta property="og:title" content="„Midnight City“ von M83 bei Apple Music">
            <script id=schema:song type="application/ld+json">
            {"@type":"MusicComposition","audio":{"name":"Midnight City","duration":"PT4M3S","byArtist":[{"name":"M83"}]}}
            </script>"""
        assertEquals(CatalogTrack("M83 - Midnight City", "M83", "Midnight City", 243.0), UrlResolver.parseCatalogHtml(apple))
    }

    @Test
    fun keepsApostrophesInTitles() {
        val value = "Don't Stop Me Now"
        assertEquals(value, UrlResolver.extractMetaTag("""<meta property="og:title" content="$value">""", "og:title"))
        assertEquals(value, UrlResolver.extractMetaTag("""<meta content="$value" property="og:title">""", "og:title"))
        assertEquals("""Say "Hi"""", UrlResolver.extractMetaTag("""<meta property='og:title' content='Say "Hi"'>""", "og:title"))
        assertEquals(
            "Second",
            UrlResolver.extractMetaTag("""<meta content="First" name="a"><meta content="Second" name="og:title">""", "og:title"),
        )
    }

    @Test
    fun readsIsoDurations() {
        assertEquals(243.0, UrlResolver.parseIsoDuration("PT4M3S"))
        assertEquals(3723.0, UrlResolver.parseIsoDuration("PT1H2M3S"))
        assertNull(UrlResolver.parseIsoDuration(""))
        assertNull(UrlResolver.parseIsoDuration("PT"))
    }

    @Test
    fun fallsBackToOembedTitleWhenHtmlHasNoOgTags() {
        val track = UrlResolver.parseCatalogHtml("<html></html>", fallbackTitle = "Levels - Radio Edit")
        assertEquals(CatalogTrack("Levels - Radio Edit", "", "Levels - Radio Edit", null), track)
        assertNull(UrlResolver.parseCatalogHtml("<html></html>"))
    }

    @Test
    fun readsYouTubeMusicSongs() {
        fun column(vararg runs: String) =
            """{"musicResponsiveListItemFlexColumnRenderer":{"text":{"runs":[${runs.joinToString(",") { """{"text":"$it"}""" }}]}}}"""
        val body = """{"contents":[{"musicResponsiveListItemRenderer":{"playlistItemData":{"videoId":"abc"},
            "flexColumns":[${column("Midnight ", "City")},${column("Utwór", " • ", "M83", " • ", "Album", " • ", "4:04")}]}},
            {"musicResponsiveListItemRenderer":{"flexColumns":[${column("An artist, not a song")}]}}]}"""
        assertEquals(
            listOf(MatchCandidate("https://music.youtube.com/watch?v=abc", "Midnight City", "M83", 244.0, isYtmSong = true)),
            UrlResolver.parseYouTubeMusicSongs(body),
        )
    }

    @Test
    fun readsYtDlpSearchLines() {
        val output = """
            some log line
            {"title":"Lucky","uploader":null,"channel":"Radiohead","duration":259.0,"view_count":10,"url":"https://y/1","webpage_url":null}
            {"title":"Live stream","uploader":"Somebody","duration":null,"url":"https://y/2"}
        """.trimIndent()
        assertEquals(
            listOf(
                MatchCandidate("https://y/1", "Lucky", "Radiohead", 259.0, viewCount = 10),
                MatchCandidate("https://y/2", "Live stream", "Somebody", null),
            ),
            UrlResolver.parseYtDlpSearch(output),
        )
    }

    @Test
    fun parsesTitleFromYtDlpDestinationLine() {
        val line = "[ExtractAudio] Destination: /data/user/0/com.ghostrip.downloader/cache/job/Artist - Track_Name.mp3"
        assertEquals("Artist - Track_Name", UrlResolver.parseTitleFromYtDlpLine(line))
    }

    @Test
    fun detectsClipboardSourceKey() {
        assertEquals("spotify", UrlResolver.detectSupportedSourceKey("https://open.spotify.com/track/abc"))
        assertEquals("youtube", UrlResolver.detectSupportedSourceKey("https://youtu.be/dQw4w9WgXcQ"))
        assertEquals("soundcloud", UrlResolver.detectSupportedSourceKey("https://soundcloud.com/a/b"))
        assertNull(UrlResolver.detectSupportedSourceKey("https://example.com/page"))
    }

    @Test
    fun tellsCollectionsFromSingleSongs() {
        for (url in listOf(
            "https://open.spotify.com/intl-pl/playlist/abc?si=1",
            "https://open.spotify.com/album/abc",
            "https://music.apple.com/pl/album/xyz/123",
            "https://tidal.com/browse/playlist/1",
            "https://www.deezer.com/en/album/1",
        )) assertTrue(url, UrlResolver.isCatalogCollectionUrl(url))
        for (url in listOf(
            "https://open.spotify.com/intl-pl/track/abc?si=1",
            "https://music.apple.com/pl/album/xyz/123?i=456",
            "https://music.apple.com/pl/song/xyz/456",
            "https://tidal.com/browse/album/1/track/2",
        )) assertFalse(url, UrlResolver.isCatalogCollectionUrl(url))
    }

    @Test
    fun keepsAppleSongIdWhenStrippingTracking() {
        assertEquals(
            "https://music.apple.com/pl/album/xyz/123?i=456",
            UrlResolver.stripTracking("https://music.apple.com/pl/album/xyz/123?i=456&uo=4"),
        )
        assertEquals("https://open.spotify.com/track/a", UrlResolver.stripTracking("https://open.spotify.com/track/a?si=x"))
    }

    @Test
    fun buildsYtDlpFilenameTemplate() {
        assertEquals(
            "%(artist,uploader,channel).60B - %(title).140B.%(ext)s",
            AppPrefs.buildYtDlpOutputTemplate("{artist} - {title}"),
        )
        assertEquals(
            "%(title).140B.%(ext)s",
            AppPrefs.buildYtDlpOutputTemplate("{title}"),
        )
    }
}
