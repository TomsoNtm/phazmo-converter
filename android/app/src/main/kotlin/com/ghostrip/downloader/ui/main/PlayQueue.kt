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
    /** How many tracks right after the current one the user has added by hand; they always play before the rest. */
    val queued: Int = 0,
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

    /** The queue at the track on [position] of [inOrder]. Added tracks that are jumped over wait after the new one. */
    fun at(position: Int): PlayQueue<T> {
        val wrapped = position.mod(items.size)
        val here = this.position
        return when {
            wrapped == here || queued == 0 -> withPosition(wrapped)
            wrapped in here + 1..here + queued -> withPosition(wrapped).copy(queued = here + queued - wrapped)
            else -> {
                val order = order()
                val added = order.subList(here + 1, here + 1 + queued)
                val rest = order.filterIndexed { place, _ -> place !in here + 1..here + queued }
                val target = if (wrapped > here) wrapped - queued else wrapped
                ordered(rest.take(target + 1) + added + rest.drop(target + 1), target)
            }
        }
    }

    private fun withPosition(position: Int) = copy(index = shuffledOrder?.get(position) ?: position)

    private fun order(): List<Int> = shuffledOrder ?: items.indices.toList()

    /** The same tracks played in [order], a list of places in [items], and standing at [position] of it. */
    private fun ordered(order: List<Int>, position: Int): PlayQueue<T> =
        if (isShuffled) copy(index = order[position], shuffledOrder = order) else copy(items = order.map(items::get), index = position)

    /** The current track goes on playing and becomes the first one of the new order. */
    fun shuffled(random: Random = Random.Default): PlayQueue<T> {
        val first = order().subList(position, position + 1 + queued).toList()
        return copy(shuffledOrder = first + (items.indices - first.toSet()).shuffled(random))
    }

    fun inListOrder(): PlayQueue<T> {
        if (!isShuffled) return this
        if (queued == 0) return copy(shuffledOrder = null)
        val added = order().subList(position + 1, position + 1 + queued)
        val rest = items.indices - added.toSet()
        val here = rest.indexOf(index)
        val order = rest.take(here + 1) + added + rest.drop(here + 1)
        return copy(items = order.map(items::get), index = here, shuffledOrder = null)
    }

    /** Plays [added] right after the current track. */
    fun addNext(added: List<T>): PlayQueue<T> = insert(added, 0)

    /** Plays [added] after everything else the user has added. */
    fun addQueued(added: List<T>): PlayQueue<T> = insert(added, queued)

    private fun insert(added: List<T>, offset: Int): PlayQueue<T> {
        val place = position + 1 + offset
        return if (shuffledOrder == null) {
            copy(items = items.take(place) + added + items.drop(place), queued = queued + added.size)
        } else {
            val new = List(added.size) { items.size + it }
            copy(items = items + added, shuffledOrder = shuffledOrder.take(place) + new + shuffledOrder.drop(place), queued = queued + added.size)
        }
    }

    /**
     * Moves a coming track within [inOrder]. The ones the user has added and the rest of the list stay apart,
     * so [to] goes no further than the end of its own part.
     */
    fun move(from: Int, to: Int): PlayQueue<T> {
        val here = position
        val part = when (from) {
            in here + 1..here + queued -> here + 1..here + queued
            in here + queued + 1..items.lastIndex -> here + queued + 1..items.lastIndex
            else -> return this
        }
        val target = to.coerceIn(part)
        if (target == from) return this
        val order = order().toMutableList()
        order.add(target, order.removeAt(from))
        return ordered(order, here)
    }

    /** Without the tracks the user has added. */
    fun clearQueued(): PlayQueue<T> {
        var queue = this
        repeat(queued) { queue = queue.withoutPosition(position = queue.position + 1) }
        return queue
    }

    fun withoutPosition(position: Int): PlayQueue<T> = if (position in items.indices) without(order()[position]) else this

    /** Without a track that is not the current one, e.g. because its file was deleted. */
    fun without(removed: Int): PlayQueue<T> {
        if (removed == index || removed !in items.indices) return this
        val wasQueued = order().indexOf(removed) in position + 1..position + queued
        fun moved(place: Int) = if (place > removed) place - 1 else place
        return copy(
            items = items.filterIndexed { place, _ -> place != removed },
            index = moved(index),
            shuffledOrder = shuffledOrder?.filter { it != removed }?.map(::moved),
            queued = if (wasQueued) queued - 1 else queued,
        )
    }
}
