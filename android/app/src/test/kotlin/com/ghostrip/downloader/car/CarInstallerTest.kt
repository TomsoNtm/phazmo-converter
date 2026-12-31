package com.ghostrip.downloader.car

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class CarInstallerTest {
    private val own = ApkIdentity("com.phazmo.downloader", 9, setOf("key"))

    @Test
    fun takesTheSameAppWithTheSameKey() {
        assertNull(updateError(own, own))
        assertNull(updateError(own.copy(versionCode = 10), own))
    }

    @Test
    fun refusesWhatItCannotRead() {
        assertEquals(CarUpdateError.DAMAGED, updateError(null, own))
        assertEquals(CarUpdateError.DAMAGED, updateError(own.copy(signers = emptySet()), own))
        assertEquals("Two unknown keys are not the same key", CarUpdateError.DAMAGED, updateError(own.copy(signers = emptySet()), own.copy(signers = emptySet())))
        assertEquals(CarUpdateError.DAMAGED, updateError(own.copy(packageName = null), own))
    }

    @Test
    fun refusesAnotherAppAnotherKeyAndAnOlderVersion() {
        assertEquals(CarUpdateError.DAMAGED, updateError(own.copy(packageName = "com.other"), own))
        assertEquals(CarUpdateError.OTHER_SIGNATURE, updateError(own.copy(signers = setOf("other")), own))
        assertEquals(CarUpdateError.OTHER_SIGNATURE, updateError(own.copy(signers = setOf("key", "other")), own))
        assertEquals(CarUpdateError.DAMAGED, updateError(own.copy(versionCode = 8), own))
    }
}
