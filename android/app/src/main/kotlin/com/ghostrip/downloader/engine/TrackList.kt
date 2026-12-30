package com.ghostrip.downloader.engine

import kotlinx.coroutines.CancellationException

/** One song of a playlist or album. */
internal data class ListItem(
    /** Remembered once the song is saved, so a new try skips it. */
    val archiveId: String,
    val title: String,
    /** What to look for on YouTube, when the list itself has no address to download from. */
    val track: CatalogTrack? = null,
    val url: String? = null,
)

internal data class TrackList(val name: String, val items: List<ListItem>, val limit: ListLimit? = null)

/** What happened to one song. */
internal sealed interface ItemResult {
    data object Saved : ItemResult
    data object NotFound : ItemResult
    /** [stopsList]: the next song would run into the same problem. */
    data class Failed(val problem: Throwable, val stopsList: Boolean = false) : ItemResult
}

internal class ListRun(
    val failedCount: Int,
    val notFoundCount: Int,
    val error: Throwable?,
)

/** Problems of the song itself, which a second try would only meet again. */
private val FINAL_PROBLEMS = setOf(
    ErrorKind.AGE, ErrorKind.PRIVATE, ErrorKind.GEO, ErrorKind.DRM, ErrorKind.UNAVAILABLE, ErrorKind.UNSUPPORTED,
)

/** Problems the next song of a list would run into as well. */
private val STOPS_A_LIST = setOf(ErrorKind.NO_SPACE, ErrorKind.BOT_CHECK, ErrorKind.RATE_LIMIT)

/**
 * Goes through a list song by song. One that fails does not hold up the others and gets a second try at the end.
 *
 * [alreadySaved] and [notFoundBefore] hold the archive ids an earlier run has dealt with. [pause] runs between two
 * songs; [onSettled] tells how many songs of the list are done with.
 */
internal suspend fun runTrackList(
    items: List<ListItem>,
    alreadySaved: Set<String>,
    notFoundBefore: Set<String>,
    isCancelled: () -> Boolean,
    onSettled: (count: Int) -> Unit,
    pause: suspend (next: ListItem) -> Unit,
    fetch: suspend (ListItem) -> ItemResult,
): ListRun {
    val known = items.filter { it.archiveId in notFoundBefore && it.archiveId !in alreadySaved }
    var notFound = known.size
    val open = items.filter { it.archiveId !in alreadySaved && it.archiveId !in notFoundBefore }
        .associateByTo(LinkedHashMap()) { it.archiveId }
    val problems = LinkedHashMap<String, Throwable>()
    val hopeless = mutableSetOf<String>()
    var stopper: Throwable? = null
    var isFirst = true
    onSettled(items.size - open.size)

    run@ for (isSecondTry in listOf(false, true)) {
        var networkFailuresInARow = 0
        for (item in open.values.filter { !isSecondTry || it.archiveId !in hopeless }) {
            if (isCancelled()) break@run
            if (!isFirst) pause(item)
            isFirst = false
            if (isCancelled()) break@run

            val result = try {
                fetch(item)
            } catch (_: NoSafeMatchException) {
                ItemResult.NotFound
            } catch (_: CancellationException) {
                break@run
            } catch (e: Exception) {
                ItemResult.Failed(e)
            }
            if (result is ItemResult.Failed) {
                // A download that was cancelled halfway may look like a broken one
                if (isCancelled()) break@run
                val kind = YtDlpErrors.classify(result.problem.message.orEmpty())
                problems[item.archiveId] = result.problem
                if (kind in FINAL_PROBLEMS) hopeless += item.archiveId
                networkFailuresInARow = if (kind == ErrorKind.NETWORK) networkFailuresInARow + 1 else 0
                // One song may time out on its own, two in a row mean the connection is gone
                if (result.stopsList || kind in STOPS_A_LIST || networkFailuresInARow >= 2) {
                    stopper = result.problem
                    break@run
                }
            } else {
                networkFailuresInARow = 0
                if (result == ItemResult.NotFound) notFound++
                problems -= item.archiveId
                open -= item.archiveId
                onSettled(items.size - open.size)
            }
        }
    }
    // A network problem comes first, because it is the one a new try can solve
    val error = stopper
        ?: problems.values.firstOrNull { YtDlpErrors.classify(it.message.orEmpty()) == ErrorKind.NETWORK }
        ?: problems.values.firstOrNull()
    return if (isCancelled()) ListRun(0, notFound, null) else ListRun(open.size, notFound, error)
}
