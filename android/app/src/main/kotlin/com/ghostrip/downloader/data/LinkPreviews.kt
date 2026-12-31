package com.ghostrip.downloader.data

import android.util.LruCache
import androidx.compose.ui.graphics.ImageBitmap
import com.ghostrip.downloader.engine.LinkPreview
import com.ghostrip.downloader.engine.UrlResolver
import java.io.ByteArrayOutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.ConcurrentHashMap
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.withContext

/** The titles and covers of links, kept in memory: the main screen, the share sheet and the queue ask for the same ones. */
object LinkPreviews {
    private const val COVER_PX = 160
    private const val MAX_COVER_BYTES = 3_000_000

    // Its own scope, so that a closed screen does not stop what the queue is waiting for too
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val previews = LruCache<String, LinkPreview>(100)
    private val covers = LruCache<String, ImageBitmap>(64)
    private val running = ConcurrentHashMap<String, Deferred<LinkPreview?>>()

    private fun key(rawUrl: String) = UrlResolver.extractUrl(rawUrl) ?: rawUrl

    fun cached(rawUrl: String): LinkPreview? = previews.get(key(rawUrl))

    /** For a link whose title is known without asking its site. */
    fun remember(rawUrl: String, preview: LinkPreview) {
        previews.put(key(rawUrl), preview)
    }

    /** Null when the site does not answer; the next call asks again. */
    suspend fun load(rawUrl: String): LinkPreview? {
        val url = key(rawUrl)
        previews.get(url)?.let { return it }
        return running.computeIfAbsent(url) {
            scope.async {
                try {
                    runCatching { LinkPreview.read(url) }.getOrNull()?.also { previews.put(url, it) }
                } finally {
                    running.remove(url)
                }
            }
        }.await()
    }

    fun cachedCover(coverUrl: String): ImageBitmap? = covers.get(coverUrl)

    suspend fun cover(coverUrl: String): ImageBitmap? {
        covers.get(coverUrl)?.let { return it }
        return withContext(Dispatchers.IO) {
            runCatching { fetchImage(coverUrl) }.getOrNull()
                ?.let { TrackTags.decode(it, COVER_PX) }
                ?.also { covers.put(coverUrl, it) }
        }
    }

    private fun fetchImage(url: String): ByteArray? {
        if (!url.startsWith("https://")) return null
        val conn = (URL(url).openConnection() as HttpURLConnection).apply {
            connectTimeout = 8_000
            readTimeout = 8_000
        }
        try {
            if (conn.responseCode !in 200..299 || conn.contentLength > MAX_COVER_BYTES) return null
            return conn.inputStream.use { input ->
                val out = ByteArrayOutputStream()
                val buffer = ByteArray(16 * 1024)
                while (true) {
                    val read = input.read(buffer)
                    if (read < 0) break
                    out.write(buffer, 0, read)
                    if (out.size() > MAX_COVER_BYTES) return null
                }
                out.toByteArray()
            }
        } finally {
            conn.disconnect()
        }
    }
}
