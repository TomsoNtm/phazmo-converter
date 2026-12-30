package com.ghostrip.downloader.engine

import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Test
import java.io.IOException

class TrackListTest {
    private val items = listOf("a", "b", "c", "d").map { ListItem(it, "Song $it") }
    private val fetched = mutableListOf<String>()
    private val settled = mutableListOf<Int>()
    private var pauses = 0
    private var cancelled = false

    private fun run(
        alreadySaved: Set<String> = emptySet(),
        notFound: Set<String> = emptySet(),
        fetch: (id: String, tryNumber: Int) -> ItemResult = { _, _ -> ItemResult.Saved },
    ): ListRun = runBlocking {
        runTrackList(items, alreadySaved, notFound, { cancelled }, { settled += it }, { pauses++ }) { item ->
            fetched += item.archiveId
            fetch(item.archiveId, fetched.count { it == item.archiveId })
        }
    }

    private fun failed(message: String) = ItemResult.Failed(IOException(message))

    @Test
    fun restsBetweenTheSongsOnly() {
        val run = run()
        assertEquals(listOf("a", "b", "c", "d"), fetched)
        assertEquals(3, pauses)
        assertEquals(listOf(0, 1, 2, 3, 4), settled)
        assertEquals(0, run.failedCount)
        assertNull(run.error)
    }

    @Test
    fun skipsWhatAnEarlierRunHasDealtWith() {
        val run = run(alreadySaved = setOf("a", "b"), notFound = setOf("c"))
        assertEquals(listOf("d"), fetched)
        assertEquals(0, pauses)
        assertEquals(1, run.notFoundCount)
        assertEquals(listOf(3, 4), settled)
    }

    @Test
    fun aFailedSongGetsASecondTryAtTheEnd() {
        val run = run { id, tryNumber -> if (id == "b" && tryNumber == 1) failed("HTTP Error 403: Forbidden") else ItemResult.Saved }
        assertEquals(listOf("a", "b", "c", "d", "b"), fetched)
        assertEquals(0, run.failedCount)
        assertNull(run.error)
    }

    @Test
    fun aSongThatIsGoneIsNotTriedAgain() {
        val run = run { id, _ -> if (id == "b") failed("ERROR: Video unavailable") else ItemResult.Saved }
        assertEquals(listOf("a", "b", "c", "d"), fetched)
        assertEquals(1, run.failedCount)
    }

    @Test
    fun aBlockStopsTheListAtOnce() {
        val block = IOException("ERROR: Sign in to confirm you're not a bot")
        val run = run(alreadySaved = setOf("a")) { id, _ -> if (id == "c") ItemResult.Failed(block) else ItemResult.Saved }
        assertEquals(listOf("b", "c"), fetched)
        assertEquals(2, run.failedCount)
        assertSame(block, run.error)
    }

    @Test
    fun oneTimeoutGoesOnTwoInARowStop() {
        assertEquals(0, run { id, tryNumber -> if (id == "a" && tryNumber == 1) failed("timed out") else ItemResult.Saved }.failedCount)
        fetched.clear()
        val run = run { _, _ -> failed("timed out") }
        assertEquals(listOf("a", "b"), fetched)
        assertEquals(4, run.failedCount)
    }

    @Test
    fun aMissingSongIsNotAFailure() {
        val run = run { id, _ -> if (id == "a") throw NoSafeMatchException("x") else ItemResult.Saved }
        assertEquals(1, run.notFoundCount)
        assertEquals(0, run.failedCount)
        assertEquals(4, fetched.size)
    }

    @Test
    fun aCancelLeavesNoErrors() {
        val run = run { id, _ ->
            cancelled = id == "b"
            if (cancelled) failed("killed") else ItemResult.Saved
        }
        assertEquals(listOf("a", "b"), fetched)
        assertEquals(0, run.failedCount)
        assertNull(run.error)
    }
}
