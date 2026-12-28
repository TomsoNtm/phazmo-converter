package com.ghostrip.downloader

import android.content.Intent
import android.os.Bundle
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Download
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.ghostrip.downloader.data.AppPrefs
import com.ghostrip.downloader.engine.AudioFormat
import com.ghostrip.downloader.engine.BeamClient
import com.ghostrip.downloader.engine.UrlResolver
import com.ghostrip.downloader.service.DownloadCoordinator
import com.ghostrip.downloader.service.DownloadService
import com.ghostrip.downloader.ui.theme.AccentOnOrange
import com.ghostrip.downloader.ui.theme.AccentOrange
import com.ghostrip.downloader.ui.theme.AccentOrangeSoft
import com.ghostrip.downloader.ui.theme.BorderSubtle
import com.ghostrip.downloader.ui.theme.FgBright
import com.ghostrip.downloader.ui.theme.FgMuted
import com.ghostrip.downloader.ui.theme.FgNormal
import com.ghostrip.downloader.ui.theme.GhostRipTheme
import com.ghostrip.downloader.ui.theme.RecessedDark

class ShareSheetActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        val sharedText = if (intent?.action == Intent.ACTION_SEND && intent.type == "text/plain") {
            intent.getStringExtra(Intent.EXTRA_TEXT).orEmpty()
        } else {
            ""
        }
        val extractedUrl = UrlResolver.extractUrl(sharedText) ?: sharedText.trim()
        if (extractedUrl.isEmpty()) {
            finish()
            return
        }

        BeamClient.parseAddress(sharedText)?.let { address ->
            startActivity(
                Intent(this, MainActivity::class.java)
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                    .putExtra(MainActivity.EXTRA_BEAM_ADDRESS, address.url),
            )
            finish()
            return
        }

        DownloadCoordinator.warmUp(applicationContext)
        val initialFormat = AppPrefs(this).getDefaultFormat()

        setContent {
            GhostRipTheme {
                ShareBottomSheetContent(
                    url = extractedUrl,
                    initialFormat = initialFormat,
                    onDismiss = { finish() },
                    onStartDownload = { chosenFormat ->
                        DownloadService.enqueue(applicationContext, extractedUrl, chosenFormat)
                        Toast.makeText(
                            applicationContext,
                            getString(R.string.share_started_toast),
                            Toast.LENGTH_SHORT,
                        ).show()
                        finish()
                    },
                )
            }
        }
    }
}

@Composable
private fun ShareBottomSheetContent(
    url: String,
    initialFormat: AudioFormat,
    onDismiss: () -> Unit,
    onStartDownload: (AudioFormat) -> Unit,
) {
    var selectedFormat by remember { mutableStateOf(initialFormat) }

    Box(
        modifier = Modifier
            .fillMaxSize()
            .clickable(
                interactionSource = remember { MutableInteractionSource() },
                indication = null,
                onClick = onDismiss,
            ),
        contentAlignment = Alignment.BottomCenter,
    ) {
        Surface(
            color = Color(0xFF141418),
            shape = RoundedCornerShape(topStart = 20.dp, topEnd = 20.dp),
            border = BorderStroke(1.dp, BorderSubtle),
            modifier = Modifier
                .fillMaxWidth()
                .clickable(
                    interactionSource = remember { MutableInteractionSource() },
                    indication = null,
                    onClick = {},
                ),
        ) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .navigationBarsPadding()
                    .padding(horizontal = 18.dp, vertical = 16.dp),
            ) {
                // Drag handle
                Box(
                    modifier = Modifier
                        .align(Alignment.CenterHorizontally)
                        .width(36.dp)
                        .height(4.dp)
                        .clip(RoundedCornerShape(2.dp))
                        .background(Color.White.copy(alpha = 0.22f)),
                )

                Spacer(Modifier.height(14.dp))

                Row(verticalAlignment = Alignment.CenterVertically) {
                    Image(
                        painter = painterResource(id = R.drawable.ic_ghostrip),
                        contentDescription = null,
                        modifier = Modifier
                            .size(28.dp)
                            .clip(RoundedCornerShape(7.dp)),
                    )
                    Spacer(Modifier.width(10.dp))
                    Column(modifier = Modifier.weight(1f)) {
                        Text(
                            text = stringResource(R.string.share_title),
                            color = FgBright,
                            fontSize = 15.sp,
                            fontWeight = FontWeight.Bold,
                        )
                        Text(
                            text = url,
                            color = FgMuted,
                            fontSize = 11.sp,
                            fontFamily = FontFamily.Monospace,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                }

                Spacer(Modifier.height(14.dp))

                val formats = AudioFormat.entries
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    ShareFormatChip(
                        format = formats[0],
                        selected = selectedFormat == formats[0],
                        onClick = { selectedFormat = formats[0] },
                        modifier = Modifier.weight(1f),
                    )
                    ShareFormatChip(
                        format = formats[1],
                        selected = selectedFormat == formats[1],
                        onClick = { selectedFormat = formats[1] },
                        modifier = Modifier.weight(1f),
                    )
                }
                Spacer(Modifier.height(8.dp))
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    ShareFormatChip(
                        format = formats[2],
                        selected = selectedFormat == formats[2],
                        onClick = { selectedFormat = formats[2] },
                        modifier = Modifier.weight(1f),
                    )
                    ShareFormatChip(
                        format = formats[3],
                        selected = selectedFormat == formats[3],
                        onClick = { selectedFormat = formats[3] },
                        modifier = Modifier.weight(1f),
                    )
                }

                Spacer(Modifier.height(14.dp))

                Button(
                    onClick = { onStartDownload(selectedFormat) },
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(48.dp),
                    shape = RoundedCornerShape(10.dp),
                    colors = ButtonDefaults.buttonColors(
                        containerColor = AccentOrange,
                        contentColor = AccentOnOrange,
                    ),
                ) {
                    Icon(
                        imageVector = Icons.Rounded.Download,
                        contentDescription = null,
                        modifier = Modifier.size(18.dp),
                    )
                    Spacer(Modifier.width(8.dp))
                    Text(
                        text = stringResource(R.string.share_download_bg),
                        fontSize = 13.sp,
                        fontWeight = FontWeight.ExtraBold,
                    )
                }
            }
        }
    }
}

@Composable
private fun ShareFormatChip(
    format: AudioFormat,
    selected: Boolean,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
) {
    Surface(
        color = if (selected) AccentOrangeSoft else RecessedDark,
        shape = RoundedCornerShape(8.dp),
        border = BorderStroke(1.dp, if (selected) AccentOrange else BorderSubtle),
        modifier = modifier
            .clip(RoundedCornerShape(8.dp))
            .clickable(onClick = onClick),
    ) {
        Column(modifier = Modifier.padding(horizontal = 11.dp, vertical = 9.dp)) {
            Text(
                text = format.title,
                color = if (selected) AccentOrange else FgBright,
                fontSize = 12.sp,
                fontWeight = FontWeight.Bold,
                fontFamily = FontFamily.Monospace,
                maxLines = 1,
            )
            Text(
                text = format.subtitle,
                color = if (selected) FgNormal else FgMuted,
                fontSize = 10.sp,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
    }
}
