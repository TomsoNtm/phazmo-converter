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
    val artist: String? = null,
    val coverUrl: String? = null,
    val total: Int? = null,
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
        artist = artist,
        coverUrl = coverUrl,
        total = total,
    )

    companion object {
        fun of(jobs: List<DownloadJobUi>): List<UnfinishedJob> = jobs.filter { it.isPending || it.status == JobStatus.PAUSED }
            .map {
                UnfinishedJob(
                    it.id, it.url, it.title, it.format, it.savedIds, it.isBeam, it.beamPaths,
                    artist = it.artist,
                    coverUrl = it.coverUrl,
                    total = it.total,
                )
            }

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
                    .put("artist", it.artist)
                    .put("coverUrl", it.coverUrl)
                    .put("total", it.total)
            },
        ).toString()

        /** Leaves out an entry that is damaged; an empty list when the whole text is. */
        fun decode(json: String): List<UnfinishedJob> {
            val items = runCatching { JSONArray(json) }.getOrNull() ?: return emptyList()
            return (0 until items.length()).mapNotNull { i -> runCatching { read(items.getJSONObject(i)) }.getOrNull() }
        }

        private fun read(item: JSONObject) = UnfinishedJob(
            id = item.getString("id"),
            url = item.getString("url"),
            title = item.getString("title"),
            format = AudioFormat.valueOf(item.getString("format")),
            savedIds = strings(item.getJSONArray("savedIds")),
            isBeam = item.getBoolean("isBeam"),
            beamPaths = item.optJSONArray("beamPaths")?.let(::strings),
            // Not there in a queue saved by an older version
            artist = UrlResolver.text(item, "artist"),
            coverUrl = UrlResolver.text(item, "coverUrl"),
            total = item.optInt("total").takeIf { it > 0 },
        )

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
