package com.ghostrip.downloader.car

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class CarUpdateTest {
    private val car = CarApp(version = "0.8.0", versionCode = 9, abis = listOf("arm64-v8a", "armeabi-v7a", "armeabi"), sdk = 29)
    private val apk = CarApk(55_000_000, null, listOf("arm64-v8a"), 24)

    private fun offer(version: String, code: Int, apk: CarApk? = this.apk, car: CarApp = this.car) =
        CarHello("id", "Pixel", CarApp(version = version, versionCode = code), apk).updateFor(car)

    @Test
    fun offersOnlyANewerVersion() {
        assertEquals(CarUpdate("0.9.0", 55_000_000, null), offer("0.9.0", 10))
        assertEquals("0.8.0", offer("0.8.0", 10)?.version)
        assertEquals("0.8.1", offer("0.8.1", 9)?.version)
        assertNull("The same one", offer("0.8.0", 9))
        assertNull("An older one", offer("0.7.7", 8))
        assertNull("Android would refuse the lower code", offer("0.9.0", 8))
        assertNull("A phone that does not say what it runs", offer("", 0))
    }

    @Test
    fun offersOnlyWhatRunsInTheCar() {
        val car32 = car.copy(abis = listOf("armeabi-v7a", "armeabi"))
        assertNull(offer("0.9.0", 10, car = car32))
        val universal = apk.copy(abis = listOf("x86_64", "arm64-v8a", "armeabi-v7a"))
        assertEquals("0.9.0", offer("0.9.0", 10, universal, car32)?.version)
        assertEquals("Without native code it runs everywhere", "0.9.0", offer("0.9.0", 10, apk.copy(abis = emptyList()), car32)?.version)
        assertNull("The Android of the car is too old", offer("0.9.0", 10, apk.copy(minSdk = 30)))
    }

    @Test
    fun offersOnlyAWholeApk() {
        assertNull(offer("0.9.0", 10, apk = null))
        assertTrue(isStandaloneApk("/data/app/base.apk", null))
        assertTrue(isStandaloneApk("/data/app/base.apk", emptyArray()))
        assertFalse(isStandaloneApk("/data/app/base.apk", arrayOf("/data/app/split_config.arm64_v8a.apk")))
        assertFalse(isStandaloneApk(null, null))
    }
}
