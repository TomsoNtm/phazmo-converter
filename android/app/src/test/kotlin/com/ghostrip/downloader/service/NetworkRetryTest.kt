package com.ghostrip.downloader.service

import com.ghostrip.downloader.engine.DownloadOutcome
import com.ghostrip.downloader.engine.ListLimit
import com.ghostrip.downloader.engine.SavedTrack
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertSame
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.IOException

class NetworkRetryTest {
    private val offline = IOException("Network is unreachable")
    private val broken = IOException("HTTP 404")

    private var saved = 0
    private var waits = 0

    private fun track(name: String) = SavedTrack(name, null, "audio/mpeg", "Music/Phazmo", false, 0)

    private fun tracks(vararg names: String) = DownloadOutcome(names.map { saved++; track(it) })

    private fun run(wait: NetworkWait = NetworkWait.ONLINE, vararg tries: () -> DownloadOutcome): RetriedDownload {
        var call = 0
        return runBlocking {
            downloadWithNetworkRetry(
                maxRetries = 3,
                savedCount = { saved },
                isNetworkFailure = { it === offline },
                waitForNetwork = { waits++; wait },
            ) { tries[minOf(call++, tries.lastIndex)]() }
        }
    }

    @Test
    fun goesOnWhereTheConnectionBroke() {
        val result = run(tries = arrayOf({ tracks("a").copy(failedCount = 2, error = offline) }, { tracks("b", "c") }))
        assertEquals(listOf("a", "b", "c"), result.outcome.savedTracks.map { it.displayName })
        assertEquals(0, result.outcome.failedCount)
        assertEquals(null, result.outcome.error)
        assertFalse(result.networkLost)
        assertEquals(1, waits)
    }

    @Test
    fun givesUpAfterTriesThatSaveNothing() {
        assertSame(offline, assertThrows(IOException::class.java) { run(tries = arrayOf({ throw offline })) })
        assertEquals(3, waits)
    }

    @Test
    fun aTryThatSavesSomethingStartsTheCountAgain() {
        val some = { tracks("x").copy(failedCount = 1, error = offline) }
        val result = run(tries = arrayOf(some, some, some, some, some, { tracks("last") }))
        assertEquals(6, result.outcome.savedTracks.size)
        assertEquals(5, waits)
    }

    @Test
    fun keepsTheSavedTracksWhenTheRestCannotBeHad() {
        val first = { tracks("a").copy(failedCount = 1, error = offline) }
        for (end in listOf(offline, broken)) {
            saved = 0
            val result = run(tries = arrayOf(first, { throw end }))
            assertEquals(listOf("a"), result.outcome.savedTracks.map { it.displayName })
            assertSame(end, result.outcome.error)
            assertTrue(result.outcome.failedCount > 0)
        }
    }

    @Test
    fun otherErrorsAreNotTriedAgain() {
        assertSame(broken, assertThrows(IOException::class.java) { run(tries = arrayOf({ throw broken })) })
        assertEquals(0, waits)
    }

    @Test
    fun aConnectionThatStaysAwayIsReported() {
        assertTrue(run(NetworkWait.TIMED_OUT, { throw offline }).networkLost)
        val partly = run(NetworkWait.TIMED_OUT, { tracks("a").copy(error = offline) })
        assertTrue(partly.networkLost)
        assertEquals(1, partly.outcome.savedTracks.size)
    }

    @Test
    fun cancelWhileWaitingKeepsWhatIsSaved() {
        assertThrows(CancellationException::class.java) { run(NetworkWait.CANCELLED, { throw offline }) }
        val result = run(NetworkWait.CANCELLED, { tracks("a").copy(error = offline) })
        assertEquals(1, result.outcome.savedTracks.size)
        assertFalse(result.networkLost)
    }

    @Test
    fun filesOfAnEarlierTryAreNotCountedAsOldOnes() {
        val first = DownloadOutcome(listOf(track("a"), track("b")), skippedCount = 1, listLimit = ListLimit(100, 250))
        // The second try of Beam finds those two on the phone as well
        val both = first.followedBy(DownloadOutcome(listOf(track("c")), skippedCount = 3))
        assertEquals(3, both.savedTracks.size)
        assertEquals(1, both.skippedCount)
        assertEquals(ListLimit(100, 250), both.listLimit)
    }

    private fun runBlocked(wait: NetworkWait, savesEachTime: Boolean, attempts: () -> DownloadOutcome): Pair<RetriedDownload, List<Int>> {
        val blockWaits = mutableListOf<Int>()
        var saves = 0
        val result = runBlocking {
            downloadWithNetworkRetry(
                maxRetries = 3,
                savedCount = { if (savesEachTime) saves else 0 },
                isNetworkFailure = { false },
                waitForNetwork = { error("Not a network failure") },
                maxBlockRetries = 3,
                isBlock = { it === offline },
                waitForBlock = { _, retry ->
                    blockWaits += retry
                    wait
                },
            ) {
                saves++
                attempts()
            }
        }
        return result to blockWaits
    }

    @Test
    fun aBlockWaitsLongerEachTimeAndThenPauses() {
        val (result, blockWaits) = runBlocked(NetworkWait.ONLINE, savesEachTime = false) { throw offline }
        assertEquals(listOf(0, 1, 2), blockWaits)
        assertTrue(result.isBlocked)
        assertFalse(result.networkLost)
    }

    @Test
    fun aListGoesOnAfterEveryBlock() {
        var tries = 0
        val (result, blockWaits) = runBlocked(NetworkWait.ONLINE, savesEachTime = true) {
            if (++tries < 6) tracks("t$tries").copy(failedCount = 1, error = offline) else tracks("last")
        }
        assertEquals(6, result.outcome.savedTracks.size)
        assertFalse(result.isBlocked)
        // Something was saved in between, so each block starts with the short wait
        assertEquals(listOf(0, 0, 0, 0, 0), blockWaits)
    }

    @Test
    fun aCancelDuringABlockIsACancel() {
        assertThrows(CancellationException::class.java) { runBlocked(NetworkWait.CANCELLED, savesEachTime = false) { throw offline } }
    }
}
