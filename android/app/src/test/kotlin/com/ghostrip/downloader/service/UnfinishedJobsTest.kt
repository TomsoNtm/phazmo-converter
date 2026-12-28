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
        )
        val restored = UnfinishedJob.decode(UnfinishedJob.encode(UnfinishedJob.of(jobs))).map { it.toFailedJob("Error") }
        assertEquals(listOf("a", "b"), restored.map { it.id })
        val b = restored[1]
        assertEquals(jobs[1].copy(stage = "Error", progress = 0f, status = JobStatus.ERROR, canRetry = true, wasInterrupted = true), b)
        // Still there when the process ends again before the user has tapped Retry
        assertEquals(listOf("a", "b"), UnfinishedJob.of(restored).map { it.id })
    }

    @Test
    fun damagedTextGivesAnEmptyList() {
        for (text in listOf("", "{", "[1]", """[{"id":"a"}]""")) assertEquals(emptyList<UnfinishedJob>(), UnfinishedJob.decode(text))
    }

    @Test
    fun knowsALinkThatIsAlreadyInTheQueue() {
        val jobs = listOf(job("a", JobStatus.RUNNING), job("b", JobStatus.DONE))
        assertTrue(jobs.hasActive("https://youtu.be/a", AudioFormat.FLAC))
        assertTrue(jobs.hasActive("Song https://youtu.be/a", AudioFormat.FLAC))
        assertFalse(jobs.hasActive("https://youtu.be/a", AudioFormat.MP3))
        assertFalse(jobs.hasActive("https://youtu.be/b", AudioFormat.FLAC))
    }
}
