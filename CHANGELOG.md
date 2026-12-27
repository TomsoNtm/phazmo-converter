# Changelog

All notable changes to **Phazmo** are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.5.5] - 2026-12-27

### Added
- **Direct Drag & Drop from Spotify Desktop & Browsers**: drag playlists, albums, or tracks directly out of the Spotify Desktop app (`https://open.spotify.com/...` and `spotify:playlist:` / `spotify:track:` / `spotify:album:` URIs) or any web browser straight onto Phazmo to analyze them immediately, alongside fast binary IPC staging for dropped local audio/video files.
- **One-Click `Switch Source` Picker**: subtle `Switch Source` button beside single-track metadata lets you pick from the top 6 pure-Rust YouTube matches (thumbnail, channel, exact duration) if you want an alternate audio source.
- **Auto-Crop YouTube 1:1 Cover Art**: automatically trims black letterbox bars (`hqdefault`) and center-crops wide 16:9 / 4:3 YouTube thumbnails into crisp `1:1` square covers (already-square Spotify/SoundCloud covers remain untouched).
- **`Clean Titles` in `Batch Tag Tools`**: new tab that losslessly strips junk suffixes like `(Official Music Video)`, `[HD]`, `(Lyrics)`, `(Visualizer)`, `(Audio)` from embedded tags and optionally filenames (works on selected files or the whole folder).
- **Optional `SponsorBlock` (`music_offtopic`)**: disabled by default in Settings; when enabled, queries `sponsor.ajay.app` concurrently with download (`~0 ms` overhead) to automatically trim talking intros/outros from YouTube music videos.
- **Encoding Speed Profiles (`Eco` / `Balanced` / `Turbo`)**: available in both the **First-Run Startup Screen** and **Settings** — dynamically scales FFmpeg CPU workers to your physical core count (up to `2.4×` faster MP3/M4A playlists) with Windows `BELOW_NORMAL_PRIORITY_CLASS`.
- **Auto-Detected Browser Cookies for YouTube 18+ Tracks**: detects installed browsers (**Zen Browser**, Firefox, LibreWolf, Floorp, Waterfox, Opera GX, Opera, Chrome, Edge, Brave, Vivaldi) as a fallback for age-restricted YouTube tracks, with fail-fast when disabled.
- **In-App Update Changelog Modal**: clicking `Update vX.Y.Z` opens a native What's New dialog displaying GitHub Release notes directly inside Phazmo.
- **Core Studio Suite**: Pure-Rust Arch 6 (`VISIONOS`) streaming engine + lazy Python `yt-dlp` fallback (`0 MB` idle RAM), full Spotify playlists (>100 tracks), multi-file local audio/video converter, ~7× faster Mini-Spek FFT + `ebur128` LUFS/dBTP analyzer + 1-click `Normalize -14 LUFS`, lossless `<100 ms` Tag Editor, optional `.lrc` Synced Lyrics (LRCLIB), Global Docked Player (Fisher-Yates Shuffle & Loop), Native Windows Drag-Out, and Companion Android App (`v0.5.5`, Kotlin + Jetpack Compose).

### Improved & Fixed
- **Spotify Single-Track Album Metadata**: fetches real album names (e.g. `My Beautiful Dark Twisted Fantasy`, `BULLY`) from `og:description` in parallel (`~0 ms` extra latency) instead of duplicating the track title.
- **Antivirus-Friendly URL Bar**: removed silent click-to-read-clipboard behavior on the URL input.
- **Export Action Bar Layout**: `EXPORT AUDIO →` stays strictly single-line beside `Folder` and `Library` buttons.
- **Windows 10 Solid Darkmatter Corners**: crisp 90° window edges in solid mode with zero corner artifacts.
- **Unified GPLv3 License**: Phazmo Desktop & Android are now unified under the **GNU General Public License v3.0 (GPLv3)**.
