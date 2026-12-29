package com.ghostrip.downloader.data

import android.content.Context
import android.graphics.BitmapFactory
import android.media.MediaMetadataRetriever
import android.net.Uri
import android.util.LruCache
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.withContext
import java.text.Normalizer

/** What the screen shows for a saved file. */
data class TrackInfo(val title: String, val artist: String?)

/** Reads the tags and covers of saved files and keeps them in memory, so that scrolling does not open the files again. */
object TrackTags {
    private const val THUMBNAIL_PX = 160
    private const val COVER_PX = 1024

    /** Remembers a file without a cover too. */
    private class Cover(val bitmap: ImageBitmap?)

    private val infos = LruCache<String, TrackInfo>(2_000)
    private val thumbnails = LruCache<String, Cover>(64)
    private val covers = LruCache<String, Cover>(3)

    @OptIn(ExperimentalCoroutinesApi::class)
    private val io = Dispatchers.IO.limitedParallelism(3)

    /** The size tells a file that was saved again under the same address from the old one. */
    private fun key(uri: Uri, sizeBytes: Long) = "$uri|$sizeBytes"

    fun cachedInfo(uri: Uri, sizeBytes: Long): TrackInfo? = infos.get(key(uri, sizeBytes))

    suspend fun info(context: Context, uri: Uri, sizeBytes: Long, fileName: String): TrackInfo {
        cachedInfo(uri, sizeBytes)?.let { return it }
        return withContext(io) {
            val tags = readFile(context, uri) {
                trackInfo(
                    title = it.extractMetadata(MediaMetadataRetriever.METADATA_KEY_TITLE),
                    artist = it.extractMetadata(MediaMetadataRetriever.METADATA_KEY_ARTIST)
                        ?: it.extractMetadata(MediaMetadataRetriever.METADATA_KEY_ALBUMARTIST),
                    fileName = fileName,
                )
            }
            tags?.also { infos.put(key(uri, sizeBytes), it) } ?: trackInfo(null, null, fileName)
        }
    }

    fun cachedCover(uri: Uri, sizeBytes: Long, large: Boolean): ImageBitmap? =
        cache(large).get(key(uri, sizeBytes))?.bitmap

    suspend fun cover(context: Context, uri: Uri, sizeBytes: Long, large: Boolean): ImageBitmap? {
        val key = key(uri, sizeBytes)
        cache(large).get(key)?.let { return it.bitmap }
        return withContext(io) {
            readFile(context, uri) { Cover(it.embeddedPicture?.let { bytes -> decode(bytes, if (large) COVER_PX else THUMBNAIL_PX) }) }
                ?.also { cache(large).put(key, it) }
                ?.bitmap
        }
    }

    private fun cache(large: Boolean) = if (large) covers else thumbnails

    private fun <T : Any> readFile(context: Context, uri: Uri, read: (MediaMetadataRetriever) -> T): T? = runCatching {
        val retriever = MediaMetadataRetriever()
        try {
            retriever.setDataSource(context, uri)
            read(retriever)
        } finally {
            retriever.release()
        }
    }.getOrNull()

    private fun decode(bytes: ByteArray, maxPx: Int): ImageBitmap? {
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
        val longest = maxOf(bounds.outWidth, bounds.outHeight)
        var sample = 1
        while (longest / sample > maxPx) sample *= 2
        val options = BitmapFactory.Options().apply { inSampleSize = sample }
        return BitmapFactory.decodeByteArray(bytes, 0, bytes.size, options)?.asImageBitmap()
    }
}

/** The tags, or the name of the file when there is no title in it. */
internal fun trackInfo(title: String?, artist: String?, fileName: String): TrackInfo {
    val cleanArtist = artist?.trim()?.takeIf { it.isNotEmpty() }
    val cleanTitle = title?.trim()?.takeIf { it.isNotEmpty() }
    return if (cleanTitle != null) TrackInfo(cleanTitle, cleanArtist) else TrackInfo(readableFileName(fileName), cleanArtist)
}

internal fun readableFileName(name: String): String =
    name.substringBeforeLast('.', name).replace('_', ' ').replace(Regex("\\s+"), " ").trim().ifEmpty { name }

/** "8.2 MB" with the decimal sign of the phone's language, or nothing when the size is not known. */
internal fun formatMegabytes(bytes: Long): String = if (bytes > 0) String.format("%.1f MB", bytes / (1024f * 1024f)) else ""

/** "MP3 · 8.2 MB" */
internal fun fileLabel(fileName: String, sizeBytes: Long): String =
    listOf(fileName.substringAfterLast('.', "").uppercase(), formatMegabytes(sizeBytes)).filter { it.isNotEmpty() }.joinToString(" · ")

private val ACCENTS = Regex("\\p{Mn}+")

private fun fold(text: String): String =
    Normalizer.normalize(text.lowercase().replace('ł', 'l'), Normalizer.Form.NFD).replace(ACCENTS, "")

/** Every word of the query has to be somewhere in the title, the artist or the file name; accents do not matter. */
internal fun matchesSearch(query: String, info: TrackInfo?, fileName: String): Boolean {
    val text = fold("${info?.title.orEmpty()} ${info?.artist.orEmpty()} ${readableFileName(fileName)}")
    return fold(query).split(' ').all { it in text }
}
