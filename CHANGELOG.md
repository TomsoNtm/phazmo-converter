# Changelog

All notable changes to **Phazmo** are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.5.6] - 2026-12-27

### Added
- **Auto BPM & Camelot Key Detection (Pure Rust)**: automatically analyzes tempo (sub-0.5 BPM parabolic precision) and harmonic key (12-color Camelot Wheel palette, e.g. `128 BPM · 8A · Am`) on track preview and embeds `TBPM` / `TKEY` tags on export; always visible in Library with 1-click key filtering, and toggleable in both Onboarding & Settings.
- **Pro Trimmer & DAW Upgrade**:
  - **`WAV · 24-bit`** (`pcm_s24le` @ 48 kHz) export format tailored for FL Studio, Premiere Pro, and Ableton.
  - **Optional Premiere / Audition Beat Markers**: native `RIFF cue ` + `LIST/adtl/labl` beat markers embedded into WAV exports when enabled.
  - **Visual & Audible Fade Curves**: Bezier Fade In / Fade Out curves drawn directly on the waveform with real-time audible preview.
  - **`Loop` (`L` hotkey)**, floating cursor timecode HUD, and **`Drag Slice`** to drag a trimmed WAV clip straight into your DAW or video editor.
- **`Phazmo Beam` (Zero-Cable Wi-Fi Transfer)**: local LAN server with inline SVG QR code, 6-digit PIN authentication, and a Darkmatter mobile web UI for instant PC → Android / iPhone transfers.
- **`Ghost Sync`**: pin playlists with `Watch` and sync newly added tracks in 1 click via Settings → `Sync Now`.
- **Experimental `Chapters` / Setlist Splitter**: detects chapters in long mixes/sets and lets you pick individual segments.
- **`Ctrl+K` Command Palette & Adaptive Cover-Art Glow**: instant keyboard launcher plus subtle cover-matched chromatic glow (`--art-glow`).
- **Collapsible Settings Categories & Live Settings Search**: Settings organized into 5 clean expandable sections with instant search filtering (`Search settings…`).
- **Upgraded First-Run Setup Wizard**: added `Smart Features` quick toggles (Auto BPM & Camelot Key, -14 LUFS Normalization, and auto-detected Browser Cookies for YouTube 18+ tracks).
- **Android Built-In Darkmatter Mini-Player**: native in-app `MediaPlayer` bar with progress scrubbing and play/pause directly inside the companion app (`v0.5.6`).

### Improved & Fixed
- **Fixed `0xc0000409` Cold-Start Crash**: restored safe panic unwinding with crash logging to `%APPDATA%\SoundDrop\crash.log`, fixed a mutex deadlock in `daemon.rs`, and hardened `arch6.rs` & local drop IPC limits.
- **Fixed YouTube Tarpit Stalls on Preview**: lowered Arch 6 connect/first-byte stall timeout from `25s` → `5–6s` so stalled GoogleVideo streams fail-fast and switch cleanly to fallback.
- **Fluid Window Resizing & Crisp Windows 11 Corners**: aligned `.app-shell` radius (`8px`) with native Windows 11 DWM Mica framing, enabled smooth responsive scaling (`min 960×650` up to fullscreen/ultrawide) with real-time `ResizeObserver` waveform redraws.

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
