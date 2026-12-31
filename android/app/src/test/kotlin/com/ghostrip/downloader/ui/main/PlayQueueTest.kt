package com.ghostrip.downloader.ui.main

import kotlin.random.Random
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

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

    @Test
    fun addedTracksPlayBeforeTheRestOfTheList() {
        val queue = PlayQueue(list, 1).addQueued(listOf("x")).addQueued(listOf("y")).addNext(listOf("z"))
        assertEquals(listOf("a", "b", "z", "x", "y", "c", "d", "e"), queue.inOrder)
        assertEquals(3, queue.queued)
        assertEquals("b", queue.current)
        val next = queue.next()!!
        assertEquals("z", next.current)
        assertEquals(2, next.queued)
        assertEquals(listOf("z", "x", "y", "c", "d", "e"), playedToTheEnd(next))
    }

    @Test
    fun addedTracksAreNotShuffled() {
        repeat(20) { seed ->
            val queue = PlayQueue(list, 1).addQueued(listOf("x", "y")).shuffled(Random(seed))
            assertEquals(listOf("b", "x", "y"), queue.inOrder.take(3))
            assertEquals(2, queue.queued)
            assertEquals(7, queue.inOrder.toSet().size)
            assertEquals(listOf("b", "x", "y", "c", "d", "e"), playedToTheEnd(queue.inListOrder()))
        }
        val later = PlayQueue(list, 1).shuffled(Random(4)).addNext(listOf("x"))
        assertEquals(listOf("b", "x"), later.inOrder.take(2))
    }

    @Test
    fun aJumpKeepsTheAddedTracks() {
        val queue = PlayQueue(list, 0).addQueued(listOf("x", "y"))
        // Over them, into the rest of the list
        val ahead = queue.at(queue.inOrder.indexOf("c"))
        assertEquals(listOf("c", "x", "y", "d", "e"), playedToTheEnd(ahead))
        assertEquals(2, ahead.queued)
        // To the second one: the first is skipped
        val second = queue.at(2)
        assertEquals("y", second.current)
        assertEquals(0, second.queued)
        assertEquals(listOf("y", "b", "c", "d", "e"), playedToTheEnd(second))
        // Back
        val back = PlayQueue(list, 2).addQueued(listOf("x")).previous()!!
        assertEquals(listOf("b", "x", "c", "d", "e"), playedToTheEnd(back))
    }

    @Test
    fun aMovedTrackStaysInItsOwnPart() {
        val queue = PlayQueue(list, 0).addQueued(listOf("x", "y", "z"))
        assertEquals(listOf("a", "y", "z", "x", "b", "c", "d", "e"), queue.move(1, 3).inOrder)
        assertEquals(listOf("a", "y", "z", "x", "b", "c", "d", "e"), queue.move(1, 7).inOrder)
        assertEquals(listOf("a", "x", "y", "z", "e", "b", "c", "d"), queue.move(7, 1).inOrder)
        assertEquals(3, queue.move(7, 1).queued)
        // The current track and the ones before it stay
        assertEquals(queue, queue.move(0, 3))
        val shuffled = PlayQueue(list, 2).shuffled(Random(2))
        val moved = shuffled.move(4, 1)
        assertEquals("c", moved.current)
        assertEquals(shuffled.inOrder[4], moved.inOrder[1])
        assertEquals(list.toSet(), moved.inOrder.toSet())
    }

    @Test
    fun clearTakesOnlyTheAddedTracks() {
        assertEquals(PlayQueue(list, 1), PlayQueue(list, 1).addQueued(listOf("x", "y")).clearQueued())
        val shuffled = PlayQueue(list, 1).shuffled(Random(6))
        assertEquals(shuffled, shuffled.addQueued(listOf("x", "y")).clearQueued())
        val one = PlayQueue(list, 1).addQueued(listOf("x", "y")).withoutPosition(2)
        assertEquals(1, one.queued)
        assertEquals(listOf("b", "y", "c", "d", "e"), playedToTheEnd(one))
    }

    @Test
    fun theSameSongTwiceInTheQueueHasTwoKeys() {
        val coming = comingUp(PlayQueue(list, 0).addQueued(listOf("c", "c"))) { it }
        assertEquals(listOf("c", "c", "b", "c", "d", "e"), coming.map { it.second })
        assertEquals(coming.size, coming.map { it.first }.toSet().size)
        assertEquals(listOf(true, true, false, false, false, false), coming.map { it.third })
    }
}
