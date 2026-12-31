package com.ghostrip.downloader.car

import com.ghostrip.downloader.engine.BeamClient
import com.ghostrip.downloader.ui.main.RepeatMode
import org.json.JSONException
import org.json.JSONObject
import java.security.MessageDigest

internal const val CAR_PORT = 47821
internal const val CAR_DISCOVERY_PORT = 47822

/**
 * Goes up only when an older Phazmo would misunderstand a message. A new field or a new message is no reason: everybody
 * passes over what they do not know. The way to an update has to stay as it is in every version, or the two sides could
 * never meet again: GET /car/hello, POST /car/pair and GET /car/apk.
 */
internal const val CAR_PROTOCOL = 1

/** The oldest protocol this version still speaks. */
internal const val CAR_MIN_PROTOCOL = 1
private const val CAR_APP = "phazmo-car"

/** The Phazmo of one side: what it speaks, which build it is and what it runs on. */
internal data class CarApp(
    val protocol: Int = CAR_PROTOCOL,
    val minProtocol: Int = CAR_MIN_PROTOCOL,
    val version: String = "",
    val versionCode: Int = 0,
    /** Of the device, the best one first. */
    val abis: List<String> = emptyList(),
    /** The Android of the device; 0 when it did not say. */
    val sdk: Int = 0,
) {
    /** The newer one still knows the protocol of the older one. */
    fun speaksWith(other: CarApp): Boolean = maxOf(minProtocol, other.minProtocol) <= minOf(protocol, other.protocol)

    fun toHeaders(): Map<String, String> = mapOf(
        "X-Phazmo-Protocol" to "$protocol",
        "X-Phazmo-Min-Protocol" to "$minProtocol",
        "X-Phazmo-Version" to version,
        "X-Phazmo-Version-Code" to "$versionCode",
        "X-Phazmo-Abi" to abis.joinToString(","),
        "X-Phazmo-Sdk" to "$sdk",
    )

    companion object {
        /** Null for a car that is too old to tell. */
        fun parse(head: CarHttpHead): CarApp? {
            fun number(name: String) = head.header(name)?.toIntOrNull()
            val protocol = number("x-phazmo-protocol") ?: return null
            return CarApp(
                protocol = protocol,
                minProtocol = number("x-phazmo-min-protocol") ?: protocol,
                version = head.header("x-phazmo-version").orEmpty(),
                versionCode = number("x-phazmo-version-code") ?: 0,
                abis = parseAbis(head.header("x-phazmo-abi")),
                sdk = number("x-phazmo-sdk") ?: 0,
            )
        }
    }
}

private fun parseAbis(text: String?): List<String> = text.orEmpty().split(',').map { it.trim() }.filter { it.isNotEmpty() }

/** The APK that the phone can give to the car. */
internal data class CarApk(
    val sizeBytes: Long,
    /** Null until the phone has read the whole file once; the download tells it in any case. */
    val sha256: String? = null,
    /** What the APK has native code for; empty when it runs everywhere. */
    val abis: List<String> = emptyList(),
    val minSdk: Int = 0,
)

/** Says who answers, before the car shows its token to anyone. */
internal data class CarHello(val hostId: String, val name: String, val app: CarApp = CarApp(), val apk: CarApk? = null) {
    fun toJson(): String = JSONObject()
        .put("app", CAR_APP).put("hostId", hostId).put("name", name)
        .put("protocol", app.protocol) // For the first version, which knew only this one
        .put("protocolVer", app.protocol).put("minProtocolVer", app.minProtocol)
        .put("appVersion", app.version).put("versionCode", app.versionCode)
        .put("abi", app.abis.joinToString(",")).put("sdk", app.sdk)
        .put("canServeApk", apk != null)
        .apply {
            if (apk == null) return@apply
            put("apkSizeBytes", apk.sizeBytes)
            putOpt("apkSha256", apk.sha256)
            put("apkAbi", apk.abis.joinToString(","))
            put("apkMinSdk", apk.minSdk)
        }
        .toString()

    companion object {
        /** Null when something else than Phazmo answered. */
        fun parse(json: String): CarHello? {
            val item = parseObject(json) ?: return null
            if (item.optString("app") != CAR_APP) return null
            val hostId = item.optString("hostId").ifEmpty { return null }
            return CarHello(hostId, item.text("name").orEmpty(), app(item), if (item.optBoolean("canServeApk")) apk(item) else null)
        }

        private fun app(item: JSONObject): CarApp {
            val protocol = item.optInt("protocolVer", item.optInt("protocol", 1))
            return CarApp(
                protocol = protocol,
                minProtocol = item.optInt("minProtocolVer", protocol),
                version = item.text("appVersion").orEmpty(),
                versionCode = item.optInt("versionCode"),
                abis = parseAbis(item.text("abi")),
                sdk = item.optInt("sdk"),
            )
        }

        private fun apk(item: JSONObject) = CarApk(
            sizeBytes = item.optLong("apkSizeBytes").coerceAtLeast(0L),
            sha256 = item.text("apkSha256")?.takeIf(::isCarHash),
            abis = parseAbis(item.text("apkAbi")),
            minSdk = item.optInt("apkMinSdk"),
        )
    }
}

/** What the car shows about the track; the cover and the lyrics are asked for by their hash. */
internal data class CarTrack(
    val trackId: String,
    val title: String,
    val artist: String?,
    val durationMs: Long,
    val coverHash: String? = null,
    val lrcHash: String? = null,
    /** The phone still looks for the lyrics. */
    val isLyricsPending: Boolean = false,
    val accentColorArgb: Int = 0,
)

/** Where the music was at one moment of the phone's clock; the car counts on from there. */
internal data class CarAnchor(
    val seq: Long,
    /** Null while the phone has nothing to play. */
    val trackId: String?,
    val isPlaying: Boolean,
    val isLoading: Boolean,
    val posMs: Long,
    val phoneMonoMs: Long,
    val speed: Float = 1f,
    val shuffle: Boolean = false,
    val repeatMode: RepeatMode = RepeatMode.OFF,
    val hasNext: Boolean = false,
    val hasPrevious: Boolean = false,
    val queuePos: Int = 0,
    val queueSize: Int = 0,
) {
    val isMoving: Boolean get() = isPlaying && !isLoading
}

/** One line of the event stream. */
internal sealed interface CarMessage {
    /** Without [phoneMonoMs] the clocks are only compared by the pings. */
    data class Hello(val hello: CarHello, val phoneMonoMs: Long?) : CarMessage

    /** Null when nothing is loaded. */
    data class Track(val track: CarTrack?) : CarMessage
    data class Anchor(val anchor: CarAnchor) : CarMessage

    /** [t1] is the clock of the car. */
    data class Ping(val id: Int, val t1: Double) : CarMessage

    /** [t2] and [t3] are the clock of the phone when the ping came in and the answer went out. */
    data class Pong(val id: Int, val t1: Double, val t2: Double, val t3: Double) : CarMessage

    fun toJson(): String = when (this) {
        is Hello -> JSONObject(hello.toJson()).put("type", "HELLO").putOpt("phoneMonoMs", phoneMonoMs)
        is Track -> JSONObject().put("type", "TRACK_META").apply {
            if (track == null) return@apply
            put("trackId", track.trackId)
            put("title", track.title)
            putOpt("artist", track.artist)
            put("durationMs", track.durationMs)
            putOpt("coverHash", track.coverHash)
            putOpt("lrcHash", track.lrcHash)
            put("lyricsPending", track.isLyricsPending)
            put("accentColorArgb", track.accentColorArgb)
        }
        is Anchor -> JSONObject().put("type", "SYNC_ANCHOR").apply {
            put("seq", anchor.seq)
            putOpt("trackId", anchor.trackId)
            put("isPlaying", anchor.isPlaying)
            put("isLoading", anchor.isLoading)
            put("posMs", anchor.posMs)
            put("phoneMonoMs", anchor.phoneMonoMs)
            put("speed", anchor.speed.toDouble())
            put("shuffle", anchor.shuffle)
            put("repeatMode", anchor.repeatMode.name)
            put("hasNext", anchor.hasNext)
            put("hasPrevious", anchor.hasPrevious)
            put("queuePos", anchor.queuePos)
            put("queueSize", anchor.queueSize)
        }
        is Ping -> JSONObject().put("type", "PING").put("id", id).put("t1", t1)
        is Pong -> JSONObject().put("type", "PONG").put("id", id).put("t1", t1).put("t2", t2).put("t3", t3)
    }.toString()

    companion object {
        /** Null for a damaged line and for a message of a newer version. */
        fun parse(line: String): CarMessage? {
            val item = parseObject(line) ?: return null
            return try {
                when (item.optString("type")) {
                    "HELLO" -> CarHello.parse(line)?.let { Hello(it, if (item.has("phoneMonoMs")) item.optLong("phoneMonoMs") else null) }
                    "TRACK_META" -> Track(item.text("trackId")?.let { track(it, item) })
                    "SYNC_ANCHOR" -> Anchor(anchor(item))
                    "PING" -> Ping(item.getInt("id"), item.getDouble("t1"))
                    "PONG" -> Pong(item.getInt("id"), item.getDouble("t1"), item.getDouble("t2"), item.getDouble("t3"))
                    else -> null
                }
            } catch (_: JSONException) {
                null
            }
        }

        private fun track(trackId: String, item: JSONObject) = CarTrack(
            trackId = trackId,
            title = item.text("title").orEmpty(),
            artist = item.text("artist"),
            durationMs = item.optLong("durationMs").coerceAtLeast(0L),
            coverHash = item.text("coverHash")?.takeIf(::isCarHash),
            lrcHash = item.text("lrcHash")?.takeIf(::isCarHash),
            isLyricsPending = item.optBoolean("lyricsPending"),
            accentColorArgb = item.optInt("accentColorArgb"),
        )

        /** Without a place in the music there is nothing to show; for everything else there is a fallback. */
        private fun anchor(item: JSONObject) = CarAnchor(
            seq = item.optLong("seq"),
            trackId = item.text("trackId"),
            isPlaying = item.optBoolean("isPlaying"),
            isLoading = item.optBoolean("isLoading"),
            posMs = item.getLong("posMs"),
            phoneMonoMs = item.getLong("phoneMonoMs"),
            speed = item.optDouble("speed", 1.0).toFloat(),
            shuffle = item.optBoolean("shuffle"),
            repeatMode = RepeatMode.entries.firstOrNull { it.name == item.optString("repeatMode") } ?: RepeatMode.OFF,
            hasNext = item.optBoolean("hasNext"),
            hasPrevious = item.optBoolean("hasPrevious"),
            queuePos = item.optInt("queuePos"),
            queueSize = item.optInt("queueSize"),
        )
    }
}

/** A button of the car. */
internal sealed interface CarCommand {
    data object PlayPause : CarCommand
    data object Next : CarCommand
    data object Previous : CarCommand

    /** [trackId] is the track the driver saw: a late tap must not jump inside the next one. */
    data class SeekTo(val positionMs: Long, val trackId: String?) : CarCommand
    data object ToggleShuffle : CarCommand
    data object CycleRepeat : CarCommand

    fun toJson(): String = when (this) {
        PlayPause -> JSONObject().put("cmd", "PLAY_PAUSE")
        Next -> JSONObject().put("cmd", "NEXT")
        Previous -> JSONObject().put("cmd", "PREV")
        is SeekTo -> JSONObject().put("cmd", "SEEK_TO").put("posMs", positionMs).putOpt("trackId", trackId)
        ToggleShuffle -> JSONObject().put("cmd", "TOGGLE_SHUFFLE")
        CycleRepeat -> JSONObject().put("cmd", "CYCLE_REPEAT")
    }.toString()

    companion object {
        fun parse(json: String): CarCommand? {
            val item = parseObject(json) ?: return null
            return when (item.optString("cmd")) {
                "PLAY_PAUSE" -> PlayPause
                "NEXT" -> Next
                "PREV" -> Previous
                "SEEK_TO" -> item.optLong("posMs", -1L).takeIf { it >= 0 }?.let { SeekTo(it, item.text("trackId")) }
                "TOGGLE_SHUFFLE" -> ToggleShuffle
                "CYCLE_REPEAT" -> CycleRepeat
                else -> null
            }
        }
    }
}

/** What the QR code on the phone says. */
internal data class CarPairingCode(val host: String, val port: Int, val pin: String) {
    val text: String get() = "$CAR_APP://$host:$port/?pin=$pin"

    companion object {
        private val pattern = Regex("""$CAR_APP://(\d{1,3}(?:\.\d{1,3}){3}):(\d{1,5})/\?pin=(\d{6})""")

        fun parse(text: String): CarPairingCode? {
            val (host, port, pin) = pattern.matchEntire(text.trim())?.destructured ?: return null
            if (!BeamClient.isPrivateAddress(host)) return null
            return CarPairingCode(host, port.toInt().takeIf { it in 1..65535 } ?: return null, pin)
        }
    }
}

/** The name of a cover or of lyrics: the same content has the same one, so the car asks for it only once. */
internal fun carHash(content: ByteArray): String =
    MessageDigest.getInstance("SHA-256").digest(content).toHex()

internal fun ByteArray.toHex(): String = joinToString("") { "%02x".format(it) }

private val hashPattern = Regex("[0-9a-f]{64}")

/** Hashes come from the network and become file names. */
internal fun isCarHash(text: String): Boolean = hashPattern.matches(text)

internal fun parseObject(json: String): JSONObject? = try {
    JSONObject(json)
} catch (_: JSONException) {
    null
}

internal fun JSONObject.text(key: String): String? = if (isNull(key)) null else optString(key).takeIf { it.isNotEmpty() }
