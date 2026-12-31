package com.ghostrip.downloader.ui.main

import android.util.Size
import androidx.activity.compose.BackHandler
import androidx.annotation.StringRes
import androidx.camera.core.CameraSelector
import androidx.camera.core.ImageAnalysis
import androidx.camera.core.ImageProxy
import androidx.camera.core.Preview
import androidx.camera.core.resolutionselector.ResolutionSelector
import androidx.camera.core.resolutionselector.ResolutionStrategy
import androidx.camera.lifecycle.ProcessCameraProvider
import androidx.camera.lifecycle.awaitInstance
import androidx.camera.view.PreviewView
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.material.icons.Icons
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.RoundRect
import androidx.compose.ui.geometry.Size as AreaSize
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.PathFillType
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.clipRect
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.lifecycle.compose.LocalLifecycleOwner
import com.ghostrip.downloader.R
import com.ghostrip.downloader.engine.BeamClient
import com.ghostrip.downloader.engine.QrReader
import com.ghostrip.downloader.ui.Close
import com.ghostrip.downloader.ui.theme.AccentOrange
import com.ghostrip.downloader.ui.theme.BgDark
import com.ghostrip.downloader.ui.theme.FgBright
import com.ghostrip.downloader.ui.theme.FgNormal
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.awaitCancellation
import java.util.concurrent.Executors

/** The camera over the whole app, until it sees the QR code of Phazmo Beam, or another one that [accepts] knows. The permission must be there already. */
@Composable
internal fun BeamScanner(
    onFound: (String) -> Unit,
    onFailure: () -> Unit,
    onClose: () -> Unit,
    accepts: (String) -> Boolean = { BeamClient.parseAddress(it) != null },
    @StringRes title: Int = R.string.beam_scan_title,
    @StringRes aim: Int = R.string.beam_scan_aim,
    @StringRes wrong: Int = R.string.beam_scan_wrong,
) {
    BackHandler(onBack = onClose)
    val context = LocalContext.current
    val lifecycleOwner = LocalLifecycleOwner.current
    val currentOnFound by rememberUpdatedState(onFound)
    val currentOnFailure by rememberUpdatedState(onFailure)
    var isWrongCode by remember { mutableStateOf(false) }
    val previewView = remember {
        PreviewView(context).apply {
            // Drawn like any other view, so the frame can lie over it
            implementationMode = PreviewView.ImplementationMode.COMPATIBLE
            scaleType = PreviewView.ScaleType.FILL_CENTER
        }
    }

    LaunchedEffect(lifecycleOwner) {
        val executor = Executors.newSingleThreadExecutor()
        val preview = Preview.Builder().build().apply { surfaceProvider = previewView.surfaceProvider }
        val analysis = ImageAnalysis.Builder()
            .setBackpressureStrategy(ImageAnalysis.STRATEGY_KEEP_ONLY_LATEST)
            .setResolutionSelector(
                ResolutionSelector.Builder()
                    .setResolutionStrategy(ResolutionStrategy(Size(1280, 720), ResolutionStrategy.FALLBACK_RULE_CLOSEST_HIGHER_THEN_LOWER))
                    .build(),
            )
            .build()
        var provider: ProcessCameraProvider? = null
        try {
            provider = ProcessCameraProvider.awaitInstance(context)
            val camera = listOf(CameraSelector.DEFAULT_BACK_CAMERA, CameraSelector.DEFAULT_FRONT_CAMERA).first(provider::hasCamera)
            val reader = QrReader()
            var isFound = false
            analysis.setAnalyzer(executor) { image ->
                val text = image.use { reader.read(it) } ?: return@setAnalyzer
                previewView.post {
                    // Pictures that were already waiting may show the code once more
                    if (isFound) return@post
                    if (accepts(text)) {
                        isFound = true
                        currentOnFound(text)
                    } else {
                        isWrongCode = true
                    }
                }
            }
            provider.bindToLifecycle(lifecycleOwner, camera, preview, analysis)
            awaitCancellation()
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            currentOnFailure()
        } finally {
            analysis.clearAnalyzer()
            provider?.unbind(preview, analysis)
            executor.shutdown()
        }
    }

    Box(
        Modifier
            .fillMaxSize()
            .background(BgDark)
            // Keeps the touches away from the screen below
            .pointerInput(Unit) { detectTapGestures { } },
    ) {
        AndroidView(factory = { previewView }, modifier = Modifier.fillMaxSize())
        Box(Modifier.fillMaxSize().scannerFrame())
        Column(
            Modifier
                .fillMaxSize()
                .statusBarsPadding()
                .navigationBarsPadding(),
        ) {
            Row(Modifier.fillMaxWidth().padding(4.dp), verticalAlignment = Alignment.CenterVertically) {
                PlayerButton(Icons.Rounded.Close, stringResource(R.string.cd_close_scanner), onClose, iconSize = 24.dp)
                Text(stringResource(title), color = FgBright, fontSize = 17.sp, fontWeight = FontWeight.SemiBold)
            }
            Box(Modifier.weight(1f))
            Text(
                text = stringResource(if (isWrongCode) wrong else aim),
                color = if (isWrongCode) AccentOrange else FgNormal,
                fontSize = 15.sp,
                textAlign = TextAlign.Center,
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 32.dp, vertical = 48.dp),
            )
        }
    }
}

/** Darkens everything but a square in the middle and marks its corners. */
private fun Modifier.scannerFrame(): Modifier = drawBehind {
    val side = (minOf(size.width, size.height) * 0.72f).coerceAtMost(320.dp.toPx())
    val radius = CornerRadius(20.dp.toPx())
    val window = Rect(Offset((size.width - side) / 2f, (size.height - side) / 2f), AreaSize(side, side))
    val shade = Path().apply {
        fillType = PathFillType.EvenOdd
        addRect(Rect(Offset.Zero, size))
        addRoundRect(RoundRect(window, radius))
    }
    drawPath(shade, BgDark.copy(alpha = 0.72f))

    val corner = 44.dp.toPx()
    val line = 4.dp.toPx()
    val outer = window.inflate(line)
    for (x in listOf(outer.left, outer.right - corner)) {
        for (y in listOf(outer.top, outer.bottom - corner)) {
            clipRect(x, y, x + corner, y + corner) {
                drawRoundRect(AccentOrange, window.topLeft, window.size, radius, Stroke(line))
            }
        }
    }
}

/** Only the brightness of the picture is needed, which is its first plane. */
private fun QrReader.read(image: ImageProxy): String? {
    val plane = image.planes[0]
    val luma = ByteArray(plane.rowStride * image.height)
    plane.buffer.get(luma, 0, minOf(plane.buffer.remaining(), luma.size))
    return read(luma, plane.rowStride, image.width, image.height)
}
