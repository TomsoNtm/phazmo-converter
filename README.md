<p align="center">
  <img src="./docs/hero-banner.png" alt="Phazmo — Desktop Audio Converter, Trimmer & Library Manager" width="100%" />
</p>

<p align="center">
  <img src="https://img.shields.io/badge/Platform-Windows%2010%2F11%20%26%20Android-18181b?style=for-the-badge&logo=windows11&logoColor=e78a53" alt="Windows & Android" />
  <img src="https://img.shields.io/badge/Desktop-Rust%20%2B%20Tauri%20v2-18181b?style=for-the-badge&logo=rust&logoColor=e78a53" alt="Rust + Tauri v2" />
  <img src="https://img.shields.io/badge/Mobile-Kotlin%20%2B%20Compose-18181b?style=for-the-badge&logo=android&logoColor=e78a53" alt="Kotlin + Jetpack Compose" />
  <img src="https://img.shields.io/badge/License-GPLv3-18181b?style=for-the-badge&logo=gnu&logoColor=e78a53" alt="GPLv3 License" />
</p>

<p align="center">
  <strong>Drop any link from 1,000+ sites (or local video/audio) — trim with waveform precision, edit tags &amp; cover art losslessly, and drag tracks straight out of your Library into Premiere, FL Studio, Ableton, or Discord.</strong>
</p>

<p align="center">
  <a href="https://github.com/TomsoNtm/phazmo-converter/releases/latest">
    <img src="https://img.shields.io/badge/Download_for_Windows-Latest_Release-e78a53?style=for-the-badge&logo=windows11&logoColor=121113" alt="Download Latest Release" />
  </a>
</p>

---

## Download (Windows 10 / 11 & Android)

Grab the latest **`v0.5.6`** builds from **[GitHub Releases](https://github.com/TomsoNtm/phazmo-converter/releases/latest)**:

- **Windows Installer (`Phazmo_0.5.6_x64-setup.exe`)** — Recommended (~3.8 MB). Creates a Start Menu shortcut and supports clean uninstall.
- **Windows Portable (`Phazmo_0.5.6_x64-portable.exe`)** — Single standalone `.exe`, zero installation required.
- **Checksums (`SHA256SUMS.txt`)** — SHA-256 verification hashes for all release binaries.
- **Android APK (`Phazmo_0.5.6_android-arm64.apk`)** — Native Kotlin + Jetpack Compose mobile app (`minSdk 24` / Android 7.0+, ARM64).

> On Windows first launch, Phazmo automatically checks and installs `FFmpeg` and `yt-dlp` into `%APPDATA%\SoundDrop\bin\` with one click.

---

## Preview

<p align="center">
  <img src="./docs/demo.gif" alt="Phazmo Workflow Demo" width="92%" />
</p>

---

## Features

- **Universal Audio Sources & Batch URLs** — Works with public links from SoundCloud, YouTube, YouTube Music, Bandcamp, Spotify metadata matching, and local audio/video files (`.mp4`, `.mkv`, `.webm`, `.wav`, `.flac`, `.mp3`, `.m4a`, `.ogg`, `.opus`). Paste multiple links at once to resolve them into a single batch queue.
- **Drag & Drop Spotify Playlists, Tracks & Links** — Drag playlists, albums, or tracks straight out of the **Spotify Desktop App** or any browser into Phazmo (plus local `.mp4`, `.mkv`, `.wav`, `.flac`, `.mp3`, `.m4a`, `.ogg`, `.opus` files).
- **High-Speed Engine & Encoding Speed Profiles (`Eco` / `Balanced` / `Turbo`)** — Pure-Rust streaming download + dynamic multi-core FFmpeg encoding (up to `2.4×` faster playlists, e.g. 18-track MP3 320k album in ~13s) with Windows `BELOW_NORMAL` priority so your PC stays responsive.
- **Auto-Detected Browser Cookies (18+ YouTube Fallback), `Switch Source` & SponsorBlock** — Automatically detects Zen Browser, Firefox, Chrome, Edge, Brave, Opera, Vivaldi, LibreWolf, and more for age-restricted tracks; pick an alternate YouTube match in 1 click via **`Switch Source`**; optionally skip YouTube talking intros/outros via **SponsorBlock** (`music_offtopic`).
- **Auto-Crop YouTube 1:1 Covers & Lossless `Clean Titles`** — Automatically trims black bars and center-crops wide YouTube thumbnails to crisp `1:1` square covers; clean `(Official Music Video)`, `[HD]`, `(Lyrics)` junk in `Batch Tag Tools`.
- **Background Download Queue & System Tray** — Slide-over Queue drawer with per-track progress, speed, `Pause / Resume`, `Cancel`, `Retry`, and `Open in Folder`. Closing the window (`×`) minimizes Phazmo to the Windows System Tray so downloads keep running in the background (right-click the tray icon to Open or Quit).
- **True High-Quality Streams** — Prioritizes native high-quality streams (`Opus ~20 kHz` / `AAC 256k` / stream copy remux) without unnecessary re-encoding.
- **Built-in Waveform Trimmer & Fades** — Zoomable waveform (`1×–8×`), skeleton loading state, live `Clip:` duration readout, draggable playhead scrubbing, `Trim Silence`, Fade In/Out (`0–5s`), and optional `-14 LUFS` loudness normalization.
- **Live Metadata & Cover Art Editor** — Edit `Title`, `Artist`, `Album`, `Year`, and custom cover art (`JPG / PNG / WEBP`) before export. Playlists feature live `Filter tracks...`, inline preview playback, and per-track HD artwork.
- **Flexible Export Formats** — `M4A (AAC 1:1 Remux)`, `MP3 320 kbps (ID3v2.3 Latin-1 APIC)`, `FLAC (Levels 0–8)`, and `OPUS`.
- **Built-in Library & Folder Browser**
  - Browse folders and downloaded playlists (`← Back` / `Backspace`), filter by format or grouped duplicates (`DUPS`), auto-select lower-quality copies with **`Keep Best Quality`**, multi-select with `Shift+Click`, and play tracks with a docked bottom player featuring **true no-repeat bag Shuffle** and **Loop (All / Single)**.
  - **Lossless In-Place Tag Editor (`Tags`) & Mp3tag-style `Batch Tags`** — Update metadata and cover art in `< 100 ms` without re-encoding audio, convert `Filename → Tags` (e.g. `{artist} - {title}`), rename `Tags → Filename`, or set common album/artist/year fields across a folder.
  - **Standalone Trim Modal (`Trim`)** — Trim existing files on disk (`Save Copy` or `Overwrite`) while preserving all tags and cover art.
  - **In-App Mini-Spek (`Spek`)** — FFT frequency ceiling detector + magma spectrogram with `kHz`, `dB`, and time axes.
  - **Native Windows Drag-Out** — Drag tracks directly from Phazmo into Premiere Pro, After Effects, FL Studio, Ableton, Discord, or Explorer.
- **Zero-Friction Engine Setup** — Lightweight (~4.6 MB) installer. On first launch, Phazmo checks and downloads `FFmpeg` and `yt-dlp` automatically with one click.

---

## Tech Stack

- **Windows Desktop:** Rust, Tauri v2, Tokio, Reqwest, Lofty (tagger), `drag` (Win32 OLE drag-out), `window-vibrancy` (Windows 11 Mica), TypeScript, Vite, Canvas 2D, Web Audio API
- **Android Mobile (`/android`):** Kotlin, Jetpack Compose, Material 3, `youtubedl-android` + FFmpeg
- **External CLI Engines (Windows runtime download):** `FFmpeg`, `yt-dlp`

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
- **Windows Desktop** does not bundle any third-party binaries (`FFmpeg` and `yt-dlp` are downloaded separately at runtime by the user). **Android APK** packages open-source runtime libraries (`youtubedl-android` and `FFmpeg`) under their respective licenses (see below).
- This software is intended for **personal, educational, and archival use** with content you own or have permission to download. Users are solely responsible for complying with the Terms of Service of third-party platforms and applicable copyright laws in their jurisdiction.
- All product names, logos, and brands mentioned in this document are property of their respective owners. Phazmo is an independent project and is not affiliated with, endorsed by, or connected to SoundCloud, Spotify, YouTube, or Google.

---

## License & Third-Party Credits

### Windows Desktop & Source Code
Phazmo's source code (Windows Desktop & Android) is licensed under the **[GNU General Public License v3.0 (GPLv3)](./LICENSE)**.

External runtime tools downloaded separately by the user on Windows (not statically linked or bundled in this repository):
- **[yt-dlp](https://github.com/yt-dlp/yt-dlp)** — Unlicense (Public Domain)
- **[FFmpeg](https://ffmpeg.org/)** — LGPL / GPL (invoked as an external CLI process)

### Android APK Distribution (`/android`)
The compiled Android APK bundles open-source native/Python runtime components to run offline on mobile devices:
- **[youtubedl-android](https://github.com/JunkFood02/youtubedl-android)** (fork of [yausername/youtubedl-android](https://github.com/yausername/youtubedl-android)) — **GPLv3**
- **[FFmpeg](https://ffmpeg.org/)** (packaged via `youtubedl-android:ffmpeg`) — **LGPL / GPL**
- **[yt-dlp](https://github.com/yt-dlp/yt-dlp)** — Unlicense (Public Domain)

Accordingly, distributed Android APK binaries are subject to the terms of the **GNU General Public License v3.0 (GPLv3)** and applicable LGPL/GPL terms for FFmpeg, with full corresponding source code linked above.
