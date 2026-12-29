package com.ghostrip.downloader.ui.main

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.media.AudioManager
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
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.content.ContextCompat
import com.ghostrip.downloader.R
import com.ghostrip.downloader.ui.Pause
import com.ghostrip.downloader.ui.SkipNext
import com.ghostrip.downloader.ui.SkipPrevious
import com.ghostrip.downloader.ui.theme.AccentOnOrange
import com.ghostrip.downloader.ui.theme.AccentOrange
import com.ghostrip.downloader.ui.theme.BorderSubtle
import com.ghostrip.downloader.ui.theme.FgBright
import com.ghostrip.downloader.ui.theme.FgMuted
import kotlinx.coroutines.delay

internal data class PlayerItem(val uri: Uri, val label: String, val mimeType: String?)

/** The tracks the player goes through, in the order of the list they were started from. It does not wrap around. */
internal data class PlayQueue<T>(val items: List<T>, val index: Int = 0) {
    val current: T get() = items[index]
    val hasNext: Boolean get() = index < items.lastIndex
    val hasPrevious: Boolean get() = index > 0

    fun next(): PlayQueue<T>? = if (hasNext) copy(index = index + 1) else null

    fun previous(): PlayQueue<T>? = if (hasPrevious) copy(index = index - 1) else null
}

/** Plays saved tracks one after another while the app is open. For the main thread only. */
@Stable
internal class InAppPlayer(private val context: Context) {
    /** Null while nothing is loaded. */
    var title by mutableStateOf<String?>(null)
        private set
    var isPlaying by mutableStateOf(false)
        private set
    var progress by mutableFloatStateOf(0f)
        private set
    private var queue by mutableStateOf<PlayQueue<PlayerItem>?>(null)

    val hasQueue: Boolean get() = (queue?.items?.size ?: 0) > 1
    val hasNext: Boolean get() = queue?.hasNext == true

    private var player: MediaPlayer? = null
    private var isLoaded = false
    private var startWhenReady = true
    private var isListening = false

    /** Unplugged headphones must not send the music to the loudspeaker. */
    private val noisyReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) {
            if (intent.action == AudioManager.ACTION_AUDIO_BECOMING_NOISY) pause()
        }
    }

    /** [onFailure] is called when Android cannot play the track that was asked for. */
    fun play(start: PlayQueue<PlayerItem>, onFailure: (PlayerItem) -> Unit) {
        load(start) {
            stop()
            onFailure(start.current)
        }
    }

    fun next() {
        queue?.next()?.let { advance(it, forward = true) }
    }

    /** Goes back to the start of the track first, as players do. */
    fun previous() {
        val position = player?.takeIf { isLoaded }?.let { runCatching { it.currentPosition }.getOrNull() } ?: 0
        val before = queue?.previous()
        if (position > RESTART_AFTER_MS || before == null) {
            player?.takeIf { isLoaded }?.let { runCatching { it.seekTo(0) } }
            progress = 0f
        } else {
            advance(before, forward = false)
        }
    }

    /** A track nobody asked for by name is passed over when it cannot be played, but not without end. */
    private fun advance(to: PlayQueue<PlayerItem>, forward: Boolean, failed: Int = 0) {
        load(to) {
            val following = if (forward) to.next() else to.previous()
            if (following != null && failed < MAX_BROKEN_IN_A_ROW) advance(following, forward, failed + 1) else stop()
        }
    }

    private fun load(wanted: PlayQueue<PlayerItem>, onFailure: () -> Unit) {
        // The bar with the last title stays until the new track is ready, so that it does not flicker
        player?.release()
        isLoaded = false
        isPlaying = false
        startWhenReady = true
        queue = wanted
        listenForUnplugging()
        val mp = MediaPlayer()
        player = mp
        mp.setOnPreparedListener {
            isLoaded = true
            title = wanted.current.label
            progress = 0f
            if (startWhenReady) it.start()
            isPlaying = startWhenReady
        }
        mp.setOnCompletionListener {
            isPlaying = false
            progress = 0f
            next()
        }
        mp.setOnErrorListener { _, _, _ ->
            val wasLoaded = isLoaded
            if (!wasLoaded) onFailure()
            !wasLoaded // after the start Android then reports the end of the track
        }
        try {
            mp.setDataSource(context, wanted.current.uri)
            // Reading the file may take a while, e.g. from an SD card
            mp.prepareAsync()
        } catch (_: Exception) {
            onFailure()
        }
    }

    private fun listenForUnplugging() {
        if (isListening) return
        ContextCompat.registerReceiver(
            context,
            noisyReceiver,
            IntentFilter(AudioManager.ACTION_AUDIO_BECOMING_NOISY),
            ContextCompat.RECEIVER_NOT_EXPORTED,
        )
        isListening = true
    }

    private fun pause() {
        startWhenReady = false
        val mp = player?.takeIf { isLoaded && isPlaying } ?: return
        runCatching { mp.pause() }
        isPlaying = false
    }

    fun togglePlaying() {
        // Pressing play on a track that still loads would be an error for MediaPlayer
        val mp = player?.takeIf { isLoaded } ?: return
        runCatching { if (isPlaying) mp.pause() else mp.start() }
        isPlaying = !isPlaying
    }

    fun stop() {
        if (isListening) {
            context.unregisterReceiver(noisyReceiver)
            isListening = false
        }
        player?.release()
        player = null
        isLoaded = false
        isPlaying = false
        queue = null
        title = null
        progress = 0f
    }

    fun updateProgress() {
        val mp = player?.takeIf { isLoaded } ?: return
        val duration = runCatching { mp.duration }.getOrDefault(0)
        val position = runCatching { mp.currentPosition }.getOrDefault(0)
        if (duration > 0) progress = (position.toFloat() / duration).coerceIn(0f, 1f)
    }

    private companion object {
        const val RESTART_AFTER_MS = 3_000
        const val MAX_BROKEN_IN_A_ROW = 5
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
            if (player.hasQueue) {
                SkipButton(Icons.Rounded.SkipPrevious, stringResource(R.string.cd_previous), true, player::previous)
            }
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
                    contentDescription = stringResource(R.string.cd_play_pause),
                    tint = AccentOnOrange,
                    modifier = Modifier.size(18.dp),
                )
            }
            if (player.hasQueue) {
                SkipButton(Icons.Rounded.SkipNext, stringResource(R.string.cd_next), player.hasNext, player::next)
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
                contentDescription = stringResource(R.string.cd_close_player),
                tint = FgMuted,
                modifier = Modifier
                    .size(20.dp)
                    .clickable(onClick = player::stop),
            )
        }
    }
}

@Composable
private fun SkipButton(icon: ImageVector, description: String, enabled: Boolean, onClick: () -> Unit) {
    Icon(
        imageVector = icon,
        contentDescription = description,
        tint = if (enabled) FgBright else FgMuted.copy(alpha = 0.4f),
        modifier = Modifier
            .size(28.dp)
            .clip(CircleShape)
            .clickable(enabled = enabled, onClick = onClick)
            .padding(2.dp),
    )
}
