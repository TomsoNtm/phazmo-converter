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
    val beamPaths: List<String>? = null,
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
        beamPaths = beamPaths,
    )

    companion object {
        fun of(jobs: List<DownloadJobUi>): List<UnfinishedJob> = jobs.filter { it.isPending || it.status == JobStatus.PAUSED }
            .map { UnfinishedJob(it.id, it.url, it.title, it.format, it.savedIds, it.isBeam, it.beamPaths) }

        fun encode(jobs: List<UnfinishedJob>): String = JSONArray(
            jobs.map {
                JSONObject()
                    .put("id", it.id)
                    .put("url", it.url)
                    .put("title", it.title)
                    .put("format", it.format.name)
                    .put("savedIds", JSONArray(it.savedIds))
                    .put("isBeam", it.isBeam)
                    .put("beamPaths", it.beamPaths?.let(::JSONArray))
            },
        ).toString()

        /** An empty list when the text is damaged. */
        fun decode(json: String): List<UnfinishedJob> = runCatching {
            val items = JSONArray(json)
            (0 until items.length()).map { items.getJSONObject(it) }.map { item ->
                UnfinishedJob(
                    id = item.getString("id"),
                    url = item.getString("url"),
                    title = item.getString("title"),
                    format = AudioFormat.valueOf(item.getString("format")),
                    savedIds = strings(item.getJSONArray("savedIds")),
                    isBeam = item.getBoolean("isBeam"),
                    beamPaths = item.optJSONArray("beamPaths")?.let(::strings),
                )
            }
        }.getOrDefault(emptyList())

        private fun strings(array: JSONArray): List<String> = (0 until array.length()).map(array::getString)
    }
}

/**
 * True when the same link is already waiting or downloading, e.g. shared again while it is on the main screen.
 * Other files picked from the same PC are another job.
 */
internal fun List<DownloadJobUi>.hasActive(url: String, format: AudioFormat, beamPaths: List<String>? = null): Boolean {
    fun link(text: String) = UrlResolver.extractUrl(text) ?: text
    return any { it.isPending && it.format == format && it.beamPaths == beamPaths && link(it.url) == link(url) }
}
