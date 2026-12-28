# Phazmo — Pełna Dokumentacja Projektu (`v0.5.6`)

**Phazmo** to szybki, darmowy i otwartoźródłowy konwerter audio, edytor fal dźwiękowych (trimmer), bezstratny edytor tagów oraz menedżer lokalnej biblioteki muzycznej dla **Windows (Rust + Tauri v2)** z towarzyszącą aplikacją na **Androida (Kotlin + Jetpack Compose)**.

- **Repozytorium:** `https://github.com/TomsoNtm/phazmo-converter`
- **Autor:** `TomsoNtm`
- **Licencja:**
  - **Windows Desktop i kod źródłowy:** GPLv3 (zero bundlowanych binariów; `FFmpeg` i `yt-dlp` są pobierane osobno i uruchamiane jako niezależne procesy CLI w ramach swoich licencji).
  - **Dystrybucja Android APK (`/android`):** zawiera spakowane biblioteki runtime [`youtubedl-android`](https://github.com/JunkFood02/youtubedl-android) (**GPLv3**) oraz [`FFmpeg`](https://ffmpeg.org/) (**LGPL / GPL**), dlatego skompilowany APK podlega warunkom GPLv3/LGPL.
- **Aktualna wersja:** `0.5.6`

---

## Spis treści

1. [Dla użytkowników — Główne funkcje](#1-dla-użytkowników--główne-funkcje)
2. [Skróty klawiszowe i obsługa](#2-skróty-klawiszowe-i-obsługa)
3. [Architektura aplikacji Desktop (Rust + Tauri v2)](#3-architektura-aplikacji-desktop-rust--tauri-v2)
4. [Potok pobierania i dopasowywania (Arch 6 + Cascade)](#4-potok-pobierania-i-dopasowywania-arch-6--cascade)
5. [Przetwarzanie audio, FFmpeg, Waveform i Tagowanie](#5-przetwarzanie-audio-ffmpeg-waveform-i-tagowanie)
6. [Struktura katalogów i mapa plików](#6-struktura-katalogów-i-mapa-plików)
7. [Referencja komend Tauri IPC](#7-referencja-komend-tauri-ipc)
8. [Konfiguracja, Cache i Deduplikacja](#8-konfiguracja-cache-i-deduplikacja)
9. [Aplikacja mobilna Android (Kotlin + Jetpack Compose)](#9-aplikacja-mobilna-android-kotlin--jetpack-compose)
10. [Środowisko deweloperskie, Build i Testy](#10-środowisko-deweloperskie-build-i-testy)
11. [Rozwiązywanie problemów (FAQ)](#11-rozwiązywanie-problemów-faq)

---

## 1. Dla użytkowników — Główne funkcje

### Pobieranie i konwersja (`Downloader`)
- **Uniwersalne źródła:** Spotify (pojedyncze utwory, albumy oraz **pełne playlisty >100 utworów** — 255, 500, 1000+), SoundCloud (w tym opcjonalne Go+ 256k AAC), YouTube, YouTube Music, Bandcamp, TikTok oraz lokalne pliki audio/wideo (`.mp4`, `.mkv`, `.webm`, `.wav`, `.flac`, `.mp3`, `.m4a`, `.ogg`, `.opus`) przez **Drag & Drop** lub wybór z dysku.
- **Wklejanie wsadowe (Batch URL):** wklejenie wielu linków naraz tworzy wirtualną playlistę gotową do zbiorczego pobrania.
- **Formaty wyjściowe:**
  - **`OPUS` (Original Stream):** bezstratna kopia `1:1` (`-c:a copy`, ~0.08 s/utwór, pełne pasmo ~20 kHz, najmniejsze pliki).
  - **`M4A · Best`:** AAC 1:1 Remux (dla źródeł AAC) lub transkodowanie AAC 256k (`+faststart`).
  - **`MP3 · 320k`:** uniwersalny format z tagami `ID3v2.3` i okładką kompatybilną z Windows Explorer, Spotify Local Files i odtwarzaczami samochodowymi.
  - **`FLAC`:** bezstratna archiwizacja z regulacją poziomu kompresji (`0 · Largest file` → `8 · Smallest file`).
- **Signal & Trim Deck:**
  - Interaktywny waveform z przybliżaniem (scroll zoom) i precyzyjnym przycinaniem (`IN` / `OUT`), licznikiem długości klipu (`Clip: X:XX`), automatycznym wycinaniem ciszy (*Trim Silence*) oraz **Fade In / Fade Out**.
  - Opcjonalna normalizacja głośności **-14 LUFS** (`loudnorm` z blokadą `-ar 48000` dla zachowania sensownego rozmiaru FLAC).
  - Edycja metadanych (Title, Artist, Album, Year) i zmiana okładki przed eksportem.
  - Podgląd audio ładowany w tle (opcja w Settings) oraz inspektor pojedynczych utworów w obrębie playlisty.
- **Kolejka w tle (Background Queue Drawer):**
  - Wysuwany panel kolejki z pauzą/wznawianiem, anulowaniem, ponawianiem i **licznikiem czasu pobierania** (per utwór `Saved ✓ · 0.8s` oraz podsumowanie całej playlisty `Downloaded 100 tracks in 42.3s`).
  - **System Tray (zasobnik systemowy Windows):** zamknięcie okna (`×`) minimalizuje aplikację do traya z natywnym powiadomieniem Windows (`Phazmo`), pozwalając na nieprzerwane pobieranie w tle.

### Biblioteka i odtwarzacz (`Library`)
- **Przeglądarka folderów i podfolderów** z filtrowaniem rozszerzeń (`ALL`, `M4A`, `MP3`, `FLAC`, `OPUS`, `DUPS`), wyszukiwarką w czasie rzeczywistym i sortowaniem (`Newest`, `Name`, `Size`).
- **Globalny odtwarzacz dokowany na dole:** widoczny na wszystkich zakładkach (`Downloader`, `Library`, `Settings`), ze **Shuffle** (algorytm Fisher-Yates bez powtórzeń do końca kolejki), **Loop** (`Off` / `All` / `One`), płynnym przesuwaniem paska postępu (scrubbing) oraz automatyczną pauzą między głównym playerem a trimmerem.
- **Drag-Out z aplikacji:** przeciąganie gotowych plików bezpośrednio z listy Biblioteki do Eksploratora Windows, DAW (FL Studio, Ableton), Discorda czy pendrive'a.
- **Edycja bezstratna (zero re-encodingu):**
  - **Edit Tags (Lossless):** zmiana tytułu, artysty, albumu, roku, okładki oraz **nazwy pliku na dysku** (z zachowaniem istniejących tagów `genre` i `track_number`).
  - **Batch Tag Tools (w stylu Mp3tag):** masowe wyciąganie tagów z nazwy pliku (`Filename → Tags`), zmiana nazw plików z tagów (`Tags → Filename`) oraz ustawianie wspólnych pól (`Set Common`) z podglądem na żywo.
  - **Standalone Trim Modal:** przycinanie istniejących plików z Biblioteki z opcją nadpisania lub zapisu kopii (`(trimmed)`).
  - **Mini-Spek (Analizator Widma FFT + LUFS):** wbudowany spektrogram wykrywający rzeczywisty pułap częstotliwości (np. 16 kHz vs 20 kHz), fałszywe upscale'y, głośność **EBU R128 (`LUFS` + `dBTP`)** oraz przycisk **1-klikowej normalizacji `-14 LUFS`** po pobraniu (z zachowaniem tagów i okładki).
  - **Wykrywanie duplikatów (`DUPS`) + `Keep Best Quality`:** grupowanie powtórek i automatyczne pozostawienie wersji o najwyższej jakości.

### Ustawienia i system (`Settings`)
- Szablony nazw plików (`{title}`, `{artist} - {title}`, `{year} - {artist} - {title}`) z klikalnymi presetami.
- Kontrola przezroczystości okna (**Window Glass / Mica** na Windows 11 z automatycznym przełączeniem na ostry **Solid Darkmatter** na Windows 10).
- Pełna zmiana rozmiaru okna (`min 960×650`) oraz tryb zmaksymalizowany / pełny ekran (przycisk `□` lub dwuklik w pasek tytułowy).
- Wbudowany **Update Checker** sprawdzający nowe wydania na GitHub Releases oraz narzędzia do aktualizacji `yt-dlp` i instalacji `FFmpeg`.

---

## 2. Skróty klawiszowe i obsługa

| Skrót / Akcja | Działanie |
| :--- | :--- |
| `Space` | Play / Pause (w Trim Decku, inspektorze playlisty lub głównym odtwarzaczu) |
| `I` / `O` | Ustaw punkt początkowy (`IN`) / końcowy (`OUT`) przycinania w bieżącej pozycji playheada |
| `↑` / `↓` lub `Scroll` nad głośnością | Zmiana głośności globalnej o ±5% |
| `Scroll` nad waveformem | Płynny zoom fali dźwiękowej |
| `Ctrl + V` | Automatyczne wklejenie i analiza linku ze schowka |
| `Shift + Klik` w Bibliotece | Zaznaczanie zakresu plików do operacji masowych |
| Dwuklik w nagłówek okna | Przełączenie Maksymalizuj / Przywróć |
| Przeciągnięcie pliku na okno | Załadowanie lokalnego pliku audio/wideo do Trim Decka |

---

## 3. Architektura aplikacji Desktop (Rust + Tauri v2)

Aplikacja desktopowa składa się z lekkiego frontendu w **TypeScript + Vite** (zero ciężkich frameworków SPA — bezpośredni, szybki DOM z throttlingiem) oraz wielowątkowego backendu w **Rust (Tokio async + Tauri v2)**.

```mermaid
flowchart TB
    subgraph FE["Frontend (WebView2 · TypeScript + Vite)"]
        UI["src/main.ts + index.html + styles.css"]
        QUEUE["Background Queue + Throttled UI (180 ms)"]
        PLAYER["Global Docked Player + Trim Deck Canvas"]
    end

    subgraph IPC["Tauri v2 IPC Bridge (77 komend + eventy)"]
        CMD["src-tauri/src/lib.rs"]
    end

    subgraph CORE["Backend Rust (Tokio Async Runtime)"]
        RES["universal/ytdlp.rs\nSpotify Pathfinder + YT Music + HTML Search"]
        SC["soundcloud/api.rs\nSoundCloud API v2 + Client ID"]
        ENG["downloader/engine.rs\nProducer-Consumer (dl_sem + weighted cpu_sem)"]
        A6["universal/arch6.rs\nPure-Rust VISIONOS + &range= Streaming"]
        DMN["universal/daemon.rs\nWarm Python yt_dlp JSON-RPC Fallback"]
        FF["downloader/ffmpeg.rs + waveform.rs + quality.rs"]
        META["downloader/metadata.rs (lofty) + storage/dedup.rs"]
    end

    UI <--> CMD
    CMD --> RES & SC & ENG & FF & META
    ENG --> A6 & DMN & FF & META
```

### Kluczowe decyzje architektoniczne
- **Rozdzielone pule zasobów (Decoupled Producer-Consumer):**
  - `dl_sem` (pula sieciowa, domyślnie `concurrency` 1–6) zwalnia slot **natychmiast** po pobraniu pliku z sieci, zanim jeszcze zacznie się konwersja FFmpeg.
  - `cpu_sem` (ważona pula CPU, 2–8 permitów zależnie od `Encoding speed` i liczby rdzeni): lekki bezstratny remux (`-c:a copy`) pobiera **1 permit**, a ciężki transkod (`MP3 320k`, `M4A AAC`, `FLAC`, `-14 LUFS`, `trim/fade`) pobiera **2 permity**. Wszystkie procesy FFmpeg startują z priorytetem `BELOW_NORMAL_PRIORITY_CLASS` i `-threads 2`, żeby Windows i UI działały płynnie przy 60 FPS.
- **Izolowane tokeny anulowania per batch:** każde wywołanie `start_download` dostaje własny `Arc<AtomicBool>`, więc anulowanie jednej paczki i natychmiastowy restart kolejnej nigdy nie powodują wyścigu ani zatrucia nowego batcha.
- **0% zużycia zasobów w zasobniku:** pętla 60 FPS animacji ASCII/EQ automatycznie zatrzymuje się przy `document.hidden`, a opcjonalny demon Python sam usypia się po 5 minutach bezczynności (`0 MB` RAM).

---

## 4. Potok pobierania i dopasowywania (Arch 6 + Cascade)

### Krok 1: Rozwiązywanie linków (Spotify / YouTube / SoundCloud)
1. **Spotify Track / Album / Playlist ([ytdlp.rs](file:///c:/Users/tom/Downloads/soundcloud/src-tauri/src/universal/ytdlp.rs)):**
   - Pobiera publiczny `__NEXT_DATA__` z `open.spotify.com/embed/...` (~0.3 s).
   - Ponieważ embed Spotify ucina playlisty do 100 utworów, dla playlist wykorzystuje anonimowy `accessToken` z sesji embeda i stronicuje **wszystkie utwory** równolegle po 100 przez **Spotify Pathfinder GraphQL (`fetchPlaylistContents`)** — od razu z prawdziwymi nazwami albumów i okładkami `640×640`.
2. **Dopasowywanie audio dla Spotify (`resolve_ytmatch_url`):**
   - **Sesyjny cache w RAM (`YTMATCH_SESSION_CACHE`):** powtórzone lub zrestartowane utwory rozwiązują się w **0 ms**.
   - **Tier 0 — YouTube Music InnerTube (`WEB_REMIX`):** bezpośredni POST po oficjalne *Art Tracks* (~0.35 s) z **60-sekundowym bezpiecznikiem (circuit breaker)** na `HTTP 403/429` lub 4 s timeout (tarpit Google).
   - **Tier 0.5 — Czysto Rustowy YouTube HTML Search (`GET youtube.com/results`):** parsuje `ytInitialData` w ~0.45 s — całkowicie odporny na 403 tarpit InnerTube i nie wymaga uruchamiania `yt-dlp.exe`.
   - **Tier 1–5 — Fallback `yt-dlp` CLI:** używany wyłącznie wtedy, gdy szybkie warstwy HTTP nie osiągną progu pewności punktacji.
   - **Scorer (`score_yt_music_candidate`):** weryfikuje czas trwania względem Spotify (odrzuca 30-sekundowe preview), premiuje kanały `- Topic` i *Art Tracks*, a odrzuca remixy, mashupy, slowed/reverb, nightcore i teledyski (dopasowanie całych słów, bez fałszywych kar dla słów jak `Discover` czy `Smash`).

### Krok 2: Kaskada pobierania strumienia audio
```mermaid
flowchart LR
    T1["Tier 1: Arch 6 VISIONOS\nPure Rust · &range= streaming\n~0.25–0.40 s · 0 Python"] -->|sukces ~98%| OK["Plik tymczasowy\n+ detekcja kodeka (12 B)"]
    T1 -->|błąd / non-YT| T2["Tier 2: Warm Python Daemon\nJSON-RPC extract + streaming"]
    T2 -->|błąd| T3["Tier 3: In-Daemon Download\n0 spawnów procesu"]
    T3 -->|błąd| T4["Tier 4: yt-dlp.exe CLI\nOstateczna siatka bezpieczeństwa"]
    T2 & T3 & T4 --> OK
```

- **Arch 6 (`VISIONOS`, [arch6.rs](file:///c:/Users/tom/Downloads/soundcloud/src-tauri/src/universal/arch6.rs)):** używa sesyjnego `visitorData` (rozgrzewanego przy starcie aplikacji z `youtube.com/sw.js_data`), wyciąga bezpośredni link do strumienia `itag 251` (WebM Opus ~20 kHz) lub `itag 140` (M4A AAC) i pobiera go z CDN przez parametry `&range=start-end` (dynamicznie 1–4 równoległe strumienie zapisywane wprost pod dokładne offsety jednego pliku przez Windows `FileExt::seek_write` — 0 ms składania i zero buforowania całego pliku w RAM). Posiada automatyczny backoff `2 s → 5 s` + rotację `visitorData` przy `HTTP 429`.

---

## 5. Przetwarzanie audio, FFmpeg, Waveform i Tagowanie

- **Detekcja rzeczywistego kodeka ([engine.rs](file:///c:/Users/tom/Downloads/soundcloud/src-tauri/src/downloader/engine.rs)):** po pobraniu pliku `detect_downloaded_codec()` sprawdza pierwsze 12 bajtów nagłówka (`1A 45 DF A3` WebM / `OggS` → `Opus`, `ftyp` → `Aac`, `ID3`/MPEG Layer III → `Mp3`). Dzięki temu `OPUS` i zgodne `M4A`/`MP3` trafiają w **Smart Remux (`-c:a copy`)** w ~0.08 s bez straty jakości.
- **FFmpeg ([ffmpeg.rs](file:///c:/Users/tom/Downloads/soundcloud/src-tauri/src/downloader/ffmpeg.rs)):**
  - Zawsze używa `-vn -sn -dn -map 0:a:0` (czysty strumień audio bez napisów/okładek wideo), `kill_on_drop(true)` oraz `BELOW_NORMAL_PRIORITY_CLASS`.
  - Przy `-14 LUFS` wymusza `-ar 48000` (zapobiega 4-krotnemu puchnięciu FLAC do 192 kHz).
  - Automatycznie pobiera przenośną binarkę `ffmpeg.exe` do `%APPDATA%\SoundDrop\bin\`, jeśli nie ma jej w systemie.
- **Natywny generator Waveformu ([waveform.rs](file:///c:/Users/tom/Downloads/soundcloud/src-tauri/src/downloader/waveform.rs)):** strumieniuje 8 kHz mono `s16le` PCM prosto z `ffmpeg` do Rusta (`pipe:1`) i w jednym przebiegu liczy 200 znormalizowanych słupków (~60–140 ms zamiast ~800 ms w `Web Audio decodeAudioData`).
- **Tagowanie i okładki ([metadata.rs](file:///c:/Users/tom/Downloads/soundcloud/src-tauri/src/downloader/metadata.rs)):** biblioteka `lofty` zapisuje pełne metadane (`ID3v2.3` dla MP3, `MP4 Ilst` dla M4A, `Vorbis Comments` dla FLAC/OPUS) wraz z okładką Hi-Res bez ponownego kodowania pliku.

---

## 6. Struktura katalogów i mapa plików

```text
phazmo-converter/
├── index.html                          # Struktura UI (Downloader, Library, Settings, Modale, Global Player, Queue Drawer)
├── package.json                        # Skrypty Vite/Tauri i zależności frontendowe
├── src/
│   ├── main.ts                         # Cała logika frontendu (IPC, kolejka, waveform, odtwarzacz, tagi, skróty)
│   └── styles.css                      # Design system Darkmatter Studio + tryb Solid Darkmatter (Win10) + Maximized
├── src-tauri/
│   ├── Cargo.toml                      # Zależności Rust (tauri v2, tokio, reqwest, lofty, regex, window-vibrancy, drag...)
│   ├── tauri.conf.json                 # Konfiguracja okna (1000×700, min 960×650, resizable, maximizable, NSIS bundle)
│   ├── capabilities/default.json       # Uprawnienia Tauri v2 (window minimize/maximize/close/drag, dialog, opener)
│   └── src/
│       ├── main.rs                     # Punkt wejścia desktop
│       ├── lib.rs                      # Rejestracja 77 komend Tauri IPC, System Tray, Mica/Glass, Update Checker, Watcher
│       ├── models.rs                   # Struktury danych IPC (AppConfig, TrackInfo, DownloadBatchRequest, LibraryTrack...)
│       ├── downloader/
│       │   ├── engine.rs               # Orkiestracja batcha, pule dl_sem/cpu_sem, detekcja kodeka, unique_path
│       │   ├── ffmpeg.rs               # Remux/transkodowanie, filtry fade/loudnorm, auto-instalator FFmpeg
│       │   ├── hls.rs                  # Pobieranie strumieni progressive oraz HLS (.m3u8) dla SoundCloud
│       │   ├── metadata.rs             # Bezstratny zapis tagów i okładek (lofty)
│       │   ├── quality.rs              # Analizator widma FFT (Goertzel + spektrogram Mini-Spek)
│       │   └── waveform.rs             # Szybki generator słupków fali dźwiękowej w Rust
│       ├── universal/
│       │   ├── arch6.rs                # Silnik Arch 6 (VISIONOS InnerTube + &range= streaming + backoff 429)
│       │   ├── daemon.rs               # Ciepły demon Python yt_dlp JSON-RPC + auto-sleep + bootstrap Portable Python
│       │   └── ytdlp.rs                # Resolver Spotify (Embed + Pathfinder >100), YT Music + HTML Search + Scorer
│       ├── soundcloud/
│       │   ├── api.rs                  # Klient SoundCloud API v2, ranking strumieni, sanitize_filename
│       │   └── client_id.rs            # Automatyczne pozyskiwanie świeżego client_id SoundCloud
│       └── storage/
│           ├── config.rs               # Atomowy odczyt/zapis config.json
│           └── dedup.rs                # 3-warstwowa deduplikacja (Playlist / Folder / Archive) z obsługą polskich znaków
├── android/                            # Projekt aplikacji mobilnej Android (Kotlin + Jetpack Compose + Gradle)
│   └── app/src/main/kotlin/com/ghostrip/downloader/
│       ├── MainActivity.kt             # Główne Activity + Splash + obsługa schowka
│       ├── ShareSheetActivity.kt       # Szybkie pobieranie z menu „Udostępnij” na Androidzie
│       ├── data/AppPrefs.kt            # Preferencje (SharedPreferences) + skaner MediaStore/SAF
│       ├── engine/                     # DownloaderEngine.kt (youtubedl-android), UrlResolver.kt, TrackMatcher.kt, BeamClient.kt (odbiór z PC)...
│       ├── service/                    # DownloadService.kt (Foreground Service), DownloadCoordinator.kt, UnfinishedJobs.kt
│       └── ui/                         # MainScreen.kt, MainScreenViewModel.kt, InAppPlayer.kt, AsciiArt.kt, theme/
└── docs/
    ├── DOCUMENTATION.md                # Ten dokument
    ├── hero-banner.png                 # Grafika główna repozytorium
    └── demo.gif                        # Animowana prezentacja działania aplikacji
```

---

## 7. Referencja komend Tauri IPC

Najważniejsze komendy eksponowane do frontendu (pełna lista: `generate_handler!` w `src-tauri/src/lib.rs`):

| Kategoria | Komendy IPC |
| :--- | :--- |
| **Konfiguracja i okno** | `get_config`, `update_config`, `set_window_glass`, `open_folder`, `open_external_url`, `get_problem_report` |
| **Zależności i aktualizacje** | `check_ffmpeg`, `install_ffmpeg`, `get_core_dependencies`, `update_ytdlp_now`, `check_app_update` |
| **Analiza i pobieranie** | `resolve_url`, `resolve_local_file`, `start_download`, `cancel_downloads`, `clear_duplicate_archive` |
| **Podgląd i Waveform** | `load_audio_preview`, `fetch_waveform`, `compute_waveform_peaks`, `analyze_audio_quality` |
| **Biblioteka i pliki** | `list_library`, `read_local_audio`, `read_local_image_data_url`, `reveal_in_explorer`, `delete_library_file`, `start_file_drag`, `trim_local_file`, `normalize_local_file` |
| **Tagi (pojedyncze i batch)** | `read_file_tags`, `save_file_tags`, `preview_batch_tags`, `apply_batch_tags`, `list_batch_undo`, `undo_batch_tags` |

**Zdarzenia (Events) emitowane z backendu:**
- `download-progress` — postęp (0–100%), etap (`queued`, `downloading`, `converting`, `tagging`, `done`, `error`, `cancelled`), prędkość MB/s i ścieżka wyjściowa.
- `download-batch-finished` — zakończenie paczki pobierania.
- `ffmpeg-download` — postęp pobierania i rozpakowywania `ffmpeg.exe`.
- `library-changed` — powiadomienie o zmianach plików w folderze biblioteki.

---

## 8. Konfiguracja, Cache i Deduplikacja

- **Pliki konfiguracyjne (Windows):** `%APPDATA%\SoundDrop\`
  - `config.json` — zapisywany atomowo (`.tmp` → `rename`), przechowuje folder docelowy, format, szablony nazw, ustawienia traya i szkła okna.
  - `archive.json` — historia pobranych ID i znormalizowanych kluczy (z poprawnym składaniem polskich znaków diakrytycznych `ąężźćńół` → `aezzcnol`).
  - `bin\ffmpeg.exe`, `bin\yt-dlp.exe`, `py_daemon\` — automatycznie zarządzane binaria pomocnicze.
- **Cache podglądu audio:** `%TEMP%\sounddrop_tmp\` — twardy limit **150 MB (LRU)**, automatycznie przycinany przy starcie aplikacji i podczas buforowania podglądów.
- **Uwaga o nazwach technicznych:** historyczne identyfikatory (`%APPDATA%\SoundDrop\`, nazwa crate `sounddrop` oraz namespace Kotlin `com.ghostrip.downloader`) zostały celowo zachowane dla pełnej kompatybilności wstecznej z ustawieniami i archiwum wcześniejszych wersji.

---

## 9. Aplikacja mobilna Android (Kotlin + Jetpack Compose)

Kod źródłowy w `android/` dostarcza pełnoprawną aplikację na Androida (`minSdk = 24`, `targetSdk = 35`, osobne APK dla `arm64-v8a` i `armeabi-v7a` oraz uniwersalny):
- **Silnik i licencja APK:** [`youtubedl-android`](https://github.com/JunkFood02/youtubedl-android) (**GPLv3**, wbudowany Python + `yt-dlp` + [`FFmpeg`](https://ffmpeg.org/) na **LGPL / GPL**) działający w `DownloadService` (Foreground Service z powiadomieniem o postępie). W przeciwieństwie do wersji Windows Desktop, skompilowany plik APK zawiera te binaria i podlega warunkom licencji GPLv3/LGPL.
- **Share Sheet:** udostępnienie linku ze Spotify / YouTube / SoundCloud otwiera lekkie okno `ShareSheetActivity` pozwalające pobrać utwór jednym tapnięciem bez otwierania głównej apki.
- **Biblioteka i SAF:** zapis do `Music/Phazmo` przez MediaStore lub do dowolnego folderu wybranego przez Storage Access Framework (SAF).
- **Budowanie APK:** `cd android && ./gradlew assembleRelease` (wyjście: `app/build/outputs/apk/release/`).

---

## 10. Środowisko deweloperskie, Build i Testy

### Wymagania wstępne (Windows)
- **Node.js** 20+ oraz `npm`
- **Rust** (`rustup`, toolchain MSVC `x86_64-pc-windows-msvc`)
- **WebView2 Runtime** (wbudowane w Windows 11 i aktualny Windows 10)

### Komendy
```powershell
# 1. Instalacja zależności frontendowych
npm install

# 2. Uruchomienie w trybie deweloperskim (hot-reload)
npm run tauri dev

# 3. Uruchomienie pakietu testów jednostkowych i integracyjnych Rust (testy live oznaczone #[ignore])
cd src-tauri
cargo test --lib

# 4. Zbudowanie wersji produkcyjnej (portable .exe + instalator NSIS)
cd ..
npm run tauri build
```

**Artefakty buildu produkcyjnego:**
- Wersja portable: `src-tauri\target\release\sounddrop.exe` (publikowana w GitHub Releases jako `Phazmo_0.5.6_x64-portable.exe`)
- Instalator Windows (NSIS): `src-tauri\target\release\bundle\nsis\Phazmo_0.5.6_x64-setup.exe`

---

## 11. Rozwiązywanie problemów (FAQ)

- **Windows 10 — dziwna przezroczystość okna:** przejdź do `Settings` i wyłącz `Window Glass / Mica transparency` (od `v0.5.5` aplikacja automatycznie przełącza się na czysty tryb **Solid Darkmatter**, gdy wykryje brak wsparcia Mica na Win10).
- **Brak FFmpeg przy pierwszym uruchomieniu:** kliknij `Install FFmpeg` w kreatorze startowym lub na górnym banerze — aplikacja sama pobierze i rozpakuje `ffmpeg.exe` do `%APPDATA%\SoundDrop\bin\`.
- **Dlaczego przy `MP3 320k` utwory na dużej playliście chwilowo zatrzymują się na `80%`?** Etap `0–80%` to pobieranie sieciowe (`Arch 6`, 30–90 MB/s), które wyprzedza enkoder LAME MP3. Od `80%` utwory przechodzą przez ważoną pulę CPU (`BELOW_NORMAL_PRIORITY_CLASS`), żeby komputer nie zamulił podczas konwersji. Wybór formatu **`OPUS`** włącza natychmiastowy remux `1:1` (~0.08 s/utwór).
- **Masowe pobieranie dużych playlist (200–500+ utworów) a limity YouTube:** Phazmo posiada wbudowany bezpiecznik (circuit breaker) na `HTTP 403/429` w wyszukiwarce YT Music z automatycznym przejściem na szybki HTML search oraz backoff z rotacją `visitorData` w `Arch 6`.
- **Aplikacja nadal działa po kliknięciu `×`:** to zamierzone działanie funkcji *Minimize to System Tray* (umożliwia pobieranie w tle). Kliknij PPM na ikonkę duszka przy zegarku → `Quit Phazmo`, lub wyłącz opcję w `Settings`.
