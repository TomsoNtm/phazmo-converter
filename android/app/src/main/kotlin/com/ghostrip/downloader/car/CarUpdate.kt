package com.ghostrip.downloader.car

import android.content.pm.ApplicationInfo
import android.os.Build
import com.ghostrip.downloader.BuildConfig
import com.ghostrip.downloader.data.isNewerVersion
import com.ghostrip.downloader.engine.BeamCancelSignal
import java.io.EOFException
import java.io.File
import java.io.IOException
import java.io.InputStream
import java.io.OutputStream
import java.security.MessageDigest
import java.util.zip.ZipFile

internal const val APK_TYPE = "application/vnd.android.package-archive"
private const val BUFFER_BYTES = 64 * 1024

/** What this device runs, for the other side. */
internal fun ownCarApp() = CarApp(
    version = BuildConfig.VERSION_NAME,
    versionCode = BuildConfig.VERSION_CODE,
    abis = Build.SUPPORTED_ABIS.toList(),
    sdk = Build.VERSION.SDK_INT,
)

/** A Phazmo on the phone that is newer than the one in the car and runs there. */
internal data class CarUpdate(val version: String, val sizeBytes: Long, val sha256: String?)

internal enum class CarUpdateError {
    /** The phone went out of reach, or there is no space for the file. */
    UNREACHABLE,

    /** The file is not what the phone has. */
    DAMAGED,

    /** Android only replaces an app with one that has the same signature. */
    OTHER_SIGNATURE,

    /** The user has not let Phazmo install apps. */
    NOT_ALLOWED,
    NO_INSTALLER,
}

/** What [car] can take from this phone, or null. */
internal fun CarHello.updateFor(car: CarApp): CarUpdate? {
    val apk = apk ?: return null
    // Android refuses a lower version code, whatever the name of the version says
    val isNewer = app.versionCode > car.versionCode || (app.versionCode == car.versionCode && isNewerVersion(app.version, car.version))
    val runs = (apk.abis.isEmpty() || apk.abis.any(car.abis::contains)) && apk.minSdk <= car.sdk
    return if (isNewer && runs) CarUpdate(app.version, apk.sizeBytes, apk.sha256) else null
}

/** Null when a store has split Phazmo into several files: one of them alone cannot be installed. */
internal fun carApkSource(info: ApplicationInfo): CarApkSource? =
    if (isStandaloneApk(info.sourceDir, info.splitSourceDirs)) CarApkSource(File(info.sourceDir), info.minSdkVersion) else null

internal fun isStandaloneApk(sourceDir: String?, splitSourceDirs: Array<String>?): Boolean =
    sourceDir != null && splitSourceDirs.isNullOrEmpty()

/** The APK this app was installed from. */
internal class CarApkSource(val file: File, private val minSdk: Int) {
    private val abis by lazy {
        ZipFile(file).use { zip ->
            zip.entries().asSequence().map { it.name.split('/') }.filter { it.size > 2 && it[0] == "lib" }.map { it[1] }.distinct().toList()
        }
    }
    private val hash = lazy { file.inputStream().use { it.copyAndHash(null) } }

    /** Reads the whole file the first time. */
    val sha256: String get() = hash.value

    /** Has the hash ready before a car asks for the file. */
    fun prepare() {
        sha256
    }

    /** Never waits for the hash. Null when the file cannot be read. */
    fun info(): CarApk? = try {
        CarApk(file.length(), if (hash.isInitialized()) hash.value else null, abis, minSdk)
    } catch (_: IOException) {
        null
    }
}

/** The content is not what its hash says. */
internal class CarDamagedException : IOException("The hash does not match")

/** The place for the APK of the phone, which the installer of Android may read (see res/xml/car_update_paths.xml). */
internal class CarUpdateFiles(private val dir: File) {
    private val file = File(dir, "phazmo-update.apk")

    /** An installed update is not needed any more, and one that was cut off never was. */
    fun clear() {
        dir.deleteRecursively()
    }

    /** Blocks. Returns the whole and checked file, or throws and leaves nothing behind. */
    fun load(address: CarAddress, token: String, update: CarUpdate, signal: BeamCancelSignal, onProgress: (Int) -> Unit): File {
        // The user has closed the installer and tries again
        if (update.sha256 != null && file.isFile && file.inputStream().use { it.copyAndHash(null) } == update.sha256) return file
        dir.mkdirs()
        // A name of its own, as a cancelled download may still be about to delete its file
        val part = File.createTempFile("update", ".part", dir)
        try {
            CarApi.apk(address, token, signal) { input, size, sha256 ->
                if (size <= 0) throw IOException("Unexpected length $size")
                val found = part.outputStream().use { input.copyAndHash(it, size.toLong(), onProgress) }
                if (found != sha256 || (update.sha256 != null && found != update.sha256)) throw CarDamagedException()
            }
            file.delete()
            if (!part.renameTo(file)) throw IOException("Cannot save the update")
            return file
        } finally {
            part.delete()
        }
    }
}

/** Returns the hash of the content. With a [size] it reads exactly as much and tells the progress in percent. */
private fun InputStream.copyAndHash(output: OutputStream?, size: Long = Long.MAX_VALUE, onProgress: (Int) -> Unit = {}): String {
    val digest = MessageDigest.getInstance("SHA-256")
    val buffer = ByteArray(BUFFER_BYTES)
    var done = 0L
    var percent = 0
    while (done < size) {
        val n = read(buffer, 0, minOf(buffer.size.toLong(), size - done).toInt())
        if (n < 0) {
            if (size == Long.MAX_VALUE) break
            throw EOFException()
        }
        digest.update(buffer, 0, n)
        output?.write(buffer, 0, n)
        done += n
        val now = (done * 100 / size).toInt()
        if (now != percent) {
            percent = now
            onProgress(now)
        }
    }
    return digest.digest().toHex()
}
