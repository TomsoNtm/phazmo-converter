package com.ghostrip.downloader.service

import com.ghostrip.downloader.engine.AudioFormat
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
}
