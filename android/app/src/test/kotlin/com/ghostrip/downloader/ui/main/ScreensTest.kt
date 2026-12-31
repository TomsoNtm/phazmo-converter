package com.ghostrip.downloader.ui.main

import com.ghostrip.downloader.AppLanguage
import com.ghostrip.downloader.ui.library.movedTo
import java.util.Locale
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ScreensTest {
    @Test
    fun aTitleIsSearchedAndALinkIsOpened() {
        assertTrue(isSearchText("Rick Astley never gonna"))
        assertTrue(isSearchText("Ślad"))
        assertFalse(isSearchText("https://youtu.be/dQw4w9WgXcQ"))
        assertFalse(isSearchText("soundcloud.com/a/b"))
        assertFalse(isSearchText(" a "))
    }

    @Test
    fun everythingButPolishIsEnglish() {
        assertEquals(AppLanguage.POLISH, AppLanguage.of(Locale.forLanguageTag("pl-PL")))
        assertEquals(AppLanguage.ENGLISH, AppLanguage.of(Locale.forLanguageTag("en-GB")))
        assertEquals(AppLanguage.ENGLISH, AppLanguage.of(Locale.GERMANY))
    }

    @Test
    fun aDraggedRowTakesThePlaceOfTheOther() {
        val list = listOf("a", "b", "c", "d")
        assertEquals(listOf("b", "c", "a", "d"), list.movedTo("a", "c"))
        assertEquals(listOf("a", "d", "b", "c"), list.movedTo("d", "b"))
        assertEquals(list, list.movedTo("a", "x"))
        assertEquals(list, list.movedTo("x", "a"))
    }

    @Test
    fun gigabytesHaveTheMarkOfTheLanguage() {
        assertEquals("1,4", gigabytes(1_420_000_000L, Locale.forLanguageTag("pl")))
        assertEquals("0.0", gigabytes(0L, Locale.ENGLISH))
    }
}
