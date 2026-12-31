package com.ghostrip.downloader.data

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File

class LibraryFileTest {
    @get:Rule
    val temp = TemporaryFolder()

    private val file by lazy { File(temp.root, "library.json") }
    private val backup by lazy { File(temp.root, "library.json.bak") }
    private val damaged by lazy { File(temp.root, "library.json.bad") }
    private val one = UserLibrary().toggleFavorite(SongRef("content://a", "a.mp3"))
    private val two = one.withPlaylist(Playlist("1", "Drive"))

    /** Like a new start of the app. */
    private fun open() = LibraryFile(file) { _, _ -> }

    @Test
    fun keepsTheStateBeforeTheLastChange() {
        val library = open()
        assertEquals(UserLibrary(), library.read())
        library.write(one)
        assertFalse(backup.exists())
        library.write(two)
        assertEquals(two, open().read())
        assertEquals(one, UserLibrary.decode(backup.readText()))
    }

    @Test
    fun aDamagedFileComesBackFromTheBackup() {
        open().run { read(); write(one); write(two) }
        for (text in listOf("", "{\"favorites\":[", "\u0000\u0000\u0000")) {
            file.writeText(text)
            assertEquals(one, open().read())
            assertEquals(text, damaged.readText())
        }
        // The next change must not put the damaged file in the place of the good backup
        open().run { read(); write(two) }
        assertEquals(two, open().read())
        assertEquals(one, UserLibrary.decode(backup.readText()))
    }

    @Test
    fun aWriteThatWasCutOffLosesOnlyItself() {
        backup.writeText(one.encode())
        File(temp.root, "library.json.new").writeText("{\"fav")
        assertEquals(one, open().read())
    }

    @Test
    fun withoutAnyGoodCopyItStartsAgainButKeepsTheOldFile() {
        file.writeText("damaged")
        val library = open()
        assertEquals(UserLibrary(), library.read())
        library.write(one)
        assertEquals(one, open().read())
        assertEquals("damaged", damaged.readText())
    }

    @Test
    fun nothingIsWrittenAfterAFileThatCannotBeRead() {
        backup.writeText(one.encode())
        file.mkdirs() // Is there, and every read fails
        val library = open()
        assertEquals(one, library.read())
        assertFalse(library.canWrite)
        library.write(UserLibrary())
        assertTrue(file.isDirectory)
        assertEquals(one, UserLibrary.decode(backup.readText()))
    }

    @Test
    fun aFileThatFitsOnlyPartlyIsKeptAsWell() {
        val text = """{"version":1,"favorites":[{"key":"a","name":"a.mp3"},{"name":"b.mp3"}]}"""
        file.writeText(text)
        assertEquals(1, open().read().favorites.size)
        assertEquals(text, damaged.readText())
    }
}
