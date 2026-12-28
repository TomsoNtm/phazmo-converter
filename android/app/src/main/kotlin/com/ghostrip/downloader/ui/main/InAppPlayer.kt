package com.ghostrip.downloader.ui.main

import android.content.Context
import android.media.MediaPlayer
import android.net.Uri
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Close
import androidx.compose.material.icons.rounded.PlayArrow
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.ghostrip.downloader.ui.Pause
import com.ghostrip.downloader.ui.theme.AccentOnOrange
import com.ghostrip.downloader.ui.theme.AccentOrange
import com.ghostrip.downloader.ui.theme.BorderSubtle
import com.ghostrip.downloader.ui.theme.FgBright
import com.ghostrip.downloader.ui.theme.FgMuted
import kotlinx.coroutines.delay

/** Plays one saved track. For the main thread only. */
@Stable
internal class InAppPlayer(private val context: Context) {
    /** Null while nothing is loaded. */
    var title by mutableStateOf<String?>(null)
        private set
    var isPlaying by mutableStateOf(false)
        private set
    var progress by mutableFloatStateOf(0f)
        private set

    private var player: MediaPlayer? = null
    private var isLoaded = false

    /** [onFailure] is called when Android cannot play this file. */
    fun play(uri: Uri, label: String, onFailure: () -> Unit) {
        // The bar with the last title stays until the new track is ready, so that it does not flicker
        player?.release()
        isLoaded = false
        isPlaying = false
        val mp = MediaPlayer()
        player = mp
        mp.setOnPreparedListener {
            isLoaded = true
            it.start()
            title = label
            progress = 0f
            isPlaying = true
        }
        mp.setOnCompletionListener {
            isPlaying = false
            progress = 0f
        }
        mp.setOnErrorListener { _, _, _ ->
            val wasLoaded = isLoaded
            if (!wasLoaded) {
                stop()
                onFailure()
            }
            !wasLoaded // after the start Android then reports the end of the track
        }
        try {
            mp.setDataSource(context, uri)
            // Reading the file may take a while, e.g. from an SD card
            mp.prepareAsync()
        } catch (_: Exception) {
            stop()
            onFailure()
        }
    }

    fun togglePlaying() {
        // Pressing play on a track that still loads would be an error for MediaPlayer
        val mp = player?.takeIf { isLoaded } ?: return
        runCatching { if (isPlaying) mp.pause() else mp.start() }
        isPlaying = !isPlaying
    }

    fun stop() {
        player?.release()
        player = null
        isLoaded = false
        isPlaying = false
        title = null
        progress = 0f
    }

    fun updateProgress() {
        val mp = player ?: return
        val duration = runCatching { mp.duration }.getOrDefault(0)
        val position = runCatching { mp.currentPosition }.getOrDefault(0)
        if (duration > 0) progress = (position.toFloat() / duration).coerceIn(0f, 1f)
    }
}

@Composable
internal fun MiniPlayer(player: InAppPlayer) {
    val title = player.title ?: return

    LaunchedEffect(player.isPlaying, title) {
        while (player.isPlaying) {
            player.updateProgress()
            delay(250L)
        }
    }

    HorizontalDivider(color = BorderSubtle, thickness = 1.dp)
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .background(Color(0xF5141318)),
    ) {
        LinearProgressIndicator(
            progress = { player.progress },
            modifier = Modifier.fillMaxWidth().height(2.dp),
            color = AccentOrange,
            trackColor = Color(0xFF23222A),
        )
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 14.dp, vertical = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Box(
                modifier = Modifier
                    .size(32.dp)
                    .clip(CircleShape)
                    .background(AccentOrange)
                    .clickable(onClick = player::togglePlaying),
                contentAlignment = Alignment.Center,
            ) {
                Icon(
                    imageVector = if (player.isPlaying) Icons.Rounded.Pause else Icons.Rounded.PlayArrow,
                    contentDescription = "Play/Pause",
                    tint = AccentOnOrange,
                    modifier = Modifier.size(18.dp),
                )
            }
            Text(
                text = title,
                color = FgBright,
                fontSize = 13.sp,
                fontWeight = FontWeight.SemiBold,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f),
            )
            Icon(
                imageVector = Icons.Rounded.Close,
                contentDescription = "Close Player",
                tint = FgMuted,
                modifier = Modifier
                    .size(20.dp)
                    .clickable(onClick = player::stop),
            )
        }
    }
}
