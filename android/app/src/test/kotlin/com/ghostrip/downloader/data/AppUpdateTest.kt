package com.ghostrip.downloader.data

import org.json.JSONException
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class AppUpdateTest {
    private val page = "https://github.com/TomsoNtm/phazmo-converter/releases/tag/v0.7.1"
    private val apk = "https://github.com/TomsoNtm/phazmo-converter/releases/download/v0.7.1/Phazmo_0.7.1_android-arm64.apk"

    private fun release(apkUrl: String = apk, body: String = "\"\"") = """
        {"tag_name":"v0.7.1","html_url":"$page","body":$body,"assets":[
          {"name":"Phazmo_0.7.1_x64-setup.exe","size":1,"browser_download_url":"https://github.com/TomsoNtm/phazmo-converter/releases/download/v0.7.1/x.exe"},
          {"name":"Phazmo_0.7.1_android-arm64.apk","size":55416006,"browser_download_url":"$apkUrl"}]}
    """

    @Test
    fun comparesNumbersNotText() {
        assertTrue(isNewerVersion("v0.7.1", "0.7.0"))
        assertTrue(isNewerVersion("v0.10.0", "0.9.9"))
        assertTrue(isNewerVersion("1.0", "0.99.99"))
        assertFalse(isNewerVersion("v0.7.0", "0.7.0"))
        assertFalse(isNewerVersion("v0.7", "0.7.0"))
        assertFalse(isNewerVersion("v0.6.9", "0.7.0"))
    }

    @Test
    fun aFinishedVersionIsNewerThanItsPreReleases() {
        assertTrue(isNewerVersion("0.8.0", "0.8.0-beta.1"))
        assertFalse(isNewerVersion("0.8.0-beta.1", "0.8.0"))
        assertTrue(isNewerVersion("0.8.0-beta.10", "0.8.0-beta.2"))
        assertTrue(isNewerVersion("0.8.0-rc.1", "0.8.0-beta.2"))
        assertTrue(isNewerVersion("0.8.0-beta.1", "0.8.0-beta"))
        assertFalse(isNewerVersion("0.8.0+build.5", "0.8.0"))
    }

    @Test
    fun somethingElseIsNeverNewer() {
        assertFalse(isNewerVersion("nightly", "0.7.0"))
        assertFalse(isNewerVersion("", "0.7.0"))
        assertFalse(isNewerVersion("v9.9.9", "dev"))
    }

    @Test
    fun findsTheApk() {
        val update = parseRelease(release(), isArm64 = true)
        assertEquals("v0.7.1", update.tag)
        assertEquals("0.7.1", update.version)
        assertEquals(apk, update.url)
        assertEquals(55416006L, update.sizeBytes)
    }

    @Test
    fun opensThePageWithoutAnApkForThePhone() {
        val otherPhone = parseRelease(release(), isArm64 = false)
        assertEquals(page, otherPhone.url)
        assertEquals(0L, otherPhone.sizeBytes)
        assertEquals(page, parseRelease("""{"tag_name":"v0.7.1","html_url":"$page"}""", isArm64 = true).url)
    }

    @Test
    fun ignoresAddressesFromElsewhere() {
        assertEquals(page, parseRelease(release(apkUrl = "https://example.com/Phazmo_android-arm64.apk"), isArm64 = true).url)
        assertEquals(
            "https://github.com/TomsoNtm/phazmo-converter/releases/latest",
            parseRelease("""{"tag_name":"v0.7.1","html_url":"https://example.com"}""", isArm64 = true).url,
        )
    }

    @Test
    fun takesOnlyThePointsFromTheNotes() {
        val body = """"### Which file?\n| File | Pick |\n|---|---|\n- **Faster** `Beam`\r\n* See [the guide](https://x.y)\n\n**Full Changelog**: https://x.y""""
        assertEquals(listOf("Faster Beam", "See the guide"), parseRelease(release(body = body), isArm64 = true).notes)
        assertEquals(emptyList<String>(), parseRelease(release(body = "null"), isArm64 = true).notes)
    }

    @Test
    fun refusesAnythingButARelease() {
        assertThrows(JSONException::class.java) { parseRelease("<html>", isArm64 = true) }
        assertThrows(JSONException::class.java) { parseRelease("""{"message":"Not Found"}""", isArm64 = true) }
    }
}
