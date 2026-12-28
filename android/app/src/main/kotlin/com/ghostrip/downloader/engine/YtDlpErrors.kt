package com.ghostrip.downloader.engine

enum class ErrorKind {
    BOT_CHECK, AGE, PRIVATE, GEO, DRM, NO_SPACE, RATE_LIMIT, FORBIDDEN, NETWORK, UNAVAILABLE, UNSUPPORTED, OUTDATED, OTHER,
}

/** Reads the yt-dlp error report, which often starts with warnings. */
object YtDlpErrors {
    private val patterns = listOf(
        ErrorKind.BOT_CHECK to listOf("not a bot"),
        ErrorKind.AGE to listOf("confirm your age", "age-restricted", "age restricted", "inappropriate for some users"),
        ErrorKind.PRIVATE to listOf("private video", "video is private", "track is private", "playlist is private", "members-only", "available to this channel's members"),
        ErrorKind.GEO to listOf("in your country", "in your location", "geo restrict", "geo-restrict"),
        ErrorKind.DRM to listOf("drm protect", "drm-protect"),
        ErrorKind.NO_SPACE to listOf("no space left", "enospc"),
        ErrorKind.RATE_LIMIT to listOf("http error 429", "too many requests", "rate-limit", "rate limit"),
        ErrorKind.FORBIDDEN to listOf("http error 403", "403: forbidden"),
        ErrorKind.NETWORK to listOf(
            "unable to resolve host", "failed to resolve", "name resolution", "no address associated with hostname",
            "network is unreachable", "connection refused", "connection reset", "connection aborted", "failed to connect",
            "timed out", "timeout", "no route to host", "closed the connection",
        ),
        ErrorKind.UNAVAILABLE to listOf(
            "video unavailable", "not available", "has been removed", "no longer available", "http error 404",
            "account associated with this video has been terminated",
        ),
        ErrorKind.UNSUPPORTED to listOf("unsupported url", "is not a valid url"),
        ErrorKind.OUTDATED to listOf("unable to extract", "nsig", "signature extraction", "failed to extract"),
    )
    private val sourcePrefix = Regex("""^\[[^\]]+\]\s*(?:[\w-]{6,}:\s*)?""")

    fun classify(report: String): ErrorKind {
        val text = errorLines(report).ifEmpty { listOf(report) }.joinToString("\n").lowercase().replace('’', '\'')
        // yt-dlp says "Requested format is not available" when it cannot read the page of a working video
        if ("requested format is not available" in text) return ErrorKind.OUTDATED
        return patterns.firstOrNull { (_, needles) -> needles.any { it in text } }?.first ?: ErrorKind.OTHER
    }

    /** The first real error without the site prefix and the yt-dlp bug report advice. */
    fun readable(report: String): String {
        val line = errorLines(report).firstOrNull()
            ?: report.lineSequence().map { it.trim() }.firstOrNull { it.isNotEmpty() && !it.startsWith("WARNING") }
            ?: ""
        return sourcePrefix.replace(line, "")
            .substringBefore("; please report this issue")
            .substringBefore(" (caused by")
            .trim()
            .take(200)
    }

    fun countErrors(report: String): Int = errorLines(report).size

    /** A refused guest session. A new yt-dlp run is a new guest, except during a bot check, where it makes the block worse. */
    fun isRejectedSession(report: String): Boolean =
        errorLines(report).any { classify("ERROR: $it") == ErrorKind.FORBIDDEN } &&
            errorLines(report).none { classify("ERROR: $it") == ErrorKind.BOT_CHECK }

    /** YouTube failures that a newer yt-dlp often fixes. */
    fun mayNeedUpdate(report: String): Boolean = errorLines(report).any {
        it.startsWith("[youtube") && classify("ERROR: $it") in setOf(ErrorKind.FORBIDDEN, ErrorKind.OUTDATED, ErrorKind.OTHER)
    }

    private fun errorLines(report: String): List<String> =
        report.lineSequence().map { it.trim() }.filter { it.startsWith("ERROR:") }
            .map { it.removePrefix("ERROR:").trim() }.toList()
}
