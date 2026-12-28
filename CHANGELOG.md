# Changelog

All notable changes to **Phazmo** are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.6.5] - 2026-12-28

The biggest update so far: a faster and tougher download engine, songs matched by sound, a queue that survives anything, new tools for DJs and a rebuilt Android app.

### Added

**Links and matching**
- **Apple Music, Deezer and Tidal songs**: title, artist, album, year and cover are read from public data, and the song is matched like a Spotify one. Albums and playlists still need a Spotify or YouTube link.
- **Doubtful matches are checked by sound**: the download is compared with the short Spotify sample of the wanted song. Another recording is replaced by an upload that sounds right, or marked for checking.
- **Check matches**: songs with another length, version or channel are listed after a playlist, with Play, Keep and Replace.
- **Find Source** for a failed song, and **Replace Audio** in the Library, which keeps the tags, cover and name of the file.
- **Remembered matches**: certain matches and your own picks are kept, so the next download of a playlist skips the search. Can be turned off or cleared in Settings.
- **Pasted tracklists**: lines like `Artist - Title` become a playlist (turn it on in Settings).
- **QuickJS** is installed when Node.js is missing, so YouTube links that need JavaScript work on every PC.

**Queue**
- **Pause and Resume**, cancel of a single song, and Resume for a canceled or interrupted playlist, also after a restart.
- **The queue waits by itself** when there is no internet or the disk is full, and then goes on.
- **Second try** after a minute for songs that failed for a passing reason.
- **Size estimate** that learns from saved files and warns before a download that will not fit.
- **Report for every playlist**: what was saved, and failures grouped by reason. It stays on screen until you close it.
- **Playlist file**: a playlist folder gets an `.m3u8` in the order of the source.
- **Ghost Sync on start**: watched playlists can be checked when Phazmo starts (off by default), and have their own window in Settings.
- **CPU and memory** of Phazmo and its tools at the bottom of the queue, taskbar progress, and no sleep while downloading (except on battery).

**For DJs**
- **Harmonic Mix Match**: click a key to see songs that mix with it, with a tempo range.
- **New BPM detection** with a range setting and an exact beat grid, tap tempo, and editing of BPM and key.
- **Key notation** in files: `Am` or Camelot (`8A`).
- **Analyze after download**, and BPM and key for many files at once.
- **Precise trimming**: type exact times, move handles by 10 ms, zoom at the cursor.
- **Split sets**: save every chapter of a long recording as its own file, from chapters, the description or pasted times. The audio is downloaded once.
- **Copy to USB**: numbered files and a playlist in a new folder.
- **Export for other programs**: `.m3u8` and Rekordbox `.xml`.

**Library**
- **Sorting** by artist, BPM or key, **subfolders** in one list, and a search that ignores accents and covers albums.
- **Recycle Bin**: deleted files go there and are never removed for good without a separate question.
- **Undo** for batch tags, Overwrite and Normalize, also after a restart. Replaced audio can be restored for 7 days.
- **Auto-ID**: finds title, artist, album and cover of an unknown file by its sound, or by its name and length.
- **Save & Next** in the tag editor, a right-click menu, `Open Original` and `Get Again`.
- **Media keys** work with the player, and large files start at once.

**Phazmo Beam**
- **PIN page**, downloads that continue after a break, choice of the network and live status.

**Android**
- **Receive from PC**: saves a whole Beam list and skips what the phone already has.
- **Song matching** like on the PC. A doubtful match is refused instead of saving another song.
- **Downloads that survive**: screen off, a lost connection, or Android closing the app. Unfinished ones come back with Retry.
- Readable errors, and an engine update that can go back to the built-in version.

**Help**
- **Problem report** without titles, links or your name. You read it before you copy it, and nothing is sent.
- **Short sentences** instead of technical errors.

### Improved
- **Speed**: the same playlist of about 1,150 songs took 44 minutes on an early build of this version and 13 minutes on the last one (MP3 320, 16-thread laptop, Turbo; most matches were already remembered). YouTube still slows a connection down after about 950 songs, but the downloads go on.
- **Turbo** runs up to 12 conversions at once instead of 8, and **Balanced** 3 instead of 2 on PCs with 8 threads.
- **YouTube refusals** no longer stop a big playlist: refused sessions are replaced, and refused searches rest for a minute while other ways are used.
- **Sharper Spotify covers**: 640 px instead of 300 px.
- **Lighter window**: less CPU when idle, nothing is animated while minimized, and long lists are much faster (refreshing 3,000 rows: 897 ms to 16 ms).
- **Smaller program**: the Windows file is 16% smaller at the same speed.
- **SponsorBlock** cuts a matched song only when that brings its length closer to the album version.
- **The export label tells the truth** about M4A and OPUS: copied from the source, or re-encoded.
- **Keyboard**: windows, menus and lists can be used without a mouse, and `Esc` closes only what is on top.

### Fixed
- Wrong songs saved for titles that are part of another title, other versions and other songs of the same artist.
- FLAC files without free space for tags were damaged by a tag edit.
- Tag edits lost data of other programs: album artist, lyrics, DJ cue points.
- Year, BPM and key were not read back from every format, and track numbers came from the place on a playlist.
- A failed part of a download could crash the engine, and long downloads were cut off after 6 seconds.
- Cancel left hidden downloads and unfinished files behind.
- Downloads failed on Windows accounts with letters like `Ł` in the name.
- Bandcamp albums had no artist, cover or lengths.
- SponsorBlock did nothing when the preview was already loaded.
- A second start opened a second Phazmo. Now it shows the first one.
- Settings, history and the queue could be lost after a power cut or when another program locked the file.
- Fades of the previous song stayed on the buttons, and an unfinished year erased the tag.
- WAV 24-bit files did not open in some DJ players.
- Android: letters like `ż` in names, titles with an apostrophe, sharing a link on Android 7-9.

### Security and privacy
- FFmpeg, yt-dlp, Python and QuickJS are checked by SHA-256 before they are used.
- Converted local files no longer carry their path, and with it your Windows account name, in the comment tag.
- The clipboard is read only when you paste.
- Beam limits wrong PINs and open connections.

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
