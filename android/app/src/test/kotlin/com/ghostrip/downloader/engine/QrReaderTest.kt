package com.ghostrip.downloader.engine

import com.google.zxing.BarcodeFormat
import com.google.zxing.qrcode.QRCodeWriter
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import kotlin.math.cos
import kotlin.math.floor
import kotlin.math.sin
import kotlin.random.Random

class QrReaderTest {
    private val url = "http://192.168.1.2:50321/?token=123456"
    private val width = 1280
    private val height = 720
    private val stride = 1344

    /** A picture of the code as Beam shows it, turned by [degrees], [cell] pixels to a module, with noise of a camera. */
    private fun photo(text: String, degrees: Double, cell: Double): ByteArray {
        val code = QRCodeWriter().encode(text, BarcodeFormat.QR_CODE, 1, 1)
        val random = Random(7)
        val angle = Math.toRadians(degrees)
        val picture = ByteArray(stride * height)
        for (y in 0 until height) {
            for (x in 0 until width) {
                val dx = x - 700.0
                val dy = y - 340.0
                val col = floor((dx * cos(angle) + dy * sin(angle)) / cell + code.width / 2.0).toInt()
                val row = floor((dy * cos(angle) - dx * sin(angle)) / cell + code.height / 2.0).toInt()
                val light = when {
                    col !in 0 until code.width || row !in 0 until code.height -> 60
                    code.get(col, row) -> 40
                    else -> 190
                }
                picture[y * stride + x] = (light + random.nextInt(-18, 19)).toByte()
            }
        }
        return picture
    }

    @Test
    fun readsTheCodeOfBeamHoweverThePhoneIsHeld() {
        for (degrees in listOf(0.0, 12.0, 90.0, 180.0, 233.0)) {
            for (cell in listOf(4.0, 9.0)) {
                val text = QrReader().read(photo(url, degrees, cell), stride, width, height)
                assertEquals("$degrees degrees, $cell px", url, text)
                assertEquals(BeamAddress("192.168.1.2", 50321, "123456"), BeamClient.parseAddress(text!!))
            }
        }
    }

    @Test
    fun aPictureWithoutACodeIsNothing() {
        assertNull(QrReader().read(ByteArray(stride * height) { (it % 251).toByte() }, stride, width, height))
    }
}
