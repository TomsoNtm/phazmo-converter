package com.ghostrip.downloader.engine

enum class AudioFormat(
    val title: String,
    val subtitle: String,
    val badge: String,
    val extension: String,
    val formatSelector: String,
    val audioQuality: String,
) {
    MP3(
        title = "MP3 · 320k",
        subtitle = "ID3v2.3 Universal",
        badge = "MP3 320",
        extension = "mp3",
        formatSelector = "bestaudio/best",
        audioQuality = "320K",
    ),
    M4A(
        title = "M4A · Best",
        subtitle = "Spotify 1:1 Remux",
        badge = "M4A",
        extension = "m4a",
        formatSelector = "bestaudio[ext=m4a]/bestaudio/best",
        audioQuality = "0",
    ),
    FLAC(
        title = "FLAC",
        subtitle = "Lossless Archive",
        badge = "FLAC",
        extension = "flac",
        formatSelector = "bestaudio/best",
        audioQuality = "0",
    ),
    OPUS(
        title = "OPUS",
        subtitle = "Original Stream",
        badge = "OPUS",
        extension = "opus",
        formatSelector = "bestaudio[ext=webm]/bestaudio/best",
        audioQuality = "0",
    ),
}
