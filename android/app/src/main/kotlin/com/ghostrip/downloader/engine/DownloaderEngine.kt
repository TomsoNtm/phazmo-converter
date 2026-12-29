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
import com.yausername.youtubedl_android.YoutubeDLException
import com.yausername.youtubedl_android.YoutubeDLRequest
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import java.io.File
import java.io.IOException
import java.util.concurrent.ConcurrentHashMap

data class SavedTrack(
    val displayName: String,
    val uri: Uri?,
    val mimeType: String,
    /** Name of the folder the file is really in. */
    val folderName: String,
    /** The chosen folder could not be used, so the file went to the default one. */
    val folderUnavailable: Boolean,
    val sizeBytes: Long,
)

data class DownloadOutcome(
    val savedTracks: List<SavedTrack>,
    val failedCount: Int = 0,
    /** Files the phone already had. */
    val skippedCount: Int = 0,
    /** Why the rest is missing, when only a part was saved. */
    val error: Throwable? = null,
    /** Songs of a list with no safe match on YouTube; they are not counted in [failedCount]. */
    val notFoundCount: Int = 0,
    /** Set when the list is longer than what can be read from it. */
    val listLimit: ListLimit? = null,
)

/** [total] is null when the real length is not known. */
data class ListLimit(val taken: Int, val total: Int?)

/** Nothing on YouTube is surely the wanted song. */
class NoSafeMatchException(val query: String) : Exception("No safe match")

class DownloaderEngine(private val appContext: Context) {
    private val prefs = AppPrefs(appContext)
    private val initMutex = Mutex()

    /** Held by whoever uses the yt-dlp file, so an update never replaces it under a running download. */
    private val ytDlpMutex = Mutex()
    @Volatile
    private var initialized = false

    /** The Beam transfers that run now, by job id. */
    private val beamSignals = ConcurrentHashMap<String, BeamCancelSignal>()

    init {
        // There is one engine per process, so what lies here now was left by a process that Android has ended
        appContext.cacheDir.listFiles { file -> file.name.startsWith(STAGING_PREFIX) || file.name.startsWith(BEAM_PREFIX) }
            ?.forEach { it.deleteRecursively() }
    }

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
        ytDlpMutex.withLock {
            val status = try {
                YoutubeDL.getInstance().updateYoutubeDL(appContext, YoutubeDL.UpdateChannel._STABLE)
            } catch (e: Exception) {
                // The library puts the built-in file back but keeps the old version name, which would block the next update
                if (readYtDlpVersionName() != YoutubeDL.getInstance().version(appContext)) forgetUpdate()
                throw e
            }
            when (status) {
                YoutubeDL.UpdateStatus.DONE -> appContext.getString(R.string.ytdlp_updated)
                YoutubeDL.UpdateStatus.ALREADY_UP_TO_DATE -> appContext.getString(R.string.ytdlp_up_to_date)
                null -> appContext.getString(R.string.ytdlp_update_failed)
            }
        }
    }

    /** Goes back to the yt-dlp that came with the app. */
    suspend fun restoreBuiltInYtDlp(): String = withContext(Dispatchers.IO) {
        ensureInitialized()
        ytDlpMutex.withLock {
            ytDlpFile().delete()
            forgetUpdate()
            YoutubeDL.getInstance().init_ytdlp(appContext, ytDlpFile().parentFile!!)
            appContext.getString(R.string.ytdlp_restored)
        }
    }

    suspend fun ytDlpVersion(): EngineVersion? = withContext(Dispatchers.IO) {
        ensureInitialized()
        readYtDlpVersionName()?.let { name ->
            EngineVersion(
                name = name,
                ageDays = EngineVersion.ageDays(name, System.currentTimeMillis()),
                isUpdated = YoutubeDL.getInstance().version(appContext) != null,
            )
        }
    }

    private fun ytDlpFile() =
        File(appContext.noBackupFilesDir, "${YoutubeDL.baseName}/${YoutubeDL.ytdlpDirName}/${YoutubeDL.ytdlpBin}")

    private fun readYtDlpVersionName(): String? =
        runCatching { ytDlpFile().inputStream().use(EngineVersion::readName) }.getOrNull()

    /** Clears the version name youtubedl-android keeps after an update. */
    private fun forgetUpdate() {
        appContext.getSharedPreferences("youtubedl-android", Context.MODE_PRIVATE).edit()
            .remove("dlpVersion")
            .remove("dlpVersionName")
            .commit()
    }

    /**
     * Downloads one link, which may be a playlist. Every track is saved as soon as it is ready, so one dead
     * track, a cancel or a crash never loses the finished ones.
     * [alreadySaved] holds the ids reported by [onSaved] in an earlier try; those tracks are skipped.
     */
    suspend fun download(
        processId: String,
        rawUrl: String,
        format: AudioFormat,
        alreadySaved: List<String>,
        onStage: (String) -> Unit,
        onProgress: (Float) -> Unit,
        onTitle: (String) -> Unit,
        onSaved: (archiveId: String) -> Unit,
        isCancelled: () -> Boolean,
    ): DownloadOutcome = withContext(Dispatchers.IO) {
        ensureInitialized()
        ytDlpMutex.withLock {
            runDownload(processId, rawUrl, format, alreadySaved, onStage, onProgress, onTitle, onSaved, isCancelled)
        }
    }

    private suspend fun runDownload(
        processId: String,
        rawUrl: String,
        format: AudioFormat,
        alreadySaved: List<String>,
        onStage: (String) -> Unit,
        onProgress: (Float) -> Unit,
        onTitle: (String) -> Unit,
        onSaved: (archiveId: String) -> Unit,
        isCancelled: () -> Boolean,
    ): DownloadOutcome {
        fun stopIfCancelled() {
            if (isCancelled()) throw CancellationException("Cancelled")
        }
        stopIfCancelled()

        val cleanUrl = UrlResolver.extractUrl(rawUrl)
            ?.let(UrlResolver::expandShortLink)
            ?: throw IllegalArgumentException("Invalid URL")

        UrlResolver.spotifyCollectionRef(cleanUrl)?.let { (kind, id) ->
            return downloadCollection(
                processId, kind, id, format, alreadySaved, onStage, onProgress, onTitle, onSaved, isCancelled,
            )
        }

        val target = if (UrlResolver.isDrmCatalogUrl(cleanUrl)) {
            onStage(appContext.getString(R.string.stage_matching))
            val track = readCatalogTrack(cleanUrl)
            onTitle(track.displayTitle)
            stopIfCancelled()
            findOnYouTube(track, processId).url
        } else {
            cleanUrl
        }
        stopIfCancelled()

        val stagingDir = stagingDir(processId)
        try {
            onStage(appContext.getString(R.string.stage_downloading))
            val result = fetchAndSave(
                processId, target, format, stagingDir, alreadySaved, onStage, onProgress, onTitle, onSaved, isCancelled,
            )
            val saved = result.saved
            if (saved.isEmpty()) stopIfCancelled()
            if (isCancelled()) return DownloadOutcome(savedTracks = saved)
            val error = result.saveError ?: result.failure
            if (saved.isEmpty()) {
                if (error != null) throw error
                if (alreadySaved.isEmpty()) throw IOException(appContext.getString(R.string.error_no_file))
            }
            return DownloadOutcome(
                savedTracks = saved,
                failedCount = if (error == null) 0 else YtDlpErrors.countErrors(error.message.orEmpty()).coerceAtLeast(1),
                error = error,
            )
        } finally {
            stagingDir.deleteRecursively()
        }
    }

    /**
     * Downloads a Spotify playlist or album song by song. A song that cannot be found or downloaded is counted
     * and the next one goes on. [onSaved] reports "spotify:<id>", so a new try skips the search as well.
     */
    private suspend fun downloadCollection(
        processId: String,
        kind: String,
        collectionId: String,
        format: AudioFormat,
        alreadySaved: List<String>,
        onStage: (String) -> Unit,
        onProgress: (Float) -> Unit,
        onTitle: (String) -> Unit,
        onSaved: (archiveId: String) -> Unit,
        isCancelled: () -> Boolean,
    ): DownloadOutcome {
        onStage(appContext.getString(R.string.stage_reading_list))
        val collection = UrlResolver.readSpotifyCollection(kind, collectionId)
            ?: throw IOException(appContext.getString(R.string.error_read_link))
        if (collection.entries.isEmpty()) throw IOException(appContext.getString(R.string.error_collection_empty))
        onTitle(collection.name)

        val entries = collection.entries
        val saved = mutableListOf<SavedTrack>()
        var failed = 0
        var notFound = 0
        var done = 0
        var networkFailuresInARow = 0
        var error: Throwable? = null
        val stagingDir = stagingDir(processId)
        try {
            for ((index, entry) in entries.withIndex()) {
                if (isCancelled()) break
                val archiveId = "spotify:${entry.id}"
                if (archiveId in alreadySaved) {
                    done++
                    continue
                }
                fun report(fraction: Float) = onProgress((index + fraction) / entries.size)

                var problem: Throwable? = null
                var stop = false
                try {
                    onStage(appContext.getString(R.string.stage_matching_item, index + 1, entries.size))
                    report(0f)
                    val match = findOnYouTube(entry.track, processId)
                    if (isCancelled()) break
                    val stage = appContext.getString(R.string.stage_downloading_item, index + 1, entries.size)
                    onStage(stage)
                    val trackDir = File(stagingDir, index.toString()).apply { mkdirs() }
                    val result = fetchAndSave(
                        processId, match.url, format, trackDir, emptyList(),
                        onStage = { onStage(stage) },
                        onProgress = ::report,
                        onTitle = {},
                        onSaved = { onSaved(archiveId) },
                        isCancelled = isCancelled,
                    )
                    saved += result.saved
                    trackDir.deleteRecursively()
                    // The phone cannot take the file, so it could not take the next one either
                    stop = result.saveError != null
                    problem = result.saveError ?: result.failure?.takeIf { result.saved.isEmpty() }
                    if (problem == null && result.saved.isEmpty() && !isCancelled()) {
                        problem = IOException(appContext.getString(R.string.error_no_file))
                    }
                    if (problem == null) networkFailuresInARow = 0
                } catch (_: NoSafeMatchException) {
                    notFound++
                    networkFailuresInARow = 0
                } catch (_: CancellationException) {
                    break
                } catch (e: Exception) {
                    problem = e
                }
                if (isCancelled()) break
                done++

                if (problem != null) {
                    failed++
                    val kindOfProblem = YtDlpErrors.classify(problem.message.orEmpty())
                    networkFailuresInARow = if (kindOfProblem == ErrorKind.NETWORK) networkFailuresInARow + 1 else 0
                    // A network problem stays the reason, because it is the one a new try can solve
                    if (error == null || kindOfProblem == ErrorKind.NETWORK) error = problem
                    // One song may time out on its own, two in a row mean the connection is gone
                    if (stop || kindOfProblem in STOPS_A_LIST || networkFailuresInARow >= 2) {
                        failed += entries.drop(index + 1).count { "spotify:${it.id}" !in alreadySaved }
                        break
                    }
                }
            }
        } finally {
            stagingDir.deleteRecursively()
        }

        if (saved.isEmpty()) {
            if (isCancelled()) throw CancellationException("Cancelled")
            error?.let { throw it }
            if (notFound > 0 && notFound == done) throw IOException(appContext.getString(R.string.error_collection_no_match))
        }
        return DownloadOutcome(
            savedTracks = saved,
            failedCount = if (isCancelled()) 0 else failed,
            error = error.takeUnless { isCancelled() },
            notFoundCount = notFound,
            listLimit = if (collection.isCut) ListLimit(collection.listedCount, collection.totalCount) else null,
        )
    }

    private fun stagingDir(processId: String) = File(appContext.cacheDir, STAGING_PREFIX + processId).apply {
        if (exists()) deleteRecursively()
        mkdirs()
    }

    private class FetchResult(
        val saved: List<SavedTrack>,
        /** The phone could not store a finished file. */
        val saveError: Throwable?,
        /** What yt-dlp reported. */
        val failure: Throwable?,
    )

    /** One yt-dlp run, repeated once after a refused session. Saves every file as soon as it is ready. */
    private suspend fun fetchAndSave(
        processId: String,
        target: String,
        format: AudioFormat,
        stagingDir: File,
        alreadySaved: List<String>,
        onStage: (String) -> Unit,
        onProgress: (Float) -> Unit,
        onTitle: (String) -> Unit,
        onSaved: (archiveId: String) -> Unit,
        isCancelled: () -> Boolean,
    ): FetchResult {
        val finishedList = File(stagingDir, "finished.txt")
        val archive = File(stagingDir, "archive.txt").apply { writeText(alreadySaved.joinToString("") { "$it\n" }) }
        val finished = FinishedFiles(finishedList)
        val saved = mutableListOf<SavedTrack>()
        var saveError: Throwable? = null

        // Runs on the yt-dlp reader thread, where an exception would crash the app
        fun saveFinished() {
            if (saveError != null) return
            try {
                for ((archiveId, file) in finished.takeNew()) {
                    if (!file.isFile) continue
                    saved += saveAudioFile(file, file.name)
                    onSaved(archiveId)
                    file.parentFile?.deleteRecursively()
                }
            } catch (e: Exception) {
                saveError = e
                cancel(processId)
            }
        }

        fun runYtDlp(quick: Boolean): Throwable? {
            val request = audioRequest(target, format, stagingDir, archive, finishedList)
            if (quick) request.addOption("--extractor-args", QUICK_YOUTUBE_CLIENT)
            return try {
                YoutubeDL.getInstance().execute(request, processId) { progress, _, line ->
                    // A cancel that came before the process had started
                    if (isCancelled()) cancel(processId)
                    saveFinished()
                    if (progress >= 0f) {
                        onProgress((progress / 100f).coerceIn(0f, 1f))
                    }
                    if (line.contains("[ExtractAudio]") || line.contains("[Metadata]") || line.contains("[EmbedThumbnail]")) {
                        onStage(appContext.getString(R.string.stage_converting))
                    }
                    UrlResolver.parseTitleFromYtDlpLine(line)?.let(onTitle)
                }
                null
            } catch (_: YoutubeDL.CanceledException) {
                null
            } catch (e: YoutubeDLException) {
                e
            }
        }

        val isYouTube = UrlResolver.detectSupportedSourceKey(target) == "youtube"
        var failure = runYtDlp(quick = isYouTube)
        saveFinished()
        if (failure != null && isYouTube && saveError == null && !isCancelled() &&
            YtDlpErrors.classify(failure.message.orEmpty()) in WORTH_ALL_CLIENTS
        ) {
            failure = runYtDlp(quick = false)
            saveFinished()
        }
        if (failure != null && saveError == null && !isCancelled() &&
            YtDlpErrors.isRejectedSession(failure.message.orEmpty())
        ) {
            onStage(appContext.getString(R.string.stage_retrying))
            delay(REJECTED_SESSION_PAUSE_MS)
            if (!isCancelled()) {
                failure = runYtDlp(quick = false)
                saveFinished()
            }
        }
        return FetchResult(saved, saveError, failure)
    }

    private fun readCatalogTrack(url: String): CatalogTrack = try {
        UrlResolver.readCatalogTrack(url)
    } catch (_: CollectionLinkException) {
        throw IOException(appContext.getString(R.string.error_collection_link))
    } ?: throw IOException(appContext.getString(R.string.error_read_link))

    private fun audioRequest(target: String, format: AudioFormat, stagingDir: File, archive: File, finishedList: File) =
        YoutubeDLRequest(target).apply {
            // Own folder per track: two tracks of a playlist may have the same name
            val name = AppPrefs.buildYtDlpOutputTemplate(prefs.getFilenameTemplate())
            addOption("-o", File(stagingDir, "%(autonumber)s/$name").absolutePath)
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
            addOption("--download-archive", archive.absolutePath)
            addCommands(listOf("--print-to-file", FinishedFiles.PRINT_TEMPLATE, finishedList.absolutePath))
        }

    private fun findOnYouTube(track: CatalogTrack, processId: String): MatchCandidate {
        val query = "${TrackMatcher.primaryArtist(track.artist)} ${track.title}".trim()
        var candidates = UrlResolver.searchYouTubeMusic(query)
        var best = TrackMatcher.pickSafe(candidates, track.artist, track.title, track.durationSec)
        if (best == null || !TrackMatcher.isRightLength(best, track.durationSec)) {
            try {
                candidates = candidates + searchYouTube(query, processId)
            } catch (e: YoutubeDLException) {
                if (best == null) throw e
            }
            best = TrackMatcher.pickSafe(candidates, track.artist, track.title, track.durationSec)
        }
        return best ?: throw NoSafeMatchException(query)
    }

    private fun searchYouTube(query: String, processId: String): List<MatchCandidate> {
        val request = YoutubeDLRequest("ytsearch8:$query").apply {
            addOption("--flat-playlist")
            addOption("--dump-json")
        }
        val response = try {
            YoutubeDL.getInstance().execute(request, processId)
        } catch (_: YoutubeDL.CanceledException) {
            throw CancellationException("Cancelled")
        }
        return UrlResolver.parseYtDlpSearch(response.out)
    }

    /** Copies the [chosen] files the PC shares with Beam, or all of them when null, that the phone does not have yet. */
    suspend fun receiveFromPc(
        jobId: String,
        address: BeamAddress,
        /** The [BeamFile.downloadPath] of each. */
        chosen: List<String>?,
        onProgress: (fileNumber: Int, fileCount: Int, fraction: Float) -> Unit,
        isCancelled: () -> Boolean,
    ): DownloadOutcome = withContext(Dispatchers.IO) {
        val signal = BeamCancelSignal()
        beamSignals[jobId] = signal
        try {
            // A cancel that came before the signal was there
            if (isCancelled()) signal.cancel()
            receiveFiles(jobId, address, chosen?.toSet(), signal, onProgress, isCancelled)
        } finally {
            beamSignals.remove(jobId, signal)
        }
    }

    private fun receiveFiles(
        jobId: String,
        address: BeamAddress,
        chosen: Set<String>?,
        signal: BeamCancelSignal,
        onProgress: (fileNumber: Int, fileCount: Int, fraction: Float) -> Unit,
        isCancelled: () -> Boolean,
    ): DownloadOutcome {
        val files = try {
            BeamClient.fetchManifest(address, signal).filter { chosen == null || it.downloadPath in chosen }
        } catch (e: IOException) {
            if (isCancelled()) throw CancellationException("Cancelled")
            throw e
        }
        val savedNamesBySize = BeamClient.namesBySize(prefs.loadLibraryTracks())
            .mapValues { it.value.toMutableList() }
            .toMutableMap()
        val totalBytes = files.sumOf { it.sizeBytes }.coerceAtLeast(1L)
        val tempFile = File(appContext.cacheDir, BEAM_PREFIX + jobId)
        val saved = mutableListOf<SavedTrack>()
        var skipped = 0
        var failed = 0
        var error: Throwable? = null
        var doneBytes = 0L
        try {
            for ((index, file) in files.withIndex()) {
                if (isCancelled()) break
                fun report(fileBytes: Long) =
                    onProgress(index + 1, files.size, ((doneBytes + fileBytes).toFloat() / totalBytes).coerceIn(0f, 1f))

                val name = file.filename
                if (name == null) {
                    failed++
                } else if (BeamClient.isAlreadySaved(name, file.sizeBytes, savedNamesBySize)) {
                    skipped++
                } else {
                    report(0L)
                    try {
                        BeamClient.download(address, file, tempFile, isCancelled = isCancelled, signal = signal, onBytes = ::report)
                        saved += saveAudioFile(tempFile, name)
                        savedNamesBySize.getOrPut(file.sizeBytes) { mutableListOf() } += name
                    } catch (e: BeamHttpException) {
                        // Only this file is gone from the PC
                        failed++
                        error = e
                    }
                }
                doneBytes += file.sizeBytes
            }
        } catch (e: Exception) {
            if (!isCancelled()) {
                if (saved.isEmpty()) throw e
                failed = files.size - saved.size - skipped
                error = e
            }
        } finally {
            tempFile.delete()
        }
        if (isCancelled() && saved.isEmpty()) throw CancellationException("Cancelled")
        if (saved.isEmpty() && skipped == 0) throw error ?: IOException(appContext.getString(R.string.error_no_file))
        return DownloadOutcome(savedTracks = saved, failedCount = failed, skippedCount = skipped, error = error)
    }

    fun cancel(processId: String) {
        beamSignals[processId]?.cancel()
        runCatching { YoutubeDL.getInstance().destroyProcessById(processId) }
    }

    private fun saveAudioFile(sourceFile: File, displayName: String): SavedTrack {
        val mime = AppPrefs.audioMime(displayName) ?: "audio/*"

        // 1. Custom SAF folder if user selected one in Settings
        val customTreeUri = prefs.getCustomFolderUri()
        if (customTreeUri != null) {
            val treeDir = DocumentFile.fromTreeUri(appContext, customTreeUri)
            if (treeDir != null && treeDir.canWrite()) {
                val stem = displayName.substringBeforeLast('.', displayName)
                val targetDoc = treeDir.createFile(mime, stem)
                    ?: throw IOException("Could not create file in selected folder")
                try {
                    appContext.contentResolver.openOutputStream(targetDoc.uri)?.use { out ->
                        sourceFile.inputStream().use { it.copyTo(out) }
                    } ?: throw IOException("Could not write to selected folder")
                } catch (t: Throwable) {
                    // Never leave a cut off track in the library
                    runCatching { targetDoc.delete() }
                    throw t
                }
                return SavedTrack(
                    displayName = targetDoc.name ?: displayName,
                    uri = targetDoc.uri,
                    mimeType = mime,
                    folderName = prefs.getCustomFolderLabel() ?: AppPrefs.DEFAULT_FOLDER,
                    folderUnavailable = false,
                    sizeBytes = sourceFile.length(),
                )
            }
        }
        val folderUnavailable = customTreeUri != null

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
            return SavedTrack(displayName, uri, mime, AppPrefs.DEFAULT_FOLDER, folderUnavailable, sourceFile.length())
        } else {
            @Suppress("DEPRECATION")
            val musicDir = File(
                Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_MUSIC),
                "Phazmo",
            ).apply { mkdirs() }
            val dest = uniqueFile(musicDir, displayName)
            try {
                sourceFile.copyTo(dest, overwrite = false)
            } catch (t: Throwable) {
                dest.delete()
                throw t
            }
            MediaScannerConnection.scanFile(appContext, arrayOf(dest.absolutePath), arrayOf(mime), null)
            return SavedTrack(dest.name, Uri.fromFile(dest), mime, AppPrefs.DEFAULT_FOLDER, folderUnavailable, sourceFile.length())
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

    private companion object {
        const val REJECTED_SESSION_PAUSE_MS = 3_000L

        /**
         * The client the PC uses too. It needs no JavaScript, which takes a phone about 17 seconds per track.
         * A yt-dlp that does not know the name goes on with its own clients.
         */
        const val QUICK_YOUTUBE_CLIENT = "youtube:player_client=visionos"

        /** Failures of that client which another one may not have. */
        val WORTH_ALL_CLIENTS = setOf(ErrorKind.FORBIDDEN, ErrorKind.OUTDATED, ErrorKind.UNAVAILABLE, ErrorKind.OTHER)

        const val STAGING_PREFIX = "phazmo_"
        const val BEAM_PREFIX = "beam_"

        /** Problems the next song of a list would run into as well. */
        val STOPS_A_LIST = setOf(ErrorKind.NO_SPACE, ErrorKind.BOT_CHECK, ErrorKind.RATE_LIMIT)
    }
}
