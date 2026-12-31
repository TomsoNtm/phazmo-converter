package com.ghostrip.downloader.service

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.graphics.Bitmap
import android.graphics.drawable.Icon
import android.media.MediaMetadata
import android.media.session.MediaSession
import android.media.session.PlaybackState
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.util.Log
import androidx.annotation.DrawableRes
import androidx.annotation.StringRes
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.core.content.ContextCompat
import androidx.core.graphics.scale
import com.ghostrip.downloader.AppLanguage
import com.ghostrip.downloader.MainActivity
import com.ghostrip.downloader.R
import com.ghostrip.downloader.data.TrackInfo
import com.ghostrip.downloader.data.TrackTags
import com.ghostrip.downloader.data.trackInfo
import com.ghostrip.downloader.ui.main.InAppPlayer
import com.ghostrip.downloader.ui.main.PlayerItem
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.MainScope
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

private const val TAG = "Phazmo"
private const val CHANNEL_PLAYBACK = "phazmo_playback"
private const val NOTIF_ID_PLAYBACK = 1004
private const val COVER_PX = 512

private const val ACTION_PREVIOUS = "com.phazmo.downloader.PLAYBACK_PREVIOUS"
private const val ACTION_TOGGLE = "com.phazmo.downloader.PLAYBACK_TOGGLE"
private const val ACTION_NEXT = "com.phazmo.downloader.PLAYBACK_NEXT"
private const val ACTION_STOP = "com.phazmo.downloader.PLAYBACK_STOP"

/**
 * Shows the player to Android: the notification, the lock screen, the Dynamic Island and headphone buttons.
 * Lives as long as a track is loaded, also while [MediaPlaybackService] is gone. For the main thread only.
 */
internal class PlaybackSession(private val context: Context, private val player: InAppPlayer) {
    /** What is known about the track; the cover and the tags come a moment after its start. */
    private data class Track(val item: PlayerItem, val durationMs: Long, val info: TrackInfo, val cover: Bitmap?)

    private data class Shown(val track: Track, val isPlaying: Boolean)

    private val scope = MainScope()
    private val notifManager = context.getSystemService(NotificationManager::class.java)
    private var session: MediaSession? = null
    private var track: Track? = null
    private var tagsJob: Job? = null
    private var shown: Shown? = null

    private val callback = object : MediaSession.Callback() {
        override fun onPlay() = player.resume()
        override fun onPause() = player.pause()
        override fun onSkipToNext() = player.next()
        override fun onSkipToPrevious() = player.previous()
        override fun onSeekTo(pos: Long) = player.seekTo(pos)
        override fun onStop() = player.stop()
    }

    /** Brings everything outside the app in line with the player. */
    fun update() {
        val item = player.current
        if (item == null) {
            if (!player.isLoading) close()
            return // The first track is still being read
        }
        val session = session ?: open()
        if (track?.item != item || track?.durationMs != player.durationMs) {
            showTrack(session, Track(item, player.durationMs, TrackTags.cachedInfo(item.uri, item.sizeBytes) ?: trackInfo(null, null, item.fileName), null))
            readTags(session, item)
        }
        session.setPlaybackState(playbackState())
        notifyUser()
    }

    /** The user has corrected a title; the player may have it on. */
    fun refreshTags() {
        val item = player.current ?: return
        session?.let { readTags(it, item) }
    }

    private fun open(): MediaSession = MediaSession(context, "Phazmo").also {
        it.setCallback(callback, Handler(Looper.getMainLooper()))
        it.setSessionActivity(openApp())
        it.isActive = true
        session = it
    }

    private fun close() {
        tagsJob?.cancel()
        track = null
        shown = null
        session?.run {
            isActive = false
            release()
        } ?: return
        session = null
        MediaPlaybackService.leave(context)
        notifManager.cancel(NOTIF_ID_PLAYBACK)
    }

    private fun readTags(session: MediaSession, item: PlayerItem) {
        tagsJob?.cancel()
        tagsJob = scope.launch {
            val info = TrackTags.info(context, item.uri, item.sizeBytes, item.fileName)
            val cover = TrackTags.cover(context, item.uri, item.sizeBytes, large = true)?.asAndroidBitmap()
            val small = withContext(Dispatchers.Default) { cover?.fitInto(COVER_PX) }
            track?.let { showTrack(session, it.copy(info = info, cover = small)) }
            notifyUser()
        }
    }

    private fun showTrack(session: MediaSession, track: Track) {
        this.track = track
        session.setMetadata(
            MediaMetadata.Builder()
                .putString(MediaMetadata.METADATA_KEY_TITLE, track.info.title)
                .putString(MediaMetadata.METADATA_KEY_ARTIST, track.info.artist)
                .putLong(MediaMetadata.METADATA_KEY_DURATION, track.durationMs)
                .putBitmap(MediaMetadata.METADATA_KEY_ALBUM_ART, track.cover)
                .build(),
        )
    }

    private fun playbackState(): PlaybackState {
        val state = when {
            !player.isPlaying -> PlaybackState.STATE_PAUSED
            player.isLoading -> PlaybackState.STATE_BUFFERING
            else -> PlaybackState.STATE_PLAYING
        }
        // Android moves the position on by itself from here
        val speed = if (state == PlaybackState.STATE_PLAYING) 1f else 0f
        return PlaybackState.Builder()
            .setActions(
                PlaybackState.ACTION_PLAY or PlaybackState.ACTION_PAUSE or PlaybackState.ACTION_PLAY_PAUSE or
                    PlaybackState.ACTION_SKIP_TO_NEXT or PlaybackState.ACTION_SKIP_TO_PREVIOUS or
                    PlaybackState.ACTION_SEEK_TO or PlaybackState.ACTION_STOP,
            )
            .setState(state, player.currentPositionMs, speed)
            .build()
    }

    private fun notifyUser() {
        val now = Shown(track ?: return, player.isPlaying)
        // A seek does not change the notification, and Android drops updates that come too often
        if (now != shown) {
            shown = now
            notifManager.notify(NOTIF_ID_PLAYBACK, notification())
        }
        if (player.holdsPlayback) MediaPlaybackService.enter(context) else MediaPlaybackService.pause()
    }

    fun notification(): Notification {
        ensureChannel()
        val builder = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            Notification.Builder(context, CHANNEL_PLAYBACK)
        } else {
            @Suppress("DEPRECATION")
            Notification.Builder(context).setPriority(Notification.PRIORITY_LOW)
        }
        builder
            .setSmallIcon(R.drawable.ic_media_play)
            .setContentIntent(openApp())
            .setDeleteIntent(command(ACTION_STOP))
            .setVisibility(Notification.VISIBILITY_PUBLIC)
            .setCategory(Notification.CATEGORY_TRANSPORT)
            .setShowWhen(false)
            .setOnlyAlertOnce(true)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            // Android would otherwise hold the notification back for up to 10 seconds
            builder.setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_IMMEDIATE)
        }
        val track = track ?: return builder.build()
        val toggle = if (player.isPlaying) {
            action(R.drawable.ic_media_pause, R.string.cd_pause, ACTION_TOGGLE)
        } else {
            action(R.drawable.ic_media_play, R.string.cd_play, ACTION_TOGGLE)
        }
        return builder
            .setContentTitle(track.info.title)
            .setContentText(track.info.artist)
            .setLargeIcon(track.cover)
            .setOngoing(player.isPlaying)
            .addAction(action(R.drawable.ic_media_previous, R.string.cd_previous, ACTION_PREVIOUS))
            .addAction(toggle)
            .addAction(action(R.drawable.ic_media_next, R.string.cd_next, ACTION_NEXT))
            .setStyle(Notification.MediaStyle().setMediaSession(session?.sessionToken).setShowActionsInCompactView(0, 1, 2))
            .build()
    }

    private fun action(@DrawableRes icon: Int, @StringRes title: Int, action: String): Notification.Action =
        Notification.Action.Builder(Icon.createWithResource(context, icon), context.getString(title), command(action)).build()

    private fun command(action: String): PendingIntent = PendingIntent.getService(
        context,
        0,
        Intent(context, MediaPlaybackService::class.java).setAction(action),
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )

    private fun openApp(): PendingIntent = PendingIntent.getActivity(
        context,
        NOTIF_ID_PLAYBACK,
        Intent(context, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP),
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )

    private fun ensureChannel() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        val channel = NotificationChannel(
            CHANNEL_PLAYBACK,
            context.getString(R.string.notif_channel_playback),
            NotificationManager.IMPORTANCE_LOW,
        )
        channel.setShowBadge(false)
        channel.setSound(null, null)
        channel.enableVibration(false)
        notifManager.createNotificationChannel(channel)
    }
}

private fun Bitmap.fitInto(maxPx: Int): Bitmap {
    val longest = maxOf(width, height)
    if (longest <= maxPx) return this
    return scale((width * maxPx / longest).coerceAtLeast(1), (height * maxPx / longest).coerceAtLeast(1))
}

/** Keeps the app alive while music plays, and carries the buttons of the notification to the player. */
class MediaPlaybackService : Service() {
    override fun attachBaseContext(newBase: Context) = super.attachBaseContext(AppLanguage.wrap(newBase))

    override fun onCreate() {
        super.onCreate()
        running = this
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val player = InAppPlayer.get(this)
        when (intent?.action) {
            ACTION_PREVIOUS -> player.previous()
            ACTION_TOGGLE -> player.togglePlaying()
            ACTION_NEXT -> player.next()
            ACTION_STOP -> player.stop()
            else -> goForeground(player)
        }
        if (player.queue == null) {
            // Also a tap on a notification that outlived the app
            stopForeground(STOP_FOREGROUND_REMOVE)
            getSystemService(NotificationManager::class.java).cancel(NOTIF_ID_PLAYBACK)
            stopSelf(startId)
        }
        return START_NOT_STICKY
    }

    /** Android wants this after every startForegroundService, even when the music was stopped in the meantime. */
    private fun goForeground(player: InAppPlayer) {
        isStarting = false
        try {
            val notification = player.session.notification()
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                startForeground(NOTIF_ID_PLAYBACK, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK)
            } else {
                startForeground(NOTIF_ID_PLAYBACK, notification)
            }
            isForeground = true
        } catch (e: IllegalStateException) {
            Log.w(TAG, "Android refused the playback service", e)
        }
        if (!player.holdsPlayback) detach()
    }

    /** The notification stays, but now it can be swiped away. */
    private fun detach() {
        if (!isForeground) return
        stopForeground(STOP_FOREGROUND_DETACH)
        isForeground = false
    }

    override fun onDestroy() {
        running = null
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null

    private var isForeground = false

    internal companion object {
        private var running: MediaPlaybackService? = null

        /** Asked for, but not there yet. Stopping the service at that point would crash the app. */
        private var isStarting = false

        fun enter(context: Context) {
            if (isStarting || running?.isForeground == true) return
            try {
                ContextCompat.startForegroundService(context, Intent(context, MediaPlaybackService::class.java))
                isStarting = true
            } catch (e: IllegalStateException) {
                // Android 12 and newer may refuse this in the background; the music plays without the service
                Log.w(TAG, "Android refused to start the playback service", e)
            }
        }

        fun pause() {
            running?.detach()
        }

        fun leave(context: Context) {
            if (!isStarting) context.stopService(Intent(context, MediaPlaybackService::class.java))
        }
    }
}
