# Changelog

All notable changes to **Phazmo** are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.8.2] - 2027-01-02

A major polish and reliability update shaped by real-world testing and an 11-agent usability audit: safer destructive actions, smoother library and playlist workflows, fixed queue and player edge cases, and sharper DJ tools.

### Library, Playlists & Collections
- **Safer playlist deletion & multi-select**: pressing `Delete` inside a Playlist or Favorites now removes tracks from the list (with Undo) instead of sending files to the Recycle Bin (`Shift+Delete` deletes from disk). Right-click actions (`Delete`, `Favorites`, `Edit Tags`) now scale consistently to the entire selection.
- **Custom playlist order**: drag tracks (single or multi-select, in List or Grid) to reorder playlists, click the `#` header to jump back to `Playlist order`, and see collection tags directly in playlist rows and cards.
- **Collections management**: rename or delete Collection folders (to the Recycle Bin) straight from the sidebar, move tracks to Collections from the top-level right-click menu or bulk bar, and keep folder-rename sync across the download queue, Watched Playlists, and the Deck.
- **Duplicates (`DUPS`) & subfolders**: fixed Grid layout skipping duplicate groups, restricted `Select Lower Quality` to visible results inside `DUPS` only, replaced redundant `DUP` tags with file format pills (`FLAC`, `MP3`, `M4A`, `STREAM`), and unlocked per-view `Include subfolders` in `All Tracks`.
- **Natural selection & navigation**: `Ctrl+Click` and `Shift+Click` select rows/cards instead of starting playback; Back/Forward restores scroll position; Cover Grid has a sort direction toggle (`↑`/`↓`); color and icon pickers stay open while previewing options; `Move to Collection` preserves legacy playlists cleanly.

### Downloads, Queue & Watched Playlists
- **Accurate speed & stage readout**: replaced spiky download speeds with a 3-second rolling window and clear `Converting` / `Tagging` stage indicators with ETA.
- **Usable Downloads Drawer**: the mini-player now stays above the Drawer backdrop so you can scrub and pause tracks while reviewing `Needs a look`, cards show `Play`/`Pause` and `Show in Library`, the `Downloads` pill displays an amber badge for items needing review, `Retry` / `Retry all` unpauses a paused queue, and `Active` gains `Cancel all` plus `Ctrl+J` shortcut.
- **Watched Playlists & `.m3u8`**: custom playlist folder names are saved and synced, `Watch` normalizes tracking parameters (`?si=`, `utm_*`) to prevent duplicates, `.m3u8` export is now optional in Settings (default off, tied to playlist subfolders, and writes even for 1 new track), and typing a song name switches the main button to `SEARCH`.

### Player, Listening Mode & Up Next
- **Listening Mode & Fullscreen**: fixed `Cover` mode shrinking covers to 64 px on narrow windows, raised blue/violet cover accents to WCAG AA contrast, added a Heart button and `F` fullscreen toggle, synced fullscreen window borders reliably, and added a subtle LRC lyrics timing offset (`-0.25s` / `+0.25s`).
- **Up Next & Now Playing**: `Up Next` has crisp borders and shifts the Library/Lyrics layout on wide windows instead of covering controls, persists across restarts, accepts drag-and-drop from Library, and allows removing upcoming tracks. Right-clicking the Docked Player opens a dedicated Now Playing menu; `Previous` on track #1 with `Loop: Off` restarts at `0:00`; deleting the playing track advances cleanly to the next one.

### Deck, Quick Trim, Tags & DJ Tools
- **Waveform & Quick Trim**: removed accidental auto-zoom jump while dragging `START`/`END` handles, blocked lossless/lossy no-op saves when untouched, unified typed/menu edge logic, added `Undo` on `Switch Audio Source` and closing Quick Trim, added `Snap to Beat` (`S` + `Alt` bypass), Follow playhead on deep zoom, and instant-play Hot Cues on pause.
- **Tags, Covers & Auto-ID**: `Clean Titles` no longer strips `(Explicit)`, `(Clean Version)`, or `(Original Mix)`; `Cancel` in `Edit Tags` prompts before discarding and never races with saving; WAV tags are editable consistently; `Copy`/`Paste`/`Save…` cover art integrates with the Windows clipboard; `Auto-ID` previews `was → new` with cover art before applying.
- **Copy to USB, Beam & Set Architect**: `Copy to USB` detects disconnected drives before starting and lists failed files with `Retry failed`; `Beam` minimizes to the background on `Esc`/backdrop instead of trapping the app; `Set Architect` adds drag-to-reorder, beat-matched auditioning, and Rekordbox XML export progress with `Stop`.

### Shortcuts, Command Palette & Lifecycle
- **Command Palette (`Ctrl+K`) & keyboard**: `Ctrl+K` always opens above other dialogs with a focus trap, expanded app actions, `G S` for Settings, and smarter online search fallback. Arrow keys no longer hijack scrolling in Settings (volume moved to `Ctrl+↑/↓`); `Esc` and `Ctrl+F` work consistently across search bars.
- **Startup, Tray & Chrome**: decoupled library cache from app version so auto-updates no longer trigger an empty library rescan; clearer disconnected-drive recovery with `Change Folder…`; sticky read-only config warnings; `Play / Pause`, `Next Track`, and live track tooltips in the system tray; edge-aligned maximized close button.

## [0.8.0] - 2026-12-31

The last release of 2026: a calmer interface on Desktop and Android, a smoother Library, waveform zoom down to half a second, and a full round of security and stability fixes.

### Desktop: Library & Performance
- **144 FPS Cover Grid**: scrolling a maximized grid of 2,000 tracks now averages the full 144 FPS of a 144 Hz screen, with window glass on.
- **Faster covers**: a screen of new thumbnails is ready about 40% sooner (`fast_image_resize`, covers on the screen first), served by a small local thumbnail server in 128 or 256 px depending on the tile size.
- **Light in the tray**: a few seconds after hiding, idle Phazmo hands its physical memory back to Windows (6 MB left in our test). It never does this while a song plays or a download runs.
- **Faster links and spectrograms**: a normal YouTube video link is analyzed natively in about 0.1 s instead of starting `yt-dlp`, and a spectrogram that was already opened comes back at once.
- **Playlists**: your folders are now called Playlists and are one flat list of tracks, with custom colors and 20 icons. Collections and playlists can be dragged into your own order.
- **Search**: several words are matched across title, artist and the other fields.

### Desktop: Clean Cockpit UI
- **Downloader**: a calmer deck header with one clickable quality pill and a `⇄` button for the audio source.
- **Settings**: grouped into cards, with `DJ Tools (BPM & Key)` and a collapsed `Advanced` section. Custom accent color for the whole app.
- **Library**: click a column header to sort. Numbers line up, the format column is gone, and Camelot key colors stay. Darker sidebar, clearer popovers and a shorter right-click menu.
- **Listening Mode**: darker background behind the lyrics, a Cover view, no repeated songs in Up Next, and a clear exit button.
- **Downloads**: the drawer is sorted into three groups.
- **Command palette (`Ctrl+K`)**: grouped results, online search, and the shortcuts `G` `D` (Downloader) and `G` `L` (Library).
- **Safer Quick Trim and simpler Beam**: `SAVE COPY` is the main button of Quick Trim, and Beam starts with the Phazmo app on the phone.

### Desktop: Waveform, Audio & Sources
- **Deep waveform zoom**: down to 0.5 s with a sharp picture read from the file, on the deck and in Quick Trim.
- **Click to seek**: a click on the waveform only moves the playhead and does not start playback. `Set Start` / `Set End` (`I` / `O`) set the selection at the playhead.
- **Fades and volume**: Fade In / Out can be as long as the clip, and the volume slider follows a natural curve.
- **Switch Audio Source**: searches YouTube Music and YouTube at the same time, and takes your own query or link.
- **Better matching**: `- Topic` and other official uploads with a clearly wrong length are no longer preferred.

### Security & Stability
- **Links and files**: only `http` / `https` links reach `yt-dlp`, always after a `--` separator, and `%` in output paths is escaped.
- **Network paths**: the media and thumbnail servers refuse `..` and raw network paths (`\\host\share`), which could leak Windows credentials (NTLMv2). Mapped network drives such as `Z:\` keep working.
- **Beam**: accepts only devices from the local network and compares the PIN in constant time.
- **Stability**: a malformed HLS playlist no longer causes a panic, helper programs always end together with Phazmo, and USB and disk work no longer blocks the rest of the app.

### Android
- **New clean layout**: rebuilt screens with playlists, a queue and a sleep timer.
- **Car Display (`Ekran w samochodzie`)**: shows the phone's music with synced lyrics on an Android car head unit, with a quick button in the player. The car can take a newer Phazmo straight from the phone.
- **Safer car updates**: an APK whose signature cannot be verified, or an older version, is refused.
- **Crash-safe library**: the last good state is kept as `.bak` and restored when the file is damaged.
- **Reliable services**: the car wake lock has a time limit, connection replies (`PONG`) go out first, and downloads stop cleanly.
- **Same matching as Desktop**: track scoring follows the same rules on both.

## [0.7.7] - 2026-12-30

Major performance, memory, and workflow upgrade for Phazmo Desktop — virtualized 144 FPS Library browsing, native disk caches, Windows taskbar playback buttons, safer atomic tag writes, and direct file organization.

### Desktop (Windows)
- **144 FPS Virtualized Library & Lower RAM**: virtualized row/card rendering across all 4 Library layouts (25–104 DOM nodes instead of thousands), persistent tag index (`library_cache.json`), disk thumbnail cache served natively via `phazmo-media.localhost/thumb` (shrinking JS base64 cache from 1,500 to 32 entries), OS-native directory watcher (`ReadDirectoryChangesW`), smaller minimum grid tile size (`72 px`), and instant hover highlights.
- **Instant Playback & Zero-Flash Up Next**: optimistic click-to-play UI feedback (~10 ms), direct local audio streaming without pre-copying to Blob, 1:1 cursor-tracking seekbar timestamp preview, and DOM-reusing Up Next queue updates that never flash covers on track change.
- **Windows Taskbar Thumbnail Controls**: native `ITaskbarList3` **Previous / Play-Pause / Next** buttons on Windows taskbar hover preview (adapting to light/dark taskbar), plus fixed media-key & taskbar playback right after startup.
- **Listening Mode & Equalizer Polish**: rebalanced frequency curve (punchier bass, tighter mids/highs), toggleable vertical **Mirror** mode, clean centered **Showcase** layout when a song has no lyrics with smooth vertical recentering on idle, and background Library suspension so the visualizer stays at full 144 FPS.
- **Move Tracks into Collections & Deck Actions**: drag tracks (or multi-selections) onto sidebar Collections or use **Move to Collection…** to move real files on disk (including `.lrc` sidecars and currently playing tracks), subtle Collection folder label next to the artist name, and **Spectrogram** + **Delete (Recycle Bin)** buttons directly in the Downloader bottom bar.
- **Reliable Window Chrome**: fixed intermittent double-click maximize/restore on the custom titlebar.

### Engine, Reliability & Safety
- **Crash-Safe Atomic Tag Edits**: `edit_tags` now writes to a sibling work file, syncs, and atomically renames over the original with a per-path `TagLock` to prevent concurrent tag corruption; FLAC padding now streams in 64 KB chunks instead of loading whole files into RAM.
- **Download & Analysis Speedups**: fixed stale-sequence waveform bug that triggered redundant JS audio decodes, fixed Python `yt-dlp` daemon idle watchdog killing >5 min downloads, single-slot FLAC encoding (`(1, 1)`), `ebur128` quiet logging + Hann lookup table, 256 KB buffered writes, cancellable HLS playlist fetches, SoundCloud stream fallback loop, and resilient playlist loading when one `.m3u8` is damaged.

## [0.7.5] - 2026-12-30

Phazmo evolves into a full-fledged **Local Music Library & Player** alongside major listening, sync, and reliability upgrades across Desktop and Android.

### Desktop (Windows)
- **Library 2.0 & Sidebar Navigation**: collapsible left sidebar (`216 px` ↔ `52 px`) with true recursive `All Tracks`, pinned `♥ Favorites`, virtual user folders (`+ New Folder`, `.m3u8` with `#PHAZMO-COLLECTION:` mixing loose tracks and whole albums/playlists without moving files), customizable folder colors, custom collection pictures (`Change Picture…`), and optional album/playlist cover accents toggle in Settings.
- **Decluttered Toolbar, Cover Grid & Clean Rows**: contextual collection Hero Header (`Play` / `Shuffle`), single `48 px` sticky toolbar with 1-click `Tools` toggle, `Cover Grid` with tile size slider, `Table` view, borderless hover-checkbox track rows with `Size (MB)`, and Drag & Drop onto sidebar folders & Favorites (preserving native DAW drag-out).
- **Up Next Queue & Redesigned Player**: slide-out `Up Next` drawer (`Now Playing`, drag/arrow reorderable `Up Next`, `Next from…`), header `Queue` renamed to `Downloads`, quick `+` folder popover, session persistence across restarts, and native **Windows SMTC** media overlay & hardware media keys.
- **Listening Mode & Enhanced LRC Word Sync**: windowed and true OS fullscreen Listening Mode (zero browser banner) with large cover art, dynamic cover-art accent color (silver fallback for B&W/white covers), Zen auto-hide chrome for multi-monitor listening, 60 fps **Enhanced LRC** word/syllable-synced karaoke highlighting (`<mm:ss.xx>`), and clean `Lyrics Vault` outside the music folder.
- **Native Desktop Feel**: `Mouse4`/`Mouse5` Back/Forward history (`Alt+←/→`, `Backspace`), `Back` clamped to library root, disabled browser context menu & `F5`/`Ctrl+R`/`Ctrl+P` accelerators, custom Darkmatter context menus, and zero browser `title` tooltips.
- **1-Click In-App Auto-Updater**: downloads and verifies Windows Setup (NSIS) or Portable updates via `SHA256SUMS.txt` and restarts automatically without opening GitHub.
- **Waveform & Set Architect Polish**: time axis + beatgrid + bars counter, unified time rounding, Phazmo Beam QR corners, and Camelot-colored Set Architect.

### Android
- **Enhanced LRC Word Sync & Offline Lyrics**: 60 fps word/syllable-synced lyrics in the full player, manual lyrics scroll with `Synchronizuj` button, cover swipe between tracks, dynamic cover-art accent color, and an in-player Queue sheet.
- **Phazmo Beam `.lrc` Sync**: beaming tracks from PC automatically transfers `.lrc` lyrics (including Enhanced LRC) into private app storage for offline playback, and updates lyrics for tracks already on the phone.
- **Resilient Long Playlists & Wi-Fi Only**: removes the 100-track Spotify playlist cap, adds randomized delays and automatic cooldown resume on YouTube bot checks, instant link title/cover previews, a dedicated Download Queue sheet, and a `Download only over Wi-Fi` toggle (on by default).
- **Cleaner UI**: single-row format selector, refined bottom navigation indicator, animated mini-EQ on playing cards, cleaner update dialog, and faster MediaStore-indexed library search.

### Reliability & Security
- **51 Audit Fixes across Rust, Desktop & Android**: single-pass tag saving, faster Beam SHA-256 hashing, non-blocking background playback on Android, safer shutdown persistence for match/Beam caches, and strict CSP/WebView2 hardening.

## [0.7.2] - 2026-12-29

A major visual, motion, and playback polish across both **Phazmo Desktop** and **Phazmo Android**.

### Desktop (Windows)
- **Studio 2048-FFT Spectrum Analyzer**: replaced the flat 64-FFT strip with a 32-band logarithmic analyzer (`35 Hz–16 kHz`), LED segments, gravity peak-hold caps, sub-bass kick detector, and volume-independent scaling.
- **Cleaner Deck Layout**: single-row format selector (`M4A | MP3 | FLAC | OPUS | WAV`) with active format description, taller flexible waveform on large screens, deduplicated time readouts, balanced trim bar (`Loop` icon next to volume), and `Make WAV Slice` gated under `DJ Tools`.
- **Solid Signal Icons & Studio Motion**: unified chunky rounded SVG icons (`src/icons.ts`, no Unicode glyphs), toned-down `Ctrl+K` / `Queue` header buttons, centered header tabs with sliding pill indicator, smooth modal & Queue Drawer enter/exit (`Ctrl+K` instant `0 ms`), `Docked Player` / `Lyrics` / `Bulk Bar` slide-up, smooth toast exits, and subtle Hot Cue highlight.
- **Library & Quick Trim Polish**: compact `26×26 px` row action icons with hover tooltips and clean title fade, plus clutter-free Quick Trim controls.

### Android
- **Full-Screen Now Playing & Unified Gesture**: drag the MiniPlayer up (or tap) to expand the cover art seamlessly into a full-screen player with seekbar, Shuffle/Repeat, directional track transitions, and synced lyrics (LRCLIB, optional in Settings).
- **System Media Integration**: native `MediaSession`, `MediaStyle` playback notification, Dynamic Island / Live Alerts support, lockscreen & headset controls, and `AudioFocus` auto-pause.
- **QR Code Scanner & Beam Picker**: scan Phazmo Desktop Beam QR codes offline without Google Play Services, pick individual songs with cover art, and skip tracks already on the phone.
- **Faster Downloads**: bypasses slow YouTube JS challenge on Android (M4A ~7 s, MP3 320 ~12 s vs ~31 s previously).
- **In-App Auto-Updater**: checks GitHub Releases silently (once per 24 h) plus a manual check button in Settings.
- **Darkmatter Visual Overhaul**: desktop-matched graphite background and ASCII pattern, bundled bold JetBrains Mono & Inter fonts, Solid Signal transport icons, smooth "ghost flies home" splash screen, flagship top-line bottom nav indicator, and cover art in the download queue.

## [0.7.0] - 2026-12-29

A major studio upgrade: 3-band spectral waveforms, synced lyrics, song search by name, DJ Set Architect & Rekordbox beatgrid/cues, Centrifuge ASCII deck transitions, Beam 2.0, tougher YouTube engine resilience, and Spotify playlists on Android.

### Added

**Deck, Waveform & Visuals**
- **3-band Spectral Waveform**: low (teal), mid (amber), and high (cream) frequency bands with RMS core, up to 8× zoom with interactive zoom-pan bar, draggable Fade In / Fade Out handles, and bottom-aligned time HUD.
- **ASCII Cover Morph & Centrifuge Deck Transitions**: the ASCII CD spins up on analyze, morphs into a color ASCII mosaic of the real cover art, and sweeps the whole Signal & Trim Deck in a 60 fps Centrifuge transition on Load and Clear.
- **Resting EQ Silhouette**: idle equalizer strip displays the 28-bar spectral silhouette of the loaded track and hands off smoothly to the live FFT visualizer on playback.
- **Signal Path & Live A/B Normalization**: shows exact source-to-export path (stream copy vs re-encode), `kHz · LUFS` pill, `FAKE LOSSLESS` warning, and live `-14 LUFS` A/B preview toggle.
- **Quick Trim Parity**: audible fade curves, Loop (`L`), and direct `START` / `END` time editing in the Quick Trim window.

**Everyday Workflow & Player**
- **Search by song name**: type a song title directly into the URL bar to pick from YouTube results with instant candidate audio preview (`Play`) and duration delta badges.
- **Paste & Quick Download**: dedicated Paste button and 1-click `Quick Download` alongside `Analyze`.
- **Synced Lyrics (`.lrc`)**: built-in Lyrics panel in the bottom player with live line highlighting, click-to-seek, on-demand LRCLIB fetch, and automatic `.lrc` sidecar rename/delete.
- **Continuous Playback & Up Next**: browsing other folders no longer stops the current album; added `Play Next`, `Add to Up Next`, and `Continue Listening` resume after restart.
- **Library Upgrade**: dense studio table with Compact mode, sticky filter bar, clickable breadcrumbs, folder tiles, and live folder summary (`tracks · duration · size`).
- **Command Palette & Recent**: grouped `Ctrl+K` palette with match highlighting, plus a `Recent` sources strip on the empty deck.

**DJ Tools (optional toggle in Settings)**
- **Beatgrid, Snap & Hot Cues**: 4/8/16-bar loop selection, `S` beat snap, and `1`–`4` Hot Cues on the deck waveform.
- **Set Architect ("Auto-Flow")**: automatic harmonic/tempo ordering (Warm-up, Peak-time, Harmonic Flow) with 8-second crossfade `Audition` preview and direct export to USB or Rekordbox.
- **Rekordbox XML 2.0**: exports beatgrid `<TEMPO>` and Hot/Memory `<POSITION_MARK>` cues.

**Phazmo Beam 2.0**
- **Browser audio player (`?inline=1`)** and streaming **`/all.zip`** (ZIP64, iPhone-friendly) directly from the phone web UI.
- **Only New filter** (`beam_sent.json`) and **Reverse Beam** (`POST /api/beam-in`) to send links from phone to PC.

**Android**
- **Spotify playlists & albums** (up to 100 tracks) with resumable queue.
- **Android 15+ FGS & `WAITING_NETWORK`**: automatic pause/resume on network drops or service limits, plus instant Beam cancel.
- **Continuous In-App Player** with queue playback and headphone-unplug auto-pause.
- **R8 minification & resource shrinking**: arm64 APK reduced from ~62 MB to ~53 MB.

### Improved
- **YouTube resilience**: `TierHealth` circuit breaker skips failing Python tiers during 403 storms, separated `meta_pool` / `dl_pool`, 250 ms live progress, dynamic `client_config` from `yt_dlp.zip`, single-flight `visitorData`, `Retry-After` handling, per-range chunk retries, and `yt-dlp update recommended` banner.
- **M4A stream copy**: downloads YouTube AAC (`itag 140`) without re-encoding when no trim/fade/normalization is applied.
- **Audio DSP & completeness**: `loudnorm` (`dual_mono=true`) now runs before `afade` to prevent fade pumping; FFmpeg verifies output duration and retries truncated downloads.
- **Matching & performance**: Deezer and iTunes sample fallbacks, classical/album scoring, `FILE_ATTRIBUTE_TEMPORARY` temp files, batch artwork cache, and early `cpu_permit` release.
- **AcoustID 2027 readiness**: registered Phazmo application key and added optional user API key field in Settings with iTunes fallback.
- **Security**: strict Content Security Policy (CSP) enabled in `tauri.conf.json`; Beam enforces PIN before `connected`, adds 30 s transfer timeout, cancels active transfers on stop, and removes wildcard CORS.
- **Library & Tagging**: `Genre` and `Comment` in Tag Editor (preserving source links), smarter `Keep Best` (never picks stream-transcoded FLAC/WAV over native M4A/OPUS), and NTFS/exFAT warning in `Copy to USB`.

### Fixed
- Pressing `Esc`, `Cancel`, or clicking the backdrop in Onboarding no longer saves partial settings.
- `Hide >10m` now deselects hidden playlist items with Undo support.
- Fixed Settings tab collapsing on wide screens and removed the ASCII CD phase jump after `Clear`.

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
