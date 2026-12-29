package com.ghostrip.downloader.service

import com.ghostrip.downloader.engine.AudioFormat
import com.ghostrip.downloader.engine.UrlResolver
import org.json.JSONArray
import org.json.JSONObject

/** What has to stay on disk so that a job can be started again after Android has ended the process. */
internal data class UnfinishedJob(
    val id: String,
    val url: String,
    val title: String,
    val format: AudioFormat,
    val savedIds: List<String>,
    val isBeam: Boolean,
) {
    fun toPausedJob(stage: String, detail: String? = null) = DownloadJobUi(
        id = id,
        url = url,
        title = title,
        format = format,
        stage = stage,
        progress = 0f,
        status = JobStatus.PAUSED,
        detail = detail,
        savedIds = savedIds,
        canRetry = true,
        isBeam = isBeam,
    )

    companion object {
        fun of(jobs: List<DownloadJobUi>): List<UnfinishedJob> = jobs.filter { it.isPending || it.status == JobStatus.PAUSED }
            .map { UnfinishedJob(it.id, it.url, it.title, it.format, it.savedIds, it.isBeam) }

        fun encode(jobs: List<UnfinishedJob>): String = JSONArray(
            jobs.map {
                JSONObject()
                    .put("id", it.id)
                    .put("url", it.url)
                    .put("title", it.title)
                    .put("format", it.format.name)
                    .put("savedIds", JSONArray(it.savedIds))
                    .put("isBeam", it.isBeam)
            },
        ).toString()

        /** An empty list when the text is damaged. */
        fun decode(json: String): List<UnfinishedJob> = runCatching {
            val items = JSONArray(json)
            (0 until items.length()).map { items.getJSONObject(it) }.map { item ->
                val savedIds = item.getJSONArray("savedIds")
                UnfinishedJob(
                    id = item.getString("id"),
                    url = item.getString("url"),
                    title = item.getString("title"),
                    format = AudioFormat.valueOf(item.getString("format")),
                    savedIds = (0 until savedIds.length()).map(savedIds::getString),
                    isBeam = item.getBoolean("isBeam"),
                )
            }
        }.getOrDefault(emptyList())
    }
}

/** True when the same link is already waiting or downloading, e.g. shared again while it is on the main screen. */
internal fun List<DownloadJobUi>.hasActive(url: String, format: AudioFormat): Boolean {
    fun link(text: String) = UrlResolver.extractUrl(text) ?: text
    return any { it.isPending && it.format == format && link(it.url) == link(url) }
}
