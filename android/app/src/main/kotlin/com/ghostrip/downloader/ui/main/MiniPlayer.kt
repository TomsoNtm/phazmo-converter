package com.ghostrip.downloader.ui.main

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Close
import androidx.compose.material.icons.rounded.PlayArrow
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.ghostrip.downloader.R
import com.ghostrip.downloader.data.fileLabel
import com.ghostrip.downloader.ui.Pause
import com.ghostrip.downloader.ui.SkipNext
import com.ghostrip.downloader.ui.theme.AccentOrange
import com.ghostrip.downloader.ui.theme.FgBright
import com.ghostrip.downloader.ui.theme.FgMuted

/** The bar above the tabs. A tap anywhere but on the buttons opens the full player. */
@Composable
internal fun MiniPlayer(player: InAppPlayer, onOpen: () -> Unit) {
    val item = player.current ?: return
    val info = rememberTrackInfo(item.uri, item.sizeBytes, item.fileName)

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .background(Color(0xFF141318))
            .clickable(onClickLabel = stringResource(R.string.cd_open_now_playing), onClick = onOpen),
    ) {
        Box(
            modifier = Modifier
                .fillMaxWidth()
                .height(2.5.dp)
                .drawBehind {
                    drawRect(Color(0xFF23222A))
                    if (player.durationMs > 0) {
                        val part = (player.currentPositionMs.toFloat() / player.durationMs).coerceIn(0f, 1f)
                        drawRect(AccentOrange, size = Size(size.width * part, size.height))
                    }
                },
        )
        Row(
            modifier = Modifier.padding(start = 12.dp, end = 4.dp, top = 6.dp, bottom = 6.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            TrackThumbnail(item.uri, item.sizeBytes, 40.dp)
            Spacer(Modifier.width(10.dp))
            Column(modifier = Modifier.weight(1f)) {
                Text(
                    text = info.title,
                    color = FgBright,
                    fontSize = 13.sp,
                    fontWeight = FontWeight.SemiBold,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                Text(
                    text = info.artist ?: fileLabel(item.fileName, item.sizeBytes),
                    color = FgMuted,
                    fontSize = 12.sp,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
            Spacer(Modifier.width(4.dp))
            PlayerButton(
                icon = if (player.isPlaying) Icons.Rounded.Pause else Icons.Rounded.PlayArrow,
                description = stringResource(if (player.isPlaying) R.string.cd_pause else R.string.cd_play),
                tint = AccentOrange,
                iconSize = 28.dp,
                onClick = player::togglePlaying,
            )
            PlayerButton(
                icon = Icons.Rounded.SkipNext,
                description = stringResource(R.string.cd_next),
                enabled = player.hasNext,
                onClick = player::next,
            )
            PlayerButton(
                icon = Icons.Rounded.Close,
                description = stringResource(R.string.cd_close_player),
                tint = FgMuted,
                iconSize = 20.dp,
                onClick = player::stop,
            )
        }
    }
}

/** An icon with a touch target of 48 dp. */
@Composable
internal fun PlayerButton(
    icon: ImageVector,
    description: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    tint: Color = FgBright,
    iconSize: Dp = 26.dp,
) {
    IconButton(onClick = onClick, enabled = enabled, modifier = modifier.size(48.dp)) {
        Icon(
            imageVector = icon,
            contentDescription = description,
            tint = if (enabled) tint else FgMuted.copy(alpha = 0.4f),
            modifier = Modifier.size(iconSize),
        )
    }
}
