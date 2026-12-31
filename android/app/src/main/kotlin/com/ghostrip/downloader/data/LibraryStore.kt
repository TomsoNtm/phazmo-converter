package com.ghostrip.downloader.data

import android.content.Context
import android.graphics.Bitmap
import android.net.Uri
import android.util.Log
import androidx.compose.ui.graphics.asAndroidBitmap
import java.io.File
import java.util.UUID
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.dropWhile
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

private const val TAG = "Phazmo"

/** Keeps [UserLibrary] in one file of the app. One for the process: the screen and the player both write to it. */
class LibraryStore private constructor(context: Context) {
    private val file = LibraryFile(File(context.filesDir, "library.json")) { message, error -> Log.w(TAG, message, error) }
    private val loaded = file.read()
    private val mutableState = MutableStateFlow(loaded)
    val state: StateFlow<UserLibrary> = mutableState.asStateFlow()

    init {
        TrackTags.edits = loaded.edits
        CoroutineScope(SupervisorJob() + Dispatchers.IO).launch {
            // Changes that come while the file is being written end up in the next one together
            state.dropWhile { it == loaded }.collect(file::write)
        }
    }

    fun update(change: (UserLibrary) -> UserLibrary) {
        mutableState.update(change)
        TrackTags.edits = state.value.edits
    }

    companion object {
        @Volatile
        private var instance: LibraryStore? = null

        fun get(context: Context): LibraryStore =
            instance ?: synchronized(this) { instance ?: LibraryStore(context.applicationContext).also { instance = it } }
    }
}

/** Pictures the user has picked for playlists, as small copies: the one in the gallery may be deleted. */
object PlaylistCovers {
    private const val COVER_PX = 720
    private const val QUALITY = 90

    fun file(context: Context, name: String) = File(File(context.filesDir, "playlist_covers"), name)

    /** The name of the copy, or null when the picture cannot be read. */
    suspend fun save(context: Context, picture: Uri): String? = withContext(Dispatchers.IO) {
        runCatching {
            val bytes = context.contentResolver.openInputStream(picture)?.use { it.readBytes() } ?: return@runCatching null
            val bitmap = TrackTags.decode(bytes, COVER_PX)?.asAndroidBitmap() ?: return@runCatching null
            // A new name each time, so that no old picture stays in memory under it
            val name = "${UUID.randomUUID()}.jpg"
            val target = file(context, name)
            target.parentFile?.mkdirs()
            target.outputStream().use { bitmap.compress(Bitmap.CompressFormat.JPEG, QUALITY, it) }
            name
        }.getOrNull()
    }

    /** Deletes the pictures no playlist has. */
    suspend fun clean(context: Context, used: Set<String>) = withContext(Dispatchers.IO) {
        file(context, "").listFiles { picture -> picture.name !in used }?.forEach { it.delete() }
    }
}
