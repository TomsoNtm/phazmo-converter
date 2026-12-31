package com.ghostrip.downloader.ui.library

import android.graphics.BitmapFactory
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Favorite
import androidx.compose.material.icons.rounded.Person
import androidx.compose.material3.Icon
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.ghostrip.downloader.R
import com.ghostrip.downloader.data.MusicLibrary
import com.ghostrip.downloader.data.Place
import com.ghostrip.downloader.data.PlaylistCovers
import com.ghostrip.downloader.data.Song
import com.ghostrip.downloader.ui.Disc
import com.ghostrip.downloader.ui.History
import com.ghostrip.downloader.ui.LibraryMusic
import com.ghostrip.downloader.ui.MusicNote
import com.ghostrip.downloader.ui.main.TrackThumbnail
import com.ghostrip.downloader.ui.main.rememberCover
import com.ghostrip.downloader.ui.main.rememberTile
import com.ghostrip.downloader.ui.theme.AccentOrange
import com.ghostrip.downloader.ui.theme.RecessedDark
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/** Above this size a thumbnail would look soft. */
private val TILE_FROM = 80.dp

private val PlaceholderTile = Color(0xFF24222A)

@Composable
internal fun placeName(place: Place, library: MusicLibrary): String = when (place.kind) {
    Place.Kind.ALL -> stringResource(R.string.place_all)
    Place.Kind.FAVORITES -> stringResource(R.string.place_favorites)
    Place.Kind.HISTORY -> stringResource(R.string.place_history)
    Place.Kind.PLAYLISTS -> stringResource(R.string.place_playlists)
    Place.Kind.ALBUMS -> stringResource(R.string.place_albums)
    Place.Kind.ARTISTS -> stringResource(R.string.place_artists)
    Place.Kind.PLAYLIST -> library.user.playlist(place.id)?.name.orEmpty()
    Place.Kind.ALBUM -> library.index.album(place.id)?.name.orEmpty()
    Place.Kind.ARTIST -> library.index.artist(place.id)?.name.orEmpty()
}

/** The picture of a list: its cover, four covers of its songs, or an icon. */
@Composable
internal fun PlaceArt(place: Place, library: MusicLibrary, size: Dp, modifier: Modifier = Modifier, corner: Dp = 8.dp) {
    val shape = if (place.kind == Place.Kind.ARTIST) CircleShape else RoundedCornerShape(corner)
    Box(
        modifier
            .size(size)
            .clip(shape)
            .background(PlaceholderTile),
        contentAlignment = Alignment.Center,
    ) {
        when (place.kind) {
            Place.Kind.FAVORITES -> ArtIcon(Icons.Rounded.Favorite, size)
            Place.Kind.HISTORY -> ArtIcon(Icons.Rounded.History, size)
            Place.Kind.ALL -> ArtIcon(Icons.Rounded.LibraryMusic, size)
            Place.Kind.PLAYLIST -> PlaylistArt(place, library, size)
            Place.Kind.ALBUM -> SongArt(library.songsOf(place).firstOrNull(), size, Icons.Rounded.Disc)
            Place.Kind.ARTIST -> SongArt(library.songsOf(place).firstOrNull(), size, Icons.Rounded.Person)
            else -> ArtIcon(Icons.Rounded.MusicNote, size)
        }
    }
}

@Composable
private fun ArtIcon(icon: ImageVector, size: Dp) {
    Icon(icon, contentDescription = null, tint = AccentOrange, modifier = Modifier.size(size * 0.45f))
}

@Composable
private fun Picture(bitmap: ImageBitmap) {
    Image(bitmap, contentDescription = null, contentScale = ContentScale.Crop, modifier = Modifier.fillMaxSize())
}

@Composable
private fun SongArt(song: Song?, size: Dp, placeholder: ImageVector) {
    if (song == null) return ArtIcon(placeholder, size)
    val cover by if (size >= TILE_FROM) rememberTile(song.uri, song.sizeBytes) else rememberCover(song.uri, song.sizeBytes, large = false)
    cover?.let { Picture(it) } ?: ArtIcon(placeholder, size)
}

@Composable
private fun PlaylistArt(place: Place, library: MusicLibrary, size: Dp) {
    val context = LocalContext.current
    val own = library.user.playlist(place.id)?.cover
    if (own != null) {
        val picture by produceState<ImageBitmap?>(null, own) {
            value = withContext(Dispatchers.IO) { BitmapFactory.decodeFile(PlaylistCovers.file(context, own).path)?.asImageBitmap() }
        }
        picture?.let { Picture(it) }
        return
    }
    val songs = remember(library, place) { library.songsOf(place).distinctBy { it.info.album ?: it.key }.take(4) }
    when {
        songs.isEmpty() -> ArtIcon(Icons.Rounded.MusicNote, size)
        songs.size < 4 -> SongArt(songs.first(), size, Icons.Rounded.MusicNote)
        else -> Column {
            songs.chunked(2).forEach { row ->
                Row { row.forEach { MosaicPart(it, size / 2) } }
            }
        }
    }
}

@Composable
private fun MosaicPart(song: Song, size: Dp) {
    val cover by rememberCover(song.uri, song.sizeBytes, large = false)
    Box(Modifier.size(size).background(RecessedDark), contentAlignment = Alignment.Center) {
        cover?.let { Picture(it) } ?: ArtIcon(Icons.Rounded.MusicNote, size)
    }
}

@Composable
internal fun SongCover(song: Song, size: Dp, modifier: Modifier = Modifier) {
    if (size < TILE_FROM) return TrackThumbnail(song.uri, song.sizeBytes, size, modifier)
    Box(
        modifier.size(size).clip(RoundedCornerShape(8.dp)).background(PlaceholderTile),
        contentAlignment = Alignment.Center,
    ) { SongArt(song, size, Icons.Rounded.MusicNote) }
}
