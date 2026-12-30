package com.ghostrip.downloader.service

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class NetworkNeedTest {
    @Test
    fun mobileDataIsNotEnoughWhenOnlyWifiIsAllowed() {
        assertFalse(NetworkNeed.WIFI_INTERNET.isMet(isWifi = false, isOnline = true))
        assertTrue(NetworkNeed.INTERNET.isMet(isWifi = false, isOnline = true))
    }

    @Test
    fun wifiWithoutInternetIsOnlyEnoughForBeam() {
        assertTrue(NetworkNeed.LAN.isMet(isWifi = true, isOnline = false))
        assertFalse(NetworkNeed.WIFI_INTERNET.isMet(isWifi = true, isOnline = false))
        assertFalse(NetworkNeed.INTERNET.isMet(isWifi = true, isOnline = false))
    }
}
