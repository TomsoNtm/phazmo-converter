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
        val meta = UrlResolver.extractQueryFromHtml(html)
        assertEquals("M83 - Midnight City", meta?.displayTitle)
        assertEquals("M83 - Midnight City", meta?.searchTerms)
    }

    @Test
    fun fallsBackToOembedTitleWhenHtmlHasNoOgTags() {
        val meta = UrlResolver.extractQueryFromHtml("<html></html>", fallbackTitle = "Daft Punk - One More Time")
        assertEquals("Daft Punk - One More Time", meta?.displayTitle)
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
