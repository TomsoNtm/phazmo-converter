package com.ghostrip.downloader.ui.main

/** What the buttons and the seek bar work with: the player of this phone, or in the car the phone over Wi-Fi. */
internal interface PlayerControls {
    val isPlaying: Boolean
    val currentPositionMs: Long
    val durationMs: Long
    val shuffle: Boolean
    val repeatMode: RepeatMode
    val hasNext: Boolean

    fun togglePlaying()
    fun next()
    fun previous()
    fun toggleShuffle()
    fun cycleRepeatMode()
    fun seekTo(positionMs: Long)
}

/** The music as the lyrics follow it. */
internal interface LyricsPlayer {
    val isPlaying: Boolean

    /** Changes a few times a second. */
    val currentPositionMs: Long

    /** For something drawn every frame. */
    val smoothPositionMs: Long

    fun seekTo(positionMs: Long)
}
