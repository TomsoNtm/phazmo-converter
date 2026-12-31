package com.ghostrip.downloader.car

import com.ghostrip.downloader.ui.main.RepeatMode
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.IOException

class CarProtocolTest {
    private val hash = carHash("a".toByteArray())

    @Test
    fun everyMessageSurvivesTheWay() {
        val messages = listOf(
            CarMessage.Hello(CarHello("id", "Pixel \"8\"\nPro"), 12_345),
            CarMessage.Hello(
                CarHello("id", "Pixel", CarApp(3, 2, "1.2.3-beta.1", 42, listOf("arm64-v8a", "armeabi-v7a"), 35), CarApk(55_000_000, hash, listOf("arm64-v8a"), 24)),
                null,
            ),
            CarMessage.Hello(CarHello("id", "Pixel", apk = CarApk(1)), 1),
            CarMessage.Track(null),
            CarMessage.Track(CarTrack("t", "Zażółć\n{}", null, 200_000, hash, null, true, 0xFFE78A53.toInt())),
            CarMessage.Track(CarTrack("t", "Title", "Artist", 200_000, null, hash)),
            CarMessage.Anchor(CarAnchor(7, "t", true, false, 61_250, 99_000, 1f, true, RepeatMode.ONE, true, true, 3, 12)),
            CarMessage.Anchor(CarAnchor(8, null, false, true, 0, 99_000)),
            CarMessage.Ping(1, 1234.5),
            CarMessage.Pong(1, 1234.5, 2000.25, 2000.75),
        )
        for (message in messages) {
            val line = message.toJson()
            assertFalse("One message is one line: $line", '\n' in line)
            assertEquals(message, CarMessage.parse(line))
        }
    }

    @Test
    fun passesOverWhatItDoesNotKnow() {
        for (line in listOf("", "x", "[]", "{}", """{"type":"NEW_THING"}""", """{"type":"SYNC_ANCHOR","seq":1}""", """{"type":"PING","id":1}""")) {
            assertNull(line, CarMessage.parse(line))
        }
        val foreign = CarMessage.parse("""{"type":"TRACK_META","trackId":"t","title":"T","durationMs":-5,"coverHash":"../../x"}""")
        assertEquals(CarMessage.Track(CarTrack("t", "T", null, 0)), foreign)
    }

    @Test
    fun readsAHelloOfAnyVersion() {
        // The first version of all
        val first = CarHello.parse("""{"app":"phazmo-car","protocol":1,"hostId":"id","name":"Pixel"}""")!!
        assertEquals(CarHello("id", "Pixel", CarApp(1, 1)), first)
        val future = CarHello.parse(
            """{"app":"phazmo-car","protocolVer":9,"minProtocolVer":1,"hostId":"id","name":null,"canServeApk":true,"apkSha256":"../x","apkSizeBytes":"big","x":{"y":[1]}}""",
        )!!
        assertEquals(CarHello("id", "", CarApp(9, 1), CarApk(0)), future)
        assertNull(CarHello.parse("""{"app":"other","hostId":"id"}"""))
        assertNull(CarHello.parse("""{"app":"phazmo-car"}"""))
    }

    @Test
    fun fillsInWhatAMessageDoesNotSay() {
        assertEquals(CarMessage.Track(CarTrack("t", "", null, 0)), CarMessage.parse("""{"type":"TRACK_META","trackId":"t","new":true}"""))
        assertEquals(
            CarMessage.Anchor(CarAnchor(0, null, false, false, 5, 6)),
            CarMessage.parse("""{"type":"SYNC_ANCHOR","posMs":5,"phoneMonoMs":6,"repeatMode":"RANDOM_ALBUM","crossfade":{"ms":3}}"""),
        )
        assertEquals(CarCommand.SeekTo(5, null), CarCommand.parse("""{"cmd":"SEEK_TO","posMs":5,"smooth":true}"""))
    }

    @Test
    fun speaksWithEveryVersionInItsRange() {
        fun app(protocol: Int, min: Int) = CarApp(protocol, min)
        for ((a, b, fits) in listOf(
            Triple(app(1, 1), app(1, 1), true),
            Triple(app(1, 1), app(4, 1), true),
            Triple(app(3, 2), app(5, 3), true),
            Triple(app(1, 1), app(4, 2), false),
            Triple(app(3, 3), app(2, 1), false),
        )) {
            assertEquals("$a $b", fits, a.speaksWith(b))
            assertEquals("$b $a", fits, b.speaksWith(a))
        }
    }

    @Test
    fun theCarTellsItsVersionInHeaders() {
        val app = CarApp(2, 1, "0.8.0", 9, listOf("arm64-v8a", "armeabi-v7a"), 29)
        val lines = app.toHeaders().map { (name, value) -> "$name: $value\r\n" }.joinToString("")
        fun parse(headers: String) = CarApp.parse("GET / HTTP/1.1\r\n$headers\r\n".byteInputStream().readHttpHead())
        assertEquals(app, parse(lines + "X-Phazmo-New: 1\r\n"))
        assertNull("The first version", parse(""))
        assertEquals(CarApp(3, 3), parse("X-Phazmo-Protocol: 3\r\nX-Phazmo-Sdk: ?\r\n"))
    }

    @Test
    fun readsCommands() {
        val commands = listOf(
            CarCommand.PlayPause, CarCommand.Next, CarCommand.Previous, CarCommand.SeekTo(90_000, "t"),
            CarCommand.SeekTo(0, null), CarCommand.ToggleShuffle, CarCommand.CycleRepeat,
        )
        for (command in commands) assertEquals(command, CarCommand.parse(command.toJson()))
        for (json in listOf("", "{}", """{"cmd":"FORMAT"}""", """{"cmd":"SEEK_TO"}""", """{"cmd":"SEEK_TO","posMs":-1}""")) {
            assertNull(json, CarCommand.parse(json))
        }
    }

    @Test
    fun readsOnlyItsOwnPairingCodes() {
        val code = CarPairingCode("192.168.43.17", CAR_PORT, "012345")
        assertEquals(code, CarPairingCode.parse(code.text))
        for (text in listOf(
            "http://192.168.43.17:47821/?token=012345",
            "phazmo-car://8.8.8.8:47821/?pin=012345",
            "phazmo-car://192.168.43.17:99999/?pin=012345",
            "phazmo-car://192.168.43.17:47821/?pin=12345",
            "phazmo-car://192.168.43.17:47821/?pin=012345&x=1",
        )) assertNull(text, CarPairingCode.parse(text))
    }

    @Test
    fun knowsAHash() {
        assertTrue(isCarHash(hash))
        for (text in listOf("", hash.dropLast(1), hash.uppercase(), "../" + hash.drop(3))) assertFalse(text, isCarHash(text))
    }

    @Test
    fun readsAHeadAndLimitsIt() {
        val head = "POST /car/cmd HTTP/1.1\r\nContent-Length: 2\r\nAUTHORIZATION: Bearer a:b\r\n\r\n{}".byteInputStream()
        val parsed = head.readHttpHead()
        assertEquals("POST /car/cmd HTTP/1.1", parsed.start)
        assertEquals("Bearer a:b", parsed.header("authorization"))
        assertEquals("{}", String(head.readBody(parsed.contentLength, 10)))
        assertThrows(IOException::class.java) { "{}".byteInputStream().readBody(-1, 10) }
        assertThrows(IOException::class.java) { "{}".byteInputStream().readBody(11, 10) }
        assertThrows(IOException::class.java) { "{}".byteInputStream().readBody(3, 10) }
        assertThrows(IOException::class.java) { "a".repeat(70_000).byteInputStream().readTextLine() }
        assertNull("".byteInputStream().readTextLine())
    }
}
