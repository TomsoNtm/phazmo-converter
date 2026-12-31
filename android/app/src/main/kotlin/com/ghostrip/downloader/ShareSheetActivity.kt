package com.ghostrip.downloader

import android.Manifest
import android.content.Context
import android.content.Intent
import android.os.Bundle
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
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
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.ghostrip.downloader.data.AppPrefs
import com.ghostrip.downloader.data.LinkPreviews
import com.ghostrip.downloader.engine.AudioFormat
import com.ghostrip.downloader.engine.BeamClient
import com.ghostrip.downloader.engine.UrlResolver
import com.ghostrip.downloader.service.DownloadCoordinator
import com.ghostrip.downloader.service.DownloadService
import com.ghostrip.downloader.ui.Download
import com.ghostrip.downloader.ui.main.LinkCover
import com.ghostrip.downloader.ui.main.QualityChip
import com.ghostrip.downloader.ui.main.QualitySheet
import com.ghostrip.downloader.ui.theme.AccentOnOrange
import com.ghostrip.downloader.ui.theme.AccentOrange
import com.ghostrip.downloader.ui.theme.BorderSubtle
import com.ghostrip.downloader.ui.theme.DialogDark
import com.ghostrip.downloader.ui.theme.FgBright
import com.ghostrip.downloader.ui.theme.FgMuted
import com.ghostrip.downloader.ui.theme.GhostRipTheme
import com.ghostrip.downloader.ui.theme.Inter
import com.ghostrip.downloader.ui.theme.JetBrainsMono

class ShareSheetActivity : ComponentActivity() {
    /** Starts the download that waited for the answer. After a refusal too: a folder chosen by the user works without it. */
    private var onAnswer: (() -> Unit)? = null
    private val storagePermission = registerForActivityResult(ActivityResultContracts.RequestPermission()) { onAnswer?.invoke() }

    override fun attachBaseContext(newBase: Context) = super.attachBaseContext(AppLanguage.wrap(newBase))

    /** Leaving the sheet closes it. `noHistory` would do that too, but then the permission answer never arrives. */
    override fun onStop() {
        super.onStop()
        if (!isChangingConfigurations) finish()
    }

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
                        val start = {
                            DownloadService.enqueue(applicationContext, extractedUrl, chosenFormat)
                            Toast.makeText(
                                applicationContext,
                                getString(R.string.share_started_toast),
                                Toast.LENGTH_SHORT,
                            ).show()
                            finish()
                        }
                        if (needsStoragePermission()) {
                            onAnswer = start
                            storagePermission.launch(Manifest.permission.WRITE_EXTERNAL_STORAGE)
                        } else {
                            start()
                        }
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
    var isQualityOpen by remember { mutableStateOf(false) }
    if (isQualityOpen) QualitySheet(selectedFormat, onSelect = { selectedFormat = it }, onClose = { isQualityOpen = false })
    // The title comes while the user still picks the format
    val preview by produceState(LinkPreviews.cached(url), url) { value = LinkPreviews.load(url) }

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
            color = DialogDark,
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
                    if (preview?.coverUrl != null) {
                        LinkCover(preview?.coverUrl, 44.dp)
                    } else {
                        Image(
                            painter = painterResource(id = R.drawable.ic_ghostrip),
                            contentDescription = null,
                            modifier = Modifier
                                .size(44.dp)
                                .clip(RoundedCornerShape(8.dp)),
                        )
                    }
                    Spacer(Modifier.width(10.dp))
                    Column(modifier = Modifier.weight(1f)) {
                        Text(
                            text = preview?.title ?: stringResource(R.string.share_title),
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            color = FgBright,
                            fontSize = 15.sp,
                            fontWeight = FontWeight.Bold,
                        )
                        Text(
                            text = preview?.let { listOfNotNull(it.artist, it.songCount?.let { n -> pluralStringResource(R.plurals.song_count, n, n) }).joinToString(" · ") }
                                ?.takeIf { it.isNotEmpty() }
                                ?: url,
                            color = FgMuted,
                            fontSize = 12.sp,
                            fontFamily = if (preview == null) JetBrainsMono else Inter,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                }

                Spacer(Modifier.height(14.dp))

                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                    Text(stringResource(R.string.quality_title), color = FgMuted, fontSize = 14.sp, modifier = Modifier.weight(1f))
                    QualityChip(selectedFormat) { isQualityOpen = true }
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
                        fontWeight = FontWeight.Bold,
                    )
                }
            }
        }
    }
}
