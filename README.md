<p align="center">
  <img src="./docs/hero-banner.png" alt="Phazmo: Desktop Audio Converter, Trimmer & Library Manager" width="100%" />
</p>

<p align="center">
  <img src="https://img.shields.io/badge/Platform-Windows%2010%2F11%20%26%20Android-18181b?style=for-the-badge&logo=windows11&logoColor=e78a53" alt="Windows & Android" />
  <img src="https://img.shields.io/badge/Desktop-Rust%20%2B%20Tauri%20v2-18181b?style=for-the-badge&logo=rust&logoColor=e78a53" alt="Rust + Tauri v2" />
  <img src="https://img.shields.io/badge/Mobile-Kotlin%20%2B%20Compose-18181b?style=for-the-badge&logo=android&logoColor=e78a53" alt="Kotlin + Jetpack Compose" />
  <img src="https://img.shields.io/badge/License-GPLv3-18181b?style=for-the-badge&logo=gnu&logoColor=e78a53" alt="GPLv3 License" />
</p>

<p align="center">
  <strong>Drop any link from 1,000+ sites (or local video/audio), trim with waveform precision, edit tags &amp; cover art losslessly, and drag tracks straight out of your Library into Premiere, FL Studio, Ableton, or Discord.</strong>
</p>

<p align="center">
  <a href="https://github.com/TomsoNtm/phazmo-converter/releases/latest">
    <img src="https://img.shields.io/badge/Download_for_Windows-Latest_Release-e78a53?style=for-the-badge&logo=windows11&logoColor=121113" alt="Download Latest Release" />
  </a>
</p>

---

## Why Phazmo

- **The right song, checked by sound.** A doubtful Spotify match is compared with a sample of the real track, using a Chromaprint audio fingerprint.
- **Big playlists finish.** The queue pauses, resumes, survives a restart, and waits when the internet drops or the disk is full.
- **Ready for DJ sets and edits.** BPM and Camelot key, Harmonic Mix, waveform trimming, Copy to USB and Rekordbox XML export.
- **Your files stay safe.** Deleted files go to the Recycle Bin, and audio and tag edits can be undone.
- **On your PC.** No Phazmo account, no cloud: tracks reach your phone over your own Wi-Fi.

<p align="center">
  <img src="./docs/demo.gif" alt="Phazmo Workflow Demo" width="92%" />
</p>

---

## Download (Windows 10 / 11 & Android)

Get **`v0.8.0`** from **[GitHub Releases](https://github.com/TomsoNtm/phazmo-converter/releases/latest)**. Pick one file:

| File | Size | For |
| :--- | :--- | :--- |
| `Phazmo_0.8.0_x64-setup.exe` | 6 MB | **Most Windows PCs.** Installer with a Start Menu shortcut and an uninstaller |
| `Phazmo_0.8.0_x64-portable.exe` | 25 MB | Windows without installing: one `.exe` you can run from any folder |
| `Phazmo_0.8.0_android-arm64.apk` | 55 MB | **Works on almost all modern Android phones (2017+)**: Android 7.0 or newer, ARM64 |
| `SHA256SUMS.txt` | | Checksums of all three release files |

### First launch

**Windows may show a blue "Windows protected your PC" window.** Phazmo has no paid code signing certificate, so SmartScreen does not know the publisher. Download it only from the [Releases page](https://github.com/TomsoNtm/phazmo-converter/releases/latest) of this repository, then choose **More info → Run anyway**.

<details>
<summary><strong>Check the file first (SHA-256, recommended)</strong></summary>

1. Open PowerShell in the download folder and run, with the name of your file:
   ```powershell
   Get-FileHash .\Phazmo_0.8.0_x64-setup.exe -Algorithm SHA256
   ```
2. Compare the result with the line for that file in `SHA256SUMS.txt`. Capital and small letters do not matter.
3. Run the file only if they are the same. If they differ, delete the file and download it again.

</details>

Phazmo then offers to download `FFmpeg`, which it needs to convert audio. `yt-dlp` and a small Python runtime are downloaded in the background. When Node.js is not installed, Phazmo also gets the small `QuickJS-ng` runtime, which some YouTube links need.

### Where files are kept, and how to remove them

The portable version uses the same folders as the installed one:

| Folder | What is inside |
| :--- | :--- |
| `%APPDATA%\SoundDrop` | Settings, download history, `FFmpeg`, `yt-dlp`, Python, `QuickJS-ng` and copies kept for Undo (`SoundDrop` is an older name of the app) |
| `%LOCALAPPDATA%\com.phazmo.desktop` | Data of the app window (WebView2) |
| `%LOCALAPPDATA%\Phazmo` | Icon for notifications |
| `%TEMP%\sounddrop_tmp` | Audio previews and unfinished downloads |

To remove Phazmo, right-click its tray icon and choose **Quit Phazmo**. Then uninstall it in Windows Settings, or delete the portable `.exe`, and delete the folders above. Your music stays in the folder you chose for downloads.

---

## Features

### Download

- **Links from 1,000+ sites**: SoundCloud, YouTube, YouTube Music, Bandcamp and more. Spotify links, and single songs from Apple Music, Deezer and Tidal, are matched to the same song on YouTube. Paste many links at once, or drag them from the browser or the Spotify app.
- **Matching by sound**: a doubtful download is compared with the short Spotify sample of the wanted song (Chromaprint). Another recording is replaced by an upload that sounds right, or marked for checking.
- **Check matches**: songs with another length, version or channel are listed after a playlist, with Play, Keep and Replace.
- **Playlists in the background**: a queue with pause, resume, retry and per-track progress that keeps working from the system tray, also after a restart. It tries passing failures again and reports what was saved.
- **Ghost Sync**: press `Watch` on a playlist, and later `Sync Now` downloads only the new tracks.
- **Export** to `M4A`, `MP3`, `FLAC`, `OPUS` or `WAV 24-bit`. When the source already has the chosen format, it is copied without re-encoding.
- **Paste Tracklists** (turn it on in Settings): paste lines like `Artist - Title` and get a playlist.
- **Switch Source**: if the YouTube match is not the one you want, pick another.

### Prepare for DJing

- **BPM and Camelot key** (for example `128 BPM · 8A`), found on your PC and saved in the file tags.
- **Harmonic Mix**: click a key to see the songs that mix with it, within a tempo range.
- **Waveform trimmer** with zoom, loop, fades, `Trim Silence` and optional `-14 LUFS` loudness.
- **Drag Slice**: click to save the trimmed part as a WAV, then drag the button into FL Studio, Ableton or Premiere Pro.
- **Chapters**: trim to one chapter of a set, or save every chapter as its own file.
- **Beat markers** in WAV files for Premiere Pro and Audition (optional).
- **Copy to USB**: numbered files and a playlist in a new folder. It is a plain folder: beat grids and cue points are not copied.
- **Export playlists** as `.m3u8` or Rekordbox `.xml`.
- **Spek**: a spectrogram that shows the real quality of a file.

### Your Library

- **Browse and play** your folders, filter by format, find duplicates and keep the best quality copy.
- **Tag editor** for one file or a whole folder, without re-encoding: covers, `Filename → Tags`, `Tags → Filename` and `Clean Titles`.
- **Auto-ID**: finds the title, artist, album and cover of an unknown file by its sound, or by its name and length.
- **Recycle Bin and Undo**: deleted files go to the Recycle Bin. Batch tag edits, Trim or Normalize over the original and Replace Audio can be undone, also after a restart (drives without a bin keep a copy for 7 days).
- **Drag tracks out** into a DAW, a video editor, Discord or Explorer.
- **Phazmo Beam**: scan a QR code to send tracks to an Android phone or iPhone over your own Wi-Fi.

### Keyboard shortcuts

| Keys | Action |
| :--- | :--- |
| `Ctrl+K` | Command palette |
| `Ctrl+V` | Paste a link and analyze it (Downloader) |
| `Space` | Play or pause |
| `←` / `→` | Back or forward 2 s, with `Shift` 10 s |
| `I` / `O` | Set the start or end of the trim at the playhead (click the waveform to move it) |
| `Alt+←` / `Alt+→` | Move the last used trim handle by 10 ms (with `Shift` by 100 ms) |
| `L` | Loop the trimmed part |
| `↑` / `↓`, `M` | Volume, mute |
| `Ctrl+F`, `Ctrl+A` | Search, select all (Library) |
| `Shift+Click` | Select a range (Library) |
| `Delete` | Delete the selected files (Library) |
| `Backspace` | One folder up (Library) |

---

## Technical details

- **Streams**: the best audio the site offers is used, usually Opus or AAC on YouTube. FFmpeg only re-encodes when the format, trim or loudness needs it.
- **Tags**: MP3 files get ID3v2.3 tags and covers that Windows Explorer can show. YouTube covers are cropped to a square.
- **Encoding speed**: `Eco`, `Balanced` and `Turbo` choose how many conversions run at once. FFmpeg runs with a lower priority, so the PC stays responsive.
- **Age-restricted YouTube videos** can use cookies from a browser on your PC, if you turn it on in Settings. Cookies act as your login, and downloading a lot with them can get the account restricted, so a spare Google account is safer.
- **SponsorBlock** can cut parts without music from YouTube videos. It is off by default.

---

## Tech Stack

- **Windows Desktop:** Rust, Tauri v2, Tokio, Reqwest, Lofty (tagger), `rusty-chromaprint` (audio fingerprints), `drag` (Win32 OLE drag-out), `window-vibrancy` (Windows 11 Mica), TypeScript, Vite, Canvas 2D, Web Audio API
- **Android Mobile (`/android`):** Kotlin, Jetpack Compose, Material 3, `youtubedl-android` + FFmpeg
- **Downloaded at runtime on Windows:** `FFmpeg`, `yt-dlp`, Python (embeddable package), `QuickJS-ng` when Node.js is missing. Each is checked by SHA-256 before it is used.

---

## Building from Source

### Windows Desktop
- Prerequisites: [Rust](https://rustup.rs/) (stable), [Node.js](https://nodejs.org/) (v20+), Windows 10/11 (WebView2)
```bash
npm install
npm run tauri dev      # Development
npm run tauri build    # Release + NSIS Installer
cargo test --manifest-path src-tauri/Cargo.toml
```

### Android Mobile
- Prerequisites: Android Studio / JDK 17 + Android SDK 35
```bash
cd android
./gradlew assembleRelease
```

---

## Legal & Disclaimer

- Phazmo is an **open-source frontend / GUI wrapper** around publicly available tools (`yt-dlp` and `FFmpeg`) and public metadata endpoints.
- Phazmo **does not circumvent DRM** (no Widevine, FairPlay, or encrypted stream decryption) and does not bundle any proprietary keys.
- **Windows Desktop** does not bundle any third-party binaries (`FFmpeg`, `yt-dlp`, Python and `QuickJS-ng` are downloaded separately at runtime). **Android APK** packages open-source runtime libraries (`youtubedl-android` and `FFmpeg`) under their respective licenses (see below).
- This software is intended for **personal, educational, and archival use** with content you own or have permission to download. Users are solely responsible for complying with the Terms of Service of third-party platforms and applicable copyright laws in their jurisdiction.
- All product names, logos, and brands mentioned in this document are property of their respective owners. Phazmo is an independent project and is not affiliated with, endorsed by, or connected to SoundCloud, Spotify, YouTube, or Google.

---

## License & Third-Party Credits

### Windows Desktop & Source Code
Phazmo's source code (Windows Desktop & Android) is licensed under the **[GNU General Public License v3.0 (GPLv3)](./LICENSE)**.

**Name and logo:** the GPLv3 covers the code, not the Phazmo brand. Unofficial forks and builds must use their own name and logo.

External runtime tools downloaded separately on Windows (not statically linked or bundled in this repository):
- **[yt-dlp](https://github.com/yt-dlp/yt-dlp)**: Unlicense (Public Domain)
- **[FFmpeg](https://ffmpeg.org/)**: LGPL / GPL (invoked as an external CLI process)
- **[Python](https://www.python.org/)**: PSF License (runs `yt-dlp`)
- **[QuickJS-ng](https://github.com/quickjs-ng/quickjs)**: MIT License (JavaScript runtime for `yt-dlp`)

### Android APK Distribution (`/android`)
The compiled Android APK bundles open-source native/Python runtime components to run offline on mobile devices:
- **[youtubedl-android](https://github.com/JunkFood02/youtubedl-android)** (fork of [yausername/youtubedl-android](https://github.com/yausername/youtubedl-android)): **GPLv3**
- **[FFmpeg](https://ffmpeg.org/)** (packaged via `youtubedl-android:ffmpeg`): **LGPL / GPL**
- **[yt-dlp](https://github.com/yt-dlp/yt-dlp)**: Unlicense (Public Domain)

Accordingly, distributed Android APK binaries are subject to the terms of the **GNU General Public License v3.0 (GPLv3)** and applicable LGPL/GPL terms for FFmpeg, with full corresponding source code linked above.
