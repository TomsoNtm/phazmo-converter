package com.ghostrip.downloader.ui.main

import android.content.Intent
import android.net.Uri
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Search
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.LinearProgressIndicator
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
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.ghostrip.downloader.R
import com.ghostrip.downloader.data.LinkPreviews
import com.ghostrip.downloader.data.MusicLibrary
import com.ghostrip.downloader.data.Song
import com.ghostrip.downloader.engine.AudioFormat
import com.ghostrip.downloader.engine.BeamClient
import com.ghostrip.downloader.engine.LinkPreview
import com.ghostrip.downloader.engine.MatchCandidate
import com.ghostrip.downloader.engine.UrlResolver
import com.ghostrip.downloader.service.DownloadJobUi
import com.ghostrip.downloader.service.JobStatus
import com.ghostrip.downloader.service.unsettled
import com.ghostrip.downloader.ui.AppButton
import com.ghostrip.downloader.ui.AppSheet
import com.ghostrip.downloader.ui.AppTextField
import com.ghostrip.downloader.ui.ButtonLook
import com.ghostrip.downloader.ui.ChevronDown
import com.ghostrip.downloader.ui.Close
import com.ghostrip.downloader.ui.ContentPaste
import com.ghostrip.downloader.ui.Devices
import com.ghostrip.downloader.ui.Download
import com.ghostrip.downloader.ui.EmptyNote
import com.ghostrip.downloader.ui.IconAction
import com.ghostrip.downloader.ui.OptionRow
import com.ghostrip.downloader.ui.PlayArrow
import com.ghostrip.downloader.ui.SheetHeader
import com.ghostrip.downloader.ui.SheetRow
import com.ghostrip.downloader.ui.TextAction
import com.ghostrip.downloader.ui.library.HomeHeader
import com.ghostrip.downloader.ui.library.RowTexts
import com.ghostrip.downloader.ui.library.UNDER_PLAYER
import com.ghostrip.downloader.ui.rememberLast
import com.ghostrip.downloader.ui.theme.AccentOrange
import com.ghostrip.downloader.ui.theme.AccentOrangeSoft
import com.ghostrip.downloader.ui.theme.DangerRed
import com.ghostrip.downloader.ui.theme.FgBright
import com.ghostrip.downloader.ui.theme.FgMuted
import com.ghostrip.downloader.ui.theme.RaisedDark
import com.ghostrip.downloader.ui.theme.RecessedDark

private const val WAITING_SHOWN = 4

/** One field for a link or a title, what it leads to, and below it only what is still being downloaded. */
@Composable
internal fun DownloadTab(state: MainUiState, library: MusicLibrary, viewModel: MainScreenViewModel, topBar: @Composable () -> Unit, onPlay: (Song) -> Unit) {
    val clipboard = LocalClipboardManager.current
    val focusManager = LocalFocusManager.current
    val text = state.urlInput
    var isQualityOpen by remember { mutableStateOf(false) }
    if (isQualityOpen) QualitySheet(state.format, viewModel::onFormatChange, onClose = { isQualityOpen = false })
    val chip = @Composable { QualityChip(state.format) { isQualityOpen = true } }
    val jobs = remember(state.jobs) { state.jobs.unsettled() }

    Column(Modifier.fillMaxSize()) {
        topBar()
        AppTextField(
            value = text,
            onValueChange = viewModel::onUrlChange,
            hint = stringResource(R.string.download_hint),
            // The usual keyboard would correct an address and start it with a capital letter
            keyboardOptions = KeyboardOptions(autoCorrectEnabled = false, imeAction = ImeAction.Done),
            modifier = Modifier.padding(start = 16.dp, end = 16.dp, bottom = 8.dp),
        ) {
            if (text.isNotEmpty()) {
                IconAction(Icons.Rounded.Close, stringResource(R.string.cd_clear), { viewModel.onUrlChange("") }, iconSize = 18.dp)
            } else {
                IconAction(Icons.Rounded.ContentPaste, stringResource(R.string.cd_paste), { clipboard.getText()?.text?.let(viewModel::onUrlChange) }, tint = AccentOrange, iconSize = 20.dp)
            }
        }
        LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(bottom = UNDER_PLAYER)) {
            if (text.isBlank()) {
                item("beam") {
                    AppButton(
                        text = stringResource(R.string.beam),
                        onClick = { viewModel.openBeam() },
                        modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp),
                        look = ButtonLook.QUIET,
                        icon = Icons.Rounded.Devices,
                        height = 48.dp,
                    )
                }
            }
            item("clipboard") { ClipboardOffer(state.clipboardSuggestion, viewModel) }
            if (text.isNotBlank()) {
                if (isSearchText(text)) {
                    songResults(state, library, chip, onPlay) {
                        focusManager.clearFocus()
                        viewModel.download(it)
                    }
                } else if (text.trim().length >= 2) {
                    item("link") {
                        LinkResult(state, chip) {
                            focusManager.clearFocus()
                            viewModel.startDownload()
                        }
                    }
                }
            }
            jobRows(jobs, viewModel)
            if (jobs.isEmpty() && text.isBlank()) {
                item("hint") {
                    Text(
                        text = stringResource(R.string.download_empty),
                        color = FgMuted,
                        fontSize = 14.sp,
                        textAlign = TextAlign.Center,
                        modifier = Modifier.fillMaxWidth().padding(horizontal = 32.dp, vertical = 32.dp),
                    )
                }
            }
        }
    }
}

// What the text in the field leads to

private fun LazyListScope.songResults(
    state: MainUiState,
    library: MusicLibrary,
    chip: @Composable () -> Unit,
    onPlay: (Song) -> Unit,
    onDownload: (MatchCandidate) -> Unit,
) {
    val found = state.found.orEmpty()
    item("results") { ResultsHeader(stringResource(R.string.results), chip) }
    if (found.isEmpty()) {
        item("no results") {
            if (state.isSearching) {
                Box(Modifier.fillMaxWidth().padding(vertical = 32.dp), contentAlignment = Alignment.Center) { Spinner(28.dp) }
            } else if (state.found != null) {
                EmptyNote(stringResource(R.string.results_none), stringResource(R.string.results_none_text))
            }
        }
    }
    items(found, { "song ${it.url}" }) { song ->
        val owned = remember(library, song) { library.owned(song.title, song.uploader) }
        val isRunning = state.jobs.any { it.url == song.url && it.isPending }
        SongResult(song, owned, isRunning, onPlay) { onDownload(song) }
    }
}

@Composable
private fun SongResult(song: MatchCandidate, owned: Song?, isRunning: Boolean, onPlay: (Song) -> Unit, onDownload: () -> Unit) {
    val length = song.durationSec?.let { formatTime((it * 1000).toLong()) }
    Row(
        Modifier
            .fillMaxWidth()
            .then(if (owned != null) Modifier.clickable(role = Role.Button) { onPlay(owned) } else Modifier)
            .heightIn(min = 60.dp)
            .padding(start = 16.dp, end = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        LinkCover(song.coverUrl, 46.dp)
        Spacer(Modifier.width(12.dp))
        if (owned != null) {
            Column(Modifier.weight(1f)) {
                RowTexts(song.title, null)
                Text(stringResource(R.string.already_here), color = AccentOrange, fontSize = 13.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
            Icon(Icons.Rounded.PlayArrow, contentDescription = null, tint = AccentOrange, modifier = Modifier.padding(horizontal = 12.dp).size(20.dp))
        } else {
            RowTexts(song.title, listOfNotNull(song.uploader.ifEmpty { null }, length).joinToString(" · "), Modifier.weight(1f))
            if (isRunning) {
                Box(Modifier.size(44.dp), contentAlignment = Alignment.Center) { Spinner(20.dp) }
            } else {
                IconAction(Icons.Rounded.Download, stringResource(R.string.cd_download, song.title), onDownload, tint = AccentOrange, iconSize = 24.dp)
            }
        }
    }
}

@Composable
private fun LinkResult(state: MainUiState, chip: @Composable () -> Unit, onDownload: () -> Unit) {
    val isBeam = remember(state.urlInput) { BeamClient.parseAddress(state.urlInput) != null }
    Column(Modifier.fillMaxWidth()) {
        ResultsHeader(stringResource(R.string.result_link), if (isBeam) ({}) else chip)
        val preview = state.linkPreview
        if (preview != null || state.isReadingLink) LinkPreviewRow(preview, Modifier.padding(horizontal = 16.dp, vertical = 4.dp))
        val count = preview?.songCount
        AppButton(
            text = when {
                isBeam -> stringResource(R.string.beam_connect)
                count != null && count > 1 -> pluralStringResource(R.plurals.download_songs, count, count)
                else -> stringResource(R.string.btn_download)
            },
            onClick = onDownload,
            icon = if (isBeam) Icons.Rounded.Devices else Icons.Rounded.Download,
            modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp),
        )
    }
}

@Composable
private fun ResultsHeader(title: String, chip: @Composable () -> Unit) {
    HomeHeader(title, action = {
        chip()
        Spacer(Modifier.width(10.dp))
    }, onAll = null)
}

/** The picture of a link from the internet. */
@Composable
internal fun LinkCover(coverUrl: String?, size: Dp, modifier: Modifier = Modifier) {
    val cover by produceState(coverUrl?.let(LinkPreviews::cachedCover), coverUrl) {
        value = coverUrl?.let { LinkPreviews.cover(it) }
    }
    CoverTile(cover, size, modifier)
}

/** What the link in the field points at, before anything is downloaded. */
@Composable
private fun LinkPreviewRow(preview: LinkPreview?, modifier: Modifier = Modifier) {
    Row(modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        LinkCover(preview?.coverUrl, 52.dp)
        Spacer(Modifier.width(12.dp))
        val details = listOfNotNull(preview?.artist, preview?.songCount?.let { pluralStringResource(R.plurals.song_count, it, it) })
        RowTexts(preview?.title ?: stringResource(R.string.reading_title), details.joinToString(" · "), titleColor = if (preview != null) FgBright else FgMuted)
    }
}

/** Offers a link that was copied in another app. */
@Composable
private fun ClipboardOffer(suggestion: ClipboardSuggestion?, viewModel: MainScreenViewModel) {
    val shown = rememberLast(suggestion)
    AnimatedVisibility(
        visible = suggestion != null,
        enter = expandVertically(tween(ENTER_MS)) + fadeIn(tween(ENTER_MS)),
        exit = shrinkVertically(tween(EXIT_MS)) + fadeOut(tween(EXIT_MS)),
    ) {
        val source = when (shown?.sourceKey) {
            "spotify" -> stringResource(R.string.source_spotify)
            "youtube" -> stringResource(R.string.source_youtube)
            "soundcloud" -> stringResource(R.string.source_soundcloud)
            "bandcamp" -> stringResource(R.string.source_bandcamp)
            else -> stringResource(R.string.source_music)
        }
        NoticeBar(stringResource(R.string.clipboard_detected, source)) {
            TextAction(stringResource(R.string.clipboard_paste), viewModel::acceptClipboardSuggestion)
            IconAction(Icons.Rounded.Close, stringResource(R.string.cd_dismiss), viewModel::dismissClipboardSuggestion, iconSize = 16.dp)
        }
    }
}

@Composable
private fun NoticeBar(text: String, actions: @Composable () -> Unit) {
    Row(
        Modifier
            .padding(horizontal = 16.dp, vertical = 4.dp)
            .fillMaxWidth()
            .clip(RoundedCornerShape(14.dp))
            .background(RaisedDark)
            .heightIn(min = 52.dp)
            .padding(start = 16.dp, end = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(text, color = FgBright, fontSize = 14.sp, fontWeight = FontWeight.SemiBold, modifier = Modifier.weight(1f).padding(vertical = 6.dp))
        actions()
    }
}

// The quality

/** The small button over the results; the sheet behind it has the rare formats too. */
@Composable
internal fun QualityChip(format: AudioFormat, onClick: () -> Unit) {
    val description = stringResource(R.string.cd_quality, format.name)
    Row(
        Modifier
            .clip(CircleShape)
            .clickable(role = Role.Button, onClick = onClick)
            .heightIn(min = 44.dp)
            .semantics(mergeDescendants = true) { contentDescription = description },
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Row(
            Modifier.clip(CircleShape).background(AccentOrangeSoft).heightIn(min = 32.dp).padding(start = 13.dp, end = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(format.name, color = AccentOrange, fontSize = 14.sp, fontWeight = FontWeight.SemiBold)
            Spacer(Modifier.width(3.dp))
            Icon(Icons.Rounded.ChevronDown, contentDescription = null, tint = AccentOrange, modifier = Modifier.size(15.dp))
        }
    }
}

/** [showsAll] starts with the formats few people need; otherwise they unfold. */
@Composable
internal fun QualitySheet(format: AudioFormat, onSelect: (AudioFormat) -> Unit, onClose: () -> Unit, showsAll: Boolean = false) {
    val common = listOf(AudioFormat.M4A, AudioFormat.MP3)
    var isUnfolded by remember { mutableStateOf(showsAll || format !in common) }
    AppSheet(onClose) {
        SheetHeader(stringResource(R.string.quality_title))
        (if (isUnfolded) common + (AudioFormat.entries - common.toSet()) else common).forEach {
            OptionRow(stringResource(it.title), it == format, {
                onSelect(it)
                onClose()
            }, stringResource(it.subtitle))
        }
        if (!isUnfolded) SheetRow(stringResource(R.string.quality_more), Icons.Rounded.ChevronDown, { isUnfolded = true })
    }
}

// The queue

private fun LazyListScope.jobRows(jobs: List<DownloadJobUi>, viewModel: MainScreenViewModel) {
    if (jobs.isEmpty()) return
    val pending = jobs.filter { it.isPending }
    val paused = jobs.filter { it.status == JobStatus.PAUSED }
    val left = pending.size + paused.size
    item("jobs") {
        HomeHeader(
            title = if (left > 0) pluralStringResource(R.plurals.downloads_left, left, left) else stringResource(R.string.downloads_failed),
            action = {
                if (left > 1) TextAction(stringResource(R.string.cancel_all), { viewModel.cancelJobs(pending + paused) })
            },
            onAll = null,
        )
    }
    if (jobs.any { it.waitsForWifi }) {
        item("wifi") {
            NoticeBar(stringResource(R.string.waiting_wifi)) { TextAction(stringResource(R.string.download_anyway), viewModel::downloadAnyway) }
        }
    } else if (paused.size > 1) {
        item("paused") {
            NoticeBar(stringResource(R.string.stage_paused)) { TextAction(stringResource(R.string.btn_resume_all), viewModel::resumeAll) }
        }
    }
    val waiting = jobs.filter { it.status == JobStatus.QUEUED }
    items(jobs - waiting.toSet(), { "job ${it.id}" }) { JobRow(it, viewModel) }
    item("waiting") { WaitingJobs(waiting, viewModel) }
}

/** The next few; a long queue unfolds. */
@Composable
private fun WaitingJobs(jobs: List<DownloadJobUi>, viewModel: MainScreenViewModel) {
    var showsAll by remember { mutableStateOf(false) }
    Column {
        (if (showsAll) jobs else jobs.take(WAITING_SHOWN)).forEach { JobRow(it, viewModel) }
        if (!showsAll && jobs.size > WAITING_SHOWN) {
            TextAction(stringResource(R.string.show_more, jobs.size - WAITING_SHOWN), { showsAll = true }, Modifier.padding(horizontal = 6.dp))
        }
    }
}

@Composable
private fun Spinner(size: Dp) = CircularProgressIndicator(Modifier.size(size), color = AccentOrange, strokeWidth = 2.dp)

/** One download: what it is, one word about where it is, and a cross to stop it. */
@Composable
private fun JobRow(job: DownloadJobUi, viewModel: MainScreenViewModel) {
    val context = LocalContext.current
    val title = job.name ?: if (job.isPending) stringResource(R.string.reading_title) else job.url
    val isRunning = job.status == JobStatus.RUNNING
    val hasFailed = job.status == JobStatus.ERROR || job.status == JobStatus.DONE
    Column(Modifier.fillMaxWidth()) {
        Row(Modifier.heightIn(min = 60.dp).padding(start = 16.dp, end = 6.dp, top = 4.dp, bottom = 4.dp), verticalAlignment = Alignment.CenterVertically) {
            LinkCover(job.coverUrl, 46.dp)
            Spacer(Modifier.width(12.dp))
            Column(Modifier.weight(1f)) {
                RowTexts(title, null)
                Text(
                    text = jobStatus(job),
                    color = if (job.status == JobStatus.ERROR) DangerRed else FgMuted,
                    fontSize = 13.sp,
                    maxLines = if (hasFailed) 4 else 2,
                    overflow = TextOverflow.Ellipsis,
                )
                if (isRunning) JobProgress(job.progress)
            }
            val dismiss = stringResource(if (job.isPending || job.status == JobStatus.PAUSED) R.string.cd_cancel_download else R.string.cd_remove_download, title)
            IconAction(Icons.Rounded.Close, dismiss, { viewModel.cancelJobs(listOf(job)) }, iconSize = 18.dp)
        }
        Row(Modifier.padding(start = 64.dp)) {
            when {
                job.canSkipWait -> TextAction(stringResource(R.string.btn_try_now), { viewModel.skipWait(job.id) })
                job.isPending || job.waitsForWifi -> {}
                else -> {
                    if (job.canRetry) {
                        val label = if (job.status == JobStatus.PAUSED) R.string.btn_resume else R.string.btn_retry
                        TextAction(stringResource(label), { viewModel.retryJob(job, updateEngine = false) })
                    }
                    if (job.offersEngineUpdate) TextAction(stringResource(R.string.btn_update_retry), { viewModel.retryJob(job, updateEngine = true) })
                    job.searchQuery?.let { query ->
                        TextAction(stringResource(R.string.btn_search_here), { viewModel.onUrlChange(query) }, icon = Icons.Rounded.Search)
                        TextAction(stringResource(R.string.source_youtube), {
                            runCatching { context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(UrlResolver.youtubeSearchUrl(query)))) }
                        })
                    }
                }
            }
        }
    }
}

@Composable
private fun jobStatus(job: DownloadJobUi): String = when (job.status) {
    JobStatus.QUEUED -> listOfNotNull(job.stage, job.artist).joinToString(" · ")
    JobStatus.RUNNING -> listOfNotNull(
        job.stage,
        "${(job.progress * 100).toInt()}%".takeIf { job.progress > 0f && job.progress < 1f },
        job.total?.let { "${job.savedIds.size.coerceAtMost(it)}/$it" },
    ).joinToString(" · ")
    JobStatus.WAITING_NETWORK -> if (job.waitsForWifi) job.artist.orEmpty() else job.stage
    else -> job.detail ?: job.stage
}

@Composable
private fun JobProgress(progress: Float) {
    val shown by animateFloatAsState(progress, tween(200), label = "jobProgress")
    val modifier = Modifier.padding(top = 7.dp, bottom = 2.dp).fillMaxWidth().height(4.dp)
    if (progress > 0f) {
        LinearProgressIndicator({ shown }, modifier, color = AccentOrange, trackColor = RecessedDark, drawStopIndicator = {})
    } else {
        LinearProgressIndicator(modifier, color = AccentOrange, trackColor = RecessedDark)
    }
}
