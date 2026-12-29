package com.ghostrip.downloader.engine

import androidx.annotation.StringRes
import com.ghostrip.downloader.R

enum class AudioFormat(
    val title: String,
    @param:StringRes val subtitle: Int,
    val badge: String,
    val extension: String,
    val formatSelector: String,
    val audioQuality: String,
) {
    MP3(
        title = "MP3 · 320k",
        subtitle = R.string.format_mp3_hint,
        badge = "MP3 320",
        extension = "mp3",
        formatSelector = "bestaudio/best",
        audioQuality = "320K",
    ),
    M4A(
        title = "M4A · Best",
        subtitle = R.string.format_m4a_hint,
        badge = "M4A",
        extension = "m4a",
        formatSelector = "bestaudio[ext=m4a]/bestaudio/best",
        audioQuality = "0",
    ),
    FLAC(
        title = "FLAC",
        subtitle = R.string.format_flac_hint,
        badge = "FLAC",
        extension = "flac",
        formatSelector = "bestaudio/best",
        audioQuality = "0",
    ),
    OPUS(
        title = "OPUS",
        subtitle = R.string.format_opus_hint,
        badge = "OPUS",
        extension = "opus",
        formatSelector = "bestaudio[ext=webm]/bestaudio/best",
        audioQuality = "0",
    ),
}
