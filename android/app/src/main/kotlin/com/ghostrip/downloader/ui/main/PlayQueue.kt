package com.ghostrip.downloader.ui.main

import kotlin.random.Random

internal enum class RepeatMode {
    OFF,
    ALL,
    ONE,
    ;

    fun next(): RepeatMode = entries[(ordinal + 1) % entries.size]
}

/**
 * The tracks the player goes through, in the order of the list they were started from or in a shuffled one.
 * It wraps around only while [repeatMode] is on.
 */
internal data class PlayQueue<T>(
    val items: List<T>,
    /** Place of the current track in [items]. */
    val index: Int = 0,
    val repeatMode: RepeatMode = RepeatMode.OFF,
    /** Places in [items] in the order of playing, or null when the tracks are not shuffled. */
    private val shuffledOrder: List<Int>? = null,
) {
    val current: T get() = items[index]
    val isShuffled: Boolean get() = shuffledOrder != null

    /** Place of the current track in the order of playing. */
    val position: Int get() = shuffledOrder?.indexOf(index) ?: index

    /** The tracks in the order of playing; [position] is a place in this list. */
    val inOrder: List<T> get() = shuffledOrder?.map(items::get) ?: items
    private val wraps: Boolean get() = repeatMode != RepeatMode.OFF && items.size > 1
    val hasNext: Boolean get() = wraps || position < items.lastIndex
    val hasPrevious: Boolean get() = wraps || position > 0

    /** The track after this one when the user asks for it, so also while one track repeats. */
    fun next(): PlayQueue<T>? = if (hasNext) at(position + 1) else null

    fun previous(): PlayQueue<T>? = if (hasPrevious) at(position - 1) else null

    /** What plays when the current track ends by itself. */
    fun afterEnd(): PlayQueue<T>? = when {
        repeatMode == RepeatMode.ONE -> this
        repeatMode == RepeatMode.ALL && items.size == 1 -> this
        else -> next()
    }

    /** The queue at the track on [position] of [inOrder]. */
    fun at(position: Int): PlayQueue<T> {
        val wrapped = position.mod(items.size)
        return copy(index = shuffledOrder?.get(wrapped) ?: wrapped)
    }

    /** The current track goes on playing and becomes the first one of the new order. */
    fun shuffled(random: Random = Random.Default): PlayQueue<T> =
        copy(shuffledOrder = listOf(index) + (items.indices - index).shuffled(random))

    fun inListOrder(): PlayQueue<T> = copy(shuffledOrder = null)

    /** Without a track that is not the current one, e.g. because its file was deleted. */
    fun without(removed: Int): PlayQueue<T> {
        if (removed == index || removed !in items.indices) return this
        fun moved(place: Int) = if (place > removed) place - 1 else place
        return copy(
            items = items.filterIndexed { place, _ -> place != removed },
            index = moved(index),
            shuffledOrder = shuffledOrder?.filter { it != removed }?.map(::moved),
        )
    }
}
