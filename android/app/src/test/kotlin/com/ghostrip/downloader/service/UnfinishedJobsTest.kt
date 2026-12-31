package com.ghostrip.downloader.service

import com.ghostrip.downloader.engine.AudioFormat
import com.ghostrip.downloader.engine.LinkPreview
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class UnfinishedJobsTest {
    private fun job(id: String, status: JobStatus, savedIds: List<String> = emptyList()) = DownloadJobUi(
        id = id,
        url = "https://youtu.be/$id",
        title = "Zażółć \"$id\"",
        format = AudioFormat.FLAC,
        stage = "s",
        progress = 0.5f,
        status = status,
        savedIds = savedIds,
    )

    @Test
    fun aKilledProcessLeavesTheUnfinishedJobsReadyForRetry() {
        val jobs = listOf(
            job("a", JobStatus.QUEUED),
            job("b", JobStatus.RUNNING, listOf("youtube x", "youtube y")),
            job("c", JobStatus.DONE),
            job("d", JobStatus.ERROR),
            job("e", JobStatus.CANCELLED),
            job("f", JobStatus.WAITING_NETWORK),
            job("g", JobStatus.PAUSED),
        )
        val restored = UnfinishedJob.decode(UnfinishedJob.encode(UnfinishedJob.of(jobs))).map { it.toPausedJob("Paused") }
        assertEquals(listOf("a", "b", "f", "g"), restored.map { it.id })
        val b = restored[1]
        assertEquals(jobs[1].copy(stage = "Paused", progress = 0f, status = JobStatus.PAUSED, canRetry = true), b)
        // Still there when the process ends again before the user has tapped Resume
        assertEquals(listOf("a", "b", "f", "g"), UnfinishedJob.of(restored).map { it.id })
    }

    @Test
    fun pausingStopsOnlyWhatWouldStillRun() {
        val jobs = JobStatus.entries.map { job(it.name, it, listOf("spotify:x")) }
        val paused = jobs.pausePending("Paused", "why")
        for ((before, after) in jobs.zip(paused)) {
            if (before.isPending) {
                assertEquals(before.copy(status = JobStatus.PAUSED, stage = "Paused", detail = "why", progress = 0f, canRetry = true), after)
            } else {
                assertEquals(before, after)
            }
        }
        // The list holds the newest job first, Resume all starts with the oldest
        assertEquals(listOf("PAUSED", "WAITING_NETWORK", "RUNNING", "QUEUED"), paused.paused().map { it.id })
    }

    @Test
    fun damagedTextGivesAnEmptyList() {
        for (text in listOf("", "{", "[1]", """[{"id":"a"}]""")) assertEquals(emptyList<UnfinishedJob>(), UnfinishedJob.decode(text))
    }

    @Test
    fun oneDamagedEntryDoesNotTakeTheOthersAway() {
        fun entry(id: String, format: String = "MP3") = """{"id":"$id","url":"u","title":"t","format":"$format","savedIds":[],"isBeam":false}"""
        val text = "[${entry("a")},{\"id\":\"b\"},7,null,${entry("c", format = "TAPE")},${entry("d")}]"
        assertEquals(listOf("a", "d"), UnfinishedJob.decode(text).map { it.id })
    }

    @Test
    fun knowsALinkThatIsAlreadyInTheQueue() {
        val jobs = listOf(job("a", JobStatus.RUNNING), job("b", JobStatus.DONE), job("w", JobStatus.WAITING_NETWORK))
        assertTrue(jobs.hasActive("https://youtu.be/w", AudioFormat.FLAC))
        assertTrue(jobs.hasActive("https://youtu.be/a", AudioFormat.FLAC))
        assertTrue(jobs.hasActive("Song https://youtu.be/a", AudioFormat.FLAC))
        assertFalse(jobs.hasActive("https://youtu.be/a", AudioFormat.MP3))
        assertFalse(jobs.hasActive("https://youtu.be/b", AudioFormat.FLAC))
    }

    @Test
    fun theFilesPickedOnThePcStayWithTheJob() {
        val url = "http://192.168.1.5:5000/?token=123456"
        val picked = listOf("/file/0?token=123456", "/file/7?token=123456")
        val one = job("beam", JobStatus.QUEUED).copy(url = url, isBeam = true, beamPaths = picked)
        val restored = UnfinishedJob.decode(UnfinishedJob.encode(UnfinishedJob.of(listOf(one, job("a", JobStatus.QUEUED)))))
        assertEquals(listOf(picked, null), restored.map { it.toPausedJob("Paused").beamPaths })

        assertTrue(listOf(one).hasActive(url, one.format, picked))
        assertFalse(listOf(one).hasActive(url, one.format, picked.take(1)))
    }

    @Test
    fun theTitleAndTheLengthOfAListSurvive() {
        val one = job("a", JobStatus.PAUSED).copy(title = "Rock", artist = "Queen", coverUrl = "https://x/y.jpg", total = 100)
        val restored = UnfinishedJob.decode(UnfinishedJob.encode(UnfinishedJob.of(listOf(one)))).single().toPausedJob("s")
        assertEquals(listOf("Rock", "Queen", "https://x/y.jpg", 100), restored.run { listOf(title, artist, coverUrl, total) })
        // Saved by a version that did not know them
        val old = """[{"id":"a","url":"u","title":"t","format":"MP3","savedIds":[],"isBeam":false}]"""
        assertEquals(listOf(null, null, null), UnfinishedJob.decode(old).single().run { listOf(artist, coverUrl, total) })
    }

    @Test
    fun theQueueStartsWithWhatRuns() {
        // The newest first, like the list itself
        val jobs = listOf(
            job("next2", JobStatus.QUEUED), job("done", JobStatus.DONE), job("next1", JobStatus.QUEUED),
            job("broken", JobStatus.ERROR), job("paused", JobStatus.PAUSED), job("runs", JobStatus.RUNNING),
        )
        assertEquals(listOf("runs", "next1", "next2", "paused", "broken", "done"), jobs.inQueueOrder().map { it.id })
    }

    @Test
    fun aPreviewDoesNotShrinkAListThatIsAlreadyCounted() {
        val url = "https://youtu.be/a"
        val fresh = job("a", JobStatus.QUEUED).copy(title = url)
        assertEquals(null, fresh.name)
        val named = fresh.with(LinkPreview("The Chain", "Fleetwood Mac", null, 90))
        assertEquals("Fleetwood Mac - The Chain", named.fullName)
        assertEquals(90, named.total)
        assertEquals(87, fresh.copy(total = 87).with(LinkPreview("x", songCount = 90)).total)
    }

    @Test
    fun onlyWhatStillMattersIsListed() {
        val jobs = listOf(
            job("done", JobStatus.DONE),
            job("partly", JobStatus.DONE).copy(needsAttention = true),
            job("cancelled", JobStatus.CANCELLED),
            job("error", JobStatus.ERROR),
            job("later", JobStatus.QUEUED),
            job("next", JobStatus.QUEUED),
            job("running", JobStatus.RUNNING),
        )
        assertEquals(listOf("running", "next", "later", "error", "partly"), jobs.unsettled().map { it.id })
    }

    @Test
    fun aPauseKnowsWhetherWifiWouldHelp() {
        val jobs = listOf(job("a", JobStatus.QUEUED), job("b", JobStatus.DONE))
        assertEquals(listOf(true, false), jobs.pausePending("Paused", "why", waitsForWifi = true).map { it.waitsForWifi })
        assertEquals(listOf(false, false), jobs.pausePending("Paused", "why").map { it.waitsForWifi })
    }
}
