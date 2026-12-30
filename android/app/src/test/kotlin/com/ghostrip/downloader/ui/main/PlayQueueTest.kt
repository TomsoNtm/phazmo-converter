package com.ghostrip.downloader.ui.main

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import kotlin.random.Random

class PlayQueueTest {
    private val list = listOf("a", "b", "c", "d", "e")

    private fun playedToTheEnd(start: PlayQueue<String>): List<String> =
        generateSequence(start) { it.next() }.take(20).map { it.current }.toList()

    @Test
    fun goesThroughTheListWithoutWrappingAround() {
        val first = PlayQueue(listOf("a", "b", "c"))
        assertNull(first.previous())
        val last = first.next()!!.next()!!
        assertEquals("c", last.current)
        assertNull(last.next())
        assertNull(last.afterEnd())
        assertEquals("b", last.previous()!!.current)
    }

    @Test
    fun oneTrackHasNoNeighbours() {
        for (mode in RepeatMode.entries) {
            val single = PlayQueue(listOf("a"), repeatMode = mode)
            assertFalse(single.hasNext)
            assertFalse(single.hasPrevious)
        }
    }

    @Test
    fun repeatAllWrapsAroundBothWays() {
        val last = PlayQueue(list, 4, RepeatMode.ALL)
        assertEquals("a", last.afterEnd()!!.current)
        assertEquals("a", last.next()!!.current)
        assertEquals("e", PlayQueue(list, 0, RepeatMode.ALL).previous()!!.current)
        assertEquals("a", PlayQueue(listOf("a"), repeatMode = RepeatMode.ALL).afterEnd()!!.current)
    }

    @Test
    fun repeatOneStaysUntilTheUserSkips() {
        val queue = PlayQueue(list, 1, RepeatMode.ONE)
        assertEquals("b", queue.afterEnd()!!.current)
        assertEquals("c", queue.next()!!.current)
        assertEquals(RepeatMode.ONE, queue.next()!!.repeatMode)
    }

    @Test
    fun repeatModesGoInACircle() {
        assertEquals(RepeatMode.ALL, RepeatMode.OFF.next())
        assertEquals(RepeatMode.ONE, RepeatMode.ALL.next())
        assertEquals(RepeatMode.OFF, RepeatMode.ONE.next())
    }

    @Test
    fun shuffleKeepsTheCurrentTrackAndPlaysEveryOneOnce() {
        repeat(20) { seed ->
            val queue = PlayQueue(list, 2).shuffled(Random(seed))
            assertEquals("c", queue.current)
            assertEquals(0, queue.position)
            val played = playedToTheEnd(queue)
            assertEquals(list.size, played.size)
            assertEquals(list.toSet(), played.toSet())
        }
    }

    @Test
    fun shuffleGoesBackTheSameWay() {
        val queue = PlayQueue(list, 2).shuffled(Random(7))
        assertEquals(queue, queue.next()!!.previous())
    }

    @Test
    fun afterShuffleTheListGoesOnFromTheCurrentTrack() {
        val queue = PlayQueue(list, 2).shuffled(Random(1)).inListOrder()
        assertFalse(queue.isShuffled)
        assertEquals(listOf("c", "d", "e"), playedToTheEnd(queue))
    }

    @Test
    fun aDeletedTrackLeavesTheQueue() {
        val queue = PlayQueue(list, 2).without(0)
        assertEquals("c", queue.current)
        assertEquals(1, queue.position)
        val shuffled = PlayQueue(list, 2).shuffled(Random(3)).without(1)
        assertTrue(shuffled.isShuffled)
        assertEquals("c", shuffled.current)
        assertEquals(setOf("a", "c", "d", "e"), playedToTheEnd(shuffled).toSet())
        assertEquals(PlayQueue(list, 2), PlayQueue(list, 2).without(2))
        assertEquals(PlayQueue(list, 2), PlayQueue(list, 2).without(-1))
    }

    @Test
    fun theShownOrderIsTheOrderOfPlaying() {
        assertEquals(list, PlayQueue(list, 2).inOrder)
        val shuffled = PlayQueue(list, 2).shuffled(Random(5))
        assertEquals(playedToTheEnd(shuffled), shuffled.inOrder)
        for (position in list.indices) {
            val jumped = shuffled.at(position)
            assertEquals(shuffled.inOrder[position], jumped.current)
            assertEquals(position, jumped.position)
            assertEquals(shuffled.inOrder, jumped.inOrder)
        }
    }
}
