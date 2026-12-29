package com.ghostrip.downloader.data

import android.content.Context
import android.content.Intent
import android.net.Uri
import org.json.JSONObject
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL

private const val REPO = "TomsoNtm/phazmo-converter"
private const val RELEASES_PAGE = "https://github.com/$REPO/releases"
private const val APK_ENDING = "android-arm64.apk"
private const val TIMEOUT_MS = 8_000
private const val MAX_NOTES = 6

/** A release of Phazmo on GitHub. */
data class AppUpdate(
    /** "v0.7.1", also what is remembered when the user skips it. */
    val tag: String,
    /** The APK itself, or the page of the release when there is none for this phone. */
    val url: String,
    /** Of the APK; 0 when [url] is a page. */
    val sizeBytes: Long,
    /** The first points of the list of changes, without Markdown. */
    val notes: List<String>,
) {
    val version: String get() = tag.removePrefix("v")

    companion object {
        /** The newest release, also when it is the installed one. Blocks. */
        fun fetchLatest(isArm64: Boolean): AppUpdate {
            val conn = URL("https://api.github.com/repos/$REPO/releases/latest").openConnection() as HttpURLConnection
            try {
                conn.connectTimeout = TIMEOUT_MS
                conn.readTimeout = TIMEOUT_MS
                conn.setRequestProperty("User-Agent", "Phazmo")
                conn.setRequestProperty("Accept", "application/vnd.github+json")
                if (conn.responseCode != 200) throw IOException("HTTP ${conn.responseCode}")
                return parseRelease(conn.inputStream.bufferedReader().use { it.readText() }, isArm64)
            } finally {
                conn.disconnect()
            }
        }
    }
}

/** Always a browser, never another app that handles links to GitHub. False when there is none. */
internal fun openInBrowser(context: Context, url: String): Boolean = runCatching {
    val anyWebsite = Intent(Intent.ACTION_VIEW, Uri.parse("https:")).addCategory(Intent.CATEGORY_BROWSABLE)
    val open = Intent(Intent.ACTION_VIEW, Uri.parse(url)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    open.selector = anyWebsite
    context.startActivity(open)
}.isSuccess

/** Throws JSONException when the text is not a release. */
internal fun parseRelease(json: String, isArm64: Boolean): AppUpdate {
    val release = JSONObject(json)
    val tag = release.getString("tag_name")
    val assets = release.optJSONArray("assets")
    val apk = (0 until (assets?.length() ?: 0))
        .mapNotNull { assets?.optJSONObject(it) }
        .firstOrNull { isArm64 && it.optString("name").endsWith(APK_ENDING) && isOurs(it.optString("browser_download_url")) }
    return AppUpdate(
        tag = tag,
        url = apk?.getString("browser_download_url") ?: release.optString("html_url").takeIf(::isOurs) ?: "$RELEASES_PAGE/latest",
        sizeBytes = apk?.optLong("size") ?: 0L,
        notes = if (release.isNull("body")) emptyList() else releaseNotes(release.optString("body")),
    )
}

/** Nothing else is ever offered as an update. */
private fun isOurs(url: String) = url.startsWith("$RELEASES_PAGE/")

private val POINT = Regex("""^\s*[-*•]\s+(.+)$""")
private val LINK = Regex("""\[([^\]]+)]\([^)]*\)""")
private val MARKS = Regex("""\*\*|__|`""")

private fun releaseNotes(body: String): List<String> = body.lineSequence()
    .mapNotNull { POINT.find(it)?.groupValues?.get(1) }
    .map { it.replace(LINK, "$1").replace(MARKS, "").trim() }
    .filter { it.isNotEmpty() }
    .take(MAX_NOTES)
    .toList()

private val VERSION = Regex("""^v?(\d{1,9})\.(\d{1,9})(?:\.(\d{1,9}))?(?:-([0-9A-Za-z.-]+))?(?:\+.*)?$""")

/** By the rules of semver.org. False when one of them is not a version. */
internal fun isNewerVersion(candidate: String, installed: String): Boolean {
    val new = VERSION.find(candidate.trim())?.groupValues ?: return false
    val old = VERSION.find(installed.trim())?.groupValues ?: return false
    for (part in 1..3) {
        val difference = (new[part].toIntOrNull() ?: 0).compareTo(old[part].toIntOrNull() ?: 0)
        if (difference != 0) return difference > 0
    }
    return comparePreRelease(new[4], old[4]) > 0
}

/** "beta.2" < "beta.10" < "" (the finished version) */
private fun comparePreRelease(a: String, b: String): Int {
    if (a.isEmpty() || b.isEmpty()) return b.length.compareTo(a.length)
    val left = a.split('.')
    val right = b.split('.')
    left.zip(right).forEach { (x, y) ->
        val xNumber = x.toLongOrNull()
        val yNumber = y.toLongOrNull()
        val difference = when {
            xNumber != null && yNumber != null -> xNumber.compareTo(yNumber)
            xNumber != null -> -1
            yNumber != null -> 1
            else -> x.compareTo(y)
        }
        if (difference != 0) return difference
    }
    return left.size.compareTo(right.size)
}
