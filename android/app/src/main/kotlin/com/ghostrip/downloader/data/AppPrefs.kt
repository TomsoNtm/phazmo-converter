package com.ghostrip.downloader.data

import android.content.Context
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.DocumentsContract
import android.provider.MediaStore
import androidx.documentfile.provider.DocumentFile
import com.ghostrip.downloader.engine.AudioFormat
import java.io.File

data class LibraryTrackItem(
    val id: String,
    val displayName: String,
    val uri: Uri,
    val mimeType: String,
    val sizeBytes: Long,
    val dateModifiedSec: Long,
)

class AppPrefs(context: Context) {
    private val appContext = context.applicationContext
    private val prefs = appContext.getSharedPreferences("phazmo_prefs", Context.MODE_PRIVATE)

    fun getDefaultFormat(): AudioFormat {
        val raw = prefs.getString(KEY_FORMAT, AudioFormat.MP3.name)
        return AudioFormat.entries.firstOrNull { it.name == raw } ?: AudioFormat.MP3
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

    fun getSkippedUpdate(): String? = prefs.getString(KEY_SKIPPED_UPDATE, null)

    fun setSkippedUpdate(tag: String) {
        prefs.edit().putString(KEY_SKIPPED_UPDATE, tag).apply()
    }

    /**
     * Lists downloaded audio files from either the user-chosen SAF directory or Music/Phazmo.
     */
    fun loadLibraryTracks(): List<LibraryTrackItem> {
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
        private const val KEY_FORMAT = "default_format"
        private const val KEY_FOLDER_URI = "custom_folder_uri"
        private const val KEY_FOLDER_LABEL = "custom_folder_label"
        private const val KEY_FILENAME_TEMPLATE = "filename_template"
        private const val KEY_SHOW_LYRICS = "show_lyrics"
        private const val KEY_UNFINISHED_JOBS = "unfinished_jobs"
        private const val KEY_UPDATE_CHECKED_AT = "update_checked_at"
        private const val KEY_SKIPPED_UPDATE = "skipped_update"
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
