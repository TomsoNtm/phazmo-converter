package com.ghostrip.downloader.data

import android.app.RecoverableSecurityException
import android.content.ClipData
import android.content.Context
import android.content.Intent
import android.content.IntentSender
import android.media.MediaScannerConnection
import android.net.Uri
import android.os.Build
import android.provider.DocumentsContract
import android.provider.MediaStore
import com.ghostrip.downloader.R
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import java.io.File
import kotlin.coroutines.resume

sealed interface DeleteResult {
    data object Deleted : DeleteResult
    data object Failed : DeleteResult
    data class NeedsConsent(val question: IntentSender) : DeleteResult
}

/** What can be done with a saved file outside the player. */
object TrackFiles {
    /** False when no app could be opened. */
    suspend fun share(context: Context, uri: Uri, mimeType: String?): Boolean =
        start(context, uri, R.string.track_share) { shared ->
            Intent(Intent.ACTION_SEND).setType(mimeType ?: "audio/*").putExtra(Intent.EXTRA_STREAM, shared)
        }

    /** False when no app could be opened. */
    suspend fun openInOtherApp(context: Context, uri: Uri, mimeType: String?): Boolean =
        start(context, uri, R.string.chooser_listen) { shared ->
            Intent(Intent.ACTION_VIEW).setDataAndType(shared, mimeType ?: "audio/*")
        }

    private suspend fun start(context: Context, uri: Uri, title: Int, intent: (Uri) -> Intent): Boolean {
        val shared = shareable(context, uri) ?: return false
        return runCatching {
            val target = intent(shared).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            target.clipData = ClipData.newRawUri(null, shared) // carries the permission through the chooser
            context.startActivity(Intent.createChooser(target, context.getString(title)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        }.isSuccess
    }

    /** Before Android 10 the library has file:// addresses, which must not leave the app; the media index has another one. */
    private suspend fun shareable(context: Context, uri: Uri): Uri? {
        if (uri.scheme != "file") return uri
        return suspendCancellableCoroutine { waiting ->
            MediaScannerConnection.scanFile(context, arrayOf(uri.path), null) { _, indexed ->
                if (waiting.isActive) waiting.resume(indexed)
            }
        }
    }

    suspend fun delete(context: Context, uri: Uri): DeleteResult = withContext(Dispatchers.IO) {
        try {
            val deleted = when {
                uri.scheme == "file" -> File(uri.path.orEmpty()).delete().also {
                    MediaScannerConnection.scanFile(context, arrayOf(uri.path), null, null)
                }
                DocumentsContract.isDocumentUri(context, uri) -> DocumentsContract.deleteDocument(context.contentResolver, uri)
                else -> context.contentResolver.delete(uri, null, null) > 0
            }
            if (deleted) DeleteResult.Deleted else DeleteResult.Failed
        } catch (e: SecurityException) {
            // Files of an earlier installation of Phazmo belong to nobody, so Android asks the user
            when {
                Build.VERSION.SDK_INT >= Build.VERSION_CODES.R && uri.authority == MediaStore.AUTHORITY ->
                    runCatching { MediaStore.createDeleteRequest(context.contentResolver, listOf(uri)).intentSender }
                        .fold({ DeleteResult.NeedsConsent(it) }, { DeleteResult.Failed })
                Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q && e is RecoverableSecurityException ->
                    DeleteResult.NeedsConsent(e.userAction.actionIntent.intentSender)
                else -> DeleteResult.Failed
            }
        } catch (_: Exception) {
            DeleteResult.Failed
        }
    }
}
