package com.ghostrip.downloader.data

import android.content.Context
import android.content.SharedPreferences
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.DocumentsContract
import android.provider.MediaStore
import android.util.Log
import androidx.documentfile.provider.DocumentFile
import com.ghostrip.downloader.car.CAR_LATENCY_DEFAULT_MS
import com.ghostrip.downloader.car.CarDisplayStore
import com.ghostrip.downloader.car.carLatency
import com.ghostrip.downloader.car.newCarPin
import com.ghostrip.downloader.car.newCarToken
import com.ghostrip.downloader.engine.AudioFormat
import java.io.File
import java.util.UUID
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.channels.awaitClose
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.callbackFlow
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.withContext

data class LibraryTrackItem(
    val id: String,
    val displayName: String,
    val uri: Uri,
    val mimeType: String,
    val sizeBytes: Long,
    val dateModifiedSec: Long,
    /** The tags as the media index of Android has them; null when it does not know them or was not asked. */
    val indexed: TrackInfo? = null,
)

/** The index writes "<unknown>" for a missing artist and the file name for a missing title, so without an artist it knows nothing. */
internal fun indexedInfo(title: String?, artist: String?, fileName: String): TrackInfo? =
    if (artist.isNullOrBlank() || artist == MediaStore.UNKNOWN_STRING) null else trackInfo(title, artist, fileName)

/** Without an album tag the index writes the name of the folder. */
internal fun indexedAlbum(album: String?, folder: String?): String? =
    album?.trim()?.takeIf { it.isNotEmpty() && it != MediaStore.UNKNOWN_STRING && it != folder?.trimEnd('/')?.substringAfterLast('/') }

class AppPrefs(context: Context) {
    private val appContext = context.applicationContext
    private val prefs = appContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    fun getDefaultFormat(): AudioFormat {
        val raw = prefs.getString(KEY_FORMAT, null)
        return AudioFormat.entries.firstOrNull { it.name == raw } ?: AudioFormat.M4A
    }

    fun setDefaultFormat(format: AudioFormat) {
        prefs.edit().putString(KEY_FORMAT, format.name).apply()
    }

    fun getCustomFolderUri(): Uri? {
        val raw = prefs.getString(KEY_FOLDER_URI, null)?.takeIf { it.isNotBlank() } ?: return null
        return runCatching { Uri.parse(raw) }.getOrNull()
    }

    fun getCustomFolderLabel(): String? =
        prefs.getString(KEY_FOLDER_LABEL, null)?.takeIf { it.isNotBlank() }

    fun setCustomFolder(uri: Uri?, label: String?) {
        prefs.edit()
            .putString(KEY_FOLDER_URI, uri?.toString())
            .putString(KEY_FOLDER_LABEL, label)
            .apply()
    }

    fun getFilenameTemplate(): String =
        prefs.getString(KEY_FILENAME_TEMPLATE, DEFAULT_FILENAME_TEMPLATE)
            ?.trim()
            ?.takeIf { it.isNotEmpty() }
            ?: DEFAULT_FILENAME_TEMPLATE

    fun setFilenameTemplate(template: String) {
        val clean = template.trim().ifEmpty { DEFAULT_FILENAME_TEMPLATE }
        prefs.edit().putString(KEY_FILENAME_TEMPLATE, clean).apply()
    }

    /** Off at first: finding lyrics sends the artist and title to lrclib.net. */
    fun getShowLyrics(): Boolean = prefs.getBoolean(KEY_SHOW_LYRICS, false)

    fun setShowLyrics(show: Boolean) {
        prefs.edit().putBoolean(KEY_SHOW_LYRICS, show).apply()
    }

    /** On at first: music over mobile data can cost money. */
    fun getWifiOnly(): Boolean = prefs.getBoolean(KEY_WIFI_ONLY, true)

    fun setWifiOnly(wifiOnly: Boolean) {
        prefs.edit().putBoolean(KEY_WIFI_ONLY, wifiOnly).apply()
    }

    /** The choice now and every change of it, so that a running download can follow. */
    fun wifiOnly(): Flow<Boolean> = callbackFlow {
        val listener = SharedPreferences.OnSharedPreferenceChangeListener { _, key ->
            if (key == KEY_WIFI_ONLY) trySend(getWifiOnly())
        }
        prefs.registerOnSharedPreferenceChangeListener(listener)
        trySend(getWifiOnly())
        awaitClose { prefs.unregisterOnSharedPreferenceChangeListener(listener) }
    }.distinctUntilChanged()

    /** The queue as text, see UnfinishedJob. */
    fun getUnfinishedJobs(): String = prefs.getString(KEY_UNFINISHED_JOBS, null).orEmpty()

    fun setUnfinishedJobs(json: String) {
        prefs.edit().putString(KEY_UNFINISHED_JOBS, json).apply()
    }

    /** When GitHub last answered the question about a new version by itself. */
    fun getUpdateCheckedAt(): Long = prefs.getLong(KEY_UPDATE_CHECKED_AT, 0L)

    fun setUpdateCheckedAt(timeMs: Long) {
        prefs.edit().putLong(KEY_UPDATE_CHECKED_AT, timeMs).apply()
    }

    /** Only before Android 13, which keeps the language by itself. */
    fun setLanguage(tag: String) {
        prefs.edit().putString(KEY_LANGUAGE, tag).apply()
    }

    fun getSkippedUpdate(): String? = prefs.getString(KEY_SKIPPED_UPDATE, null)

    fun setSkippedUpdate(tag: String) {
        prefs.edit().putString(KEY_SKIPPED_UPDATE, tag).apply()
    }

    /** This phone tells the car what plays. */
    fun getCarHostEnabled(): Boolean = prefs.getBoolean(KEY_CAR_HOST_ENABLED, false)

    fun setCarHostEnabled(isEnabled: Boolean) {
        prefs.edit().putBoolean(KEY_CAR_HOST_ENABLED, isEnabled).apply()
    }

    /** The name of this phone for the cars that know it; made up once. */
    fun getCarHostId(): String = getOrCreate(KEY_CAR_HOST_ID) { UUID.randomUUID().toString() }

    /** The key that every paired car has. */
    fun getCarHostToken(): String = getOrCreate(KEY_CAR_HOST_TOKEN, ::newCarToken)

    fun setCarHostToken(token: String) {
        saveSecret(KEY_CAR_HOST_TOKEN, token)
    }

    /** For the next car that is paired. */
    fun getCarHostPin(): String = getOrCreate(KEY_CAR_HOST_PIN, ::newCarPin)

    fun setCarHostPin(pin: String) {
        saveSecret(KEY_CAR_HOST_PIN, pin)
    }

    private fun getOrCreate(key: String, create: () -> String): String = synchronized(secretsLock) {
        prefs.getString(key, null) ?: create().also { saveSecret(key, it) }
    }

    /** On the disk before anybody hears of it: a paired car keeps what it was told. */
    private fun saveSecret(key: String, value: String) = synchronized(secretsLock) {
        if (!prefs.edit().putString(key, value).commit()) Log.w("Phazmo", "$key was not saved")
    }

    /** The phone this car display belongs to. */
    internal val carPhone: CarDisplayStore = object : CarDisplayStore {
        override val token: String? get() = prefs.getString(KEY_CAR_TOKEN, null)
        override val hostId: String? get() = prefs.getString(KEY_CAR_PHONE_ID, null)
        override val hostName: String? get() = prefs.getString(KEY_CAR_PHONE_NAME, null)

        override fun savePhone(token: String, hostId: String, hostName: String) {
            prefs.edit()
                .putString(KEY_CAR_TOKEN, token)
                .putString(KEY_CAR_PHONE_ID, hostId)
                .putString(KEY_CAR_PHONE_NAME, hostName)
                .commit()
        }
    }

    /** The address of the phone when the car does not use its hotspot and cannot find it. */
    fun getCarManualHost(): String? = prefs.getString(KEY_CAR_MANUAL_HOST, null)

    fun setCarManualHost(host: String?) {
        prefs.edit().putString(KEY_CAR_MANUAL_HOST, host).apply()
    }

    /** Phazmo opens as the car display, for a head unit. */
    fun getStartInCarDisplay(): Boolean = prefs.getBoolean(KEY_CAR_START, false)

    fun setStartInCarDisplay(isOn: Boolean) {
        prefs.edit().putBoolean(KEY_CAR_START, isOn).apply()
    }

    fun getCarLatencyMs(): Int = carLatency(prefs.getInt(KEY_CAR_LATENCY, CAR_LATENCY_DEFAULT_MS))

    fun setCarLatencyMs(ms: Int) {
        prefs.edit().putInt(KEY_CAR_LATENCY, ms).apply()
    }

    fun getCarShowsLyrics(): Boolean = prefs.getBoolean(KEY_CAR_SHOWS_LYRICS, true)

    fun setCarShowsLyrics(show: Boolean) {
        prefs.edit().putBoolean(KEY_CAR_SHOWS_LYRICS, show).apply()
    }

    fun getCarIsDimmed(): Boolean = prefs.getBoolean(KEY_CAR_DIMMED, false)

    fun setCarIsDimmed(isDimmed: Boolean) {
        prefs.edit().putBoolean(KEY_CAR_DIMMED, isDimmed).apply()
    }

    /**
     * Lists downloaded audio files from either the user-chosen SAF directory or Music/Phazmo.
     */
    suspend fun loadLibraryTracks(): List<LibraryTrackItem> = withContext(Dispatchers.IO) { queryLibraryTracks() }

    private fun queryLibraryTracks(): List<LibraryTrackItem> {
        val customUri = getCustomFolderUri()
        if (customUri != null) {
            val dir = DocumentFile.fromTreeUri(appContext, customUri)
            if (dir != null && dir.canRead()) {
                return listFolder(dir.uri).sortedByDescending { it.dateModifiedSec }
            }
        }

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            val out = mutableListOf<LibraryTrackItem>()
            val projection = arrayOf(
                MediaStore.Audio.Media._ID,
                MediaStore.Audio.Media.DISPLAY_NAME,
                MediaStore.Audio.Media.MIME_TYPE,
                MediaStore.Audio.Media.SIZE,
                MediaStore.Audio.Media.DATE_MODIFIED,
                MediaStore.Audio.Media.TITLE,
                MediaStore.Audio.Media.ARTIST,
                MediaStore.Audio.Media.ALBUM,
                MediaStore.Audio.Media.TRACK,
                MediaStore.Audio.Media.DURATION,
                MediaStore.Audio.Media.RELATIVE_PATH,
            )
            val selection = "${MediaStore.Audio.Media.RELATIVE_PATH} LIKE ? OR ${MediaStore.Audio.Media.RELATIVE_PATH} LIKE ?"
            val selectionArgs = arrayOf("%Phazmo%", "%PhanTone%")
            val sortOrder = "${MediaStore.Audio.Media.DATE_MODIFIED} DESC"
            runCatching {
                appContext.contentResolver.query(
                    MediaStore.Audio.Media.EXTERNAL_CONTENT_URI,
                    projection,
                    selection,
                    selectionArgs,
                    sortOrder,
                )?.use { cursor ->
                    val idCol = cursor.getColumnIndexOrThrow(MediaStore.Audio.Media._ID)
                    val nameCol = cursor.getColumnIndexOrThrow(MediaStore.Audio.Media.DISPLAY_NAME)
                    val mimeCol = cursor.getColumnIndexOrThrow(MediaStore.Audio.Media.MIME_TYPE)
                    val sizeCol = cursor.getColumnIndexOrThrow(MediaStore.Audio.Media.SIZE)
                    val dateCol = cursor.getColumnIndexOrThrow(MediaStore.Audio.Media.DATE_MODIFIED)
                    val titleCol = cursor.getColumnIndexOrThrow(MediaStore.Audio.Media.TITLE)
                    val artistCol = cursor.getColumnIndexOrThrow(MediaStore.Audio.Media.ARTIST)
                    val albumCol = cursor.getColumnIndexOrThrow(MediaStore.Audio.Media.ALBUM)
                    val trackCol = cursor.getColumnIndexOrThrow(MediaStore.Audio.Media.TRACK)
                    val durationCol = cursor.getColumnIndexOrThrow(MediaStore.Audio.Media.DURATION)
                    val folderCol = cursor.getColumnIndexOrThrow(MediaStore.Audio.Media.RELATIVE_PATH)
                    while (cursor.moveToNext()) {
                        val id = cursor.getLong(idCol)
                        val name = cursor.getString(nameCol) ?: continue
                        val uri = Uri.withAppendedPath(MediaStore.Audio.Media.EXTERNAL_CONTENT_URI, id.toString())
                        out.add(
                            LibraryTrackItem(
                                id = id.toString(),
                                displayName = name,
                                uri = uri,
                                mimeType = cursor.getString(mimeCol) ?: guessMime(name),
                                sizeBytes = cursor.getLong(sizeCol),
                                dateModifiedSec = cursor.getLong(dateCol),
                                indexed = indexedInfo(cursor.getString(titleCol), cursor.getString(artistCol), name)?.copy(
                                    album = indexedAlbum(cursor.getString(albumCol), cursor.getString(folderCol)),
                                    trackNumber = trackNumber(cursor.getString(trackCol), null),
                                    durationMs = cursor.getLong(durationCol),
                                ),
                            ),
                        )
                    }
                }
            }
            return out
        } else {
            @Suppress("DEPRECATION")
            val dir = File(
                Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_MUSIC),
                "Phazmo",
            )
            return dir.listFiles()
                ?.filter { it.isFile && isAudioName(it.name) }
                ?.map { file ->
                    LibraryTrackItem(
                        id = file.absolutePath,
                        displayName = file.name,
                        uri = Uri.fromFile(file),
                        mimeType = guessMime(file.name),
                        sizeBytes = file.length(),
                        dateModifiedSec = file.lastModified() / 1000L,
                    )
                }
                ?.sortedByDescending { it.dateModifiedSec }
                .orEmpty()
        }
    }

    /** One query for the whole folder. DocumentFile would ask again for the name, type, size and date of every file. */
    private fun listFolder(folder: Uri): List<LibraryTrackItem> {
        val out = mutableListOf<LibraryTrackItem>()
        val children = DocumentsContract.buildChildDocumentsUriUsingTree(folder, DocumentsContract.getDocumentId(folder))
        val projection = arrayOf(
            DocumentsContract.Document.COLUMN_DOCUMENT_ID,
            DocumentsContract.Document.COLUMN_DISPLAY_NAME,
            DocumentsContract.Document.COLUMN_MIME_TYPE,
            DocumentsContract.Document.COLUMN_SIZE,
            DocumentsContract.Document.COLUMN_LAST_MODIFIED,
        )
        runCatching {
            appContext.contentResolver.query(children, projection, null, null, null)?.use { cursor ->
                val (idCol, nameCol, typeCol, sizeCol, dateCol) = projection.map(cursor::getColumnIndexOrThrow)
                while (cursor.moveToNext()) {
                    val name = cursor.getString(nameCol) ?: continue
                    val type = cursor.getString(typeCol)
                    if (type.isNullOrEmpty() || type == DocumentsContract.Document.MIME_TYPE_DIR || !isAudioName(name)) continue
                    val uri = DocumentsContract.buildDocumentUriUsingTree(folder, cursor.getString(idCol))
                    out += LibraryTrackItem(
                        id = uri.toString(),
                        displayName = name,
                        uri = uri,
                        mimeType = type,
                        sizeBytes = cursor.getLong(sizeCol),
                        dateModifiedSec = cursor.getLong(dateCol) / 1000L,
                    )
                }
            }
        }
        return out
    }

    /** False when the chosen folder is gone or lost its permission, e.g. after the SD card was removed. */
    fun isCustomFolderReadable(): Boolean {
        val uri = getCustomFolderUri() ?: return false
        return runCatching { DocumentFile.fromTreeUri(appContext, uri)?.canRead() == true }.getOrDefault(false)
    }

    private fun isAudioName(name: String): Boolean = audioMime(name) != null

    private fun guessMime(name: String): String = audioMime(name) ?: "audio/*"

    companion object {
        private const val PREFS = "phazmo_prefs"

        /** For all instances, as they share one file. */
        private val secretsLock = Any()
        private const val KEY_LANGUAGE = "language"

        /** Works with a context that is not ready for more yet; null when nothing was chosen. */
        fun language(context: Context): String? = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(KEY_LANGUAGE, null)

        private const val KEY_FORMAT = "default_format"
        private const val KEY_FOLDER_URI = "custom_folder_uri"
        private const val KEY_FOLDER_LABEL = "custom_folder_label"
        private const val KEY_FILENAME_TEMPLATE = "filename_template"
        private const val KEY_SHOW_LYRICS = "show_lyrics"
        private const val KEY_WIFI_ONLY = "wifi_only"
        private const val KEY_UNFINISHED_JOBS = "unfinished_jobs"
        private const val KEY_UPDATE_CHECKED_AT = "update_checked_at"
        private const val KEY_SKIPPED_UPDATE = "skipped_update"
        private const val KEY_CAR_HOST_ENABLED = "car_host_enabled"
        private const val KEY_CAR_HOST_ID = "car_host_id"
        private const val KEY_CAR_HOST_TOKEN = "car_host_token"
        private const val KEY_CAR_HOST_PIN = "car_host_pin"
        private const val KEY_CAR_TOKEN = "car_token"
        private const val KEY_CAR_PHONE_ID = "car_phone_id"
        private const val KEY_CAR_PHONE_NAME = "car_phone_name"
        private const val KEY_CAR_MANUAL_HOST = "car_manual_host"
        private const val KEY_CAR_START = "car_start"
        private const val KEY_CAR_LATENCY = "car_latency_ms"
        private const val KEY_CAR_SHOWS_LYRICS = "car_shows_lyrics"
        private const val KEY_CAR_DIMMED = "car_dimmed"
        const val DEFAULT_FILENAME_TEMPLATE = "{artist} - {title}"
        const val DEFAULT_FOLDER = "Music/Phazmo"

        fun audioMime(name: String): String? = when (name.substringAfterLast('.', "").lowercase()) {
            "mp3" -> "audio/mpeg"
            "m4a" -> "audio/mp4"
            "flac" -> "audio/flac"
            "opus", "ogg" -> "audio/ogg"
            "wav" -> "audio/x-wav"
            "aac" -> "audio/aac"
            "aif", "aiff" -> "audio/x-aiff"
            "wma" -> "audio/x-ms-wma"
            else -> null
        }

        fun buildYtDlpOutputTemplate(template: String): String {
            val sanitized = template.trim()
                .ifEmpty { DEFAULT_FILENAME_TEMPLATE }
                .replace('/', '_')
                .replace('\\', '_')
            val mapped = sanitized
                .replace("{artist}", "%(artist,uploader,channel).60B", ignoreCase = true)
                .replace("{title}", "%(title).140B", ignoreCase = true)
                .replace("{album}", "%(album).40B", ignoreCase = true)
            // Byte limits keep names under the 255-byte file system limit in any script
            return "$mapped.%(ext)s"
        }
    }
}
