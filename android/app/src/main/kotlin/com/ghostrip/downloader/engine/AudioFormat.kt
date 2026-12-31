package com.ghostrip.downloader.engine

import androidx.annotation.StringRes
import com.ghostrip.downloader.R

enum class AudioFormat(
    @param:StringRes val title: Int,
    @param:StringRes val subtitle: Int,
    val extension: String,
    val formatSelector: String,
    val audioQuality: String,
) {
    MP3(
        title = R.string.format_mp3_title,
        subtitle = R.string.format_mp3_hint,
        extension = "mp3",
        formatSelector = "bestaudio/best",
        audioQuality = "320K",
    ),
    M4A(
        title = R.string.format_m4a_title,
        subtitle = R.string.format_m4a_hint,
        extension = "m4a",
        formatSelector = "bestaudio[ext=m4a]/bestaudio/best",
        audioQuality = "0",
    ),
    FLAC(
        title = R.string.format_flac_title,
        subtitle = R.string.format_flac_hint,
        extension = "flac",
        formatSelector = "bestaudio/best",
        audioQuality = "0",
    ),
    OPUS(
        title = R.string.format_opus_title,
        subtitle = R.string.format_opus_hint,
        extension = "opus",
        formatSelector = "bestaudio[ext=webm]/bestaudio/best",
        audioQuality = "0",
    ),
}
