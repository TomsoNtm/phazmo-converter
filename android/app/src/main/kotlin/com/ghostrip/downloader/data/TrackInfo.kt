package com.ghostrip.downloader.data

import android.content.Context
import android.graphics.BitmapFactory
import android.media.MediaMetadataRetriever
import android.net.Uri
import android.util.LruCache
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import com.ghostrip.downloader.engine.BeamAddress
import com.ghostrip.downloader.engine.BeamClient
import com.ghostrip.downloader.engine.BeamFile
import com.ghostrip.downloader.engine.BeamMediaSource
import java.io.File
import java.util.concurrent.ConcurrentHashMap
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject

/** What the screen shows for a saved file. */
data class TrackInfo(
    val title: String,
    val artist: String?,
    val album: String? = null,
    val albumArtist: String? = null,
    val trackNumber: Int? = null,
    /** 0 while it is not known. */
    val durationMs: Long = 0L,
)

/** The same with a small cover, for a file that is still on the PC. */
class TrackPreview(val info: TrackInfo, val cover: ImageBitmap?)

/** Reads the tags and covers of saved files and keeps them in memory, so that scrolling does not open the files again. */
object TrackTags {
    private const val THUMBNAIL_PX = 160
    private const val TILE_PX = 480
    private const val COVER_PX = 1024

    /** Remembers a file without a cover too. */
    private class Cover(val bitmap: ImageBitmap?)

    private val infos = ConcurrentHashMap<String, TrackInfo>()
    private val thumbnails = LruCache<String, Cover>(160)
    private val tiles = LruCache<String, Cover>(24)
    private val covers = LruCache<String, Cover>(3)
    private val previews = LruCache<String, TrackPreview>(100)

    @OptIn(ExperimentalCoroutinesApi::class)
    private val io = Dispatchers.IO.limitedParallelism(3)

    /** What the user has corrected, by the address of the file. Kept up to date by [LibraryStore]; the screens watch it too. */
    internal var edits: Map<String, SongEdit> by mutableStateOf(emptyMap())

    private fun TrackInfo.edited(uri: Uri): TrackInfo =
        if (edits.isEmpty()) this else edits[uri.toString()]?.let { copy(title = it.title, artist = it.artist.ifBlank { null }) } ?: this

    /** The size tells a file that was saved again under the same address from the old one. */
    private fun key(uri: Uri, sizeBytes: Long) = "$uri|$sizeBytes"

    fun cachedInfo(uri: Uri, sizeBytes: Long): TrackInfo? = infos[key(uri, sizeBytes)]?.edited(uri)

    private fun previewKey(address: BeamAddress, file: BeamFile) = "${address.url}|${file.downloadPath}|${file.sizeBytes}"

    fun cachedPreview(address: BeamAddress, file: BeamFile): TrackPreview? = previews.get(previewKey(address, file))

    /** Null when the PC does not answer or the file cannot be read. */
    suspend fun preview(address: BeamAddress, file: BeamFile): TrackPreview? {
        val key = previewKey(address, file)
        previews.get(key)?.let { return it }
        return withContext(io) {
            readTags({ it.setDataSource(BeamMediaSource(file) { first, last -> BeamClient.readPart(address, file, first, last) }) }) {
                TrackPreview(it.trackInfo(file.filename.orEmpty()), it.embeddedPicture?.let { bytes -> decode(bytes, THUMBNAIL_PX) })
            }?.also { previews.put(key, it) }
        }
    }

    suspend fun info(context: Context, uri: Uri, sizeBytes: Long, fileName: String): TrackInfo {
        cachedInfo(uri, sizeBytes)?.let { return it }
        return withContext(io) {
            val tags = readFile(context, uri) { it.trackInfo(fileName) }
            (tags?.also { infos[key(uri, sizeBytes)] = it } ?: trackInfo(null, null, fileName)).edited(uri)
        }
    }

    /**
     * Reads the tags of all [tracks] whose tags the media index does not know, e.g. from a chosen folder, and calls
     * [onProgress] after every part. The answers are kept on disk: opening thousands of files takes a while.
     */
    suspend fun readAll(context: Context, tracks: List<LibraryTrackItem>, onProgress: () -> Unit) = withContext(io) {
        val file = File(context.cacheDir, "tags.json")
        val wanted = tracks.filter { it.indexed == null }
        if (wanted.isEmpty()) return@withContext
        if (infos.isEmpty()) {
            runCatching { decodeTags(file.readText()) }.getOrNull()?.forEach { (key, info) -> infos.putIfAbsent(key, info) }
            onProgress()
        }
        val missing = wanted.filter { !infos.containsKey(key(it.uri, it.sizeBytes)) }
        if (missing.isEmpty()) return@withContext
        missing.chunked(READ_AT_ONCE).forEach { part ->
            coroutineScope {
                part.forEach { track -> launch { info(context, track.uri, track.sizeBytes, track.displayName) } }
            }
            onProgress()
        }
        val keys = wanted.mapTo(HashSet()) { key(it.uri, it.sizeBytes) }
        runCatching { file.writeText(encodeTags(infos.filterKeys { it in keys })) }
    }

    /** The tags without the corrections of the user; the file name stands in until the file is read. */
    internal fun tagsOf(track: LibraryTrackItem): TrackInfo =
        track.indexed ?: infos[key(track.uri, track.sizeBytes)] ?: trackInfo(null, null, track.displayName)

    fun cachedCover(uri: Uri, sizeBytes: Long, large: Boolean): ImageBitmap? =
        cache(large).get(key(uri, sizeBytes))?.bitmap

    suspend fun cover(context: Context, uri: Uri, sizeBytes: Long, large: Boolean): ImageBitmap? =
        read(context, uri, sizeBytes, cache(large), if (large) COVER_PX else THUMBNAIL_PX)

    fun cachedTile(uri: Uri, sizeBytes: Long): ImageBitmap? = tiles.get(key(uri, sizeBytes))?.bitmap

    /** For the big pictures of albums and playlists, between the size of a row and of the full player. */
    suspend fun tile(context: Context, uri: Uri, sizeBytes: Long): ImageBitmap? = read(context, uri, sizeBytes, tiles, TILE_PX)

    private suspend fun read(context: Context, uri: Uri, sizeBytes: Long, cache: LruCache<String, Cover>, maxPx: Int): ImageBitmap? {
        val key = key(uri, sizeBytes)
        cache.get(key)?.let { return it.bitmap }
        return withContext(io) {
            readFile(context, uri) { Cover(it.embeddedPicture?.let { bytes -> decode(bytes, maxPx) }) }?.also { cache.put(key, it) }?.bitmap
        }
    }

    private fun cache(large: Boolean) = if (large) covers else thumbnails

    private fun MediaMetadataRetriever.trackInfo(fileName: String) = trackInfo(
        title = extractMetadata(MediaMetadataRetriever.METADATA_KEY_TITLE),
        artist = extractMetadata(MediaMetadataRetriever.METADATA_KEY_ARTIST)
            ?: extractMetadata(MediaMetadataRetriever.METADATA_KEY_ALBUMARTIST),
        fileName = fileName,
    ).copy(
        album = extractMetadata(MediaMetadataRetriever.METADATA_KEY_ALBUM)?.trim()?.takeIf { it.isNotEmpty() },
        albumArtist = extractMetadata(MediaMetadataRetriever.METADATA_KEY_ALBUMARTIST)?.trim()?.takeIf { it.isNotEmpty() },
        trackNumber = trackNumber(
            extractMetadata(MediaMetadataRetriever.METADATA_KEY_CD_TRACK_NUMBER),
            extractMetadata(MediaMetadataRetriever.METADATA_KEY_DISC_NUMBER),
        ),
        durationMs = extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION)?.toLongOrNull() ?: 0L,
    )

    private fun <T : Any> readFile(context: Context, uri: Uri, read: (MediaMetadataRetriever) -> T): T? =
        readTags({ it.setDataSource(context, uri) }, read)

    private fun <T : Any> readTags(open: (MediaMetadataRetriever) -> Unit, read: (MediaMetadataRetriever) -> T): T? = runCatching {
        val retriever = MediaMetadataRetriever()
        try {
            open(retriever)
            read(retriever)
        } finally {
            retriever.release()
        }
    }.getOrNull()

    internal fun decode(bytes: ByteArray, maxPx: Int): ImageBitmap? {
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

/** "3/12" on the second disc is 2003, as the media index of Android counts too. */
internal fun trackNumber(track: String?, disc: String?): Int? {
    fun first(text: String?) = text?.substringBefore('/')?.trim()?.toIntOrNull()?.takeIf { it > 0 }
    val number = first(track) ?: return null
    return if (number < DISC) (first(disc) ?: 1) * DISC + number else number
}

private const val DISC = 1000
private const val READ_AT_ONCE = 60

internal fun encodeTags(tags: Map<String, TrackInfo>): String = JSONArray(
    tags.map { (key, info) ->
        JSONArray(listOf(key, info.title, info.artist, info.album, info.albumArtist, info.trackNumber, info.durationMs).map { it ?: JSONObject.NULL })
    },
).toString()

internal fun decodeTags(json: String): Map<String, TrackInfo> {
    val rows = JSONArray(json)
    return (0 until rows.length()).associate { i ->
        val row = rows.getJSONArray(i)
        fun text(column: Int) = if (row.isNull(column)) null else row.getString(column)
        row.getString(0) to TrackInfo(row.getString(1), text(2), text(3), text(4), if (row.isNull(5)) null else row.getInt(5), row.getLong(6))
    }
}
