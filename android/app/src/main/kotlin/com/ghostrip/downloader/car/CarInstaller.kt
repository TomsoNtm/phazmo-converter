package com.ghostrip.downloader.car

import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInfo
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.annotation.RequiresApi
import androidx.core.content.FileProvider
import androidx.core.content.pm.PackageInfoCompat
import java.io.File

/** Gives the APK of the phone to the installer of Android, which asks the user before it does anything. */
internal class CarInstaller(private val context: Context) {
    val files = CarUpdateFiles(File(context.cacheDir, "updates"))

    /** Blocks. Finds what the installer would only call "App not installed". */
    fun check(apk: File): CarUpdateError? {
        // Android 9 only reads the certificates of a file when it is asked for the old signatures too
        @Suppress("DEPRECATION")
        val flags = PackageManager.GET_SIGNATURES or
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) PackageManager.GET_SIGNING_CERTIFICATES else 0
        val found = context.packageManager.getPackageArchiveInfo(apk.path, flags)?.let(::identity)
        val error = updateError(found, identity(context.packageManager.getPackageInfo(context.packageName, flags)))
        if (error != null) apk.delete()
        return error
    }

    fun open(apk: File): CarUpdateError? {
        val uri = FileProvider.getUriForFile(context, "${context.packageName}.updates", apk)
        // Other apps, like the file manager of a head unit, may answer to the second one
        @Suppress("DEPRECATION")
        for (action in listOf(Intent.ACTION_INSTALL_PACKAGE, Intent.ACTION_VIEW)) {
            val open = Intent(action)
                .setDataAndType(uri, APK_TYPE)
                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
            try {
                context.startActivity(open)
                return null
            } catch (_: ActivityNotFoundException) {
                // The next one
            }
        }
        return CarUpdateError.NO_INSTALLER
    }
}

/** What has to fit before one app may replace another. */
internal data class ApkIdentity(val packageName: String?, val versionCode: Long, val signers: Set<String>)

/** Null when [found] may replace [own]. Anything that could not be read counts against it. */
internal fun updateError(found: ApkIdentity?, own: ApkIdentity): CarUpdateError? = when {
    found == null || found.packageName != own.packageName -> CarUpdateError.DAMAGED
    found.signers.isEmpty() || own.signers.isEmpty() -> CarUpdateError.DAMAGED
    found.signers != own.signers -> CarUpdateError.OTHER_SIGNATURE
    // Older than what the phone has offered
    found.versionCode < own.versionCode -> CarUpdateError.DAMAGED
    else -> null
}

private fun identity(info: PackageInfo): ApkIdentity {
    @Suppress("DEPRECATION")
    val signers = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) info.signingInfo?.apkContentsSigners else info.signatures
    return ApkIdentity(
        packageName = info.packageName,
        versionCode = PackageInfoCompat.getLongVersionCode(info),
        signers = signers.orEmpty().mapTo(mutableSetOf()) { it.toCharsString() },
    )
}

/** Android 7 has one switch for all apps, and its installer shows the way there. */
internal fun Context.mayInstallApps(): Boolean =
    Build.VERSION.SDK_INT < Build.VERSION_CODES.O || packageManager.canRequestPackageInstalls()

@RequiresApi(Build.VERSION_CODES.O)
internal fun installPermissionSettings(context: Context) =
    Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.fromParts("package", context.packageName, null))
