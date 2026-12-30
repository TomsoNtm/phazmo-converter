package com.ghostrip.downloader.engine

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class LinkPreviewTest {
    @Test
    fun readsYouTubeAndSoundCloud() {
        assertEquals(
            LinkPreview("Bohemian Rhapsody", "Queen", "https://i.ytimg.com/vi/x/hqdefault.jpg"),
            LinkPreview.parseOEmbed(
                """{"title":"Bohemian Rhapsody","author_name":"Queen - Topic","thumbnail_url":"https://i.ytimg.com/vi/x/hqdefault.jpg"}""",
            ),
        )
        assertEquals(
            LinkPreview("Stand by Me", "Forss"),
            LinkPreview.parseOEmbed("""{"title":"Stand by Me by Forss","author_name":"Forss","thumbnail_url":null}"""),
        )
        assertNull(LinkPreview.parseOEmbed("Unauthorized"))
        assertNull(LinkPreview.parseOEmbed("""{"title":""}"""))
    }

    @Test
    fun readsASpotifySongWithASmallCover() {
        val preview = LinkPreview.parseCatalog(
            """<meta property="og:title" content="The Chain"/><meta property="og:description" content="Fleetwood Mac · Rumours · Song · 1977"/>
               <meta property="og:image" content="https://i.scdn.co/image/ab67616d0000b273abc"/>""",
        )
        assertEquals(LinkPreview("The Chain", "Fleetwood Mac", "https://i.scdn.co/image/ab67616d00001e02abc"), preview)
        assertEquals("Fleetwood Mac - The Chain", preview!!.fullTitle)
        assertNull(LinkPreview.parseCatalog("<html></html>"))
    }

    @Test
    fun readsBandcamp() {
        assertEquals(
            LinkPreview("Song, by the sea", "Some Artist"),
            LinkPreview.parseBandcamp("""<meta property="og:title" content="Song, by the sea, by Some Artist">"""),
        )
        assertEquals(LinkPreview("Only a title"), LinkPreview.parseBandcamp("""<meta property="og:title" content="Only a title">"""))
    }
}
