package com.ghostrip.downloader.ui.main

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Test

class PlayQueueTest {
    @Test
    fun goesThroughTheListWithoutWrappingAround() {
        val first = PlayQueue(listOf("a", "b", "c"))
        assertNull(first.previous())
        val last = first.next()!!.next()!!
        assertEquals("c", last.current)
        assertNull(last.next())
        assertEquals("b", last.previous()!!.current)
    }

    @Test
    fun oneTrackHasNoNeighbours() {
        val single = PlayQueue(listOf("a"))
        assertFalse(single.hasNext)
        assertFalse(single.hasPrevious)
    }
}
