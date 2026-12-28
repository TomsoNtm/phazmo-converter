package com.ghostrip.downloader.engine

import android.content.ContentValues
import android.content.Context
import android.media.MediaScannerConnection
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import androidx.documentfile.provider.DocumentFile
import com.ghostrip.downloader.R
import com.ghostrip.downloader.data.AppPrefs
import com.yausername.ffmpeg.FFmpeg
import com.yausername.youtubedl_android.YoutubeDL
import com.yausername.youtubedl_android.YoutubeDLRequest
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import java.io.File
import java.io.IOException

data class SavedTrack(
    val displayName: String,
    val uri: Uri?,
    val mimeType: String,
)

data class DownloadOutcome(
    val savedTracks: List<SavedTrack>,
)

class DownloaderEngine(private val appContext: Context) {
    private val prefs = AppPrefs(appContext)
    private val initMutex = Mutex()
    @Volatile
    private var initialized = false

    suspend fun ensureInitialized() = withContext(Dispatchers.IO) {
        if (initialized) return@withContext
        initMutex.withLock {
            if (initialized) return@withLock
            YoutubeDL.getInstance().init(appContext)
            FFmpeg.getInstance().init(appContext)
            initialized = true
        }
    }

    suspend fun updateYtDlp(): String = withContext(Dispatchers.IO) {
        ensureInitialized()
        val status = YoutubeDL.getInstance().updateYoutubeDL(appContext, YoutubeDL.UpdateChannel._STABLE)
        when (status) {
            YoutubeDL.UpdateStatus.DONE -> appContext.getString(R.string.ytdlp_updated)
            YoutubeDL.UpdateStatus.ALREADY_UP_TO_DATE -> appContext.getString(R.string.ytdlp_up_to_date)
            null -> appContext.getString(R.string.ytdlp_update_failed)
        }
    }

    suspend fun download(
        processId: String,
        rawUrl: String,
        format: AudioFormat,
        onStage: (String) -> Unit,
        onProgress: (Float) -> Unit,
        onTitle: (String) -> Unit,
        isCancelled: () -> Boolean,
    ): DownloadOutcome = withContext(Dispatchers.IO) {
        fun stopIfCancelled() {
            if (isCancelled()) throw CancellationException("Cancelled")
        }
        ensureInitialized()

        val cleanUrl = UrlResolver.extractUrl(rawUrl)
            ?: throw IllegalArgumentException("Invalid URL")

        val target = if (UrlResolver.isDrmCatalogUrl(cleanUrl)) {
            onStage(appContext.getString(R.string.stage_matching))
            val resolved = try {
                UrlResolver.resolveCatalogTrack(cleanUrl)
            } catch (_: CollectionLinkException) {
                throw IOException(appContext.getString(R.string.error_collection_link))
            } ?: throw IOException("Could not read metadata from this link")
            onTitle(resolved.displayTitle)
            resolved.targetUrlOrQuery
        } else {
            cleanUrl
        }
        stopIfCancelled()

        val stagingDir = File(appContext.cacheDir, "phazmo_$processId").apply {
            if (exists()) deleteRecursively()
            mkdirs()
        }

        try {
            onStage(appContext.getString(R.string.stage_downloading))
            val outputPattern = AppPrefs.buildYtDlpOutputTemplate(prefs.getFilenameTemplate())
            val request = YoutubeDLRequest(target).apply {
                addOption("-o", File(stagingDir, outputPattern).absolutePath)
                addOption("-f", format.formatSelector)
                addOption("-x")
                addOption("--audio-format", format.extension)
                addOption("--audio-quality", format.audioQuality)
                addOption("--embed-metadata")
                addOption("--embed-thumbnail")
                addOption("--convert-thumbnails", "jpg")
                addOption("--no-mtime")
                addOption("--windows-filenames")
                addOption("--no-playlist")
                addOption("--ignore-errors")
            }

            YoutubeDL.getInstance().execute(request, processId) { progress, _, line ->
                if (progress >= 0f) {
                    onProgress((progress / 100f).coerceIn(0f, 1f))
                }
                if (line.contains("[ExtractAudio]") || line.contains("[Metadata]") || line.contains("[EmbedThumbnail]")) {
                    onStage(appContext.getString(R.string.stage_converting))
                }
                UrlResolver.parseTitleFromYtDlpLine(line)?.let(onTitle)
            }

            stopIfCancelled()
            val produced = stagingDir.listFiles()
                ?.filter { it.isFile && it.extension.equals(format.extension, ignoreCase = true) }
                ?.ifEmpty {
                    stagingDir.listFiles()?.filter {
                        it.isFile && it.extension.lowercase() in setOf("mp3", "m4a", "flac", "opus", "ogg", "webm")
                    }.orEmpty()
                }
                .orEmpty()

            if (produced.isEmpty()) {
                throw IOException("No audio file produced")
            }

            onStage(appContext.getString(R.string.stage_saving))
            val savedTracks = produced.map { file ->
                stopIfCancelled()
                saveAudioFile(file, format)
            }
            DownloadOutcome(savedTracks = savedTracks)
        } finally {
            stagingDir.deleteRecursively()
        }
    }

    fun cancel(processId: String) {
        runCatching { YoutubeDL.getInstance().destroyProcessById(processId) }
    }

    private fun saveAudioFile(sourceFile: File, format: AudioFormat): SavedTrack {
        val displayName = sourceFile.name
        val mime = when (sourceFile.extension.lowercase()) {
            "mp3" -> "audio/mpeg"
            "m4a" -> "audio/mp4"
            "flac" -> "audio/flac"
            "opus", "ogg" -> "audio/ogg"
            else -> format.mimeType
        }

        // 1. Custom SAF folder if user selected one in Settings
        val customTreeUri = prefs.getCustomFolderUri()
        if (customTreeUri != null) {
            val treeDir = DocumentFile.fromTreeUri(appContext, customTreeUri)
            if (treeDir != null && treeDir.canWrite()) {
                val stem = displayName.substringBeforeLast('.', displayName)
                val targetDoc = treeDir.createFile(mime, stem)
                    ?: throw IOException("Could not create file in selected folder")
                appContext.contentResolver.openOutputStream(targetDoc.uri)?.use { out ->
                    sourceFile.inputStream().use { it.copyTo(out) }
                } ?: throw IOException("Could not write to selected folder")
                return SavedTrack(
                    displayName = targetDoc.name ?: displayName,
                    uri = targetDoc.uri,
                    mimeType = mime,
                )
            }
        }

        // 2. Default MediaStore Music/Phazmo (indexed automatically on API 29+)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            val resolver = appContext.contentResolver
            val values = ContentValues().apply {
                put(MediaStore.Audio.Media.DISPLAY_NAME, displayName)
                put(MediaStore.Audio.Media.MIME_TYPE, mime)
                put(MediaStore.Audio.Media.RELATIVE_PATH, "${Environment.DIRECTORY_MUSIC}/Phazmo")
                put(MediaStore.Audio.Media.IS_PENDING, 1)
            }
            val uri = resolver.insert(MediaStore.Audio.Media.EXTERNAL_CONTENT_URI, values)
                ?: throw IOException("MediaStore insert failed")

            try {
                resolver.openOutputStream(uri)?.use { out ->
                    sourceFile.inputStream().use { it.copyTo(out) }
                } ?: throw IOException("Could not open MediaStore stream")

                values.clear()
                values.put(MediaStore.Audio.Media.IS_PENDING, 0)
                resolver.update(uri, values, null, null)
            } catch (t: Throwable) {
                resolver.delete(uri, null, null)
                throw t
            }
            return SavedTrack(displayName = displayName, uri = uri, mimeType = mime)
        } else {
            @Suppress("DEPRECATION")
            val musicDir = File(
                Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_MUSIC),
                "Phazmo",
            ).apply { mkdirs() }
            val dest = uniqueFile(musicDir, displayName)
            sourceFile.copyTo(dest, overwrite = false)
            MediaScannerConnection.scanFile(appContext, arrayOf(dest.absolutePath), arrayOf(mime), null)
            return SavedTrack(displayName = dest.name, uri = Uri.fromFile(dest), mimeType = mime)
        }
    }

    private fun uniqueFile(dir: File, name: String): File {
        var candidate = File(dir, name)
        if (!candidate.exists()) return candidate
        val stem = name.substringBeforeLast('.', name)
        val ext = name.substringAfterLast('.', "")
        var i = 1
        while (candidate.exists()) {
            candidate = File(dir, if (ext.isEmpty()) "${stem}_$i" else "${stem}_$i.$ext")
            i++
        }
        return candidate
    }
}
