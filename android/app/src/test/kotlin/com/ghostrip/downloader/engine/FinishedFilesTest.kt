package com.ghostrip.downloader.engine

import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File

class FinishedFilesTest {
    @get:Rule
    val temp = TemporaryFolder()

    @Test
    fun returnsEachFinishedTrackOnceAndNeverAHalfWrittenLine() {
        val list = File(temp.root, "finished.txt")
        val finished = FinishedFiles(list)
        assertEquals(emptyList<FinishedFiles.Entry>(), finished.takeNew())

        list.writeText("Youtube aB-c\t/tmp/00001/Zażółć - A | B.mp3\nYoutube dE")
        assertEquals(
            listOf(FinishedFiles.Entry("youtube aB-c", File("/tmp/00001/Zażółć - A | B.mp3"))),
            finished.takeNew(),
        )
        assertEquals(emptyList<FinishedFiles.Entry>(), finished.takeNew())

        list.appendText("f\t/tmp/00002/C.mp3\n")
        assertEquals(listOf(FinishedFiles.Entry("youtube dEf", File("/tmp/00002/C.mp3"))), finished.takeNew())
    }
}
