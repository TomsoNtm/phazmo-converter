package com.ghostrip.downloader.engine

import com.ghostrip.downloader.data.AppPrefs
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.Reader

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
    fun readsAllArtistsOfAYouTubeMusicSong() {
        fun link(text: String, page: String) = """{"text":"$text","navigationEndpoint":{"browseEndpoint":{"browseId":"$page"}}}"""
        fun column(runs: String) = """{"musicResponsiveListItemFlexColumnRenderer":{"text":{"runs":[$runs]}}}"""
        val details = listOf(link("Daft Punk", "UC1"), """{"text":" oraz "}""", link("Nile Rodgers", "UC2"), """{"text":" • "}""", link("Random Access Memories", "MPREb_1"), """{"text":"6:10"}""")
        val body = """{"musicResponsiveListItemRenderer":{"playlistItemData":{"videoId":"abc"},
            "flexColumns":[${column("""{"text":"Get Lucky"}""")},${column(details.joinToString(","))}]}}"""
        val song = UrlResolver.parseYouTubeMusicSongs(body).single()
        assertEquals(listOf("Daft Punk", "Daft Punk, Nile Rodgers", 370.0), listOf(song.uploader, song.artists, song.durationSec))
    }

    @Test
    fun readsYtDlpSearchLines() {
        val output = """
            some log line
            {"title":"Lucky","uploader":null,"channel":"Radiohead","duration":259.0,"view_count":10,"description":"Provided to YouTube by XL","url":"https://y/1","webpage_url":null}
            {"title":"Live stream","uploader":"Somebody","duration":null,"url":"https://y/2"}
        """.trimIndent()
        assertEquals(
            listOf(
                MatchCandidate("https://y/1", "Lucky", "Radiohead", 259.0, viewCount = 10, description = "Provided to YouTube by XL"),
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

    private fun embedPage(entity: String) =
        """<html><body><script id="__NEXT_DATA__" type="application/json">{"props":{"pageProps":{"state":{"data":{"entity":$entity}}}}}</script></body></html>"""

    @Test
    fun readsTheSongsOfASpotifyList() {
        val nbsp = '\u00a0'
        val page = embedPage(
            """{"type":"playlist","name":"Road trip","subtitle":"Spotify","trackList":[
              {"uri":"spotify:track:aaa","title":"BbY WOW","subtitle":"KAROL G,${nbsp}Judeline","duration":225834},
              {"uri":"spotify:episode:eee","title":"A podcast","subtitle":"Somebody","duration":1000},
              {"uri":"spotify:track:bbb","title":"The Chain","subtitle":"Fleetwood Mac","duration":0},
              {"uri":"spotify:track:aaa","title":"BbY WOW","subtitle":"KAROL G","duration":225834},
              {"uri":"spotify:track:ccc","title":"","subtitle":"Nobody"}]}""",
        )
        val list = UrlResolver.parseSpotifyEmbed(page)!!
        assertEquals("Road trip", list.name)
        assertEquals(5, list.listedCount)
        assertEquals(
            listOf(
                SpotifyEntry("aaa", CatalogTrack("KAROL G, Judeline - BbY WOW", "KAROL G, Judeline", "BbY WOW", 225.834)),
                SpotifyEntry("bbb", CatalogTrack("Fleetwood Mac - The Chain", "Fleetwood Mac", "The Chain", null)),
            ),
            list.entries,
        )
        assertFalse(list.isCut)
    }

    @Test
    fun knowsAPageWithoutAList() {
        assertNull(UrlResolver.parseSpotifyEmbed("<html></html>"))
        assertNull(UrlResolver.parseSpotifyEmbed(embedPage("""{"type":"track","name":"One song"}""")))
        assertNull(UrlResolver.parseSpotifyEmbed(embedPage("null")))
        assertEquals(emptyList<SpotifyEntry>(), UrlResolver.parseSpotifyEmbed(embedPage("""{"trackList":[]}"""))!!.entries)
    }

    @Test
    fun readsTheFullLengthOfASpotifyList() {
        assertEquals(200, UrlResolver.parseSpotifySongCount("""<meta name="music:song_count" content="200"/>"""))
        assertEquals(
            118,
            UrlResolver.parseSpotifySongCount("""<meta property="og:description" content="Pitbull · Album · 2012 · 118 songs"/>"""),
        )
        assertNull(UrlResolver.parseSpotifySongCount("""<meta property="og:description" content="The hottest 50."/>"""))
    }

    @Test
    fun knowsWhichSpotifyLinksAreLists() {
        assertEquals("playlist" to "37i9dQ", UrlResolver.spotifyCollectionRef("https://open.spotify.com/playlist/37i9dQ?si=1"))
        assertEquals("album" to "4aaw", UrlResolver.spotifyCollectionRef("https://open.spotify.com/intl-pl/album/4aaw"))
        assertEquals("playlist" to "abc", UrlResolver.spotifyCollectionRef("https://open.spotify.com/user/someone/playlist/abc"))
        for (url in listOf(
            "https://open.spotify.com/track/abc",
            "https://open.spotify.com/artist/abc",
            "https://open.spotify.com/show/abc",
            "https://music.apple.com/pl/album/xyz/123",
            "https://youtube.com/playlist?list=abc",
        )) assertNull(url, UrlResolver.spotifyCollectionRef(url))
    }

    @Test
    fun readsAPageOfALongSpotifyPlaylist() {
        val page = UrlResolver.parseSpotifyPage(
            """{"data":{"playlistV2":{"content":{"totalCount":10000,"items":[
              {"itemV2":{"data":{"uri":"spotify:track:aaa","name":"Under Pressure","trackDuration":{"totalMilliseconds":248440},
                "artists":{"items":[{"profile":{"name":"Queen"}},{"profile":{"name":"David Bowie"}}]}}}},
              {"itemV2":{"data":{"uri":"spotify:episode:eee","name":"A podcast"}}},
              {"itemV2":{"data":{"__typename":"NotFound"}}}]}}}}""",
        )!!
        assertEquals(10_000, page.totalCount)
        assertEquals(3, page.rowCount)
        assertEquals(
            listOf(
                SpotifyEntry("aaa", CatalogTrack("Queen, David Bowie - Under Pressure", "Queen, David Bowie", "Under Pressure", 248.44)),
            ),
            page.entries,
        )
        assertNull(UrlResolver.parseSpotifyPage("""{"errors":[{"message":"no"}]}"""))
        assertNull(UrlResolver.parseSpotifyPage("<html>"))
    }

    @Test
    fun findsWhatOpensTheRestOfASpotifyList() {
        val list = UrlResolver.parseSpotifyEmbed(
            """<script id="__NEXT_DATA__" type="application/json">{"props":{"pageProps":{"state":{
              "settings":{"session":{"accessToken":"BQabc"}},
              "data":{"entity":{"name":"Mix","trackList":[],"coverArt":{"sources":[{"url":"https://i.scdn.co/image/x"}]}}}}}}}</script>""",
        )!!
        assertEquals("BQabc", list.accessToken)
        assertEquals("https://i.scdn.co/image/x", list.coverUrl)
    }

    @Test
    fun knowsAYouTubePlaylist() {
        assertEquals("PLabc_-1", UrlResolver.youtubePlaylistId("https://www.youtube.com/playlist?list=PLabc_-1&si=x"))
        assertEquals("OLAK5", UrlResolver.youtubePlaylistId("https://music.youtube.com/playlist?si=x&list=OLAK5"))
        // The song that was opened from a list, not all of the list
        assertNull(UrlResolver.youtubePlaylistId("https://www.youtube.com/watch?v=abc&list=PLabc"))
        assertNull(UrlResolver.youtubePlaylistId("https://youtu.be/abc?list=PLabc"))
    }

    @Test
    fun readsTheSongsOfAYouTubePlaylist() {
        val list = UrlResolver.parseYouTubeList(
            """
            WARNING: something
            {"id": "one", "title": "Queen - Bohemian Rhapsody", "uploader": "Queen Official", "channel": null, "playlist_title": "Rock"}
            {"id": "two", "title": "The Chain", "uploader": null, "channel": "Fleetwood Mac - Topic", "playlist_title": "Rock"}
            {"id": "gone", "title": "[Deleted video]", "uploader": null, "channel": null, "playlist_title": "Rock"}
            {"id": "one", "title": "Queen - Bohemian Rhapsody", "uploader": "Queen Official", "channel": null, "playlist_title": "Rock"}
            """.trimIndent(),
        )!!
        assertEquals("Rock", list.name)
        assertEquals(
            listOf(
                ListItem("youtube one", "Queen - Bohemian Rhapsody", url = "https://www.youtube.com/watch?v=one"),
                ListItem("youtube two", "Fleetwood Mac - The Chain", url = "https://www.youtube.com/watch?v=two"),
            ),
            list.items,
        )
        assertNull(UrlResolver.parseYouTubeList(""))
    }

    @Test
    fun knowsASetOfAnotherSite() {
        assertTrue(UrlResolver.isTrackSet("https://soundcloud.com/a/sets/b"))
        assertTrue(UrlResolver.isTrackSet("https://a.bandcamp.com/album/b"))
        assertFalse(UrlResolver.isTrackSet("https://soundcloud.com/a/b"))
    }

    @Test
    fun stopsReadingAnEndlessPage() {
        var given = 0
        val endless = object : Reader() {
            override fun read(buffer: CharArray, offset: Int, length: Int): Int {
                buffer.fill('a', offset, offset + length)
                given += length
                return length
            }

            override fun close() = Unit
        }
        assertEquals(20_000, UrlResolver.readUpTo(endless, 20_000).length)
        assertEquals(20_000, given)
        assertEquals("abc", UrlResolver.readUpTo("abc".reader(), 20_000))
    }
}
