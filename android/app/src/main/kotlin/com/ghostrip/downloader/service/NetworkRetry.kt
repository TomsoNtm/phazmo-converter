package com.ghostrip.downloader.service

import com.ghostrip.downloader.engine.DownloadOutcome
import kotlinx.coroutines.CancellationException

/** How a wait for the connection, or for a site that refuses, ended. */
internal enum class NetworkWait { ONLINE, TIMED_OUT, CANCELLED }

internal data class RetriedDownload(
    val outcome: DownloadOutcome,
    /** The connection did not come back in time, so the job has to be started again later. */
    val networkLost: Boolean = false,
    /** The site still refuses after all the waits. */
    val isBlocked: Boolean = false,
)

/**
 * Runs a download again after a network failure, once [waitForNetwork] says there is a connection. Every try
 * skips what is already saved, and the result holds the files of all of them.
 *
 * [maxRetries] limits the tries in a row that save nothing; [savedCount] tells whether one did save something.
 * A site that wants a break is asked again after [waitForBlock], up to [maxBlockRetries] times in a row.
 */
internal suspend fun downloadWithNetworkRetry(
    maxRetries: Int,
    savedCount: () -> Int,
    isNetworkFailure: (Throwable) -> Boolean,
    waitForNetwork: suspend (retry: Int) -> NetworkWait,
    maxBlockRetries: Int = 0,
    isBlock: (Throwable) -> Boolean = { false },
    waitForBlock: suspend (error: Throwable, retry: Int) -> NetworkWait = { _, _ -> NetworkWait.TIMED_OUT },
    attempt: suspend () -> DownloadOutcome,
): RetriedDownload {
    var total: DownloadOutcome? = null
    var retries = 0
    var blockRetries = 0

    /** The files of the earlier tries, with the reason why the rest is missing. */
    fun partly(reason: Throwable): DownloadOutcome? = total?.takeIf { it.savedTracks.isNotEmpty() }
        ?.let { it.copy(failedCount = it.failedCount.coerceAtLeast(1), error = reason) }

    while (true) {
        val before = savedCount()
        val failure: Throwable = try {
            val outcome = attempt()
            val merged = total?.followedBy(outcome) ?: outcome
            total = merged
            outcome.error?.takeIf { isNetworkFailure(it) || isBlock(it) } ?: return RetriedDownload(merged)
        } catch (e: CancellationException) {
            // Cancelled during a later try: what the earlier ones saved stays
            return total?.takeIf { it.savedTracks.isNotEmpty() }?.let { RetriedDownload(it) } ?: throw e
        } catch (e: Exception) {
            if (!isNetworkFailure(e) && !isBlock(e)) return RetriedDownload(partly(e) ?: throw e)
            e
        }
        if (savedCount() > before) {
            retries = 0
            blockRetries = 0
        }
        val isBlocked = isBlock(failure)
        val wait = if (isBlocked) {
            if (blockRetries < maxBlockRetries) waitForBlock(failure, blockRetries++) else NetworkWait.TIMED_OUT
        } else {
            if (retries >= maxRetries) return RetriedDownload(total ?: throw failure)
            waitForNetwork(retries++)
        }
        when (wait) {
            NetworkWait.ONLINE -> Unit
            NetworkWait.TIMED_OUT -> return RetriedDownload(
                outcome = total ?: DownloadOutcome(emptyList()),
                networkLost = !isBlocked,
                isBlocked = isBlocked,
            )
            NetworkWait.CANCELLED ->
                return total?.takeIf { it.savedTracks.isNotEmpty() }?.let { RetriedDownload(it) }
                    ?: throw CancellationException("Cancelled")
        }
    }
}

/** The result of two tries of one job. */
internal fun DownloadOutcome.followedBy(next: DownloadOutcome) = next.copy(
    savedTracks = savedTracks + next.savedTracks,
    // Beam finds the files of the earlier try on the phone and counts them as skipped
    skippedCount = (next.skippedCount - savedTracks.size).coerceAtLeast(0),
    listLimit = next.listLimit ?: listLimit,
)
