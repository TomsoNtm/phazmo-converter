package com.ghostrip.downloader.ui.main

import android.net.Uri
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material3.Icon
import androidx.compose.runtime.Composable
import androidx.compose.runtime.State
import androidx.compose.runtime.getValue
import androidx.compose.runtime.produceState
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.ghostrip.downloader.data.TrackInfo
import com.ghostrip.downloader.data.TrackPreview
import com.ghostrip.downloader.data.TrackTags
import com.ghostrip.downloader.data.trackInfo
import com.ghostrip.downloader.engine.BeamAddress
import com.ghostrip.downloader.engine.BeamFile
import com.ghostrip.downloader.ui.MusicNote
import com.ghostrip.downloader.ui.theme.AccentOrange
import com.ghostrip.downloader.ui.theme.BorderSubtle
import com.ghostrip.downloader.ui.theme.RecessedDark

/** The title and artist from the tags; the name of the file until they are read. */
@Composable
internal fun rememberTrackInfo(uri: Uri, sizeBytes: Long, fileName: String): TrackInfo {
    val context = LocalContext.current
    val info by produceState(TrackTags.cachedInfo(uri, sizeBytes) ?: trackInfo(null, null, fileName), uri, sizeBytes, TrackTags.edits[uri.toString()]) {
        value = TrackTags.info(context, uri, sizeBytes, fileName)
    }
    return info
}

@Composable
internal fun rememberCover(uri: Uri, sizeBytes: Long, large: Boolean): State<ImageBitmap?> {
    val context = LocalContext.current
    return produceState(TrackTags.cachedCover(uri, sizeBytes, large), uri, sizeBytes) {
        value = TrackTags.cover(context, uri, sizeBytes, large)
    }
}

/** The cover for a big tile, between the size of a row and of the full player. */
@Composable
internal fun rememberTile(uri: Uri, sizeBytes: Long): State<ImageBitmap?> {
    val context = LocalContext.current
    return produceState(TrackTags.cachedTile(uri, sizeBytes) ?: TrackTags.cachedCover(uri, sizeBytes, large = false), uri, sizeBytes) {
        value = TrackTags.tile(context, uri, sizeBytes)
    }
}

/** The tags and cover of a file on the PC, read while its row is on the screen. */
@Composable
internal fun rememberBeamPreview(address: BeamAddress?, file: BeamFile): TrackPreview? {
    if (address == null || file.filename == null) return null
    val preview by produceState(TrackTags.cachedPreview(address, file), address, file) {
        value = TrackTags.preview(address, file)
    }
    return preview
}

@Composable
internal fun TrackThumbnail(uri: Uri, sizeBytes: Long, size: Dp, modifier: Modifier = Modifier) {
    val cover by rememberCover(uri, sizeBytes, large = false)
    CoverTile(cover, size, modifier)
}

/** A small cover, or a note while there is none. */
@Composable
internal fun CoverTile(bitmap: ImageBitmap?, size: Dp, modifier: Modifier = Modifier) {
    val shape = RoundedCornerShape(8.dp)
    Box(
        modifier = modifier
            .size(size)
            .clip(shape)
            .background(RecessedDark)
            .border(1.dp, BorderSubtle, shape),
        contentAlignment = Alignment.Center,
    ) {
        if (bitmap != null) {
            Image(bitmap = bitmap, contentDescription = null, contentScale = ContentScale.Crop, modifier = Modifier.fillMaxSize())
        } else {
            Icon(
                imageVector = Icons.Rounded.MusicNote,
                contentDescription = null,
                tint = AccentOrange.copy(alpha = 0.7f),
                modifier = Modifier.size(size * 0.45f),
            )
        }
    }
}
