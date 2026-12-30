package com.ghostrip.downloader.ui.main

import android.content.Intent
import android.net.Uri
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.KeyboardArrowRight
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.ghostrip.downloader.R
import com.ghostrip.downloader.data.LinkPreviews
import com.ghostrip.downloader.data.formatMegabytes
import com.ghostrip.downloader.engine.LinkPreview
import com.ghostrip.downloader.engine.UrlResolver
import com.ghostrip.downloader.service.DownloadJobUi
import com.ghostrip.downloader.service.JobStatus
import com.ghostrip.downloader.service.inQueueOrder
import com.ghostrip.downloader.ui.Panel
import com.ghostrip.downloader.ui.SectionLabel
import com.ghostrip.downloader.ui.theme.AccentOnOrange
import com.ghostrip.downloader.ui.theme.AccentOrange
import com.ghostrip.downloader.ui.theme.BorderHighlight
import com.ghostrip.downloader.ui.theme.BorderSubtle
import com.ghostrip.downloader.ui.theme.DangerRed
import com.ghostrip.downloader.ui.theme.DialogDark
import com.ghostrip.downloader.ui.theme.FgBright
import com.ghostrip.downloader.ui.theme.FgMuted
import com.ghostrip.downloader.ui.theme.FgNormal
import com.ghostrip.downloader.ui.theme.JetBrainsMono
import com.ghostrip.downloader.ui.theme.OkGreen
import com.ghostrip.downloader.ui.theme.RecessedDark
import kotlinx.coroutines.delay

private const val PROGRESS_MS = 200L
private const val DONE_HOLD_MS = 300L

private val DownloadJobUi.statusColor: Color
    get() = when (status) {
        JobStatus.RUNNING, JobStatus.QUEUED, JobStatus.WAITING_NETWORK -> AccentOrange
        JobStatus.PAUSED -> FgNormal
        JobStatus.DONE -> OkGreen
        JobStatus.ERROR -> DangerRed
        JobStatus.CANCELLED -> FgMuted
    }

private val DownloadJobUi.statusText: String
    get() = if (isActive && progress > 0f) stage else detail ?: stage

/** "63 / 100" for a list, otherwise nothing. */
private val DownloadJobUi.savedOfTotal: String
    get() = total?.let { "${savedIds.size.coerceAtMost(it)} / $it" }.orEmpty()

/** The title, or a word about it while the site has not answered yet; the address only when it never did. */
@Composable
private fun jobTitle(job: DownloadJobUi): String =
    job.name ?: if (job.isPending) stringResource(R.string.reading_title) else job.url

/** The picture of a link from the internet. */
@Composable
internal fun LinkCover(coverUrl: String?, size: Dp, modifier: Modifier = Modifier) {
    val cover by produceState(coverUrl?.let(LinkPreviews::cachedCover), coverUrl) {
        value = coverUrl?.let { LinkPreviews.cover(it) }
    }
    CoverTile(cover, size, modifier)
}

/** The tile is there from the start, so that nothing moves when the cover comes. */
@Composable
private fun JobCover(job: DownloadJobUi, size: Dp) {
    if (job.coverUrl == null && job.savedUri != null) {
        TrackThumbnail(job.savedUri, job.savedBytes, size)
    } else {
        LinkCover(job.coverUrl, size)
    }
}

/** What the link in the field points at, before anything is downloaded. */
@Composable
internal fun LinkPreviewRow(preview: LinkPreview?, modifier: Modifier = Modifier) {
    Row(modifier.fillMaxWidth().padding(horizontal = 4.dp), verticalAlignment = Alignment.CenterVertically) {
        LinkCover(preview?.coverUrl, 44.dp)
        Spacer(Modifier.width(12.dp))
        Column(Modifier.weight(1f)) {
            Text(
                text = preview?.title ?: stringResource(R.string.reading_title),
                color = if (preview != null) FgBright else FgMuted,
                fontSize = 15.sp,
                fontWeight = FontWeight.SemiBold,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            val details = listOfNotNull(
                preview?.artist,
                preview?.songCount?.let { pluralStringResource(R.plurals.song_count, it, it) },
            )
            if (details.isNotEmpty()) {
                Text(details.joinToString(" · "), color = FgMuted, fontSize = 13.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
        }
    }
}

/** The state of the queue in one row; a tap opens all of it. */
@Composable
internal fun DownloadQueueButton(jobs: List<DownloadJobUi>, onClick: () -> Unit) {
    val ordered = remember(jobs) { jobs.inQueueOrder() }
    val job = ordered.firstOrNull() ?: return
    Panel(borderColor = if (job.isPending) AccentOrange.copy(alpha = 0.55f) else BorderSubtle) {
        Column(
            Modifier
                .fillMaxWidth()
                .clickable(onClickLabel = stringResource(R.string.download_queue_open), onClick = onClick)
                .padding(horizontal = 12.dp, vertical = 9.dp),
        ) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                JobCover(job, 36.dp)
                Spacer(Modifier.width(12.dp))
                Column(Modifier.weight(1f)) {
                    Text(
                        text = jobTitle(job),
                        color = FgBright,
                        fontSize = 14.sp,
                        fontWeight = FontWeight.SemiBold,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                    Text(
                        text = job.statusText,
                        color = job.statusColor,
                        fontSize = 12.sp,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
                Spacer(Modifier.width(8.dp))
                // How many downloads are left, or how many cards there are to look at
                val left = jobs.count { it.isPending }
                Box(
                    modifier = Modifier
                        .heightIn(min = 22.dp)
                        .clip(CircleShape)
                        .background(if (left > 0) AccentOrange else RecessedDark)
                        .padding(horizontal = 8.dp, vertical = 2.dp),
                    contentAlignment = Alignment.Center,
                ) {
                    Text(
                        text = (if (left > 0) left else jobs.size).toString(),
                        color = if (left > 0) AccentOnOrange else FgNormal,
                        fontSize = 12.sp,
                        fontWeight = FontWeight.Bold,
                    )
                }
                Icon(Icons.AutoMirrored.Rounded.KeyboardArrowRight, contentDescription = null, tint = FgMuted, modifier = Modifier.size(20.dp))
            }
            JobProgress(job)
        }
    }
}

/** Every download with its own card: what runs now, what is next, what waits for the user, and what is finished. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun DownloadQueueSheet(jobs: List<DownloadJobUi>, viewModel: MainScreenViewModel, onClose: () -> Unit) {
    val player = viewModel.player
    val ordered = remember(jobs) { jobs.inQueueOrder() }
    ModalBottomSheet(
        onDismissRequest = onClose,
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        shape = RoundedCornerShape(topStart = 20.dp, topEnd = 20.dp),
        containerColor = DialogDark,
        dragHandle = { SheetHandle() },
    ) {
        Row(
            // As high as its buttons, so that the cards do not jump when the first job ends
            modifier = Modifier
                .fillMaxWidth()
                .heightIn(min = 48.dp)
                .padding(start = 20.dp, end = 12.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.SpaceBetween,
        ) {
            SectionLabel(stringResource(R.string.queue_header, jobs.size), color = FgNormal)
            Row {
                // One paused download has the same button on its card
                if (jobs.count { it.status == JobStatus.PAUSED } > 1) {
                    HeaderButton(stringResource(R.string.btn_resume_all), AccentOrange, viewModel::resumeAll)
                }
                if (jobs.any { !it.isPending && it.status != JobStatus.PAUSED }) {
                    HeaderButton(stringResource(R.string.btn_clear), FgNormal, viewModel::clearFinishedJobs)
                }
            }
        }
        LazyColumn(
            modifier = Modifier
                .heightIn(max = (LocalConfiguration.current.screenHeightDp * 0.7f).dp)
                .nestedScroll(KeepSheetOpen),
            verticalArrangement = Arrangement.spacedBy(8.dp),
            contentPadding = PaddingValues(start = 12.dp, end = 12.dp, top = 4.dp, bottom = 16.dp),
        ) {
            items(ordered, key = { it.id }) { job ->
                DownloadJobCard(
                    job = job,
                    isCurrent = job.savedUri != null && player.current?.uri == job.savedUri,
                    isPlaying = player.isPlaying,
                    onCancel = { viewModel.cancelJob(job.id) },
                    onRemove = { viewModel.removeJob(job.id) },
                    onSkipWait = { viewModel.skipWait(job.id) },
                    onListen = {
                        job.savedUri?.let { uri ->
                            if (player.current?.uri == uri) player.togglePlaying() else viewModel.playSaved(uri, job.savedMime)
                        }
                    },
                    onRetry = { updateEngine -> viewModel.retryJob(job, updateEngine) },
                    modifier = Modifier.animateItem(),
                )
            }
        }
    }
}

@Composable
private fun HeaderButton(text: String, color: Color, onClick: () -> Unit) {
    TextButton(onClick = onClick, contentPadding = PaddingValues(horizontal = 8.dp, vertical = 2.dp)) {
        SectionLabel(text.uppercase(), color = color)
    }
}

/**
 * Set like the cards of the library: the title and what people read in Inter, below them one line of
 * technical details in JetBrains Mono. A line never mixes the two.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun DownloadJobCard(
    job: DownloadJobUi,
    isCurrent: Boolean,
    isPlaying: Boolean,
    onCancel: () -> Unit,
    onRemove: () -> Unit,
    onSkipWait: () -> Unit,
    onListen: () -> Unit,
    onRetry: (updateEngine: Boolean) -> Unit,
    modifier: Modifier = Modifier,
) {
    val context = LocalContext.current
    Panel(modifier = modifier, borderColor = if (job.isActive) BorderHighlight else BorderSubtle) {
        Column(modifier = Modifier.padding(horizontal = 10.dp, vertical = 8.dp)) {
            Row(modifier = Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                JobCover(job, 46.dp)
                Spacer(Modifier.width(10.dp))
                Column(modifier = Modifier.weight(1f)) {
                    Text(
                        text = jobTitle(job),
                        color = FgBright,
                        fontSize = 15.sp,
                        fontWeight = FontWeight.SemiBold,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                    (job.current ?: job.artist)?.let {
                        Text(it, color = FgNormal, fontSize = 13.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    }
                    Text(
                        text = job.statusText,
                        color = job.statusColor,
                        fontSize = 13.sp,
                        maxLines = 6,
                        overflow = TextOverflow.Ellipsis,
                    )
                    Text(
                        text = listOf(
                            if (job.isBeam) stringResource(R.string.beam_badge) else job.format.badge,
                            job.savedOfTotal,
                            if (job.isActive && job.progress > 0f) "${(job.progress * 100).toInt()}%" else "",
                            formatMegabytes(job.savedBytes),
                        ).filter { it.isNotEmpty() }.joinToString(" · "),
                        color = FgMuted,
                        fontSize = 11.sp,
                        maxLines = 1,
                        style = TextStyle(fontFamily = JetBrainsMono, fontFeatureSettings = "tnum"),
                    )
                }
                Spacer(Modifier.width(8.dp))
                if (job.isPending) {
                    TextButton(onClick = onCancel) {
                        Text(stringResource(R.string.btn_cancel), color = DangerRed, fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
                    }
                } else if (job.savedUri != null) {
                    PlayPauseButton(isCurrent, isPlaying, onListen)
                }
            }

            JobProgress(job)

            if (job.canSkipWait || (!job.isPending && (job.canRetry || job.searchQuery != null))) {
                FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    if (job.canSkipWait) {
                        JobTextButton(stringResource(R.string.btn_try_now), onClick = onSkipWait)
                    } else if (job.canRetry) {
                        val goesOn = job.status == JobStatus.PAUSED || job.status == JobStatus.CANCELLED
                        val label = if (goesOn) R.string.btn_resume else R.string.btn_retry
                        JobTextButton(stringResource(label)) { onRetry(false) }
                    }
                    if (job.offersEngineUpdate) {
                        JobTextButton(stringResource(R.string.btn_update_retry)) { onRetry(true) }
                    }
                    job.searchQuery?.let { query ->
                        JobTextButton(stringResource(R.string.btn_search_youtube)) {
                            val intent = Intent(Intent.ACTION_VIEW, Uri.parse(UrlResolver.youtubeSearchUrl(query)))
                            runCatching { context.startActivity(intent) }
                        }
                    }
                    if (job.status == JobStatus.PAUSED) {
                        JobTextButton(stringResource(R.string.btn_remove), FgMuted, onRemove)
                    }
                }
            }
        }
    }
}

@Composable
private fun JobTextButton(text: String, color: Color = AccentOrange, onClick: () -> Unit) {
    TextButton(onClick = onClick, contentPadding = PaddingValues(horizontal = 4.dp, vertical = 2.dp)) {
        Text(text, color = color, fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
    }
}

/** Runs smoothly between the values, ends full and green, and only then folds away. */
@Composable
private fun JobProgress(job: DownloadJobUi) {
    // A job that only waits for its turn has nothing to show yet
    val isActive = job.status == JobStatus.RUNNING
    val isDone = job.status == JobStatus.DONE
    var isShown by remember { mutableStateOf(isActive) }
    LaunchedEffect(isActive, isDone) {
        if (isDone && isShown) delay(PROGRESS_MS + DONE_HOLD_MS)
        isShown = isActive
    }
    val progress by animateFloatAsState(job.progress, tween(PROGRESS_MS.toInt()), label = "jobProgress")
    val color by animateColorAsState(if (isDone) OkGreen else AccentOrange, tween(PROGRESS_MS.toInt()), label = "jobColor")

    AnimatedVisibility(
        visible = isShown,
        enter = expandVertically(tween(ENTER_MS)) + fadeIn(tween(ENTER_MS)),
        exit = shrinkVertically(tween(ENTER_MS)) + fadeOut(tween(ENTER_MS)),
    ) {
        val modifier = Modifier
            .fillMaxWidth()
            .padding(top = 10.dp)
        if (job.progress > 0f || !isActive) {
            LinearProgressIndicator(progress = { progress }, modifier = modifier, color = color, trackColor = RecessedDark)
        } else {
            LinearProgressIndicator(modifier = modifier, color = color, trackColor = RecessedDark)
        }
    }
}
