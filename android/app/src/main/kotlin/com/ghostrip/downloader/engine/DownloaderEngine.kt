package com.ghostrip.downloader.engine

import android.content.ContentValues
import android.content.Context
import android.media.MediaScannerConnection
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.os.SystemClock
import android.provider.MediaStore
import android.util.Log
import androidx.documentfile.provider.DocumentFile
import com.ghostrip.downloader.R
import com.ghostrip.downloader.data.AppPrefs
import com.ghostrip.downloader.data.Lyrics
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

/** What a download tells about itself while it runs. */
class DownloadEvents(
    val onStage: (String) -> Unit,
    val onProgress: (Float) -> Unit,
    val onTitle: (String) -> Unit,
    /** A list has this many songs. */
    val onTotal: (Int) -> Unit,
    /** The song of a list that is worked on now. */
    val onItem: (title: String) -> Unit,
    val onSaved: (archiveId: String) -> Unit,
    /** This song of a list is not on YouTube, so a later run does not have to look for it. */
    val onNotFound: (archiveId: String) -> Unit,
    val isCancelled: () -> Boolean,
)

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
     * [alreadySaved] holds the ids reported by [DownloadEvents.onSaved] in an earlier try, [notFound] those of
     * [DownloadEvents.onNotFound]; both are skipped. [isCareful] makes the pauses in a list longer.
     */
    suspend fun download(
        processId: String,
        rawUrl: String,
        format: AudioFormat,
        alreadySaved: List<String>,
        notFound: Set<String>,
        isCareful: Boolean,
        events: DownloadEvents,
    ): DownloadOutcome = withContext(Dispatchers.IO) {
        ensureInitialized()
        ytDlpMutex.withLock {
            events.stopIfCancelled()
            val cleanUrl = UrlResolver.extractUrl(rawUrl)
                ?.let(UrlResolver::expandShortLink)
                ?: throw IllegalArgumentException("Invalid URL")
            val list = readList(cleanUrl, processId, events)
            if (list != null) {
                downloadList(processId, list, format, alreadySaved.toSet(), notFound, isCareful, events)
            } else {
                downloadLink(processId, cleanUrl, format, alreadySaved, events)
            }
        }
    }

    private fun DownloadEvents.stopIfCancelled() {
        if (isCancelled()) throw CancellationException("Cancelled")
    }

    /** One yt-dlp run for a song, or for a list of a site other than YouTube. */
    private suspend fun downloadLink(
        processId: String,
        cleanUrl: String,
        format: AudioFormat,
        alreadySaved: List<String>,
        events: DownloadEvents,
    ): DownloadOutcome {
        val target = if (UrlResolver.isDrmCatalogUrl(cleanUrl)) {
            events.onStage(appContext.getString(R.string.stage_matching))
            val track = readCatalogTrack(cleanUrl)
            events.onTitle(track.displayTitle)
            events.stopIfCancelled()
            findOnYouTube(track, processId).url
        } else {
            cleanUrl
        }
        events.stopIfCancelled()

        val stagingDir = stagingDir(processId)
        try {
            events.onStage(appContext.getString(R.string.stage_downloading))
            val result = fetchAndSave(
                processId, target, format, stagingDir, alreadySaved,
                onStage = events.onStage,
                onProgress = events.onProgress,
                onTitle = { title ->
                    events.onTitle(title)
                    if (UrlResolver.isTrackSet(target)) events.onItem(title)
                },
                onSaved = events.onSaved,
                isCancelled = events.isCancelled,
            )
            val saved = result.saved
            if (saved.isEmpty()) events.stopIfCancelled()
            if (events.isCancelled()) return DownloadOutcome(savedTracks = saved)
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

    /** The songs behind a Spotify or YouTube list; null for any other link. */
    private suspend fun readList(url: String, processId: String, events: DownloadEvents): TrackList? {
        val spotify = UrlResolver.spotifyCollectionRef(url)
        val youtube = UrlResolver.youtubePlaylistId(url)
        if (spotify == null && youtube == null) return null
        events.onStage(appContext.getString(R.string.stage_reading_list))
        val list = if (spotify != null) {
            readSpotifyList(spotify.first, spotify.second, events)
        } else {
            readYouTubeList("https://www.youtube.com/playlist?list=$youtube", processId)
        } ?: throw IOException(appContext.getString(R.string.error_read_link))
        events.stopIfCancelled()
        if (list.items.isEmpty()) throw IOException(appContext.getString(R.string.error_collection_empty))
        events.onTitle(list.name)
        events.onTotal(list.items.size)
        return list
    }

    private suspend fun readSpotifyList(kind: String, id: String, events: DownloadEvents): TrackList? {
        val collection = UrlResolver.readSpotifyCollection(kind, id) { read, total ->
            events.onStage(appContext.getString(R.string.stage_reading_list_part, read, total))
        } ?: return null
        return TrackList(
            name = collection.name,
            items = collection.entries.map { ListItem("spotify:${it.id}", it.track.displayTitle, track = it.track) },
            limit = if (collection.isCut) ListLimit(collection.listedCount, collection.totalCount) else null,
        )
    }

    private fun readYouTubeList(url: String, processId: String): TrackList? {
        val request = YoutubeDLRequest(url).apply {
            addOption("--flat-playlist")
            addCommands(listOf("--print", UrlResolver.YOUTUBE_LIST_FIELDS))
        }
        val response = try {
            YoutubeDL.getInstance().execute(request, processId)
        } catch (_: YoutubeDL.CanceledException) {
            throw CancellationException("Cancelled")
        }
        return UrlResolver.parseYouTubeList(response.out)
    }

    /**
     * Downloads a list song by song, with a pause in between: YouTube takes a phone that asks without a break
     * for a bot. [DownloadEvents.onSaved] reports the id of the list item, so a new try skips the search as well.
     */
    private suspend fun downloadList(
        processId: String,
        list: TrackList,
        format: AudioFormat,
        alreadySaved: Set<String>,
        notFound: Set<String>,
        isCareful: Boolean,
        events: DownloadEvents,
    ): DownloadOutcome {
        val count = list.items.size
        val numbers = list.items.withIndex().associate { (index, item) -> item.archiveId to index + 1 }
        val saved = mutableListOf<SavedTrack>()
        var settled = 0
        val stagingDir = stagingDir(processId)

        suspend fun fetch(item: ListItem): ItemResult {
            val number = numbers.getValue(item.archiveId)
            fun report(fraction: Float) = events.onProgress((settled + fraction) / count)

            events.onItem(item.title)
            report(0f)
            val target = item.url ?: try {
                events.onStage(appContext.getString(R.string.stage_matching_item, number, count))
                findOnYouTube(item.track!!, processId).url
            } catch (e: NoSafeMatchException) {
                events.onNotFound(item.archiveId)
                throw e
            }
            events.stopIfCancelled()
            val stage = appContext.getString(R.string.stage_downloading_item, number, count)
            events.onStage(stage)
            val trackDir = File(stagingDir, number.toString()).apply { mkdirs() }
            val result = fetchAndSave(
                processId, target, format, trackDir, emptyList(),
                onStage = { events.onStage(stage) },
                onProgress = ::report,
                onTitle = {},
                onSaved = { events.onSaved(item.archiveId) },
                isCancelled = events.isCancelled,
            )
            saved += result.saved
            trackDir.deleteRecursively()
            val saveError = result.saveError
            return when {
                // The phone cannot take the file, so it could not take the next one either
                saveError != null -> ItemResult.Failed(saveError, stopsList = true)
                result.saved.isNotEmpty() -> ItemResult.Saved
                else -> ItemResult.Failed(result.failure ?: IOException(appContext.getString(R.string.error_no_file)))
            }
        }

        val run = try {
            runTrackList(
                items = list.items,
                alreadySaved = alreadySaved,
                notFoundBefore = notFound,
                isCancelled = events.isCancelled,
                onSettled = {
                    settled = it
                    events.onProgress(it.toFloat() / count)
                },
                pause = { next ->
                    events.onStage(appContext.getString(R.string.stage_pause_item, numbers.getValue(next.archiveId), count))
                    takeBreath(if (isCareful) CAREFUL_PAUSE_MS else SONG_PAUSE_MS, events.isCancelled)
                },
                fetch = ::fetch,
            )
        } finally {
            stagingDir.deleteRecursively()
        }

        if (saved.isEmpty()) {
            events.stopIfCancelled()
            run.error?.let { throw it }
            if (run.notFoundCount == count) throw IOException(appContext.getString(R.string.error_collection_no_match))
        }
        return DownloadOutcome(
            savedTracks = saved,
            failedCount = run.failedCount,
            error = run.error,
            notFoundCount = run.notFoundCount,
            listLimit = list.limit,
        )
    }

    /** Never twice the same time, and a cancel does not have to wait for the end of it. */
    private suspend fun takeBreath(range: LongRange, isCancelled: () -> Boolean) {
        val end = SystemClock.elapsedRealtime() + range.random()
        while (!isCancelled()) {
            val left = end - SystemClock.elapsedRealtime()
            if (left <= 0) return
            delay(left.coerceAtMost(CANCEL_CHECK_MS))
        }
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

    private suspend fun receiveFiles(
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
        val library = prefs.loadLibraryTracks()
        val savedNamesBySize = BeamClient.namesBySize(library)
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
                    receiveLyrics(address, file, BeamClient.savedCopies(file, library).map { it.uri }, signal)
                } else {
                    report(0L)
                    try {
                        BeamClient.download(address, file, tempFile, isCancelled = isCancelled, signal = signal, onBytes = ::report)
                        val track = saveAudioFile(tempFile, name)
                        saved += track
                        savedNamesBySize.getOrPut(file.sizeBytes) { mutableListOf() } += name
                        receiveLyrics(address, file, listOfNotNull(track.uri), signal)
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

    /** The song is on the phone already, so without its lyrics nothing has failed. */
    private fun receiveLyrics(address: BeamAddress, file: BeamFile, tracks: List<Uri>, signal: BeamCancelSignal) {
        if (!file.hasLyrics || tracks.isEmpty()) return
        try {
            val text = BeamClient.fetchLyrics(address, file, signal) ?: return
            tracks.forEach { Lyrics.received(appContext).save(it.toString(), text) }
        } catch (e: IOException) {
            Log.w("PhazmoBeam", "Lyrics not received", e)
        }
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
        val SONG_PAUSE_MS = 5_000L..10_000L

        /** After YouTube has asked once whether this is a bot. */
        val CAREFUL_PAUSE_MS = 15_000L..25_000L
        const val CANCEL_CHECK_MS = 250L

        /**
         * The client the PC uses too. It needs no JavaScript, which takes a phone about 17 seconds per track.
         * A yt-dlp that does not know the name goes on with its own clients.
         */
        const val QUICK_YOUTUBE_CLIENT = "youtube:player_client=visionos"

        /** Failures of that client which another one may not have. */
        val WORTH_ALL_CLIENTS = setOf(ErrorKind.FORBIDDEN, ErrorKind.OUTDATED, ErrorKind.UNAVAILABLE, ErrorKind.OTHER)

        const val STAGING_PREFIX = "phazmo_"
        const val BEAM_PREFIX = "beam_"
    }
}
