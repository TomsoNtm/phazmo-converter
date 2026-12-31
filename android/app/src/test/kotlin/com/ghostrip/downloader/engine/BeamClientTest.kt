package com.ghostrip.downloader.engine

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.io.IOException
import java.net.InetAddress
import java.net.ServerSocket
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlin.concurrent.thread

class BeamClientTest {
    @get:Rule
    val temp = TemporaryFolder()

    @Test
    fun readsTheAddressAndPin() {
        val full = BeamAddress("192.168.1.5", 52344, "123456")
        assertEquals(full, BeamClient.parseAddress("http://192.168.1.5:52344/?token=123456"))
        assertEquals(full, BeamClient.parseAddress("My PC: http://192.168.1.5:52344/?token=123456 "))
        assertEquals(full, BeamClient.parseAddress("http://192.168.1.5:52344/api/manifest?token=123456"))
        assertEquals(full, BeamClient.parseAddress(full.url))
        assertEquals(full.copy(pin = null), BeamClient.parseAddress("192.168.1.5:52344"))
        assertEquals(full.copy(pin = null), BeamClient.parseAddress("http://192.168.1.5:52344/?token=12"))
    }

    @Test
    fun acceptsOnlyPrivateAddresses() {
        for (host in listOf("10.0.0.1", "172.16.0.1", "172.31.255.255", "192.168.0.1")) {
            assertTrue(host, BeamClient.parseAddress("http://$host:5000/?token=123456") != null)
        }
        for (url in listOf(
            "http://8.8.8.8:5000/?token=123456",
            "http://172.32.0.1:5000/?token=123456",
            "http://127.0.0.1:5000/?token=123456",
            "http://169.254.169.254:80/?token=123456",
            "http://192.168.1.256:5000/?token=123456",
            "http://010.0.0.1:5000/?token=123456",
            "http://192.168.1.5:99999/?token=123456",
            "http://192.168.1.5.evil.com:5000/?token=123456",
            "http://evil.com/?u=192.168.1.5:5000",
            "http://192.168.1.5:5000@evil.com/?token=123456",
            "https://192.168.1.5:5000/?token=123456",
            "https://open.spotify.com/track/a",
        )) assertNull(url, BeamClient.parseAddress(url))
    }

    @Test
    fun cleansNamesFromTheNetwork() {
        assertEquals("Artist - Title.mp3", BeamClient.safeFileName("Artist - Title.mp3"))
        assertEquals("_.._etc_x.mp3", BeamClient.safeFileName("../../etc/x.mp3"))
        assertEquals("C__x.flac", BeamClient.safeFileName("C:\\x.FLAC"))
        assertEquals("a_b.mp3", BeamClient.safeFileName("a\nb.mp3"))
        assertNull(BeamClient.safeFileName("...mp3"))
        assertNull(BeamClient.safeFileName("app.apk"))
        assertNull(BeamClient.safeFileName(""))
        val long = BeamClient.safeFileName("ж".repeat(250) + ".mp3")!!
        assertEquals("ж".repeat(100) + ".mp3", long)
        assertEquals("a" + "😀".repeat(49) + ".mp3", BeamClient.safeFileName("a" + "😀".repeat(80) + ".mp3"))
    }

    @Test
    fun readsTheManifestAndDropsBadPaths() {
        val files = BeamClient.parseManifest(
            """{"app":"Phazmo Beam","count":4,"files":[
              {"id":0,"filename":"A.mp3","sizeBytes":10,"downloadPath":"/file/0?token=123456"},
              {"id":1,"filename":"notes.txt","sizeBytes":5,"downloadPath":"/file/1?token=123456"},
              {"id":2,"filename":"B.mp3","sizeBytes":5,"downloadPath":"http://evil.com/x"},
              {"id":3,"filename":"C.mp3","sizeBytes":5,"downloadPath":"/a HTTP/1.1\\r\\nX: y"}]}""",
        )
        assertEquals(
            listOf(BeamFile("A.mp3", 10, "/file/0?token=123456"), BeamFile(null, 5, "/file/1?token=123456")),
            files,
        )
        assertThrows(NotBeamException::class.java) { BeamClient.parseManifest("<html>") }
    }

    @Test
    fun receivesTheLyricsOfASong() {
        val text = "[00:01.00]<00:01.00>Zażó<00:01.50>łć"
        val body = text.toByteArray()
        withServer({ head ->
            when {
                head.startsWith("GET /api/manifest?token=123456 ") -> {
                    val json = """{"files":[{"filename":"A.mp3","sizeBytes":3,"downloadPath":"/file/0?token=123456","hasLyrics":true},
                        {"filename":"B.mp3","sizeBytes":3,"downloadPath":"/file/1?token=123456","hasLyrics":false},
                        {"filename":"C.mp3","sizeBytes":3,"downloadPath":"/file/2?token=123456"}]}""".toByteArray()
                    Answer("HTTP/1.1 200 OK\r\nContent-Length: ${json.size}", json)
                }
                head.startsWith("GET /lyrics/0?token=123456 ") -> Answer("HTTP/1.1 200 OK\r\nContent-Length: ${body.size}", body)
                head.startsWith("GET /lyrics/1?token=123456 ") -> Answer("HTTP/1.1 404 Not Found\r\nContent-Length: 0", ByteArray(0))
                // Breaks off
                else -> Answer("HTTP/1.1 200 OK\r\nContent-Length: ${body.size}", body.copyOf(5))
            }
        }) { address, _ ->
            val files = BeamClient.fetchManifest(address)
            assertEquals(listOf(true, false, false), files.map { it.hasLyrics })
            assertEquals(text, BeamClient.fetchLyrics(address, files[0]))
            assertNull(BeamClient.fetchLyrics(address, files[1]))
            assertThrows(IOException::class.java) { BeamClient.fetchLyrics(address, files[2]) }
        }
    }

    @Test
    fun knowsWhatIsAlreadySaved() {
        val saved = mapOf(10L to listOf("A.mp3", "B (1).mp3", "C_2.mp3", "D.ogg"))
        for (name in listOf("A.mp3", "a.mp3", "B.mp3", "C.mp3", "D.opus")) assertTrue(name, BeamClient.isAlreadySaved(name, 10, saved))
        assertFalse(BeamClient.isAlreadySaved("A.mp3", 11, saved))
        assertFalse(BeamClient.isAlreadySaved("E.mp3", 10, saved))
    }

    @Test
    fun continuesABrokenDownload() {
        val data = ByteArray(300_000) { (it * 31).toByte() }
        withServer({ head ->
            val start = Regex("Range: bytes=(\\d+)-").find(head)?.groupValues?.get(1)?.toInt()
            if (start == null) {
                // The first answer breaks off
                Answer("HTTP/1.1 200 OK\r\nContent-Length: ${data.size}", data.copyOf(100_000))
            } else {
                Answer(
                    "HTTP/1.1 206 Partial Content\r\nContent-Length: ${data.size - start}\r\nContent-Range: bytes $start-${data.size - 1}/${data.size}",
                    data.copyOfRange(start, data.size),
                )
            }
        }) { address, requests ->
            val dest = File(temp.root, "a")
            var last = 0L
            BeamClient.download(address, BeamFile("a.mp3", data.size.toLong(), "/file/0?token=123456"), dest, 1, { false }) { last = it }
            assertArrayEquals(data, dest.readBytes())
            assertEquals(data.size.toLong(), last)
            assertEquals(2, requests.size)
        }
    }

    @Test
    fun startsAgainWhenTheServerCannotContinueOrTheFileChanged() {
        val old = ByteArray(1_000) { 1 }
        val new = ByteArray(1_200) { 2 }
        var call = 0
        withServer({ head ->
            when (call++) {
                0 -> Answer("HTTP/1.1 200 OK\r\nContent-Length: 1000", old.copyOf(400))
                1 -> {
                    assertTrue(head, "Range: bytes=400-" in head)
                    Answer("HTTP/1.1 206 Partial Content\r\nContent-Range: bytes 400-1199/1200", new.copyOfRange(400, 1200))
                }
                else -> Answer("HTTP/1.1 200 OK\r\nContent-Length: 1200", new)
            }
        }) { address, _ ->
            val dest = File(temp.root, "b")
            BeamClient.download(address, BeamFile("b.mp3", 1000, "/file/0"), dest, 1, { false }) {}
            assertArrayEquals(new, dest.readBytes())
        }
    }

    @Test
    fun neverMixesTwoVersionsOfAFileWithTheSameSize() {
        val old = ByteArray(1_000) { 1 }
        val new = ByteArray(1_000) { 2 }
        var call = 0
        // Like Beam on the PC: a part only when the tag still fits, else the whole new file
        withServer({ head ->
            when {
                call++ == 0 -> Answer("HTTP/1.1 200 OK\r\nETag: \"old\"\r\nContent-Length: 1000", old.copyOf(400))
                "Range: bytes=400-" in head && "If-Range: \"old\"" !in head ->
                    Answer("HTTP/1.1 206 Partial Content\r\nETag: \"new\"\r\nContent-Range: bytes 400-999/1000", new.copyOfRange(400, 1000))
                else -> Answer("HTTP/1.1 200 OK\r\nETag: \"new\"\r\nContent-Length: 1000", new)
            }
        }) { address, _ ->
            val dest = File(temp.root, "e")
            BeamClient.download(address, BeamFile("e.mp3", 1000, "/file/0"), dest, 1, { false }) {}
            assertArrayEquals(new, dest.readBytes())
        }
    }

    @Test
    fun asksForLyricsWhereThePcSaysTheyAre() {
        fun path(json: String) = BeamClient.parseManifest("""{"files":[{"filename":"A.mp3","downloadPath":"/file/0",$json}]}""").single().lyricsPath
        assertEquals("/words/0?token=1", path(""""lyricsPath":"/words/0?token=1""""))
        assertEquals(listOf(null, null, null), listOf(""""lyricsPath":null""", """"lyricsPath":"/a b"""", """"hasLyrics":true""").map(::path))

        withServer({ Answer("HTTP/1.1 200 OK\r\nContent-Length: 1", byteArrayOf('x'.code.toByte())) }) { address, requests ->
            BeamClient.fetchLyrics(address, BeamFile("A.mp3", 1, "/file/0", true, "/words/0"))
            BeamClient.fetchLyrics(address, BeamFile("A.mp3", 1, "/file/0", true))
            assertEquals(listOf("/words/0", "/lyrics/0"), requests.map { it.split(' ')[1] })
        }
    }

    @Test
    fun reportsAWrongPinAndGivesUpOnADeadServer() {
        withServer({ Answer("HTTP/1.1 403 Forbidden\r\nContent-Length: 0", ByteArray(0)) }) { address, requests ->
            assertThrows(BeamPinException::class.java) { BeamClient.fetchManifest(address) }
            assertThrows(BeamPinException::class.java) {
                BeamClient.download(address, BeamFile("a.mp3", 1, "/file/0"), File(temp.root, "c"), 1, { false }) {}
            }
            assertEquals(2, requests.size)
        }
        withServer({ Answer("HTTP/1.1 200 OK\r\nContent-Length: 10", ByteArray(3)) }) { address, requests ->
            val error = assertThrows(IOException::class.java) {
                BeamClient.download(address, BeamFile("a.mp3", 10, "/file/0"), File(temp.root, "d"), 1, { false }) {}
            }
            assertEquals(ErrorKind.NETWORK, YtDlpErrors.classify(error.message!!))
            assertEquals(4, requests.size)
        }
    }

    @Test(timeout = 10_000)
    fun cancelEndsAReadThatIsWaitingAtOnce() = withStalledServer("HTTP/1.1 200 OK\r\nContent-Length: 1000") { address ->
        val signal = BeamCancelSignal()
        val received = CountDownLatch(1)
        thread { received.await(); Thread.sleep(100); signal.cancel() }
        val started = System.nanoTime()
        assertThrows(IOException::class.java) {
            BeamClient.download(address, BeamFile("a.mp3", 1000, "/file/0"), File(temp.root, "f"), 1, { false }, signal) {
                received.countDown()
            }
        }
        // The read timeout is 15 s
        assertTrue(System.nanoTime() - started < TimeUnit.SECONDS.toNanos(5))
    }

    @Test(timeout = 10_000)
    fun cancelEndsAWaitForTheTrackList() = withStalledServer(null) { address ->
        val signal = BeamCancelSignal()
        thread { Thread.sleep(200); signal.cancel() }
        val started = System.nanoTime()
        assertThrows(IOException::class.java) { BeamClient.fetchManifest(address, signal) }
        assertTrue(System.nanoTime() - started < TimeUnit.SECONDS.toNanos(5))
    }

    @Test(timeout = 10_000)
    fun cancelEndsThePauseBetweenTwoTries() {
        withServer({ Answer("HTTP/1.1 200 OK\r\nContent-Length: 10", ByteArray(3)) }) { address, requests ->
            val signal = BeamCancelSignal()
            thread { while (requests.isEmpty()) Thread.sleep(10); Thread.sleep(200); signal.cancel() }
            assertThrows(IOException::class.java) {
                BeamClient.download(address, BeamFile("a.mp3", 10, "/file/0"), File(temp.root, "g"), 60_000, { false }, signal) {}
            }
            assertEquals(1, requests.size)
        }
    }

    @Test(timeout = 10_000)
    fun aSignalCancelledBeforehandNeverConnects() {
        withServer({ Answer("HTTP/1.1 200 OK\r\nContent-Length: 0", ByteArray(0)) }) { address, requests ->
            val signal = BeamCancelSignal().apply { cancel() }
            assertThrows(IOException::class.java) { BeamClient.fetchManifest(address, signal) }
            assertEquals(0, requests.size)
        }
    }

    /** Takes one request, sends [head] with a few bytes of the body (nothing when null) and then stays silent. */
    private fun withStalledServer(head: String?, block: (BeamAddress) -> Unit) {
        val done = CountDownLatch(1)
        ServerSocket(0, 50, InetAddress.getByName("127.0.0.1")).use { server ->
            thread(isDaemon = true) {
                runCatching {
                    server.accept().use {
                        val reader = it.getInputStream().bufferedReader()
                        while (!reader.readLine().isNullOrEmpty()) Unit
                        if (head != null) {
                            it.getOutputStream().write("$head\r\n\r\n".toByteArray() + ByteArray(100))
                            it.getOutputStream().flush()
                        }
                        done.await()
                    }
                }
            }
            try {
                block(BeamAddress("127.0.0.1", server.localPort, "123456"))
            } finally {
                done.countDown()
            }
        }
    }

    @Test
    fun readsPartsOfAFileWithoutCountingItAsSent() {
        val content = ByteArray(300_000) { (it % 251).toByte() }
        val range = Regex("""Range: bytes=(\d+)-(\d+)""")
        withServer({ head ->
            val (first, last) = range.find(head)!!.destructured.toList().map(String::toInt)
            val part = content.copyOfRange(first, last + 1)
            Answer("HTTP/1.1 206 Partial Content\r\nContent-Length: ${part.size}", part)
        }) { address, requests ->
            val file = BeamFile("a.mp3", content.size.toLong(), "/file/0?token=123456")
            val source = BeamMediaSource(file) { first, last -> BeamClient.readPart(address, file, first, last) }
            val buffer = ByteArray(1_000)
            // Within one block, over the end of it, and at the end of the file
            assertEquals(1_000, source.readAt(500, buffer, 0, 1_000))
            assertArrayEquals(content.copyOfRange(500, 1_500), buffer)
            assertEquals(72, source.readAt(BeamMediaSource.BLOCK_BYTES - 72, buffer, 0, 1_000))
            assertEquals(100, source.readAt(299_900, buffer, 0, 1_000))
            assertArrayEquals(content.copyOfRange(299_900, 300_000), buffer.copyOf(100))
            assertEquals(-1, source.readAt(300_000, buffer, 0, 1))
            assertEquals(2, requests.size)
            assertTrue(requests.all { it.startsWith("GET /file/0?token=123456&inline=1 ") })
        }
    }

    private class Answer(val head: String, val body: ByteArray)

    private fun withServer(answer: (String) -> Answer, block: (BeamAddress, List<String>) -> Unit) {
        val requests = CopyOnWriteArrayList<String>()
        ServerSocket(0, 50, InetAddress.getByName("127.0.0.1")).use { server ->
            thread(isDaemon = true) {
                while (!server.isClosed) {
                    val socket = runCatching { server.accept() }.getOrNull() ?: break
                    runCatching {
                        socket.use {
                            val reader = it.getInputStream().bufferedReader()
                            val head = generateSequence { reader.readLine()?.takeIf(String::isNotEmpty) }.joinToString("\n")
                            requests += head
                            val reply = answer(head)
                            it.getOutputStream().write("${reply.head}\r\nConnection: close\r\n\r\n".toByteArray() + reply.body)
                        }
                    }
                }
            }
            block(BeamAddress("127.0.0.1", server.localPort, "123456"), requests)
        }
    }
}
