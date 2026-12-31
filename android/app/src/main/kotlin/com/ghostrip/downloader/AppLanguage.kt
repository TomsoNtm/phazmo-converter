package com.ghostrip.downloader

import android.app.Activity
import android.app.Application
import android.app.LocaleManager
import android.content.Context
import android.content.res.Configuration
import android.os.Build
import android.os.LocaleList
import com.ghostrip.downloader.data.AppPrefs
import java.util.Locale

/**
 * The language of the app. Android 13 and newer keep the choice by themselves, also in the system settings;
 * before that every activity and service is wrapped by [wrap].
 */
internal enum class AppLanguage(val tag: String, val label: String) {
    POLISH("pl", "Polski"),
    ENGLISH("en", "English"),
    ;

    fun use(activity: Activity) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            activity.getSystemService(LocaleManager::class.java).applicationLocales = LocaleList.forLanguageTags(tag)
        } else {
            AppPrefs(activity).setLanguage(tag)
            // The services take their texts from the application
            localize(activity.applicationContext, tag)
            activity.recreate()
        }
    }

    companion object {
        /** What the texts on the screen are in now. */
        fun current(context: Context): AppLanguage = of(context.resources.configuration.locales[0])

        /** Everything but Polish is shown in English. */
        internal fun of(locale: Locale): AppLanguage = if (locale.language == POLISH.tag) POLISH else ENGLISH

        /** For attachBaseContext. */
        fun wrap(base: Context): Context {
            val tag = chosen(base) ?: return base
            Locale.setDefault(Locale.forLanguageTag(tag))
            return base.createConfigurationContext(configuration(base, tag))
        }

        fun onAppStart(app: Application) {
            chosen(app)?.let { localize(app, it) }
        }

        private fun chosen(context: Context): String? =
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) null else AppPrefs.language(context)

        @Suppress("DEPRECATION") // The only way to change the resources of the application itself
        private fun localize(context: Context, tag: String) {
            Locale.setDefault(Locale.forLanguageTag(tag))
            context.resources.updateConfiguration(configuration(context, tag), context.resources.displayMetrics)
        }

        private fun configuration(context: Context, tag: String) =
            Configuration(context.resources.configuration).apply { setLocales(LocaleList(Locale.forLanguageTag(tag))) }
    }
}

class PhazmoApp : Application() {
    override fun onCreate() {
        super.onCreate()
        AppLanguage.onAppStart(this)
    }

    /** A rotation brings the language of the system back. */
    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        AppLanguage.onAppStart(this)
    }
}
