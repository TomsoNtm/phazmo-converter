package com.ghostrip.downloader.engine

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class YtDlpErrorsTest {
    private val oldVersion = "WARNING: Your yt-dlp version (2025.11.12) is older than 90 days!\n         It is strongly recommended to update.\n"

    @Test
    fun readsTheErrorBelowTheWarnings() {
        val report = oldVersion + "ERROR: [youtube] dQw4w9WgXcQ: Something odd; please report this issue on  https://github.com/yt-dlp"
        assertEquals("Something odd", YtDlpErrors.readable(report))
        assertEquals("Java text", YtDlpErrors.readable("Java text"))
        assertEquals("", YtDlpErrors.readable(oldVersion.lines().first()))
    }

    @Test
    fun namesCommonErrors() {
        for ((line, kind) in listOf(
            "[youtube] dQw4w9WgXcQ: Sign in to confirm you’re not a bot. Use --cookies" to ErrorKind.BOT_CHECK,
            "[youtube] dQw4w9WgXcQ: Sign in to confirm your age. This video may be inappropriate for some users." to ErrorKind.AGE,
            "[youtube] dQw4w9WgXcQ: Private video. Sign in if you've been granted access" to ErrorKind.PRIVATE,
            "[youtube] dQw4w9WgXcQ: Video unavailable. The uploader has not made this video available in your country" to ErrorKind.GEO,
            "[youtube] dQw4w9WgXcQ: Video unavailable" to ErrorKind.UNAVAILABLE,
            "[youtube] dQw4w9WgXcQ: Requested format is not available" to ErrorKind.OUTDATED,
            "unable to download video data: HTTP Error 403: Forbidden" to ErrorKind.FORBIDDEN,
            "Unable to download webpage: HTTP Error 429: Too Many Requests" to ErrorKind.RATE_LIMIT,
            "Unable to download webpage: [Errno 7] Failed to resolve 'www.youtube.com'" to ErrorKind.NETWORK,
            "unable to write data: [Errno 28] No space left on device" to ErrorKind.NO_SPACE,
            "Unsupported URL: https://example.com" to ErrorKind.UNSUPPORTED,
        )) assertEquals(line, kind, YtDlpErrors.classify("${oldVersion}ERROR: $line"))
        assertEquals(ErrorKind.NO_SPACE, YtDlpErrors.classify("write failed: ENOSPC (No space left on device)"))
        // A warning is not the reason
        assertEquals(ErrorKind.OTHER, YtDlpErrors.classify("WARNING: HTTP Error 403: Forbidden. Retrying\nERROR: Something odd"))
    }

    @Test
    fun retriesOnlyARejectedSession() {
        val rejected = "ERROR: unable to download video data: HTTP Error 403: Forbidden"
        assertTrue(YtDlpErrors.isRejectedSession(rejected))
        assertFalse(YtDlpErrors.isRejectedSession("$rejected\nERROR: [youtube] a: Sign in to confirm you're not a bot"))
        assertFalse(YtDlpErrors.isRejectedSession("ERROR: [youtube] dQw4w9WgXcQ: Private video"))
    }

    @Test
    fun countsFailedTracksAndOffersAnUpdateForYouTubeOnly() {
        val report = "${oldVersion}ERROR: [youtube] aaaaaaaaaaa: Private video\nERROR: [youtube] bbbbbbbbbbb: Unable to extract nsig"
        assertEquals(2, YtDlpErrors.countErrors(report))
        assertTrue(YtDlpErrors.mayNeedUpdate(report))
        assertFalse(YtDlpErrors.mayNeedUpdate("ERROR: [youtube] aaaaaaaaaaa: Private video"))
        assertFalse(YtDlpErrors.mayNeedUpdate("ERROR: [soundcloud] 123456: Unable to extract"))
    }
}
