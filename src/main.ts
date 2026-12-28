import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow, ProgressBarStatus } from "@tauri-apps/api/window";
import { open, save } from "@tauri-apps/plugin-dialog";

type AudioFormat = "m4a" | "mp3" | "flac" | "opus" | "wav";
type AudioQuality = "best" | "320" | "256" | "192" | "128";
type EncodingSpeed = "eco" | "balanced" | "turbo";
type DuplicateStatus = "none" | "in_playlist" | "in_folder" | "in_archive";

interface StreamCandidate {
  kind: string;
  protocol: string;
  codec: string;
  bitrateKbps: number;
  url: string;
  badge: string;
  isOriginalDownload: boolean;
}

interface TrackInfo {
  id: number;
  title: string;
  rawTitle: string;
  artist: string;
  uploader: string;
  album?: string;
  genre?: string;
  year?: number;
  durationMs: number;
  playbackCount?: number;
  permalinkUrl: string;
  artworkUrl?: string;
  artworkUrlHiRes?: string;
  waveformUrl?: string;
  trackNumber?: number;
  trackTotal?: number;
  bestStream?: StreamCandidate;
  streams: StreamCandidate[];
  duplicateStatus: DuplicateStatus;
  suggestedFilename: string;
  bpm?: number;
  initialKey?: string;
  /** `artist|||title|||seconds` the recording was matched for; kept after Switch Source. */
  matchSpec?: string;
}

/** Recording used for a track that had to be matched, and what looks wrong about it. */
interface SourceMatch {
  url: string;
  title: string;
  channel: string;
  durationSec?: number | null;
  wantedSec?: number | null;
  reasons: string[];
  weak: boolean;
  confirmed: boolean;
}

interface SourceCandidate {
  id: string;
  title: string;
  channel: string;
  durationSec: number;
  thumbnail: string;
  url: string;
}

interface ResolveResult {
  kind: string;
  title: string;
  artist: string;
  artworkUrl?: string;
  permalinkUrl: string;
  tracks: TrackInfo[];
  duplicateCount: number;
  missingCount?: number;
}

interface WatchedPlaylist {
  url: string;
  title: string;
  format: AudioFormat;
  quality: AudioQuality;
  lastSyncedMs: number;
}

interface AppConfig {
  outputDir: string;
  format: AudioFormat;
  quality: AudioQuality;
  embedArtwork: boolean;
  embedMetadata: boolean;
  smartArtistSplit: boolean;
  skipDuplicates: boolean;
  createPlaylistSubfolder: boolean;
  concurrency: number;
  oauthToken: string;
  cachedClientId?: string;
  normalizeAudio: boolean;
  filenameTemplate: string;
  flacCompression: number;
  preloadPreview: boolean;
  onboardingCompleted?: boolean;
  minimizeToTray?: boolean;
  windowGlass?: boolean;
  downloadLyrics?: boolean;
  encodingSpeed?: EncodingSpeed;
  ytCookiesBrowser?: string;
  sponsorblockEnabled?: boolean;
  embedWavMarkers?: boolean;
  autoBpmKey?: boolean;
  watchedPlaylists?: WatchedPlaylist[];
  syncOnStart?: boolean;
  playlistFile?: boolean;
  rememberMatches?: boolean;
}

interface FfmpegStatus {
  available: boolean;
  path?: string;
  version?: string;
}

interface FfmpegDownloadEvent {
  stage: string;
  progress: number;
  message: string;
}

interface DownloadProgressEvent {
  jobId: string;
  trackId: number;
  title: string;
  artist: string;
  stage: string;
  progress: number;
  speedMbps: number;
  outputPath?: string;
  error?: string;
  source?: SourceMatch;
}

interface LibraryTrack {
  path: string;
  filename: string;
  title: string;
  artist: string;
  durationSec: number;
  ext: string;
  sizeBytes: number;
  modifiedMs: number;
  album?: string;
  year?: number;
  trackNumber?: number;
  bpm?: number;
  initialKey?: string;
}

interface LibraryFolder {
  path: string;
  name: string;
  trackCount: number;
  modifiedMs: number;
}

interface LibraryBrowseResult {
  currentDir: string;
  parentDir?: string;
  folders: LibraryFolder[];
  tracks: LibraryTrack[];
}

interface AudioQualityReport {
  cutoffKhz: number;
  tier: "lossless" | "hq" | "good" | "lossy";
  badge: string;
  bitrateKbps: number;
  sampleRateHz: number;
  durationSec: number;
  integratedLufs?: number | null;
  truePeakDb?: number | null;
  spectrogramDataUrl?: string;
}

interface BatchTagsResult {
  updated: number;
  skipped: number;
  failed: number;
}

interface CoreDepsInfo {
  ffmpegVersion?: string;
  ytdlpVersion?: string;
}

interface UpdateCheckResult {
  currentVersion: string;
  latestVersion: string;
  updateAvailable: boolean;
  releaseUrl: string;
  installerUrl?: string;
  releaseNotes?: string;
}

interface EditableFileTags {
  title: string;
  artist: string;
  album: string;
  year?: number;
  artworkDataUrl?: string;
}

// State
let config: AppConfig;
let resolved: ResolveResult | null = null;
let selectedTrackIndices = new Set<number>();
let inspectingPlaylistIdx: number | null = null;
const playlistTrackEdits = new Map<number, { trimStartSec?: number; trimEndSec?: number; fadeInSec?: number; fadeOutSec?: number }>();
let filenameManuallyEdited = false;
let isDownloading = false;
let ffmpegAvailable = false;
let lastResolvedRawInput = "";
let lastSavedOutputPath: string | null = null;
let currentTab: "home" | "library" | "settings" = "home";
const queueJobs = new Map<string, DownloadProgressEvent>();
const trackJobMap = new Map<number, DownloadProgressEvent>();

// Background Queue Drawer state
interface PlaylistEntry {
  title: string;
  artist: string;
  permalinkUrl: string;
  fileName: string;
  durationMs: number;
  path?: string;
}

/** One playlist export: its result stays on top of the queue until closed. */
interface QueueBatch {
  id: string;
  title: string;
  saved: number;
  elapsedMs: number;
  closed: boolean;
  outputDir: string;
  /** Whole source playlist in order; only when the export has its own folder. */
  order?: PlaylistEntry[];
}

interface BgQueueItem {
  id: string;
  batchId?: string;
  track: TrackInfo;
  customFilename: string;
  trimStartSec: number | null;
  trimEndSec: number | null;
  fadeInSec: number | null;
  fadeOutSec: number | null;
  playlistTitle: string | null;
  outputDir: string;
  format: AudioFormat;
  quality: AudioQuality;
  embedArtwork: boolean;
  embedMetadata: boolean;
  createPlaylistSubfolder: boolean;
  normalizeAudio: boolean;
  flacCompression: number;
  downloadLyrics: boolean;
  encodingSpeed: EncodingSpeed;
  ytCookiesBrowser: string;
  sponsorblockEnabled: boolean;
  embedWavMarkers: boolean;
  status: "queued" | "running" | "done" | "error" | "canceled";
  progress: number;
  speedMbps: number;
  outputPath?: string;
  source?: SourceMatch;
  error?: string;
  /** A passing error: the engine tries this track again at the end of the batch. */
  willRetry?: boolean;
  startedAtMs?: number;
  elapsedMs?: number;
}
let bgQueue: BgQueueItem[] = [];
let queueBatches: QueueBatch[] = [];
let bgQueuePaused = false;
/** Why the engine waits on its own; it goes on by itself when the reason is gone. */
type QueueHold = { kind: "offline" } | { kind: "diskFull"; path: string; freeBytes: number; neededBytes: number };
let queueHold: QueueHold | null = null;
let activeBgItemId: string | null = null;
let bgSeq = 1;
let activeBatchStartMs: number | null = null;
let lastBatchElapsedSummary = "";

// Library filter, sort & multi-select state
let libFilterExt = "all";
let libSortBy: "newest" | "name" | "artist" | "bpm" | "key" | "size" = "newest";
let libSubfolders = localStorage.getItem("phazmo_lib_subfolders") === "1";
let confirmingDeletePath: string | null = null;
const selectedLibPaths = new Set<string>();
let renderedLibPaths: string[] = [];
let lastClickedLibIdx: number | null = null;

// Audio preview & zoom state
let waveformBars: number[] = [];
let trackDurationSec = 0;
let trimStartSec = 0;
let trimEndSec = 0;
let previewAudio: HTMLAudioElement | null = null;
let previewObjectUrl: string | null = null;
let previewTrackId: number | null = null;
let previewLoading = false;
let previewLoadingTrackId: number | null = null;
let previewInflightPromise: Promise<HTMLAudioElement | null> | null = null;
let animFrameId: number | null = null;
let isWaveScrubbing = false;
let scrubPreviewSec: number | null = null;
let isLibScrubbing = false;

// Real-time Web Audio AnalyserNode for true beat-reactive ASCII spectrum bars!
let vizAudioCtx: AudioContext | null = null;
let vizAnalyser: AnalyserNode | null = null;
let vizDataArray: Uint8Array<ArrayBuffer> | null = null;
const connectedMediaSources = new WeakMap<HTMLMediaElement, MediaElementAudioSourceNode>();

function attachAudioToVisualizer(el: HTMLAudioElement) {
  try {
    if (!vizAudioCtx) {
      vizAudioCtx = new AudioContext();
      vizAnalyser = vizAudioCtx.createAnalyser();
      vizAnalyser.fftSize = 64;
      vizAnalyser.smoothingTimeConstant = 0.72;
      vizAnalyser.connect(vizAudioCtx.destination);
      vizDataArray = new Uint8Array(new ArrayBuffer(vizAnalyser.frequencyBinCount));
    }
    if (vizAudioCtx.state === "suspended") {
      vizAudioCtx.resume().catch(() => {});
    }
    if (vizAnalyser && !connectedMediaSources.has(el)) {
      const src = vizAudioCtx.createMediaElementSource(el);
      src.connect(vizAnalyser);
      connectedMediaSources.set(el, src);
    }
  } catch {}
}

function disconnectAudioFromVisualizer(el: HTMLAudioElement | null) {
  if (!el) return;
  const src = connectedMediaSources.get(el);
  if (src) {
    try { src.disconnect(); } catch {}
    connectedMediaSources.delete(el);
  }
}

let zoomLevel = 1;
let targetZoom = 1;
let zoomCenterSec = 0;
let targetZoomCenterSec = 0;
let zoomAnimId: number | null = null;
let holdZoomTimer: number | null = null;

// Waveform staggered spring reveal animation
let waveRevealT = 1;
let waveRevealAnimId: number | null = null;

// Export button morphing state
let exportSuccessTimer: number | null = null;
let exportButtonState: "idle" | "loading" | "success" | "error" = "idle";

// Global Volume State (Anti-Ear-Rape: default 60% UNMUTED, logarithmic curve Math.pow(v, 2.2), persisted in localStorage)
let globalVolume = (() => {
  const raw = localStorage.getItem("sounddrop_volume_v2");
  if (raw === null || raw.trim() === "") return 0.6;
  const saved = Number(raw);
  return Number.isFinite(saved) && saved >= 0 && saved <= 1 ? saved : 0.6;
})();
let lastNonZeroVolume = globalVolume > 0.02 ? globalVolume : 0.6;

// Library state
let libraryTracks: LibraryTrack[] = [];
let libraryFolders: LibraryFolder[] = [];
let libCurrentDir = "";
let libParentDir: string | null = null;
let libAudio: HTMLAudioElement | null = null;
let libAudioUrl: string | null = null;
let libStreamUrl: string | null = null;
let playingLibPath: string | null = null;

// True Fisher-Yates bag shuffle (zero repeats until every track in folder has played!) + Loop mode
let shuffleEnabled = localStorage.getItem("phazmo_shuffle") === "1";
let loopMode: "off" | "all" | "one" = (() => {
  const v = localStorage.getItem("phazmo_loop");
  return v === "all" || v === "one" ? v : "off";
})();
let shuffleQueue: string[] = [];
let shufflePos = -1;

const $ = <T extends Element>(id: string) => document.getElementById(id) as unknown as T;

const btnWinMin = $<HTMLButtonElement>("btn-win-min");
const btnWinMax = $<HTMLButtonElement>("btn-win-max");
const winIconMax = $<SVGElement>("win-icon-max");
const winIconRestore = $<SVGElement>("win-icon-restore");
const btnWinClose = $<HTMLButtonElement>("btn-win-close");
const navHome = $<HTMLButtonElement>("nav-home");
const navLibrary = $<HTMLButtonElement>("nav-library");
const navSettings = $<HTMLButtonElement>("nav-settings");
const viewHome = $<HTMLDivElement>("view-home");
const viewLibrary = $<HTMLDivElement>("view-library");
const viewSettings = $<HTMLDivElement>("view-settings");

const urlInput = $<HTMLInputElement>("url-input");
const btnUrlClear = $<HTMLButtonElement>("btn-url-clear");
const urlError = $<HTMLParagraphElement>("url-error");
const btnResolve = $<HTMLButtonElement>("btn-resolve");
const resolveArrow = $<HTMLSpanElement>("resolve-arrow");
const resolveSpinner = $<HTMLSpanElement>("resolve-spinner");
const deckLeft = $<HTMLElement>("deck-left");
const btnBrowseLocal = $<HTMLButtonElement>("btn-browse-local");

const ffmpegBanner = $<HTMLDivElement>("ffmpeg-banner");
const ffmpegBannerMsg = $<HTMLSpanElement>("ffmpeg-banner-msg");
const btnInstallFfmpeg = $<HTMLButtonElement>("btn-install-ffmpeg");
const ffmpegProgressTrack = $<HTMLDivElement>("ffmpeg-progress-track");
const ffmpegProgressFill = $<HTMLDivElement>("ffmpeg-progress-fill");

const bgAsciiCanvas = $<HTMLCanvasElement>("bg-ascii-canvas");
const idleStage = $<HTMLDivElement>("idle-stage");
const asciiCd3d = $<HTMLCanvasElement>("ascii-cd-3d");
const btnBackPlaylist = $<HTMLButtonElement>("btn-back-playlist");
const miniCdStrip = $<HTMLDivElement>("mini-cd-strip");
const miniEqCanvas = $<HTMLCanvasElement>("mini-eq-canvas");
const deckRangeReadout = $<HTMLSpanElement>("deck-range-readout");

const previewSection = $<HTMLDivElement>("preview-section");
const previewArtWrap = $<HTMLDivElement>("preview-art-wrap");
const previewArt = $<HTMLImageElement>("preview-art");
const previewTitle = $<HTMLHeadingElement>("preview-title");
const previewArtist = $<HTMLParagraphElement>("preview-artist");
const previewStats = $<HTMLDivElement>("preview-stats");
const btnChangeCover = $<HTMLButtonElement>("btn-change-cover");

const trimPanel = $<HTMLDivElement>("trim-panel");
const btnPlayPreview = $<HTMLButtonElement>("btn-play-preview");
const iconPlay = $<SVGElement>("icon-play");
const iconPause = $<SVGElement>("icon-pause");
const playSpinner = $<HTMLSpanElement>("play-spinner");
const trimPlayheadEl = $<HTMLSpanElement>("trim-playhead");
const trimSummaryEl = $<HTMLSpanElement>("trim-summary");
const trimVolWrap = $<HTMLDivElement>("trim-vol-wrap");
const btnTrimMute = $<HTMLButtonElement>("btn-trim-mute");
const trimVol = $<HTMLInputElement>("trim-vol");
const trimVolTip = $<HTMLSpanElement>("trim-vol-tip");
const selectFadeIn = $<HTMLSelectElement>("select-fade-in");
const selectFadeOut = $<HTMLSelectElement>("select-fade-out");
const btnAutoTrim = $<HTMLButtonElement>("btn-auto-trim");
const btnResetTrim = $<HTMLButtonElement>("btn-reset-trim");
const waveformWrap = $<HTMLDivElement>("waveform-wrap");
const waveformCanvas = $<HTMLCanvasElement>("waveform-canvas");
const waveformSkeleton = $<HTMLDivElement>("waveform-skeleton");
const waveSkelLabel = $<HTMLSpanElement>("wave-skel-label");
const zoomBadge = $<HTMLSpanElement>("zoom-badge");
const trimHandleStart = $<HTMLDivElement>("trim-handle-start");
const trimHandleEnd = $<HTMLDivElement>("trim-handle-end");
const trimStartLabel = $<HTMLElement>("trim-start-label");
const trimEndLabel = $<HTMLElement>("trim-end-label");
const trimClipDuration = $<HTMLSpanElement>("trim-clip-duration");

const metaEditor = $<HTMLDivElement>("meta-editor");
const metaTitleInput = $<HTMLInputElement>("meta-title");
const metaArtistInput = $<HTMLInputElement>("meta-artist");
const metaAlbumInput = $<HTMLInputElement>("meta-album");
const metaYearInput = $<HTMLInputElement>("meta-year");
const btnSwapMeta = $<HTMLButtonElement>("btn-swap-meta");
const btnUseUploader = $<HTMLButtonElement>("btn-use-uploader");

const playlistPanel = $<HTMLDivElement>("playlist-panel");
const playlistSelectedCount = $<HTMLSpanElement>("playlist-selected-count");
const playlistDupBadge = $<HTMLSpanElement>("playlist-dup-badge");
const playlistFilter = $<HTMLInputElement>("playlist-filter");
const tracklistEl = $<HTMLDivElement>("tracklist");

const estSizeEl = $<HTMLSpanElement>("est-size");
const qualityLabel = $<HTMLLabelElement>("quality-label");
const streamCopyPill = $<HTMLSpanElement>("stream-copy-pill");
const upscaleWarnEl = $<HTMLParagraphElement>("upscale-warn");
const selectFormat = $<HTMLSelectElement>("select-format");
const selectQuality = $<HTMLSelectElement>("select-quality");
const selectFlacLevel = $<HTMLSelectElement>("select-flac-level");
const chkNormalize = $<HTMLInputElement>("chk-normalize");
const folderInput = $<HTMLInputElement>("folder-input");
const btnSelectFolder = $<HTMLButtonElement>("btn-select-folder");
const btnOpenFolder = $<HTMLButtonElement>("btn-open-folder");
const filenameInput = $<HTMLInputElement>("filename-input");
const filenameExt = $<HTMLSpanElement>("filename-ext");

const exportErrorEl = $<HTMLDivElement>("export-error");
const beamWrap = $<HTMLDivElement>("beam-wrap");
const btnCancel = $<HTMLButtonElement>("btn-cancel");
const btnDownload = $<HTMLButtonElement>("btn-download");
const btnRevealSaved = $<HTMLButtonElement>("btn-reveal-saved");
const btnOpenInLibrary = $<HTMLButtonElement>("btn-open-in-library");
const dlLabel = $<HTMLSpanElement>("dl-label");
const dlLoading = $<HTMLSpanElement>("dl-loading");
const dlPct = $<HTMLSpanElement>("dl-pct");
const dlDone = $<HTMLSpanElement>("dl-done");
const dlErr = $<HTMLSpanElement>("dl-err");

const libCountEl = $<HTMLSpanElement>("lib-count");
const libListEl = $<HTMLDivElement>("lib-list");
const libSearchInput = $<HTMLInputElement>("lib-search");
const libSortSelect = $<HTMLSelectElement>("lib-sort");
const btnLibRefresh = $<HTMLButtonElement>("btn-lib-refresh");
const miniPlayer = $<HTMLDivElement>("mini-player");
const miniArt = $<HTMLImageElement>("mini-art");
const btnMiniShuffle = $<HTMLButtonElement>("btn-mini-shuffle");
const btnMiniPrev = $<HTMLButtonElement>("btn-mini-prev");
const btnMiniPlay = $<HTMLButtonElement>("btn-mini-play");
const btnMiniNext = $<HTMLButtonElement>("btn-mini-next");
const btnMiniLoop = $<HTMLButtonElement>("btn-mini-loop");
const miniLoopOne = $<HTMLSpanElement>("mini-loop-one");

const btnBatchTags = $<HTMLButtonElement>("btn-batch-tags");
const batchTagsModal = $<HTMLDivElement>("batch-tags-modal");
const btSub = $<HTMLDivElement>("bt-sub");
const btnBtClose = $<HTMLButtonElement>("btn-bt-close");
const btnBtCancel = $<HTMLButtonElement>("btn-bt-cancel");
const btnBtApply = $<HTMLButtonElement>("btn-bt-apply");
const btTplSection = $<HTMLDivElement>("bt-tpl-section");
const btCommonSection = $<HTMLDivElement>("bt-common-section");
const btCleanSection = $<HTMLDivElement>("bt-clean-section");
const chkBtCleanRename = $<HTMLInputElement>("chk-bt-clean-rename");
const btTemplate = $<HTMLInputElement>("bt-template");
const btCommonArtist = $<HTMLInputElement>("bt-common-artist");
const btCommonAlbum = $<HTMLInputElement>("bt-common-album");
const btCommonYear = $<HTMLInputElement>("bt-common-year");
const btPreviewBox = $<HTMLDivElement>("bt-preview-box");
let btMode: "fn2tag" | "tag2fn" | "common" | "clean" = "fn2tag";
const urlBarEl = $<HTMLDivElement>("url-bar");
const btnSwitchSource = $<HTMLButtonElement>("btn-switch-source");
const sourceModal = $<HTMLDivElement>("source-modal");
const sourceModalSub = $<HTMLDivElement>("source-modal-sub");
const sourceList = $<HTMLDivElement>("source-list");
const btnSourceClose = $<HTMLButtonElement>("btn-source-close");
const btnTrimLoop = $<HTMLButtonElement>("btn-trim-loop");
const btnDragSlice = $<HTMLButtonElement>("btn-drag-slice");
const btnChapters = $<HTMLButtonElement>("btn-chapters");
const waveformHud = $<HTMLSpanElement>("waveform-hud");
const btnWatchPlaylist = $<HTMLButtonElement>("btn-watch-playlist");
const btnSelectNew = $<HTMLButtonElement>("btn-select-new");
const wavMarkersRow = $<HTMLDivElement>("wav-markers-row");
const chkWavMarkers = $<HTMLInputElement>("chk-wav-markers");
const btnBeamLib = $<HTMLButtonElement>("btn-beam-lib");
const ghostSyncCount = $<HTMLSpanElement>("ghost-sync-count");
const btnGhostSyncNow = $<HTMLButtonElement>("btn-ghost-sync-now");
const beamModal = $<HTMLDivElement>("beam-modal");
const beamSub = $<HTMLDivElement>("beam-sub");
const beamQrWrap = $<HTMLDivElement>("beam-qr-wrap");
const beamUrl = $<HTMLSpanElement>("beam-url");
const beamPin = $<HTMLSpanElement>("beam-pin");
const btnBeamClose = $<HTMLButtonElement>("btn-beam-close");
const cmdModal = $<HTMLDivElement>("cmd-modal");
const cmdInput = $<HTMLInputElement>("cmd-input");
const cmdList = $<HTMLDivElement>("cmd-list");
const chaptersModal = $<HTMLDivElement>("chapters-modal");
const chaptersSub = $<HTMLDivElement>("chapters-sub");
const chaptersList = $<HTMLDivElement>("chapters-list");
const btnChaptersClose = $<HTMLButtonElement>("btn-chapters-close");
let trimLoopEnabled = false;
const bpmKeyCache = new Map<string, { bpm: number; key: string; camelot: string }>();
const deckMusicalCache = new Map<number, { bpm: number; key: string; camelot: string }>();
const deckMusicalInFlight = new Set<number>();

// Official 12-hue harmonic Camelot Wheel palette (1A/1B .. 12A/12B)
const CAMELOT_WHEEL_RGB: Record<number, [number, number, number]> = {
  1: [45, 212, 191],   // Teal
  2: [52, 211, 153],   // Emerald
  3: [132, 204, 22],   // Lime
  4: [234, 179, 8],    // Gold
  5: [245, 158, 11],   // Amber
  6: [249, 115, 22],   // Orange
  7: [248, 113, 113],  // Coral Red
  8: [244, 114, 182],  // Rose Pink
  9: [232, 121, 249],  // Fuchsia
  10: [167, 139, 250], // Violet
  11: [129, 140, 248], // Indigo
  12: [56, 189, 248],  // Sky Cyan
};

interface PillPalette { fg: string; bg: string; bd: string; }

function getCamelotPalette(camelot: string): PillPalette {
  const m = /^(\d{1,2})([AB])$/i.exec(camelot.trim());
  const num = m ? Math.max(1, Math.min(12, parseInt(m[1], 10))) : 12;
  const isMajor = m ? m[2].toUpperCase() === "B" : false;
  const [r, g, b] = CAMELOT_WHEEL_RGB[num] || [95, 135, 135];
  const bgAlpha = isMajor ? 0.20 : 0.14;
  const bdAlpha = isMajor ? 0.50 : 0.36;
  return {
    fg: `rgb(${r}, ${g}, ${b})`,
    bg: `rgba(${r}, ${g}, ${b}, ${bgAlpha})`,
    bd: `rgba(${r}, ${g}, ${b}, ${bdAlpha})`,
  };
}

function getBpmPalette(bpm: number): PillPalette {
  const [r, g, b]: [number, number, number] =
    bpm < 100 ? [56, 189, 248] :
    bpm < 126 ? [231, 138, 83] :
    bpm < 145 ? [249, 115, 22] :
                [248, 113, 113];
  return {
    fg: `rgb(${r}, ${g}, ${b})`,
    bg: `rgba(${r}, ${g}, ${b}, 0.14)`,
    bd: `rgba(${r}, ${g}, ${b}, 0.36)`,
  };
}

function parseCamelotLabel(raw: string): { camelot: string; shortLabel: string } {
  const trimmed = raw.trim();
  const m = /^(\d{1,2}[AB])\s*(?:\(([^)]+)\))?/i.exec(trimmed);
  if (m) {
    const cam = m[1].toUpperCase();
    const musical = m[2]?.trim();
    return { camelot: cam, shortLabel: musical ? `${cam} · ${musical}` : cam };
  }
  return { camelot: "", shortLabel: trimmed };
}

function applyPillPalette(el: HTMLElement, p: PillPalette) {
  el.style.setProperty("--pill-fg", p.fg);
  el.style.setProperty("--pill-bg", p.bg);
  el.style.setProperty("--pill-bd", p.bd);
}

function renderSingleTrackStats(t: TrackInfo) {
  previewStats.innerHTML = "";
  const durEl = document.createElement("span");
  durEl.textContent = formatDuration(t.durationMs);
  previewStats.appendChild(durEl);

  if (t.duplicateStatus !== "none") {
    const dupEl = document.createElement("span");
    dupEl.className = "badge-dup";
    dupEl.textContent = dupLabel(t.duplicateStatus);
    previewStats.appendChild(dupEl);
  }

  const cached = deckMusicalCache.get(t.id);
  const bpmVal = t.bpm ?? (cached ? Math.round(cached.bpm) : undefined);
  const keyRaw = t.initialKey ?? (cached ? `${cached.camelot} (${cached.key})` : undefined);

  if (config?.autoBpmKey !== false && bpmVal) {
    const bpmEl = document.createElement("span");
    bpmEl.className = "musical-pill";
    applyPillPalette(bpmEl, getBpmPalette(bpmVal));
    bpmEl.textContent = `${bpmVal} BPM`;
    bpmEl.title = `Detected Tempo: ${bpmVal} BPM (auto-embedded in TBPM tag)`;
    previewStats.appendChild(bpmEl);
  }
  if (config?.autoBpmKey !== false && keyRaw) {
    const parsed = parseCamelotLabel(keyRaw);
    const keyEl = document.createElement("span");
    keyEl.className = "musical-pill";
    applyPillPalette(keyEl, getCamelotPalette(parsed.camelot));
    keyEl.textContent = parsed.shortLabel;
    keyEl.title = `Detected Key: ${keyRaw} (auto-embedded in TKEY tag)`;
    previewStats.appendChild(keyEl);
  }
}

function autoAnalyzeSingleTrackMusical(t: TrackInfo, localPath: string | null) {
  if (config?.autoBpmKey === false) return;
  const existing = deckMusicalCache.get(t.id);
  if (existing) {
    t.bpm = Math.round(existing.bpm);
    t.initialKey = `${existing.camelot} (${existing.key})`;
    if (getActiveDeckTrack()?.id === t.id) renderSingleTrackStats(t);
    return;
  }
  if (deckMusicalInFlight.has(t.id)) return;
  deckMusicalInFlight.add(t.id);
  invoke<{ bpm: number; key: string; camelot: string }>("analyze_bpm_key", {
    path: localPath,
    trackId: localPath ? null : t.id,
    writeTags: false,
  })
    .then((res) => {
      deckMusicalCache.set(t.id, res);
      t.bpm = Math.round(res.bpm);
      t.initialKey = `${res.camelot} (${res.key})`;
      if (getActiveDeckTrack()?.id === t.id) {
        renderSingleTrackStats(t);
      }
    })
    .catch(() => {})
    .finally(() => {
      deckMusicalInFlight.delete(t.id);
    });
}
const miniIconPlay = $<SVGElement>("mini-icon-play");
const miniIconPause = $<SVGElement>("mini-icon-pause");
const miniTitleEl = $<HTMLDivElement>("mini-title");
const miniArtistEl = $<HTMLDivElement>("mini-artist");
const miniTimeCur = $<HTMLSpanElement>("mini-time-cur");
const miniTimeDur = $<HTMLSpanElement>("mini-time-dur");
const miniSeekTrack = $<HTMLDivElement>("mini-seek-track");
const miniProgressFill = $<HTMLDivElement>("mini-progress-fill");
const miniVolWrap = $<HTMLDivElement>("mini-vol-wrap");
const btnMiniMute = $<HTMLButtonElement>("btn-mini-mute");
const miniVol = $<HTMLInputElement>("mini-vol");
const btnMiniClose = $<HTMLButtonElement>("btn-mini-close");

const templateInput = $<HTMLInputElement>("template-input");
const chkArtwork = $<HTMLInputElement>("chk-artwork");
const chkMetadata = $<HTMLInputElement>("chk-metadata");
const chkSmartSplit = $<HTMLInputElement>("chk-smart-split");
const chkNormalizeSettings = $<HTMLInputElement>("chk-normalize-settings");
const chkPreloadPreview = $<HTMLInputElement>("chk-preload-preview");
const chkMinimizeTray = $<HTMLInputElement>("chk-minimize-tray");
const chkWindowGlass = $<HTMLInputElement>("chk-window-glass");
const chkDownloadLyrics = $<HTMLInputElement>("chk-download-lyrics");
const chkAutoBpmKey = $<HTMLInputElement>("chk-auto-bpm-key");
const chkSponsorblock = $<HTMLInputElement>("chk-sponsorblock");
const chkSkipDups = $<HTMLInputElement>("chk-skip-dups");
const chkSubfolder = $<HTMLInputElement>("chk-subfolder");
const chkPlaylistFile = $<HTMLInputElement>("chk-playlist-file");
const chkSyncOnStart = $<HTMLInputElement>("chk-sync-on-start");
const chkRememberMatches = $<HTMLInputElement>("chk-remember-matches");
const rangeConcurrency = $<HTMLInputElement>("range-concurrency");
const concurrencyVal = $<HTMLSpanElement>("concurrency-val");
const selectEncodingSpeed = $<HTMLSelectElement>("select-encoding-speed");
const selectYtCookies = $<HTMLSelectElement>("select-yt-cookies");
const rowYtCookies = $<HTMLDivElement>("row-yt-cookies");
const oauthInput = $<HTMLInputElement>("oauth-input");
const btnClearArchive = $<HTMLButtonElement>("btn-clear-archive");
const spekModal = $<HTMLDivElement>("spek-modal");
const spekTitle = $<HTMLDivElement>("spek-title");
const spekMeta = $<HTMLDivElement>("spek-meta");
const spekDot = $<HTMLSpanElement>("spek-dot");
const spekLoading = $<HTMLDivElement>("spek-loading");
const spekChart = $<HTMLDivElement>("spek-chart");
const spekImg = $<HTMLImageElement>("spek-img");
const spekXaxis = $<HTMLDivElement>("spek-xaxis");
const btnSpekNormalize = $<HTMLButtonElement>("btn-spek-normalize");
const btnSpekClose = $<HTMLButtonElement>("btn-spek-close");
let spekCurrentPath: string | null = null;
let spekCurrentTitle = "";

const pillDups = $<HTMLButtonElement>("pill-dups");
const libDupCount = $<HTMLSpanElement>("lib-dup-count");
const libBulkBar = $<HTMLDivElement>("lib-bulk-bar");
const libBulkCount = $<HTMLSpanElement>("lib-bulk-count");
const btnKeepBest = $<HTMLButtonElement>("btn-keep-best");
const btnBulkConvert = $<HTMLButtonElement>("btn-bulk-convert");
const btnBulkNormalize = $<HTMLButtonElement>("btn-bulk-normalize");
const btnBulkDelete = $<HTMLButtonElement>("btn-bulk-delete");
const btnBulkClear = $<HTMLButtonElement>("btn-bulk-clear");
const btnQueueDrawer = $<HTMLButtonElement>("btn-queue-drawer");
const queueBadge = $<HTMLSpanElement>("queue-badge");
const queueErrorBadge = $<HTMLSpanElement>("queue-error-badge");
const queueBackdrop = $<HTMLDivElement>("queue-backdrop");
const queueDrawer = $<HTMLElement>("queue-drawer");
const queueSub = $<HTMLDivElement>("queue-sub");
const queueList = $<HTMLDivElement>("queue-list");
const btnQueuePause = $<HTMLButtonElement>("btn-queue-pause");
const btnQueueClear = $<HTMLButtonElement>("btn-queue-clear");
const btnQueueClose = $<HTMLButtonElement>("btn-queue-close");
const miniVolTip = $<HTMLSpanElement>("mini-vol-tip");
const depYtdlpVer = $<HTMLSpanElement>("dep-ytdlp-ver");
const depFfmpegVer = $<HTMLSpanElement>("dep-ffmpeg-ver");
const depFfmpegState = $<HTMLSpanElement>("dep-ffmpeg-state");
const btnUpdateYtdlp = $<HTMLButtonElement>("btn-update-ytdlp");
const btnUpdatePill = $<HTMLButtonElement>("btn-update-pill");
const updatePillText = $<HTMLSpanElement>("update-pill-text");
const depAppVer = $<HTMLSpanElement>("dep-app-ver");
const depUpdateState = $<HTMLSpanElement>("dep-update-state");
const btnCheckUpdate = $<HTMLButtonElement>("btn-check-update");
let latestUpdateUrl: string | null = null;
let latestUpdateInfo: UpdateCheckResult | null = null;
const updateModal = $<HTMLDivElement>("update-modal");
const updateModalTitle = $<HTMLDivElement>("update-modal-title");
const updateModalSub = $<HTMLDivElement>("update-modal-sub");
const updateChangelogBody = $<HTMLDivElement>("update-changelog-body");
const btnUpdateClose = $<HTMLButtonElement>("btn-update-close");
const btnUpdateLater = $<HTMLButtonElement>("btn-update-later");
const btnUpdateDownload = $<HTMLButtonElement>("btn-update-download");

const tagsModal = $<HTMLDivElement>("tags-modal");
const tagsFileSub = $<HTMLDivElement>("tags-file-sub");
const tagsArtWrap = $<HTMLDivElement>("tags-art-wrap");
const tagsArt = $<HTMLImageElement>("tags-art");
const btnTagsCover = $<HTMLButtonElement>("btn-tags-cover");
const tagsFilename = $<HTMLInputElement>("tags-filename");
const tagsFilenameExt = $<HTMLSpanElement>("tags-filename-ext");
const tagsTitle = $<HTMLInputElement>("tags-title");
const tagsArtist = $<HTMLInputElement>("tags-artist");
const tagsAlbum = $<HTMLInputElement>("tags-album");
const tagsYear = $<HTMLInputElement>("tags-year");
const btnTagsClose = $<HTMLButtonElement>("btn-tags-close");
const btnTagsCancel = $<HTMLButtonElement>("btn-tags-cancel");
const btnTagsSave = $<HTMLButtonElement>("btn-tags-save");
let editingTagsPath: string | null = null;
let editingTagsCustomCover: string | null = null;
let volTipTimer: number | undefined;

const btnLibBack = $<HTMLButtonElement>("btn-lib-back");
const btnLibFolder = $<HTMLButtonElement>("btn-lib-folder");
const libFolderPath = $<HTMLSpanElement>("lib-folder-path");
const filenameLabel = $<HTMLLabelElement>("filename-label");
const btnOpenOnboarding = $<HTMLButtonElement>("btn-open-onboarding");

// Standalone Library Trim Modal elements & state
const trimModal = $<HTMLDivElement>("trim-modal");
const ltTitle = $<HTMLDivElement>("lt-title");
const ltSub = $<HTMLDivElement>("lt-sub");
const btnLtClose = $<HTMLButtonElement>("btn-lt-close");
const btnLtPlay = $<HTMLButtonElement>("btn-lt-play");
const ltIconPlay = $<SVGElement>("lt-icon-play");
const ltIconPause = $<SVGElement>("lt-icon-pause");
const ltPlayhead = $<HTMLSpanElement>("lt-playhead");
const ltSummary = $<HTMLSpanElement>("lt-summary");
const ltFadeIn = $<HTMLSelectElement>("lt-fade-in");
const ltFadeOut = $<HTMLSelectElement>("lt-fade-out");
const btnLtSilence = $<HTMLButtonElement>("btn-lt-silence");
const btnLtReset = $<HTMLButtonElement>("btn-lt-reset");
const ltWaveWrap = $<HTMLDivElement>("lt-wave-wrap");
const ltWaveCanvas = $<HTMLCanvasElement>("lt-wave-canvas");
const ltHandleStart = $<HTMLDivElement>("lt-handle-start");
const ltHandleEnd = $<HTMLDivElement>("lt-handle-end");
const ltStartLbl = $<HTMLElement>("lt-start-lbl");
const ltEndLbl = $<HTMLElement>("lt-end-lbl");
const ltClipDuration = $<HTMLSpanElement>("lt-clip-duration");
const btnLtCancel = $<HTMLButtonElement>("btn-lt-cancel");
const btnLtCopy = $<HTMLButtonElement>("btn-lt-copy");
const btnLtOverwrite = $<HTMLButtonElement>("btn-lt-overwrite");
let ltPath: string | null = null;
let ltAudio: HTMLAudioElement | null = null;
let ltAudioUrl: string | null = null;
let ltBars: number[] = [];
let ltDur = 0;
let ltStart = 0;
let ltEnd = 0;
let ltRafId: number | null = null;
let ltScrubbing = false;
let ltScrubSec: number | null = null;

// First-Run Onboarding Modal elements
const onboardingModal = $<HTMLDivElement>("onboarding-modal");
const obFolder = $<HTMLInputElement>("ob-folder");
const btnObFolder = $<HTMLButtonElement>("btn-ob-folder");
const obFfStatus = $<HTMLElement>("ob-ff-status");
const btnObInstallFf = $<HTMLButtonElement>("btn-ob-install-ff");
const btnObStart = $<HTMLButtonElement>("btn-ob-start");
const obAutoBpmKey = $<HTMLInputElement>("ob-auto-bpm-key");
const obNormalize = $<HTMLInputElement>("ob-normalize");
const obCookiesRow = $<HTMLLabelElement>("ob-cookies-row");
const obYtCookies = $<HTMLInputElement>("ob-yt-cookies");
const obYtCookiesLabel = $<HTMLSpanElement>("ob-yt-cookies-label");
let obDetectedBrowserId = "";
let obSelectedFmt: AudioFormat = "m4a";
let obSelectedQ: AudioQuality = "best";
let obSelectedSpeed: EncodingSpeed = "balanced";
let draggingLibraryPath: string | null = null;
function showVolumeTooltip() {
  const pct = `${Math.round(globalVolume * 100)}%`;
  trimVolTip.textContent = pct;
  miniVolTip.textContent = pct;
  trimVolWrap.classList.add("show-tip");
  miniVolWrap.classList.add("show-tip");
  clearTimeout(volTipTimer);
  volTipTimer = window.setTimeout(() => {
    trimVolWrap.classList.remove("show-tip");
    miniVolWrap.classList.remove("show-tip");
  }, 900);
}

function applyGlobalVolume(rawVal: number, flashTip = false) {
  const clamped = Math.max(0, Math.min(1, rawVal));
  globalVolume = clamped;
  if (clamped > 0.02) lastNonZeroVolume = clamped;
  localStorage.setItem("sounddrop_volume_v2", String(clamped));

  // Logarithmic/quadratic curve for smooth human-ear loudness control
  const gain = Math.pow(clamped, 2.2);
  if (previewAudio) previewAudio.volume = gain;
  if (libAudio) libAudio.volume = gain;
  if (ltAudio) ltAudio.volume = gain;

  const pct = `${Math.round(clamped * 100)}%`;
  const muted = clamped <= 0.005;
  [trimVol, miniVol].forEach((sl) => {
    sl.value = String(clamped);
    sl.style.setProperty("--vol-pct", pct);
  });
  [btnTrimMute, btnMiniMute].forEach((btn) => {
    btn.classList.toggle("is-muted", muted);
    btn.querySelector(".vol-icon-on")?.classList.toggle("hidden", muted);
    btn.querySelector(".vol-icon-off")?.classList.toggle("hidden", !muted);
  });
  if (flashTip) showVolumeTooltip();
}

function toggleGlobalMute() {
  if (globalVolume > 0.005) {
    lastNonZeroVolume = globalVolume;
    applyGlobalVolume(0, true);
  } else {
    applyGlobalVolume(lastNonZeroVolume > 0.02 ? lastNonZeroVolume : 0.55, true);
  }
}

/** Files from this computer, one or a whole batch. */
function isLocalDeck(): boolean {
  return Boolean(resolved?.tracks.length) && resolved!.tracks.every((t) => t.bestStream?.url.startsWith("local::"));
}

function syncAnalyzeButtonState() {
  const inputVal = urlInput.value.trim();
  const matchesLoaded =
    Boolean(resolved) &&
    (inputVal === resolved!.permalinkUrl || (lastResolvedRawInput !== "" && inputVal === lastResolvedRawInput));
  const loadedLocal = matchesLoaded && isLocalDeck();
  btnResolve.classList.toggle("is-loaded", Boolean(loadedLocal));
  btnResolve.classList.toggle("is-secondary", matchesLoaded);
  resolveArrow.textContent = loadedLocal ? "LOADED" : "ANALYZE";
  beamWrap.classList.toggle(
    "is-primary-cta",
    matchesLoaded && !btnDownload.disabled && exportButtonState === "idle" && !isDownloading
  );
}

function getActiveDeckTrack(): TrackInfo | null {
  if (!resolved) return null;
  if (resolved.kind === "track") return resolved.tracks[0] ?? null;
  if (inspectingPlaylistIdx !== null) return resolved.tracks[inspectingPlaylistIdx] ?? null;
  return null;
}

function saveActivePlaylistEdits() {
  if (!resolved || resolved.kind === "track" || inspectingPlaylistIdx === null) return;
  const trimmed = isTrimActive();
  const fi = Number(selectFadeIn.value || 0);
  const fo = Number(selectFadeOut.value || 0);
  playlistTrackEdits.set(inspectingPlaylistIdx, {
    trimStartSec: trimmed && trimStartSec > 0.1 ? trimStartSec : undefined,
    trimEndSec: trimmed && trimEndSec < trackDurationSec - 0.1 ? trimEndSec : undefined,
    fadeInSec: fi > 0 ? fi : undefined,
    fadeOutSec: fo > 0 ? fo : undefined,
  });
}

const confirmModal = $<HTMLDivElement>("confirm-modal");
const confirmTitleEl = $<HTMLDivElement>("confirm-title");
const confirmDetailEl = $<HTMLDivElement>("confirm-detail");
const btnConfirmClose = $<HTMLButtonElement>("btn-confirm-close");
const btnConfirmCancel = $<HTMLButtonElement>("btn-confirm-cancel");
const btnConfirmOk = $<HTMLButtonElement>("btn-confirm-ok");
const toastStackEl = $<HTMLDivElement>("toast-stack");

function confirmDialog(opts: { title: string; detail: string; confirmLabel?: string; danger?: boolean }): Promise<boolean> {
  return new Promise((resolve) => {
    confirmTitleEl.textContent = opts.title;
    confirmDetailEl.textContent = opts.detail;
    btnConfirmOk.textContent = opts.confirmLabel || "Confirm";
    btnConfirmOk.style.background = opts.danger ? "var(--danger)" : "";
    btnConfirmOk.style.color = opts.danger ? "#121113" : "";
    confirmModal.classList.remove("hidden");
    const finish = (val: boolean) => {
      confirmModal.classList.add("hidden");
      btnConfirmOk.removeEventListener("click", onOk);
      btnConfirmCancel.removeEventListener("click", onCancel);
      btnConfirmClose.removeEventListener("click", onCancel);
      confirmModal.removeEventListener("click", onBg);
      window.removeEventListener("keydown", onKey);
      resolve(val);
    };
    const onOk = () => finish(true);
    const onCancel = () => finish(false);
    const onBg = (e: MouseEvent) => { if (e.target === confirmModal) finish(false); };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") { e.preventDefault(); finish(false); }
      // A focused button handles Enter itself, so Cancel stays Cancel
      else if (e.key === "Enter" && !(document.activeElement instanceof HTMLButtonElement && confirmModal.contains(document.activeElement))) {
        e.preventDefault();
        finish(true);
      }
    };
    btnConfirmOk.addEventListener("click", onOk);
    btnConfirmCancel.addEventListener("click", onCancel);
    btnConfirmClose.addEventListener("click", onCancel);
    confirmModal.addEventListener("click", onBg);
    window.addEventListener("keydown", onKey);
  });
}

function showToast(
  msg: string,
  opts?: { type?: "info" | "ok" | "warn" | "error"; actionLabel?: string; onAction?: () => void; durationMs?: number }
) {
  const inferredType =
    opts?.type ||
    (/error|failed|unable|missing/i.test(msg)
      ? "error"
      : /saved|ready|normalized|updated|identified|exported|synced|cleared|copied|trimmed/i.test(msg)
        ? "ok"
        : "info");
  const el = document.createElement("div");
  el.className = `toast-item is-${inferredType}`;
  const txt = document.createElement("span");
  txt.textContent = msg;
  el.appendChild(txt);
  if (opts?.actionLabel && opts?.onAction) {
    const actBtn = document.createElement("button");
    actBtn.type = "button";
    actBtn.className = "toast-action-btn";
    actBtn.textContent = opts.actionLabel;
    actBtn.addEventListener("click", () => {
      opts.onAction?.();
      el.remove();
    });
    el.appendChild(actBtn);
  }
  while (toastStackEl.childElementCount >= 3) {
    toastStackEl.firstElementChild?.remove();
  }
  toastStackEl.appendChild(el);
  const ttl = opts?.durationMs ?? (opts?.actionLabel ? 4800 : 2800);
  let timer = window.setTimeout(() => el.remove(), ttl);
  el.addEventListener("mouseenter", () => window.clearTimeout(timer));
  el.addEventListener("mouseleave", () => { timer = window.setTimeout(() => el.remove(), 1400); });
}

/** Plain reason for a failed download; anything unknown stays "Other". */
function errorReason(error = ""): string {
  const e = error.toLowerCase();
  if (/no match for|safe match/.test(e)) return "No match";
  if (/age-restricted|confirm your age/.test(e)) return "Age-restricted";
  if (/drm[- ]protected|video unavailable|private video|not available|no audio stream/.test(e)) return "Unavailable";
  if (/output folder|finished file|ffmpeg|os error|disk|access is denied|not found on disk|audio file not found/.test(e)) return "File problem";
  if (/network|timed out|timeout|connection|sending request|error decoding|not a bot|did not answer|stalled|incomplete|too many requests|forbidden|http(?: error)? (?:403|429|5\d\d)/.test(e)) return "Network";
  return "Other";
}

function isSupportedStreamingUrl(text: string): boolean {
  const s = text.trim().toLowerCase();
  if (!s.startsWith("http://") && !s.startsWith("https://")) return false;
  return [
    "soundcloud.com/", "on.soundcloud.com/", "snd.sc/",
    "open.spotify.com/", "youtube.com/", "youtu.be/", "music.youtube.com/",
    "bandcamp.com/", "music.apple.com/", "tidal.com/", "deezer.com/",
    "mixcloud.com/", "tiktok.com/", "vimeo.com/", "twitch.tv/",
  ].some((d) => s.includes(d));
}

function sanitizeFilenameClient(name: string): string {
  return name.replace(/[<>:"/\\|?*]/g, "_").replace(/\s+/g, " ").trim().replace(/\.+$/, "").trim();
}

function formatDuration(ms: number): string {
  const totalSec = Math.floor(ms / 1000);
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${mins}:${secs.toString().padStart(2, "0")}`;
}

function formatSec(sec: number, showTenths = false): string {
  const clamped = Math.max(0, sec);
  const hours = Math.floor(clamped / 3600);
  const remAfterHours = clamped - hours * 3600;
  const mins = Math.floor(remAfterHours / 60);
  if (showTenths) {
    const rem = remAfterHours - mins * 60;
    const whole = Math.floor(rem);
    const tenths = Math.floor((rem - whole) * 10);
    if (hours > 0) {
      return `${hours}:${mins.toString().padStart(2, "0")}:${whole.toString().padStart(2, "0")}.${tenths}`;
    }
    return `${mins}:${whole.toString().padStart(2, "0")}.${tenths}`;
  }
  const secs = Math.floor(remAfterHours % 60);
  if (hours > 0) {
    return `${hours}:${mins.toString().padStart(2, "0")}:${secs.toString().padStart(2, "0")}`;
  }
  return `${mins}:${secs.toString().padStart(2, "0")}`;
}

function dupLabel(status: DuplicateStatus): string {
  if (status === "in_playlist") return "Duplicate";
  if (status === "in_folder") return "In Folder";
  if (status === "in_archive") return "Downloaded";
  return "";
}

function applyFilenameTemplate(track: TrackInfo): string {
  const tpl = (templateInput.value || config?.filenameTemplate || "{title}").trim() || "{title}";
  const replaced = tpl
    .replace(/\{title\}/gi, track.title || "Untitled")
    .replace(/\{artist\}/gi, track.artist || "Unknown Artist")
    .replace(/\{album\}/gi, track.album || track.title || "Album")
    .replace(/\{year\}/gi, track.year ? String(track.year) : "");
  const cleaned = sanitizeFilenameClient(replaced.replace(/^\s*-\s*|\s*-\s*$/g, ""));
  return cleaned || sanitizeFilenameClient(track.title) || "track";
}

function parseTimeString(raw: string): number | null {
  const s = raw.trim();
  if (!s) return null;
  if (s.includes(":")) {
    const parts = s.split(":").map((p) => Number(p.trim()));
    if (parts.some((n) => !Number.isFinite(n) || n < 0)) return null;
    if (parts.length === 2) return parts[0] * 60 + parts[1];
    if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
    return null;
  }
  const num = Number(s);
  return Number.isFinite(num) && num >= 0 ? num : null;
}

function clearRevealState() {
  lastSavedOutputPath = null;
  btnRevealSaved.classList.add("hidden");
  btnOpenInLibrary.classList.add("hidden");
}

function updateUpscaleWarning() {
  if (!resolved || !resolved.tracks[0]) {
    upscaleWarnEl.classList.add("hidden");
    return;
  }
  const t = resolved.tracks[0];
  const url = t.bestStream?.url || "";
  const isLosslessLocal =
    url.startsWith("local::") &&
    /\.(wav|flac)$/i.test(url);
  if (isLosslessLocal) {
    upscaleWarnEl.classList.add("hidden");
    return;
  }
  const fmt = selectFormat.value as AudioFormat;
  const q = selectQuality.value;
  if (fmt === "flac") {
    upscaleWarnEl.textContent = "Lossy source — FLAC adds file size without extra detail. M4A / OPUS recommended.";
    upscaleWarnEl.classList.remove("hidden");
  } else if (fmt === "mp3" && (q === "320" || q === "best")) {
    upscaleWarnEl.textContent = "Lossy source — MP3 320k re-encodes audio. M4A / OPUS keeps native stream.";
    upscaleWarnEl.classList.remove("hidden");
  } else {
    upscaleWarnEl.classList.add("hidden");
  }
}

async function openSpekModal(title: string, path: string) {
  spekCurrentPath = path;
  spekCurrentTitle = title;
  spekTitle.textContent = title;
  spekMeta.textContent = "Scanning FFT spectrum & EBU R128 LUFS…";
  spekDot.className = "spek-dot hidden";
  spekDot.dataset.tip = "";
  btnSpekNormalize.classList.add("hidden");
  btnSpekNormalize.disabled = false;
  btnSpekNormalize.textContent = "Normalize -14 LUFS";
  spekChart.classList.add("hidden");
  spekLoading.classList.remove("hidden");
  spekModal.classList.remove("hidden");

  try {
    const rep = await invoke<AudioQualityReport>("analyze_audio_quality", {
      path,
      includeSpectrogram: true,
    });
    if (spekCurrentPath !== path) return;
    spekDot.className = `spek-dot ${rep.tier}`;
    spekDot.dataset.tip = rep.badge;
    const lufsPart =
      typeof rep.integratedLufs === "number"
        ? ` · ${rep.integratedLufs.toFixed(1)} LUFS${typeof rep.truePeakDb === "number" ? ` (${rep.truePeakDb.toFixed(1)} dBTP)` : ""}`
        : "";
    spekMeta.textContent = `~${rep.cutoffKhz.toFixed(0)} kHz ceiling · ${rep.bitrateKbps > 0 ? `${rep.bitrateKbps} kbps` : "VBR"} · ${(rep.sampleRateHz / 1000).toFixed(1)} kHz${lufsPart}`;
    btnSpekNormalize.classList.remove("hidden");
    const totalDur = Math.max(1, rep.durationSec || 60);
    spekXaxis.innerHTML = [0, 0.25, 0.5, 0.75, 1]
      .map((f) => `<span>${formatSec(totalDur * f)}</span>`)
      .join("");
    if (rep.spectrogramDataUrl) {
      spekImg.src = rep.spectrogramDataUrl;
      spekChart.classList.remove("hidden");
    }
    spekLoading.classList.add("hidden");
  } catch (err) {
    spekLoading.classList.add("hidden");
    spekMeta.textContent = `Analysis failed: ${err}`;
  }
}

function updateEstimatedFileSize() {
  if (!resolved) {
    estSizeEl.textContent = "";
    return;
  }
  let totalSec = 0;
  if (resolved.kind === "track") {
    totalSec = Math.max(0.5, trimEndSec - trimStartSec);
  } else {
    selectedTrackIndices.forEach((idx) => {
      const t = resolved!.tracks[idx];
      if (t) totalSec += Math.max(1, t.durationMs / 1000);
    });
  }
  if (totalSec <= 0) {
    estSizeEl.textContent = "";
    return;
  }
  const seq = ++estSizeSeq;
  estimateDownloadSize(totalSec)
    .then((est) => { if (seq === estSizeSeq) estSizeEl.textContent = `~${formatBytes(est.neededBytes)}`; })
    .catch(() => {});
}
let estSizeSeq = 0;

/** Expected size with the current export settings. The engine learns it from every file it saves. */
function estimateDownloadSize(seconds: number) {
  return invoke<{ neededBytes: number; freeBytes: number | null }>("estimate_download_size", {
    seconds,
    format: selectFormat.value,
    quality: selectQuality.value,
    normalize: chkNormalize.checked,
    flacLevel: Number(selectFlacLevel.value || 5),
    dir: folderInput.value,
  });
}

function formatBytes(bytes: number): string {
  const mb = bytes / (1024 * 1024);
  if (mb < 1) return `${Math.round(mb * 1024)} KB`;
  return mb < 1000 ? `${mb.toFixed(1)} MB` : `${(mb / 1024).toFixed(1)} GB`;
}

/** Asks before a download that probably does not fit on the drive, counting what is already queued. */
async function confirmDiskSpace(items: BgQueueItem[]): Promise<boolean> {
  const seconds = [...bgQueue.filter((it) => it.status === "queued" || it.status === "running"), ...items].reduce(
    (sum, it) => sum + (it.trimEndSec ?? it.track.durationMs / 1000) - (it.trimStartSec ?? 0),
    0
  );
  const est = await estimateDownloadSize(seconds).catch(() => null);
  if (!est || est.freeBytes === null || est.neededBytes < est.freeBytes) return true;
  return confirmDialog({
    title: "Not Enough Disk Space?",
    detail: `This download needs about ${formatBytes(est.neededBytes)}, the drive has ${formatBytes(est.freeBytes)} free. You can start anyway: the queue waits when the drive gets full.`,
    confirmLabel: "Start Anyway",
  });
}

// ============================================================
// SEMI-3D PERSPECTIVE-TILTED SPINNING ASCII ART CD ENGINE
// Renders a true 3D-projected compact disc (tilted in X, gentle
// wobble in Y, continuous spin in Z, specular light reflections)
// on both the large Idle Stage and the Mini Deck Turntable!
// ============================================================
function startSemi3dAsciiCd() {
  const ramp = " .:-=+*#%@";
  let spinZ = 0;
  let speed = 0.42;
  let lastT = performance.now();

  const drawDiscOn = (canvas: HTMLCanvasElement, isMini: boolean, now: number) => {
    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const dpr = window.devicePixelRatio || 1;
    const w = Math.round(rect.width * dpr);
    const h = Math.round(rect.height * dpr);
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.clearRect(0, 0, w, h);

    // 3D tilt angles (semi-3D perspective turntable feel!)
    const tiltX = isMini ? 0.96 : 0.88 + Math.sin(now * 0.00055) * 0.14;
    const tiltY = Math.sin(now * 0.0008) * (isMini ? 0.22 : 0.28);
    const cosX = Math.cos(tiltX), sinX = Math.sin(tiltX);
    const cosY = Math.cos(tiltY), sinY = Math.sin(tiltY);

    const cx = w * 0.5;
    const cy = h * 0.5;
    const scale = isMini ? Math.min(w, h) * 0.72 : Math.min(w, h) * 0.44;
    const cellX = isMini ? 5.2 * dpr : 7.8 * dpr;
    const cellY = cellX * 1.24;

    ctx.font = `600 ${Math.round(cellY * 0.9)}px "Cascadia Mono", "Consolas", monospace`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";

    // Sample disc surface in polar grid and project into 3D with perspective
    const rSteps = isMini ? 9 : 20;
    const aSteps = isMini ? 36 : 72;
    const cells = new Map<string, { z: number; ch: string; lum: number; isRim: boolean }>();

    for (let ri = 0; ri <= rSteps; ri++) {
      const r = 0.18 + (ri / rSteps) * 0.82; // 0.18 = center hole, 1.0 = outer edge
      const isInner = r < 0.34;
      const isRim = ri === rSteps || ri === 0;
      for (let ai = 0; ai < aSteps; ai++) {
        const theta = (ai / aSteps) * Math.PI * 2;
        const x0 = r * Math.cos(theta);
        const y0 = r * Math.sin(theta);
        const z0 = 0;

        // Rotate Y then X for semi-3D tilt
        const x1 = x0 * cosY + z0 * sinY;
        const z1 = -x0 * sinY + z0 * cosY;
        const y2 = y0 * cosX - z1 * sinX;
        const z2 = y0 * sinX + z1 * cosX;

        const persp = 2.6 / (2.6 - z2 * 0.75);
        const sx = cx + x1 * scale * persp;
        const sy = cy + y2 * scale * persp;

        const gx = Math.round(sx / cellX);
        const gy = Math.round(sy / cellY);
        const key = `${gx},${gy}`;

        // Iridescent rotating specular reflection + concentric grooves
        const sheen1 = Math.pow(0.5 + 0.5 * Math.cos(2 * (theta - spinZ)), 2.4);
        const sheen2 = Math.pow(0.5 + 0.5 * Math.cos(2 * (theta + spinZ * 0.4 + 1.2)), 3.0) * 0.45;
        const groove = 0.5 + 0.5 * Math.sin(r * 28.0 - spinZ * 1.6);
        let lum = 0.18 + sheen1 * 0.62 + sheen2 * 0.24 + groove * 0.10;
        if (isInner) lum *= 0.5;
        if (isRim) lum = Math.min(1, lum + 0.25);

        const prev = cells.get(key);
        if (!prev || z2 > prev.z) {
          const idx = Math.min(ramp.length - 1, Math.max(1, Math.floor(lum * (ramp.length - 1))));
          cells.set(key, { z: z2, ch: ramp[idx], lum, isRim });
        }
      }
    }

    cells.forEach((cell, key) => {
      const [gx, gy] = key.split(",").map(Number);
      const px = gx * cellX;
      const py = gy * cellY;
      // Darkmatter Amber + Teal iridescent highlight palette
      if (cell.lum > 0.78) {
        ctx.fillStyle = `rgba(255, 232, 214, ${(0.82 + cell.lum * 0.18).toFixed(2)})`;
      } else if (cell.lum > 0.52) {
        ctx.fillStyle = `rgba(231, 138, 83, ${(0.65 + cell.lum * 0.30).toFixed(2)})`;
      } else {
        ctx.fillStyle = `rgba(95, 135, 135, ${(0.42 + cell.lum * 0.48).toFixed(2)})`;
      }
      ctx.fillText(cell.ch, px, py);
    });
  };

  const drawAmbientBg = (now: number) => {
    const rect = bgAsciiCanvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const dpr = window.devicePixelRatio || 1;
    const w = Math.round(rect.width * dpr);
    const h = Math.round(rect.height * dpr);
    if (bgAsciiCanvas.width !== w || bgAsciiCanvas.height !== h) {
      bgAsciiCanvas.width = w;
      bgAsciiCanvas.height = h;
    }
    const ctx = bgAsciiCanvas.getContext("2d");
    if (!ctx) return;
    ctx.clearRect(0, 0, w, h);

    const chars = " .·:-=+*";
    const stepX = Math.round(16 * dpr);
    const stepY = Math.round(18 * dpr);
    const cols = Math.ceil(w / stepX);
    const rows = Math.ceil(h / stepY);
    const t = now * 0.00075;

    ctx.font = `500 ${Math.round(11 * dpr)}px "Cascadia Mono", "Consolas", monospace`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";

    for (let r = 0; r < rows; r++) {
      const ny = r / rows;
      // Stronger gently along the lower half & subtle ambient drift across the whole window
      const verticalFade = 0.35 + ny * 0.65;
      for (let c = 0; c < cols; c++) {
        const nx = c / cols;
        const w1 = Math.sin(nx * 5.2 - t * 1.15 + Math.cos(ny * 3.4 + t * 0.6));
        const w2 = Math.cos((nx * 3.1 + ny * 4.2) + t * 0.8);
        const val = (w1 + w2) * 0.25 + 0.5; // 0..1
        if (val < 0.42) continue;
        const norm = (val - 0.42) / 0.58;
        const ci = Math.min(chars.length - 1, Math.max(1, Math.floor(norm * (chars.length - 1))));
        const alpha = (0.04 + norm * 0.13) * verticalFade;
        // Blend between Darkmatter teal and amber ribbons
        if (w1 > 0.25) {
          ctx.fillStyle = `rgba(231, 138, 83, ${alpha.toFixed(3)})`;
        } else {
          ctx.fillStyle = `rgba(95, 135, 135, ${alpha.toFixed(3)})`;
        }
        ctx.fillText(chars[ci], c * stepX + stepX * 0.5, r * stepY + stepY * 0.5);
      }
    }
  };

  const eqCols = 28;
  const eqSmooth = new Float32Array(eqCols).fill(0.05);

  const drawSolidEq = (now: number, playing: boolean) => {
    const rect = miniEqCanvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const dpr = window.devicePixelRatio || 1;
    const w = Math.round(rect.width * dpr);
    const h = Math.round(rect.height * dpr);
    if (miniEqCanvas.width !== w || miniEqCanvas.height !== h) {
      miniEqCanvas.width = w;
      miniEqCanvas.height = h;
    }
    const ctx = miniEqCanvas.getContext("2d");
    if (!ctx) return;
    ctx.clearRect(0, 0, w, h);

    let hasLiveFft = false;
    if (playing && vizAnalyser && vizDataArray) {
      vizAnalyser.getByteFrequencyData(vizDataArray);
      for (let k = 0; k < vizDataArray.length; k++) {
        if (vizDataArray[k] > 2) { hasLiveFft = true; break; }
      }
    }

    const gap = Math.max(2, Math.round(2.5 * dpr));
    const barW = Math.max(2, (w - gap * (eqCols - 1)) / eqCols);

    let eqGrad: CanvasGradient | null = null;
    if (playing || isDownloading) {
      eqGrad = ctx.createLinearGradient(0, h, 0, 0);
      eqGrad.addColorStop(0, "#5f8787");
      eqGrad.addColorStop(0.62, "#5f8787");
      eqGrad.addColorStop(0.85, "#e78a53");
      eqGrad.addColorStop(1, "#ffb07c");
    }
    for (let i = 0; i < eqCols; i++) {
      let target = 0.06;
      if (isDownloading) {
        target = 0.22 + 0.58 * (0.5 + 0.5 * Math.sin(now * 0.009 - i * 0.35));
      } else if (playing && hasLiveFft && vizDataArray) {
        const bin = Math.min(vizDataArray.length - 1, Math.floor((i / eqCols) * (vizDataArray.length * 0.88)));
        target = Math.pow(vizDataArray[bin] / 255, 0.9);
      } else if (playing) {
        target = 0.16 + 0.48 * (0.5 + 0.5 * Math.sin(now * 0.008 + i * 0.55));
      }
      const rate = target > eqSmooth[i] ? 0.45 : 0.16;
      eqSmooth[i] += (target - eqSmooth[i]) * rate;

      const bh = Math.max(2 * dpr, eqSmooth[i] * h);
      const x = i * (barW + gap);
      const y = h - bh;
      ctx.fillStyle = eqGrad ?? "rgba(95, 135, 135, 0.32)";
      ctx.fillRect(x, y, barW, bh);
    }
  };

  let bgTick = 0;
  let rafActive = false;
  const frame = (now: number) => {
    if (document.hidden) {
      rafActive = false;
      return;
    }
    // Extra frames on high-refresh monitors (120/144/240 Hz) only burn CPU and GPU here
    if (now - lastT < 12) {
      requestAnimationFrame(frame);
      return;
    }
    const dt = Math.min(0.05, (now - lastT) / 1000);
    lastT = now;
    const playing = !!(previewAudio && !previewAudio.paused) || !!(libAudio && !libAudio.paused);
    const target = isDownloading ? 2.6 : playing ? 1.15 : 0.42;
    speed += (target - speed) * 0.06;
    spinZ += speed * dt;

    if ((bgTick++ % 4) === 0) {
      drawAmbientBg(now);
    }
    if (!idleStage.classList.contains("hidden")) {
      drawDiscOn(asciiCd3d, false, now);
    }
    if (!miniCdStrip.classList.contains("hidden")) {
      drawSolidEq(now, playing);
    }
    requestAnimationFrame(frame);
  };
  const startRaf = () => {
    if (rafActive || document.hidden) return;
    rafActive = true;
    lastT = performance.now();
    requestAnimationFrame(frame);
  };
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) startRaf();
  });
  startRaf();
}

// ============================================================
// WAVEFORM ZOOM & PREVIEW
// ============================================================
function getViewWindow() {
  if (trackDurationSec <= 0 || zoomLevel <= 1.001) {
    return { viewStart: 0, viewEnd: Math.max(1, trackDurationSec) };
  }
  const span = trackDurationSec / zoomLevel;
  let start = zoomCenterSec - span / 2;
  let end = start + span;
  if (start < 0) { start = 0; end = Math.min(trackDurationSec, span); }
  else if (end > trackDurationSec) { end = trackDurationSec; start = Math.max(0, trackDurationSec - span); }
  return { viewStart: start, viewEnd: end };
}

function animateZoomTo(newZoom: number, centerSec: number) {
  targetZoom = Math.max(1, Math.min(8, newZoom));
  targetZoomCenterSec = Math.max(0, Math.min(trackDurationSec, centerSec));
  if (zoomAnimId !== null) return;
  const step = () => {
    const dz = targetZoom - zoomLevel;
    const dc = targetZoomCenterSec - zoomCenterSec;
    zoomLevel += dz * 0.24;
    zoomCenterSec += dc * 0.24;
    if (Math.abs(dz) < 0.015 && Math.abs(dc) < 0.05) {
      zoomLevel = targetZoom; zoomCenterSec = targetZoomCenterSec;
      drawWaveform(); zoomAnimId = null; return;
    }
    drawWaveform();
    zoomAnimId = requestAnimationFrame(step);
  };
  zoomAnimId = requestAnimationFrame(step);
}

function resetZoomInstant() {
  if (holdZoomTimer !== null) { clearTimeout(holdZoomTimer); holdZoomTimer = null; }
  if (zoomAnimId !== null) { cancelAnimationFrame(zoomAnimId); zoomAnimId = null; }
  zoomLevel = 1; targetZoom = 1;
  zoomCenterSec = trackDurationSec / 2; targetZoomCenterSec = zoomCenterSec;
}

function isTrimActive(): boolean {
  return trackDurationSec > 0 && (trimStartSec > 0.1 || trimEndSec < trackDurationSec - 0.1);
}

// Bumped on every load/reset, so a slow load of a previous track can never replace the current one.
let previewLoadSeq = 0;

function stopAndResetPreviewAudio() {
  previewLoadSeq++;
  if (animFrameId !== null) { cancelAnimationFrame(animFrameId); animFrameId = null; }
  if (previewAudio) { disconnectAudioFromVisualizer(previewAudio); previewAudio.pause(); previewAudio.src = ""; previewAudio = null; }
  if (previewObjectUrl) { URL.revokeObjectURL(previewObjectUrl); previewObjectUrl = null; }
  previewTrackId = null; previewLoading = false;
  releaseMediaSession("preview");
  syncPlayButtonUI();
}

function syncPlayButtonUI() {
  if (previewLoading) {
    iconPlay.classList.add("hidden"); iconPause.classList.add("hidden"); playSpinner.classList.remove("hidden"); return;
  }
  playSpinner.classList.add("hidden");
  const playing = previewAudio !== null && !previewAudio.paused;
  iconPlay.classList.toggle("hidden", playing);
  iconPause.classList.toggle("hidden", !playing);
}

function triggerWaveformReveal() {
  if (waveRevealAnimId !== null) cancelAnimationFrame(waveRevealAnimId);
  waveformWrap.classList.remove("wave-enter");
  void waveformWrap.offsetWidth;
  waveformWrap.classList.add("wave-enter");
  waveRevealT = 0;
  const start = performance.now();
  const dur = 560;
  const step = (now: number) => {
    waveRevealT = Math.min(1, (now - start) / dur);
    drawWaveform();
    if (waveRevealT < 1) {
      waveRevealAnimId = requestAnimationFrame(step);
    } else {
      waveRevealAnimId = null;
    }
  };
  waveRevealAnimId = requestAnimationFrame(step);
}

function syncWaveformSkeleton(show: boolean, label = "Fetching audio preview…") {
  waveformSkeleton.classList.toggle("hidden", !show);
  if (show) waveSkelLabel.textContent = label;
}

let waveHoverSec: number | null = null;
const waveZoomTrack = $<HTMLDivElement>("wave-zoom-track");
const waveZoomThumb = $<HTMLDivElement>("wave-zoom-thumb");

function drawWaveform() {
  const rect = waveformWrap.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return;
  const dpr = window.devicePixelRatio || 1;
  const w = Math.round(rect.width * dpr);
  const h = Math.round(rect.height * dpr);
  if (waveformCanvas.width !== w || waveformCanvas.height !== h) {
    waveformCanvas.width = w; waveformCanvas.height = h;
  }
  const ctx = waveformCanvas.getContext("2d");
  if (!ctx) return;
  ctx.clearRect(0, 0, w, h);

  const { viewStart, viewEnd } = getViewWindow();
  const viewSpan = Math.max(0.01, viewEnd - viewStart);
  const zoomed = zoomLevel > 1.05;
  waveformWrap.classList.toggle("is-zoomed", zoomed);
  zoomBadge.classList.toggle("hidden", !zoomed);
  if (zoomed) zoomBadge.textContent = `${zoomLevel.toFixed(1)}× ZOOM`;
  waveZoomTrack.classList.toggle("hidden", !zoomed);
  if (zoomed && trackDurationSec > 0) {
    waveZoomThumb.style.left = `${(viewStart / trackDurationSec) * 100}%`;
    waveZoomThumb.style.width = `${Math.max(4, (viewSpan / trackDurationSec) * 100)}%`;
  }

  const bars = waveformBars.length > 0 ? waveformBars : Array(140).fill(35);
  const totalBars = bars.length;
  const displayBars = 128;
  const gap = Math.max(1, Math.round(1.6 * dpr));
  const barW = Math.max(1, (w - gap * (displayBars - 1)) / displayBars);
  const currentSec =
    isWaveScrubbing && scrubPreviewSec !== null
      ? scrubPreviewSec
      : previewAudio
        ? previewAudio.currentTime
        : trimStartSec;

  for (let i = 0; i < displayBars; i++) {
    const tSec = viewStart + ((i + 0.5) / displayBars) * viewSpan;
    const srcIdx = Math.min(totalBars - 1, Math.max(0, Math.floor((tSec / Math.max(0.01, trackDurationSec)) * totalBars)));
    const amp = Math.max(4, bars[srcIdx]) / 100;
    // Left-to-right staggered spring pop-up on reveal
    let revealScale = 1;
    if (waveRevealT < 1) {
      const barDelay = (i / displayBars) * 0.45;
      const local = Math.max(0, Math.min(1, (waveRevealT - barDelay) / 0.55));
      // Spring backOut easing
      const c1 = 1.70158;
      const c3 = c1 + 1;
      revealScale = local <= 0 ? 0 : Math.max(0, 1 + c3 * Math.pow(local - 1, 3) + c1 * Math.pow(local - 1, 2));
    }
    const bh = Math.max(2 * dpr, amp * (h * 0.74) * revealScale);
    const x = i * (barW + gap);
    const y = (h - bh) / 2;

    if (tSec < trimStartSec || tSec > trimEndSec) {
      ctx.fillStyle = "rgba(255, 255, 255, 0.10)";
    } else if (tSec <= currentSec) {
      ctx.fillStyle = "#e78a53";
    } else {
      ctx.fillStyle = "#5f8787";
    }
    ctx.fillRect(x, y, barW, bh);
  }

  if (zoomed) {
    const stepSec = viewSpan <= 15 ? 1 : viewSpan <= 40 ? 2 : 5;
    const firstTick = Math.ceil(viewStart / stepSec) * stepSec;
    ctx.fillStyle = "rgba(255, 255, 255, 0.22)";
    for (let ts = firstTick; ts < viewEnd; ts += stepSec) {
      const tx = Math.round(((ts - viewStart) / viewSpan) * w);
      ctx.fillRect(tx, h - Math.round(6 * dpr), Math.max(1, dpr), Math.round(6 * dpr));
    }
  }

  // Draw translucent Bezier Fade In / Fade Out curves directly over the trimmed waveform
  const fiSec = Number(selectFadeIn.value || 0);
  const foSec = Number(selectFadeOut.value || 0);
  const clipLen = Math.max(0.1, trimEndSec - trimStartSec);
  if (fiSec > 0.05) {
    const d = Math.min(fiSec, clipLen * 0.5);
    const x0 = ((trimStartSec - viewStart) / viewSpan) * w;
    const x1 = ((trimStartSec + d - viewStart) / viewSpan) * w;
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(x0, h);
    ctx.quadraticCurveTo(x0 + (x1 - x0) * 0.35, h * 0.25, x1, 0);
    ctx.lineTo(x0, 0);
    ctx.closePath();
    ctx.fillStyle = "rgba(13, 12, 16, 0.52)";
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(x0, h);
    ctx.quadraticCurveTo(x0 + (x1 - x0) * 0.35, h * 0.25, x1, 0);
    ctx.strokeStyle = "rgba(231, 138, 83, 0.85)";
    ctx.lineWidth = Math.max(1.5, 1.5 * dpr);
    ctx.stroke();
    ctx.restore();
  }
  if (foSec > 0.05) {
    const d = Math.min(foSec, clipLen * 0.5);
    const x0 = ((trimEndSec - d - viewStart) / viewSpan) * w;
    const x1 = ((trimEndSec - viewStart) / viewSpan) * w;
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(x0, 0);
    ctx.quadraticCurveTo(x0 + (x1 - x0) * 0.65, h * 0.25, x1, h);
    ctx.lineTo(x1, 0);
    ctx.closePath();
    ctx.fillStyle = "rgba(13, 12, 16, 0.52)";
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(x0, 0);
    ctx.quadraticCurveTo(x0 + (x1 - x0) * 0.65, h * 0.25, x1, h);
    ctx.strokeStyle = "rgba(231, 138, 83, 0.85)";
    ctx.lineWidth = Math.max(1.5, 1.5 * dpr);
    ctx.stroke();
    ctx.restore();
  }

  // Draw subtle hover crosshair hairline when hovering over waveform
  if (!isWaveScrubbing && waveHoverSec !== null && waveHoverSec >= viewStart && waveHoverSec <= viewEnd) {
    const hx = Math.round(((waveHoverSec - viewStart) / viewSpan) * w);
    ctx.fillStyle = "rgba(244, 244, 246, 0.28)";
    ctx.fillRect(hx, 0, Math.max(1, dpr), h);
  }

  if (currentSec >= viewStart && currentSec <= viewEnd) {
    const px = Math.round(((currentSec - viewStart) / viewSpan) * w);
    ctx.fillStyle = "#f4f4f6";
    ctx.fillRect(px, 0, Math.max(1.5, 1.5 * dpr), h);
  }

  const startPct = ((trimStartSec - viewStart) / viewSpan) * 100;
  const endPct = ((trimEndSec - viewStart) / viewSpan) * 100;
  const startVis = startPct >= -1 && startPct <= 101;
  const endVis = endPct >= -1 && endPct <= 101;
  trimHandleStart.classList.toggle("hidden", !startVis);
  trimHandleEnd.classList.toggle("hidden", !endVis);
  if (startVis) trimHandleStart.style.left = `${Math.max(0, Math.min(100, startPct))}%`;
  if (endVis) trimHandleEnd.style.left = `${Math.max(0, Math.min(100, endPct))}%`;

  const precise = zoomed || isTrimActive();
  trimStartLabel.textContent = formatSec(trimStartSec, precise);
  trimEndLabel.textContent = formatSec(trimEndSec, precise);
  trimPlayheadEl.textContent = formatSec(currentSec, precise);
  const clipSec = Math.max(0, trimEndSec - trimStartSec);
  trimClipDuration.textContent = `Clip: ${formatSec(clipSec, precise)}`;
  deckRangeReadout.textContent = `${formatSec(trimStartSec, precise)} → ${formatSec(trimEndSec, precise)}`;

  const trimmed = isTrimActive();
  btnResetTrim.classList.toggle("hidden", !trimmed && !zoomed);
  trimSummaryEl.textContent = trimmed ? `CUT ${formatSec(clipSec, precise)}` : "";
}

function startPlayheadLoop() {
  if (animFrameId !== null) cancelAnimationFrame(animFrameId);
  const tick = () => {
    if (previewAudio && !previewAudio.paused) {
      if (previewAudio.currentTime >= trimEndSec) {
        if (trimLoopEnabled) {
          previewAudio.currentTime = trimStartSec;
        } else {
          previewAudio.pause(); previewAudio.currentTime = trimStartSec;
          previewAudio.volume = Math.pow(globalVolume, 2.2);
          syncPlayButtonUI(); drawWaveform(); animFrameId = null; return;
        }
      }
      // Real-time audible Fade In / Fade Out auditioning!
      const fi = Number(selectFadeIn.value || 0);
      const fo = Number(selectFadeOut.value || 0);
      const clipLen = Math.max(0.1, trimEndSec - trimStartSec);
      const pos = Math.max(0, previewAudio.currentTime - trimStartSec);
      let gain = 1.0;
      if (fi > 0.05) {
        const d = Math.min(fi, clipLen * 0.5);
        if (pos < d) gain = Math.min(gain, pos / d);
      }
      if (fo > 0.05) {
        const d = Math.min(fo, clipLen * 0.5);
        const rem = Math.max(0, trimEndSec - previewAudio.currentTime);
        if (rem < d) gain = Math.min(gain, rem / d);
      }
      previewAudio.volume = Math.max(0, Math.min(1, Math.pow(globalVolume, 2.2) * gain));
      drawWaveform(); animFrameId = requestAnimationFrame(tick);
    } else { animFrameId = null; }
  };
  animFrameId = requestAnimationFrame(tick);
}

async function ensurePreviewAudioLoaded(track: TrackInfo, allowPlaylistInline = false): Promise<HTMLAudioElement | null> {
  if (previewAudio && previewTrackId === track.id) return previewAudio;
  // If this exact track is ALREADY preloading in the background, await that promise instead of dropping the click!
  if (previewLoading && previewLoadingTrackId === track.id && previewInflightPromise) {
    return previewInflightPromise;
  }
  if (previewLoading) return null;
  stopAndResetPreviewAudio();
  const mySeq = ++previewLoadSeq;
  previewLoading = true;
  previewLoadingTrackId = track.id;
  syncPlayButtonUI();
  if (!allowPlaylistInline && waveformBars.length === 0) {
    syncWaveformSkeleton(true, "Fetching audio preview…");
  }

  const run = async (): Promise<HTMLAudioElement | null> => {
    try {
      const buf = await invoke<ArrayBuffer>("load_audio_preview", { track });
      if (mySeq !== previewLoadSeq) return null;
      const activeTrack = getActiveDeckTrack();
      if (!allowPlaylistInline && (!activeTrack || activeTrack.id !== track.id)) {
        return null;
      }
      const head = new Uint8Array(buf.slice(0, 12));
      const isWebm = head[0] === 0x1a && head[1] === 0x45 && head[2] === 0xdf && head[3] === 0xa3;
      const isOgg = head[0] === 0x4f && head[1] === 0x67 && head[2] === 0x67 && head[3] === 0x53;
      const mime = isWebm ? "audio/webm" : isOgg ? "audio/ogg" : "audio/mp4";
      const objectUrl = URL.createObjectURL(new Blob([buf], { type: mime }));
      previewObjectUrl = objectUrl;

      // Ready Audio element FIRST so Play starts with zero decode delay!
      const audio = new Audio(objectUrl);
      audio.volume = Math.pow(globalVolume, 2.2);
      audio.preload = "auto";
      attachAudioToVisualizer(audio);
      await new Promise<void>((res, rej) => {
        audio.onloadedmetadata = () => res();
        audio.onerror = () => rej(new Error("Preview playback failed"));
      });
      if (mySeq !== previewLoadSeq) {
        disconnectAudioFromVisualizer(audio);
        return null;
      }
      if (!allowPlaylistInline && audio.duration && Number.isFinite(audio.duration)) {
        const wasFull = !isTrimActive();
        trackDurationSec = audio.duration;
        if (wasFull) trimEndSec = trackDurationSec;
        else trimEndSec = Math.min(trimEndSec, trackDurationSec);
      }
      audio.onended = () => {
        syncPlayButtonUI();
        if (!allowPlaylistInline) drawWaveform();
        if (resolved && resolved.kind !== "track" && inspectingPlaylistIdx === null) renderTracklist();
      };
      previewAudio = audio; previewTrackId = track.id;
      bindMediaSession("preview", audio, () => {
        setMediaMetadata(track.title, track.artist, track.album, track.artworkUrlHiRes || track.artworkUrl);
      });

      // Fast Rust waveform peak extraction (~60-120ms via 8kHz mono pipe, zero WebView2 AudioContext stall!)
      const targetId = track.id;
      const localPath = track.bestStream?.url.startsWith("local::")
        ? track.bestStream.url.slice("local::".length)
        : null;
      // Auto-analyze BPM & Camelot Key silently in background once audio is cached
      if (!allowPlaylistInline) {
        autoAnalyzeSingleTrackMusical(track, localPath);
      }
      if (!allowPlaylistInline && waveformBars.length === 0) {
        syncWaveformSkeleton(true, "Generating waveform…");
        const bufCopy = buf.slice(0);
        (async () => {
          try {
            const rustPeaks = await invoke<number[]>("compute_waveform_peaks", {
              path: localPath,
              trackId: localPath ? null : targetId,
            });
            if (mySeq === previewLoadSeq && getActiveDeckTrack()?.id === targetId && rustPeaks.length > 0) {
              waveformBars = rustPeaks;
              syncWaveformSkeleton(false);
              triggerWaveformReveal();
              return;
            }
          } catch {}
          // Fallback to Web Audio API decode only if Rust peak extraction failed
          let ac: AudioContext | null = null;
          try {
            ac = new AudioContext();
            const decoded = await ac.decodeAudioData(bufCopy);
            const ch = decoded.getChannelData(0);
            const targetBars = 200;
            const step = Math.max(1, Math.floor(ch.length / targetBars));
            const stride = Math.max(4, Math.floor(step / 48));
            const peaks: number[] = [];
            let maxP = 0.001;
            for (let i = 0; i < targetBars; i++) {
              let p = 0;
              const st = i * step, en = Math.min(ch.length, st + step);
              for (let j = st; j < en; j += stride) { const v = Math.abs(ch[j]); if (v > p) p = v; }
              peaks.push(p); if (p > maxP) maxP = p;
            }
            if (getActiveDeckTrack()?.id === targetId) {
              waveformBars = peaks.map((p) => Math.round((p / maxP) * 100));
              syncWaveformSkeleton(false);
              triggerWaveformReveal();
            }
          } catch {
            if (getActiveDeckTrack()?.id === targetId) syncWaveformSkeleton(false);
          } finally {
            if (ac) await ac.close().catch(() => {});
          }
        })();
      }

      return audio;
    } catch (err) {
      if (mySeq !== previewLoadSeq) return null;
      if (!allowPlaylistInline) syncWaveformSkeleton(false);
      showToast(`Preview: ${formatFriendlyError(String(err)).text}`);
      return null;
    } finally {
      if (mySeq === previewLoadSeq) {
        previewLoading = false;
        previewLoadingTrackId = null;
        previewInflightPromise = null;
        syncPlayButtonUI();
        if (!allowPlaylistInline) {
          if (!previewAudio) syncWaveformSkeleton(false);
          drawWaveform();
        }
      }
      if (resolved && resolved.kind !== "track" && inspectingPlaylistIdx === null) renderTracklist();
    }
  };

  previewInflightPromise = run();
  return previewInflightPromise;
}

function autoTrimSilence() {
  if (waveformBars.length === 0 || trackDurationSec <= 0) {
    showToast("No waveform data yet"); return;
  }
  const threshold = 6;
  const firstIdx = waveformBars.findIndex((v) => v > threshold);
  let lastIdx = waveformBars.length - 1;
  while (lastIdx > 0 && waveformBars[lastIdx] <= threshold) lastIdx--;
  if (firstIdx < 0 || lastIdx <= firstIdx) { showToast("No silence detected"); return; }
  const newStart = Math.max(0, (firstIdx / waveformBars.length) * trackDurationSec - 0.3);
  const newEnd = Math.min(trackDurationSec, ((lastIdx + 1) / waveformBars.length) * trackDurationSec + 0.4);
  if (newStart < 0.5 && trackDurationSec - newEnd < 0.5) { showToast("Track has no leading or trailing silence"); return; }
  trimStartSec = newStart; trimEndSec = newEnd;
  if (previewAudio) previewAudio.currentTime = trimStartSec;
  drawWaveform();
}

// ============================================================
// UI SYNC & CONFIG
// ============================================================
function syncFormatButtonsUI() {
  const fmt = selectFormat.value as AudioFormat;
  filenameExt.textContent = `.${fmt}`;
  document.querySelectorAll<HTMLButtonElement>(".fmt-btn[data-fmt]:not(.ob-fmt)").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.fmt === fmt);
  });

  // Format-dependent Bitrate / Compression / Stream Copy / WAV Markers UI
  wavMarkersRow.classList.toggle("hidden", fmt !== "wav");
  if (fmt === "flac") {
    qualityLabel.textContent = "COMPRESSION";
    selectQuality.classList.add("hidden");
    streamCopyPill.classList.add("hidden");
    selectFlacLevel.classList.remove("hidden");
  } else if (fmt === "m4a" || fmt === "opus" || fmt === "wav") {
    qualityLabel.textContent = fmt === "wav" ? "PCM DEPTH" : "BITRATE";
    selectQuality.classList.add("hidden");
    selectFlacLevel.classList.add("hidden");
    streamCopyPill.textContent = fmt === "wav" ? "24-bit · 48 kHz Uncompressed" : "Original / Stream Copy";
    streamCopyPill.classList.remove("hidden");
  } else {
    qualityLabel.textContent = "BITRATE";
    selectFlacLevel.classList.add("hidden");
    streamCopyPill.classList.add("hidden");
    selectQuality.classList.remove("hidden");
    selectQuality.disabled = false;
  }
  updateEstimatedFileSize();
  updateUpscaleWarning();
  syncCustomSelects();
}

async function persistConfig() {
  if (!config) return;
  config = {
    ...config,
    outputDir: folderInput.value,
    format: selectFormat.value as AudioFormat,
    quality: selectQuality.value as AudioQuality,
    embedArtwork: chkArtwork.checked,
    embedMetadata: chkMetadata.checked,
    smartArtistSplit: chkSmartSplit.checked,
    skipDuplicates: chkSkipDups.checked,
    createPlaylistSubfolder: chkSubfolder.checked,
    concurrency: Number(rangeConcurrency.value),
    oauthToken: oauthInput.value.trim(),
    normalizeAudio: chkNormalize.checked,
    filenameTemplate: templateInput.value.trim() || "{title}",
    flacCompression: Number(selectFlacLevel.value || 5),
    preloadPreview: chkPreloadPreview.checked,
    onboardingCompleted: config.onboardingCompleted,
    minimizeToTray: chkMinimizeTray.checked,
    windowGlass: chkWindowGlass.checked,
    downloadLyrics: chkDownloadLyrics.checked,
    encodingSpeed: (selectEncodingSpeed.value as EncodingSpeed) || "balanced",
    ytCookiesBrowser: selectYtCookies.value || "",
    sponsorblockEnabled: chkSponsorblock.checked,
    embedWavMarkers: chkWavMarkers.checked,
    autoBpmKey: chkAutoBpmKey.checked,
    watchedPlaylists: config.watchedPlaylists || [],
    syncOnStart: chkSyncOnStart.checked,
    playlistFile: chkPlaylistFile.checked,
    rememberMatches: chkRememberMatches.checked,
  };
  btnWinClose.title = chkMinimizeTray.checked ? "Hide to system tray" : "Close";
  showLibraryPath(config.outputDir);
  await invoke("update_config", { config });
}

function updateDownloadButton(pct?: number) {
  if (isDownloading) {
    if (exportSuccessTimer !== null) { clearTimeout(exportSuccessTimer); exportSuccessTimer = null; }
    exportButtonState = "loading";
    beamWrap.classList.remove("is-success", "is-error");
    beamWrap.classList.add("is-loading");
    btnDownload.disabled = true;
    dlLabel.classList.add("hidden");
    dlDone.classList.add("hidden");
    dlErr.classList.add("hidden");
    dlLoading.classList.remove("hidden");
    if (typeof pct === "number") dlPct.textContent = `${pct}%`;
    btnCancel.textContent = "Cancel";
    return;
  }

  if (exportButtonState === "success") {
    beamWrap.classList.remove("is-loading", "is-error");
    beamWrap.classList.add("is-success");
    btnDownload.disabled = true;
    dlLabel.classList.add("hidden");
    dlLoading.classList.add("hidden");
    dlErr.classList.add("hidden");
    dlDone.classList.remove("hidden");
    btnCancel.textContent = "Clear";
    return;
  }

  if (exportButtonState === "error") {
    beamWrap.classList.remove("is-loading", "is-success");
    beamWrap.classList.add("is-error");
    btnDownload.disabled = false;
    dlLabel.classList.add("hidden");
    dlLoading.classList.add("hidden");
    dlDone.classList.add("hidden");
    dlErr.classList.remove("hidden");
    btnCancel.textContent = "Clear";
    return;
  }

  beamWrap.classList.remove("is-loading", "is-success", "is-error");
  dlLoading.classList.add("hidden");
  dlDone.classList.add("hidden");
  dlErr.classList.add("hidden");
  dlLabel.classList.remove("hidden");
  btnCancel.textContent = "Clear";
  if (!resolved || selectedTrackIndices.size === 0 || !ffmpegAvailable) {
    btnDownload.disabled = true;
    dlLabel.textContent = "EXPORT AUDIO →";
    syncAnalyzeButtonState();
    return;
  }
  btnDownload.disabled = false;
  dlLabel.textContent =
    resolved.tracks.length > 1
      ? `EXPORT (${selectedTrackIndices.size}) →`
      : "EXPORT AUDIO →";
  syncAnalyzeButtonState();
}

function triggerExportSuccessPop() {
  exportErrorEl.classList.add("hidden");
  exportButtonState = "success";
  beamWrap.classList.remove("is-success", "is-error");
  void beamWrap.offsetWidth;
  updateDownloadButton();
  if (lastSavedOutputPath) {
    btnRevealSaved.classList.remove("hidden");
    btnOpenInLibrary.classList.remove("hidden");
  }
  if (exportSuccessTimer !== null) clearTimeout(exportSuccessTimer);
  exportSuccessTimer = window.setTimeout(() => {
    exportButtonState = "idle";
    exportSuccessTimer = null;
    updateDownloadButton();
  }, 3200);
}

function formatFriendlyError(raw: string): { text: string; isAgeGate: boolean } {
  const s = (raw || "Download error").trim();
  const lower = s.toLowerCase();
  if (
    lower.includes("sign in to confirm your age") ||
    lower.includes("age-restricted") ||
    lower.includes("login_required") ||
    lower.includes("confirm your age")
  ) {
    return {
      text: "Age-restricted on YouTube (18+). Enable browser cookies in Settings.",
      isAgeGate: true,
    };
  }
  const stripped = s
    .replace(/\s*See https?:\/\/\S+.*$/i, "")
    .replace(/\s*Use --cookies-from-browser.*$/i, "")
    .replace(/^ERROR:\s*/i, "")
    .trim();
  const compact = stripped.length > 135 ? `${stripped.slice(0, 132)}…` : stripped;
  return { text: compact || "Download error", isAgeGate: false };
}

function jumpToCookiesSetting() {
  switchTab("settings");
  const parentAcc = rowYtCookies.closest("details");
  if (parentAcc) parentAcc.open = true;
  rowYtCookies.scrollIntoView({ behavior: "smooth", block: "center" });
  rowYtCookies.classList.add("setting-row-flash");
  window.setTimeout(() => rowYtCookies.classList.remove("setting-row-flash"), 2200);
}

function triggerExportErrorState(message: string) {
  const friendly = formatFriendlyError(message);
  exportErrorEl.innerHTML = "";
  const txt = document.createElement("span");
  txt.className = "export-error-text";
  txt.textContent = friendly.text;
  txt.title = message;
  exportErrorEl.appendChild(txt);
  if (friendly.isAgeGate) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "export-error-link";
    btn.textContent = "Cookies →";
    btn.title = "Open Settings → YouTube Cookies (18+ Tracks)";
    btn.addEventListener("click", jumpToCookiesSetting);
    exportErrorEl.appendChild(btn);
  }
  exportErrorEl.classList.remove("hidden");
  exportButtonState = "error";
  beamWrap.classList.remove("is-success", "is-error");
  void beamWrap.offsetWidth;
  updateDownloadButton();
  if (exportSuccessTimer !== null) clearTimeout(exportSuccessTimer);
  exportSuccessTimer = window.setTimeout(() => {
    exportButtonState = "idle";
    exportSuccessTimer = null;
    updateDownloadButton();
  }, 4200);
}

function applyAdaptiveArtGlow(imgUrl?: string | null) {
  if (!imgUrl || document.body.classList.contains("solid-mode")) {
    document.documentElement.style.setProperty("--art-glow", "transparent");
    return;
  }
  const img = new Image();
  img.crossOrigin = "anonymous";
  img.onload = () => {
    try {
      const c = document.createElement("canvas");
      c.width = 8; c.height = 8;
      const g = c.getContext("2d");
      if (!g) return;
      g.drawImage(img, 0, 0, 8, 8);
      const d = g.getImageData(0, 0, 8, 8).data;
      let r = 0, gr = 0, b = 0, cnt = 0;
      for (let i = 0; i < d.length; i += 4) {
        if (d[i + 3] < 128) continue;
        r += d[i]; gr += d[i + 1]; b += d[i + 2]; cnt++;
      }
      if (cnt > 0) {
        r = Math.round(r / cnt); gr = Math.round(gr / cnt); b = Math.round(b / cnt);
        document.documentElement.style.setProperty("--art-glow", `rgba(${r}, ${gr}, ${b}, 0.18)`);
      }
    } catch {}
  };
  img.src = imgUrl;
}

function syncSingleTrackHeader() {
  const t = getActiveDeckTrack();
  if (!t) return;
  previewTitle.textContent = t.title || "Untitled";
  previewArtist.textContent =
    t.uploader && t.uploader.toLowerCase() !== t.artist.toLowerCase()
      ? `${t.artist} · uploader: ${t.uploader}`
      : t.artist;
}

const NOTE_ICON = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M9 18V5l12-2v13"></path><circle cx="6" cy="18" r="3"></circle><circle cx="18" cy="16" r="3"></circle></svg>`;

interface TrackRowRefs { idx: number; track: TrackInfo; isDup: boolean; wrap: HTMLElement; right: HTMLElement; status?: HTMLElement; bar?: HTMLElement; sig?: string }
let trackRowRefs: TrackRowRefs[] = [];

/** Show a track's download state on its row; skips rows whose state did not change. */
function syncTrackRowJob(r: TrackRowRefs) {
  const job = trackJobMap.get(r.track.id);
  // Only a duplicate that will be skipped is dimmed
  r.wrap.classList.toggle("is-dup", r.isDup && !job && !selectedTrackIndices.has(r.idx));
  const sig = job ? `${job.stage}|${Math.round(job.progress)}` : "";
  if (r.sig === sig) return;
  r.sig = sig;
  r.wrap.classList.toggle("is-done", job?.stage === "done");
  r.wrap.classList.toggle("is-error", job?.stage === "error");

  let status: HTMLElement | undefined;
  if (job) {
    status = document.createElement("span");
    status.className = `track-status-pill${job.stage === "done" ? " done" : job.stage === "error" ? " error" : " active"}`;
    if (job.stage === "done") status.textContent = "SAVED ✓";
    else if (job.stage === "error") { status.textContent = "ERROR"; status.title = job.error || "Failed"; }
    else if (job.stage === "queued") status.textContent = "QUEUED";
    else status.textContent = `${Math.round(job.progress)}%`;
  } else if (r.isDup) {
    status = document.createElement("span");
    status.className = "badge-dup";
    status.textContent = dupLabel(r.track.duplicateStatus);
  }
  r.status?.remove();
  r.status = status;
  if (status) r.right.prepend(status);

  if (!job) {
    r.bar?.remove();
    r.bar = undefined;
    return;
  }
  if (!r.bar) {
    r.bar = document.createElement("div");
    r.bar.className = "track-progress-bar";
    r.wrap.appendChild(r.bar);
  }
  r.bar.style.width = `${Math.max(4, Math.min(100, job.progress))}%`;
}

let plHideLong = false;
let lastClickedPlIdx: number | null = null;
let visiblePlIndices: number[] = [];

function syncPlaylistCount() {
  if (!resolved) return;
  const total = resolved.tracks.length;
  const shown = visiblePlIndices.length;
  playlistSelectedCount.textContent = `${selectedTrackIndices.size} / ${total} selected${shown < total ? ` · ${shown} shown` : ""}`;
}

function renderTracklist() {
  if (!resolved) return;
  if (resolved.duplicateCount > 0) {
    playlistDupBadge.textContent = `${resolved.duplicateCount} dup`;
    playlistDupBadge.classList.remove("hidden");
  } else {
    playlistDupBadge.classList.add("hidden");
  }
  tracklistEl.innerHTML = "";
  trackRowRefs = [];
  visiblePlIndices = [];
  const fq = playlistFilter.value.trim().toLowerCase();
  resolved.tracks.forEach((track, idx) => {
    if (fq && !track.title.toLowerCase().includes(fq) && !track.artist.toLowerCase().includes(fq)) {
      return;
    }
    if (plHideLong && track.durationMs > 600_000) {
      return;
    }
    visiblePlIndices.push(idx);
    const isChecked = selectedTrackIndices.has(idx);
    const isDup = track.duplicateStatus !== "none";
    const isPlayingRow = previewTrackId === track.id && previewAudio !== null && !previewAudio.paused;
    const wrap = document.createElement("div");
    wrap.className = "track-item-wrap";
    const row = document.createElement("div");
    row.className = "track-row";

    const cbLbl = document.createElement("label");
    cbLbl.className = "check-row";
    const cb = document.createElement("input");
    cb.type = "checkbox"; cb.checked = isChecked;
    cb.addEventListener("click", (ev) => {
      if (ev.shiftKey && lastClickedPlIdx !== null) {
        const a = visiblePlIndices.indexOf(lastClickedPlIdx);
        const b = visiblePlIndices.indexOf(idx);
        if (a >= 0 && b >= 0) {
          const [lo, hi] = a < b ? [a, b] : [b, a];
          for (let k = lo; k <= hi; k++) {
            if (cb.checked) selectedTrackIndices.add(visiblePlIndices[k]);
            else selectedTrackIndices.delete(visiblePlIndices[k]);
          }
          lastClickedPlIdx = idx;
          renderTracklist();
          updateDownloadButton();
          updateEstimatedFileSize();
          return;
        }
      }
      if (cb.checked) selectedTrackIndices.add(idx); else selectedTrackIndices.delete(idx);
      lastClickedPlIdx = idx;
      const ref = trackRowRefs.find((r) => r.idx === idx);
      if (ref) syncTrackRowJob(ref);
      syncPlaylistCount();
      updateDownloadButton();
      updateEstimatedFileSize();
    });
    const box = document.createElement("span"); box.className = "check-box";
    cbLbl.append(cb, box);

    const num = document.createElement("span");
    num.className = "track-num";
    num.textContent = String(idx + 1).padStart(2, "0");

    // Inline Play/Pause button with crisp CSS spinner while loading!
    const isLoadingRow = previewLoading && previewLoadingTrackId === track.id;
    const playBtn = document.createElement("button");
    playBtn.type = "button";
    playBtn.className = `track-play-btn${isPlayingRow || isLoadingRow ? " playing" : ""}`;
    playBtn.title = "Play / Pause preview to verify match";
    if (isLoadingRow) {
      playBtn.innerHTML = `<span class="spinner spinner-xs" style="border-color:rgba(231,138,83,0.25);border-top-color:var(--primary)"></span>`;
    } else {
      playBtn.textContent = isPlayingRow ? "❚❚" : "▶";
      playBtn.style.fontSize = "9px";
    }
    playBtn.addEventListener("click", async (e) => {
      e.stopPropagation();
      if (previewTrackId === track.id && previewAudio) {
        if (previewAudio.paused) {
          pauseAllOtherPlayers("preview");
          if (vizAudioCtx?.state === "suspended") vizAudioCtx.resume().catch(() => {});
          await previewAudio.play();
        } else {
          previewAudio.pause();
        }
        renderTracklist();
        return;
      }
      playBtn.innerHTML = `<span class="spinner spinner-xs" style="border-color:rgba(231,138,83,0.25);border-top-color:var(--primary)"></span>`;
      const audio = await ensurePreviewAudioLoaded(track, true);
      if (audio) {
        pauseAllOtherPlayers("preview");
        if (vizAudioCtx?.state === "suspended") vizAudioCtx.resume().catch(() => {});
        await audio.play();
      }
      renderTracklist();
    });

    let thumb: HTMLElement;
    if (track.artworkUrl) {
      const img = document.createElement("img");
      img.className = "track-thumb"; img.src = track.artworkUrl; img.alt = "";
      thumb = img;
    } else {
      thumb = document.createElement("div");
      thumb.className = "track-thumb is-empty";
      thumb.innerHTML = NOTE_ICON;
    }

    const info = document.createElement("div");
    info.className = "track-info";
    const tn = document.createElement("div"); tn.className = "track-name"; tn.textContent = track.title;
    const ts = document.createElement("div"); ts.className = "track-sub"; ts.textContent = track.artist;
    info.append(tn, ts);
    info.title = "Open full Trim Deck & Metadata Editor";
    info.addEventListener("click", () => {
      inspectingPlaylistIdx = idx;
      renderPreview();
    });

    const right = document.createElement("div");
    right.className = "track-right";
    const dur = document.createElement("span"); dur.className = "track-dur"; dur.textContent = formatDuration(track.durationMs);
    right.appendChild(dur);

    const ed = document.createElement("button");
    ed.type = "button"; ed.className = "track-edit-btn";
    ed.textContent = "✎";
    ed.title = "Open in full Signal & Trim Deck";
    ed.addEventListener("click", () => {
      inspectingPlaylistIdx = idx;
      renderPreview();
    });
    right.appendChild(ed);

    row.append(cbLbl, num, playBtn, thumb, info, right);
    wrap.appendChild(row);

    const refs: TrackRowRefs = { idx, track, isDup, wrap, right };
    syncTrackRowJob(refs);
    trackRowRefs.push(refs);
    tracklistEl.appendChild(wrap);
  });
  syncPlaylistCount();
}

function renderPreview() {
  stopAndResetPreviewAudio();
  if (!resolved) {
    inspectingPlaylistIdx = null;
    btnBackPlaylist.classList.add("hidden");
    idleStage.classList.remove("hidden");
    previewSection.classList.add("hidden");
    miniCdStrip.classList.add("hidden");
    deckRangeReadout.textContent = "READY";
    filenameInput.value = "";
    filenameInput.readOnly = false;
    filenameLabel.textContent = "OUTPUT FILENAME";
    filenameExt.classList.remove("hidden");
    filenameManuallyEdited = false;
    updateDownloadButton();
    updateEstimatedFileSize();
    updateUpscaleWarning();
    syncAnalyzeButtonState();
    return;
  }

  idleStage.classList.add("hidden");
  previewSection.classList.remove("hidden");
  miniCdStrip.classList.remove("hidden");

  const activeSingle = getActiveDeckTrack();
  if (activeSingle) {
    const t = activeSingle;
    const isFromPlaylist = resolved.kind !== "track";
    btnBackPlaylist.classList.toggle("hidden", !isFromPlaylist);
    previewArtWrap.classList.add("editable");
    previewArt.src = t.artworkUrl || resolved.artworkUrl || "";
    syncSingleTrackHeader();
    renderSingleTrackStats(t);
    const streamUrl = t.bestStream?.url || "";
    if (streamUrl.startsWith("local::") && !t.bpm) {
      autoAnalyzeSingleTrackMusical(t, streamUrl.slice("local::".length));
    }
    btnSwitchSource.classList.toggle("hidden", !canPickSource(t));
    btnChapters.classList.toggle("hidden", !(t.durationMs > 300_000 && streamUrl.startsWith("ytdlp::")));
    applyAdaptiveArtGlow(t.artworkUrlHiRes || t.artworkUrl || resolved.artworkUrl);

    const savedEdits = isFromPlaylist && inspectingPlaylistIdx !== null ? playlistTrackEdits.get(inspectingPlaylistIdx) : undefined;
    trackDurationSec = Math.max(1, t.durationMs / 1000);
    trimStartSec = savedEdits?.trimStartSec ?? 0;
    trimEndSec = savedEdits?.trimEndSec ?? trackDurationSec;
    selectFadeIn.value = String(savedEdits?.fadeInSec ?? 0);
    selectFadeOut.value = String(savedEdits?.fadeOutSec ?? 0);

    waveformBars = []; resetZoomInstant();
    trimPanel.classList.remove("hidden");
    const willAutoLoad = Boolean(t.waveformUrl || t.bestStream?.url.startsWith("local::") || chkPreloadPreview.checked);
    syncWaveformSkeleton(willAutoLoad, t.waveformUrl ? "Generating waveform…" : "Fetching audio preview…");
    requestAnimationFrame(() => triggerWaveformReveal());
    if (t.waveformUrl) {
      const cid = t.id;
      invoke<number[]>("fetch_waveform", { url: t.waveformUrl }).then((bars) => {
        if (getActiveDeckTrack()?.id === cid && bars.length > 0) {
          waveformBars = bars;
          syncWaveformSkeleton(false);
          triggerWaveformReveal();
        }
      }).catch(() => {
        if (getActiveDeckTrack()?.id === cid && !previewLoading) syncWaveformSkeleton(false);
      });
    }

    metaEditor.classList.remove("hidden");
    metaTitleInput.value = t.title;
    metaArtistInput.value = t.artist;
    metaAlbumInput.value = t.album ?? "";
    metaYearInput.value = t.year ? String(t.year) : "";

    playlistPanel.classList.add("hidden");
    filenameLabel.textContent = "OUTPUT FILENAME";
    filenameExt.classList.remove("hidden");
    filenameInput.readOnly = isFromPlaylist;
    filenameManuallyEdited = false;
    t.suggestedFilename = applyFilenameTemplate(t);
    filenameInput.value = t.suggestedFilename;

    // Auto-preload audio preview & real waveform in background (default ON, toggleable in Settings)
    if (t.bestStream?.url.startsWith("local::") || chkPreloadPreview.checked) {
      ensurePreviewAudioLoaded(t).catch(() => {});
    }
  } else {
    btnBackPlaylist.classList.add("hidden");
    previewArtWrap.classList.remove("editable");
    previewArt.src = resolved.artworkUrl || resolved.tracks[0]?.artworkUrl || "";
    previewTitle.textContent = resolved.title;
    previewArtist.textContent = resolved.artist;
    const watchUrl = urlInput.value.trim() || resolved.permalinkUrl;
    btnWatchPlaylist.textContent = config?.watchedPlaylists?.some((w) => w.url === watchUrl) ? "Watching ✓" : "Watch";
    // Only a single link can be checked again later
    btnWatchPlaylist.classList.toggle("hidden", !/^https?:\/\/\S+$/.test(watchUrl));
    btnSelectNew.classList.toggle("hidden", isLocalDeck());
    const totalMs = resolved.tracks.reduce((a, b) => a + b.durationMs, 0);
    previewStats.textContent = `${resolved.tracks.length} tracks · ${formatDuration(totalMs)}`;
    deckRangeReadout.textContent = `${resolved.tracks.length} TRACKS`;
    trimPanel.classList.add("hidden");
    metaEditor.classList.add("hidden");
    playlistPanel.classList.remove("hidden");
    if (chkSubfolder.checked) {
      filenameLabel.textContent = "PLAYLIST FOLDER";
      filenameInput.readOnly = false;
      filenameInput.value = resolved.title;
      filenameExt.classList.add("hidden");
    } else {
      filenameLabel.textContent = "OUTPUT FILENAME";
      filenameInput.readOnly = true;
      filenameInput.value = "Per-track title";
      filenameExt.classList.remove("hidden");
    }
    renderTracklist();
  }
  updateDownloadButton();
  updateEstimatedFileSize();
  updateUpscaleWarning();
  syncAnalyzeButtonState();
}

async function loadLocalFilesToDeck(filePaths: string[]) {
  const valid = filePaths.filter((p) => typeof p === "string" && p.trim().length > 0);
  if (valid.length === 0) return;
  if (valid.length === 1) {
    await loadLocalFileToDeck(valid[0]);
    return;
  }
  const mySeq = supersedeResolve();
  urlError.classList.add("hidden");
  exportErrorEl.classList.add("hidden");
  clearRevealState();
  showToast(`Loading ${valid.length} local files…`);
  try {
    const resolvedTracks: TrackInfo[] = [];
    let lastLoadedPath = valid[0];
    for (const fp of valid) {
      if (mySeq !== resolveSeq) return;
      try {
        const one = await invoke<ResolveResult>("resolve_local_file", { path: fp });
        if (one.tracks.length > 0) {
          resolvedTracks.push(one.tracks[0]);
          lastLoadedPath = fp;
        }
      } catch {}
    }
    if (mySeq !== resolveSeq) return;
    if (resolvedTracks.length === 0) {
      urlError.textContent = "None of the selected files could be loaded as audio/video.";
      urlError.classList.remove("hidden");
      return;
    }
    if (resolvedTracks.length === 1) {
      await loadLocalFileToDeck(lastLoadedPath);
      return;
    }
    if (activeBgItemId !== null) {
      isDownloading = false;
      exportButtonState = "idle";
    }
    resolved = {
      kind: "playlist",
      title: `Local Batch (${resolvedTracks.length} files)`,
      artist: "Local Files",
      artworkUrl: resolvedTracks[0].artworkUrl,
      permalinkUrl: "",
      tracks: resolvedTracks,
      duplicateCount: 0,
    };
    inspectingPlaylistIdx = null;
    playlistTrackEdits.clear();
    trackJobMap.clear();
    selectedTrackIndices.clear();
    resolvedTracks.forEach((_, idx) => selectedTrackIndices.add(idx));
    urlInput.value = `${resolvedTracks.length} local files loaded`;
    lastResolvedRawInput = urlInput.value;
    btnUrlClear.classList.remove("hidden");
    switchTab("home");
    renderPreview();
    showToast(`Loaded ${resolvedTracks.length} local files for batch conversion`);
  } catch (err) {
    urlError.textContent = String(err);
    urlError.classList.remove("hidden");
  }
}

async function loadLocalFileToDeck(filePath: string) {
  const mySeq = supersedeResolve();
  urlError.classList.add("hidden");
  exportErrorEl.classList.add("hidden");
  clearRevealState();
  try {
    const res = await invoke<ResolveResult>("resolve_local_file", { path: filePath });
    if (mySeq !== resolveSeq) return;
    if (activeBgItemId !== null) {
      isDownloading = false;
      exportButtonState = "idle";
    }
    resolved = res;
    inspectingPlaylistIdx = null;
    playlistTrackEdits.clear();
    trackJobMap.clear();
    selectedTrackIndices.clear();
    selectedTrackIndices.add(0);
    urlInput.value = filePath;
    btnUrlClear.classList.remove("hidden");
    switchTab("home");
    renderPreview();
  } catch (err) {
    urlError.textContent = String(err);
    urlError.classList.remove("hidden");
  }
}

const isYouTubeUrl = (url: string) => /^https?:\/\/([\w-]+\.)?(youtube\.com|youtu\.be)\//.test(url);

/** Tracks whose recording comes from YouTube, so another one can be picked. */
function canPickSource(t: TrackInfo): boolean {
  const url = t.bestStream?.url || "";
  return url.startsWith("ytmatch::") || (url.startsWith("ytdlp::") && isYouTubeUrl(url.slice("ytdlp::".length)));
}

function matchSpecOf(t: TrackInfo): string {
  if (t.matchSpec) return t.matchSpec;
  const url = t.bestStream?.url || "";
  return url.startsWith("ytmatch::") ? url.slice("ytmatch::".length) : `${t.artist}|||${t.title}|||`;
}

const matchLengthOf = (t: TrackInfo): number | undefined => Number(matchSpecOf(t).split("|||")[2]) || undefined;

function pickedMatch(cand: SourceCandidate, wantedSec?: number | null): SourceMatch {
  return { url: cand.url, title: cand.title, channel: cand.channel, durationSec: cand.durationSec || null, wantedSec, reasons: [], weak: false, confirmed: true };
}

/** Use a hand-picked recording for this track, now and in later downloads. */
async function useSourceForTrack(t: TrackInfo, cand: SourceCandidate) {
  await invoke("discard_preview_cache", { trackId: t.id });
  const spec = matchSpecOf(t);
  await invoke("confirm_match", { spec, source: pickedMatch(cand, matchLengthOf(t)), replaced: null });
  const stream: StreamCandidate = {
    kind: "transcoding", protocol: "progressive", codec: "original", bitrateKbps: 160,
    url: `ytdlp::${cand.url}`, badge: "YT Custom", isOriginalDownload: false,
  };
  t.matchSpec = spec;
  t.bestStream = stream;
  t.streams = [stream];
  t.bpm = undefined;
  t.initialKey = undefined;
}

/** Put another recording into a finished file. BPM and key are measured again. */
async function replaceFileAudio(path: string, cand: SourceCandidate, spec: string, replaced: string | null, normalize: boolean) {
  if (playingLibPath === path) stopLibraryAudio();
  showToast("Replacing audio…");
  await invoke("replace_library_audio", { path, url: cand.url, normalize });
  await invoke("confirm_match", { spec, source: pickedMatch(cand), replaced });
  bpmKeyCache.delete(path);
  try {
    await invoke("analyze_bpm_key", { path, trackId: null, writeTags: true });
  } catch (err) {
    showToast(`BPM & Key could not be measured: ${err}`, { type: "warn" });
  }
  showToast(`Audio replaced: ${cand.channel}`, { type: "ok" });
  if (currentTab === "library") refreshLibrary();
}

let sourcePickerSeq = 0;
async function openSourcePicker(opts: {
  query: string;
  wantedSec?: number | null;
  currentUrl?: string | null;
  onPick: (cand: SourceCandidate) => void;
}) {
  if (!opts.query) return;
  const seq = ++sourcePickerSeq;
  sourceModalSub.textContent = `Searching YouTube matches for "${opts.query}"…`;
  sourceList.innerHTML = `<div class="bt-prev-row"><span>Loading candidates…</span></div>`;
  sourceModal.classList.remove("hidden");
  try {
    const items = await invoke<SourceCandidate[]>("search_yt_sources", { query: opts.query });
    if (seq !== sourcePickerSeq) return;
    sourceList.innerHTML = "";
    if (!items.length) {
      sourceModalSub.textContent = "No YouTube matches found";
      sourceList.innerHTML = `<div class="bt-prev-row"><span>No results returned.</span></div>`;
      return;
    }
    sourceModalSub.textContent = opts.wantedSec
      ? `Select a YouTube match · wanted length ${formatDuration(opts.wantedSec * 1000)}`
      : `Select a YouTube match (${items.length} found)`;
    for (const cand of items) {
      const isCurrent = Boolean(opts.currentUrl) && opts.currentUrl!.includes(cand.id);
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "source-item";
      btn.innerHTML = `<img class="source-thumb" alt="" /><div class="source-meta"><span class="source-title"></span><span class="source-sub"></span></div>`;
      (btn.querySelector(".source-thumb") as HTMLImageElement).src = cand.thumbnail;
      (btn.querySelector(".source-title") as HTMLElement).textContent = cand.title;
      const off = opts.wantedSec && cand.durationSec > 0 ? Math.round(cand.durationSec - opts.wantedSec) : 0;
      (btn.querySelector(".source-sub") as HTMLElement).textContent =
        `${isCurrent ? "Current · " : ""}${cand.channel} · ${formatDuration(cand.durationSec * 1000)}${off ? ` (${off > 0 ? "+" : "−"}${Math.abs(off)} s)` : ""}`;
      btn.disabled = isCurrent;
      btn.addEventListener("click", () => {
        sourceModal.classList.add("hidden");
        opts.onPick(cand);
      });
      sourceList.appendChild(btn);
    }
  } catch (err) {
    if (seq !== sourcePickerSeq) return;
    sourceModalSub.textContent = "Search failed";
    sourceList.innerHTML = `<div class="bt-prev-row"><span></span></div>`;
    (sourceList.querySelector("span") as HTMLElement).textContent = String(err);
  }
}

let progressUiTimer: number | null = null;
let queueDrawerRenderer: (() => void) | null = null;
function scheduleProgressUiRefresh() {
  if (progressUiTimer !== null) return;
  progressUiTimer = window.setTimeout(() => {
    progressUiTimer = null;
    if (resolved && resolved.kind !== "track" && inspectingPlaylistIdx === null && !viewHome.classList.contains("hidden")) {
      trackRowRefs.forEach(syncTrackRowJob);
    }
    queueDrawerRenderer?.();
  }, 180);
}

// Taskbar progress of the running export. Calls are chained, because async IPC may finish out of order.
const TASKBAR_ERROR_MS = 4000;
let taskbarSig = "none";
let taskbarFailed = false;
let taskbarErrorTimer: number | null = null;
let taskbarChain: Promise<void> = Promise.resolve();

function setTaskbarProgress(status: ProgressBarStatus, progress?: number) {
  if (taskbarErrorTimer !== null) { clearTimeout(taskbarErrorTimer); taskbarErrorTimer = null; }
  const sig = progress === undefined ? status : `${status}:${progress}`;
  if (sig === taskbarSig) return;
  taskbarSig = sig;
  taskbarChain = taskbarChain.then(() => getCurrentWindow().setProgressBar({ status, progress })).catch(() => {});
}

function finishTaskbarProgress() {
  if (!taskbarFailed) {
    // No progress value here: Windows shows the bar again when a value follows "none"
    if (taskbarErrorTimer === null) setTaskbarProgress(ProgressBarStatus.None);
    return;
  }
  taskbarFailed = false;
  setTaskbarProgress(ProgressBarStatus.Error, 100);
  taskbarErrorTimer = window.setTimeout(() => setTaskbarProgress(ProgressBarStatus.None), TASKBAR_ERROR_MS);
}

function updateExportProgressFromQueue() {
  if (queueJobs.size === 0) return;
  let sum = 0;
  let counted = 0;
  queueJobs.forEach((j) => {
    if (j.stage === "cancelled") {
      if (trackJobMap.get(j.trackId)?.jobId === j.jobId) trackJobMap.delete(j.trackId);
      return;
    }
    counted++;
    sum += j.progress;
    trackJobMap.set(j.trackId, j);
    if (j.stage === "done" && j.outputPath) {
      lastSavedOutputPath = j.outputPath;
    }
  });
  const avg = Math.min(100, Math.round(sum / Math.max(1, counted)));
  if (isDownloading) updateDownloadButton(avg);
  if (activeBgItemId !== null) setTaskbarProgress(ProgressBarStatus.Normal, avg);
  scheduleProgressUiRefresh();
}

function extractUrlsFromText(raw: string): string[] {
  const tokens = raw.split(/[\s\r\n]+/).map((s) => s.trim()).filter(Boolean);
  const seen = new Set<string>();
  const out: string[] = [];
  for (const rawTok of tokens) {
    const tok = rawTok.replace(/^[<(\["'`]+/, "").replace(/[>)\]"'`.,;!?]+$/, "");
    if ((tok.startsWith("http://") || tok.startsWith("https://")) && !seen.has(tok)) {
      seen.add(tok);
      out.push(tok);
    }
  }
  return out;
}

let resolveSeq = 0;

/** Invalidate a pending URL resolve (its own cleanup is skipped once superseded). */
function supersedeResolve(): number {
  btnResolve.disabled = false;
  resolveArrow.classList.remove("hidden");
  resolveSpinner.classList.add("hidden");
  return ++resolveSeq;
}

async function handleResolve() {
  const raw = urlInput.value.trim();
  if (!raw) return;
  // "4 local files loaded" is a label, not a link
  if (resolved && resolved.kind !== "track" && raw === lastResolvedRawInput && isLocalDeck()) return;
  const mySeq = ++resolveSeq;
  urlError.classList.add("hidden");
  exportErrorEl.classList.add("hidden");
  clearRevealState();
  btnResolve.disabled = true;
  resolveArrow.classList.add("hidden");
  resolveSpinner.classList.remove("hidden");

  try {
    const multiUrls = extractUrlsFromText(raw);
    let res: ResolveResult;

    if (multiUrls.length >= 2) {
      // 2.4 Batch URL resolution: resolve multiple pasted links into one virtual playlist queue
      const allTracks: TrackInfo[] = [];
      let totalDups = 0;
      let firstArt: string | undefined;
      let failedCount = 0;
      let missing = 0;

      const results = await Promise.allSettled(
        multiUrls.map((u) =>
          invoke<ResolveResult>("resolve_url", {
            url: u,
            outputDir: folderInput.value,
            smartArtistSplit: chkSmartSplit.checked,
            createPlaylistSubfolder: false,
          })
        )
      );
      if (mySeq !== resolveSeq) return;
      for (const r of results) {
        if (r.status === "fulfilled") {
          const item = r.value;
          if (!firstArt) firstArt = item.artworkUrl || item.tracks[0]?.artworkUrl;
          totalDups += item.duplicateCount;
          missing += item.missingCount ?? 0;
          for (const tr of item.tracks) {
            allTracks.push(tr);
          }
        } else {
          failedCount++;
        }
      }
      if (allTracks.length === 0) {
        throw new Error(`Could not resolve any of the ${multiUrls.length} URLs.`);
      }
      if (failedCount > 0) {
        showToast(`Resolved ${allTracks.length} tracks (${failedCount} link${failedCount > 1 ? "s" : ""} failed)`);
      }
      res = {
        kind: "playlist",
        title: `Batch Queue (${multiUrls.length} links)`,
        artist: `${allTracks.length} tracks`,
        artworkUrl: firstArt,
        permalinkUrl: raw,
        tracks: allTracks,
        duplicateCount: totalDups,
        missingCount: missing,
      };
    } else {
      res = await invoke<ResolveResult>("resolve_url", {
        url: multiUrls[0] || raw,
        outputDir: folderInput.value,
        smartArtistSplit: chkSmartSplit.checked,
        createPlaylistSubfolder: chkSubfolder.checked,
      });
      if (mySeq !== resolveSeq) return;
    }

    if (res.missingCount) {
      showToast(
        `${res.missingCount} ${res.missingCount === 1 ? "track" : "tracks"} could not be loaded. Analyze the link again to retry.`,
        { type: "warn", durationMs: 8000 }
      );
    }
    lastResolvedRawInput = raw;
    playlistFilter.value = "";
    if (activeBgItemId !== null) {
      isDownloading = false;
      exportButtonState = "idle";
    }
    resolved = res;
    inspectingPlaylistIdx = null;
    playlistTrackEdits.clear();
    trackJobMap.clear();
    selectedTrackIndices.clear();
    res.tracks.forEach((t, idx) => {
      t.suggestedFilename = applyFilenameTemplate(t);
      if (res.kind === "track" || !chkSkipDups.checked || t.duplicateStatus === "none") {
        selectedTrackIndices.add(idx);
      }
    });
    renderPreview();
  } catch (err) {
    if (mySeq !== resolveSeq) return;
    urlError.textContent = String(err);
    urlError.classList.remove("hidden");
  } finally {
    if (mySeq === resolveSeq) {
      btnResolve.disabled = false;
      resolveArrow.classList.remove("hidden");
      resolveSpinner.classList.add("hidden");
      syncAnalyzeButtonState();
    }
  }
}

// Windows media overlay & media keys. The player started last owns the session.
type MediaOwner = "library" | "preview";
let mediaOwner: MediaOwner | null = null;
let mediaAudio: HTMLAudioElement | null = null;
let mediaMetaSeq = 0;

function setMediaMetadata(
  title: string,
  artist: string,
  album?: string,
  artwork?: string | null | Promise<string | null>
) {
  const mySeq = ++mediaMetaSeq;
  const apply = (src?: string | null) => {
    navigator.mediaSession.metadata = new MediaMetadata({
      title, artist, album: album ?? "", artwork: src ? [{ src }] : [],
    });
  };
  apply();
  Promise.resolve(artwork)
    .then((src) => { if (src && mySeq === mediaMetaSeq) apply(src); })
    .catch(() => {});
}

function toggleFromMediaKey(play: boolean) {
  const audio = mediaOwner === "library" ? libAudio : previewAudio;
  if (!audio || audio.paused !== play) return;
  if (mediaOwner === "library") {
    btnMiniPlay.click();
  } else if (getActiveDeckTrack()?.id === previewTrackId) {
    btnPlayPreview.click();
  } else {
    // Inline preview of a playlist row
    if (play) {
      pauseAllOtherPlayers("preview");
      audio.play().catch(() => {});
    } else {
      audio.pause();
    }
    renderTracklist();
  }
}

function syncMediaState(audio: HTMLAudioElement) {
  if (audio !== mediaAudio || (audio !== libAudio && audio !== previewAudio)) return;
  navigator.mediaSession.playbackState = audio.paused ? "paused" : "playing";
  const { duration, currentTime, playbackRate } = audio;
  try {
    if (Number.isFinite(duration) && duration > 0 && Number.isFinite(currentTime)) {
      navigator.mediaSession.setPositionState({
        duration, playbackRate, position: Math.max(0, Math.min(currentTime, duration)),
      });
    } else {
      navigator.mediaSession.setPositionState();
    }
  } catch {}
}

/** Follows the element's own events, so every way of starting or pausing it is covered. */
function bindMediaSession(owner: MediaOwner, audio: HTMLAudioElement, applyMetadata: () => void) {
  audio.addEventListener("play", () => {
    if (audio !== (owner === "library" ? libAudio : previewAudio)) return;
    if (audio !== mediaAudio) {
      mediaOwner = owner;
      mediaAudio = audio;
      const isLib = owner === "library";
      const ms = navigator.mediaSession;
      ms.setActionHandler("play", () => toggleFromMediaKey(true));
      ms.setActionHandler("pause", () => toggleFromMediaKey(false));
      ms.setActionHandler("previoustrack", isLib ? () => playAdjacentLibraryTrack(-1) : null);
      ms.setActionHandler("nexttrack", isLib ? () => playAdjacentLibraryTrack(1) : null);
      ms.setActionHandler("seekto", isLib ? (d) => {
        if (!libAudio || !Number.isFinite(libAudio.duration) || !Number.isFinite(d.seekTime)) return;
        libAudio.currentTime = Math.max(0, Math.min(d.seekTime!, libAudio.duration));
      } : null);
      applyMetadata();
    }
    syncMediaState(audio);
  });
  for (const ev of ["pause", "seeked", "durationchange"]) {
    audio.addEventListener(ev, () => syncMediaState(audio));
  }
}

function releaseMediaSession(owner: MediaOwner) {
  if (mediaOwner !== owner) return;
  mediaOwner = null;
  mediaAudio = null;
  mediaMetaSeq++;
  const ms = navigator.mediaSession;
  for (const action of ["play", "pause", "previoustrack", "nexttrack", "seekto"] as const) {
    ms.setActionHandler(action, null);
  }
  ms.metadata = null;
  ms.playbackState = "none";
  ms.setPositionState();
}

// Local audio: small files play from a Blob, which later edits of the file cannot touch.
// Large ones are streamed in parts by the Rust `phazmo-media` scheme (local_media.rs).
const STREAM_MIN_BYTES = 24 * 1024 * 1024;
const shouldStream = (item: LibraryTrack) => item.sizeBytes >= STREAM_MIN_BYTES;

/** `v` pins the file version: after a change on disk the old URL fails instead of mixing two versions. */
const localStreamUrl = (item: LibraryTrack) =>
  `${convertFileSrc(item.path, "phazmo-media")}?v=${item.modifiedMs}-${item.sizeBytes}`;

function createStreamedAudio(item: LibraryTrack): HTMLAudioElement {
  const audio = new Audio();
  audio.crossOrigin = "anonymous"; // Must precede src: Web Audio plays silence for media without CORS
  audio.src = localStreamUrl(item);
  return audio;
}

function createAudioBlobUrl(buf: ArrayBuffer, ext: string): string {
  const mime =
    ext === "mp3"
      ? "audio/mpeg"
      : ext === "flac"
        ? "audio/flac"
        : ext === "wav"
          ? "audio/wav"
          : ext === "opus" || ext === "ogg"
            ? "audio/ogg"
            : "audio/mp4";
  return URL.createObjectURL(new Blob([buf], { type: mime }));
}

// Library
function pauseAllOtherPlayers(except: "preview" | "library" | "trim") {
  if (except !== "preview" && previewAudio && !previewAudio.paused) {
    previewAudio.pause();
    syncPlayButtonUI();
  }
  if (except !== "library" && libAudio && !libAudio.paused) {
    libAudio.pause();
    syncMiniPlayerUI();
  }
  if (except !== "trim" && ltAudio && !ltAudio.paused) {
    ltAudio.pause();
    ltIconPlay.classList.remove("hidden");
    ltIconPause.classList.add("hidden");
  }
  // The trim player has no overlay of its own, so media keys must not resume the paused player
  if (except === "trim" && mediaOwner) releaseMediaSession(mediaOwner);
}

function pauseLibraryIfPlaying() {
  pauseAllOtherPlayers("preview");
}

function closeModalsForDeletedPath(path: string) {
  if (ltPath === path && !trimModal.classList.contains("hidden")) {
    closeLibraryTrimModal();
  }
  if (editingTagsPath === path && !tagsModal.classList.contains("hidden")) {
    editingTagsPath = null;
    tagsModal.classList.add("hidden");
  }
}

function stopLibraryAudio(keepVisible = false) {
  if (libAudio) { disconnectAudioFromVisualizer(libAudio); libAudio.pause(); libAudio.src = ""; libAudio = null; }
  if (libAudioUrl) { URL.revokeObjectURL(libAudioUrl); libAudioUrl = null; }
  libStreamUrl = null;
  if (!keepVisible) {
    releaseMediaSession("library");
    const stoppedPath = playingLibPath;
    playingLibPath = null;
    miniPlayer.classList.add("hidden");
    document.body.classList.remove("has-docked-player");
    if (stoppedPath) refreshLibRow(stoppedPath);
  }
}

function syncMiniPlayerUI() {
  const playing = libAudio !== null && !libAudio.paused;
  miniIconPlay.classList.toggle("hidden", playing);
  miniIconPause.classList.toggle("hidden", !playing);
}

function syncShuffleLoopUI() {
  btnMiniShuffle.classList.toggle("active", shuffleEnabled);
  btnMiniShuffle.title = shuffleEnabled
    ? "Shuffle: ON (full-queue bag, no repeats until all tracks finish)"
    : "Shuffle: OFF";
  btnMiniLoop.classList.toggle("active", loopMode !== "off");
  miniLoopOne.classList.toggle("hidden", loopMode !== "one");
  btnMiniLoop.title =
    loopMode === "one" ? "Loop: Single Track" : loopMode === "all" ? "Loop: All Tracks" : "Loop: Off";
}

function fisherYates<T>(arr: T[]): T[] {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function rebuildShuffleQueue(pinFirstPath: string | null, avoidFirstPath?: string | null) {
  const allPaths = libraryTracks.map((t) => t.path);
  if (allPaths.length === 0) {
    shuffleQueue = [];
    shufflePos = -1;
    return;
  }
  if (pinFirstPath && allPaths.includes(pinFirstPath)) {
    const rest = fisherYates(allPaths.filter((p) => p !== pinFirstPath));
    shuffleQueue = [pinFirstPath, ...rest];
    shufflePos = 0;
  } else {
    const bag = fisherYates(allPaths);
    if (avoidFirstPath && bag.length > 1 && bag[0] === avoidFirstPath) {
      [bag[0], bag[bag.length - 1]] = [bag[bag.length - 1], bag[0]];
    }
    shuffleQueue = bag;
    shufflePos = 0;
  }
}

function playAdjacentLibraryTrack(delta: number, fromAutoEnd = false) {
  if (!playingLibPath || libraryTracks.length === 0) return;
  if (fromAutoEnd && loopMode === "one" && libAudio) {
    libAudio.currentTime = 0;
    libAudio.play().catch(() => {});
    return;
  }

  if (shuffleEnabled) {
    // Keep shuffle queue valid if folder changed
    const validSet = new Set(libraryTracks.map((t) => t.path));
    if (shuffleQueue.length === 0 || !shuffleQueue.some((p) => validSet.has(p))) {
      rebuildShuffleQueue(playingLibPath);
    } else if (shufflePos < 0 || shuffleQueue[shufflePos] !== playingLibPath) {
      const found = shuffleQueue.indexOf(playingLibPath);
      if (found >= 0) shufflePos = found;
      else rebuildShuffleQueue(playingLibPath);
    }

    let nextPos = shufflePos + delta;
    if (nextPos >= shuffleQueue.length) {
      if (fromAutoEnd && loopMode === "off") {
        syncMiniPlayerUI();
        return;
      }
      // Entire bag finished without repeats -> reshuffle a fresh bag avoiding immediate repeat!
      rebuildShuffleQueue(null, playingLibPath);
      nextPos = 0;
    } else if (nextPos < 0) {
      nextPos = shuffleQueue.length - 1;
    }

    shufflePos = nextPos;
    const nextPath = shuffleQueue[shufflePos];
    const nextItem = libraryTracks.find((t) => t.path === nextPath);
    if (nextItem) playLibraryTrack(nextItem, true);
    return;
  }

  const idx = libraryTracks.findIndex((t) => t.path === playingLibPath);
  if (idx < 0) return;
  let nextIdx = idx + delta;
  if (nextIdx >= libraryTracks.length) {
    if (fromAutoEnd && loopMode === "off") {
      syncMiniPlayerUI();
      return;
    }
    nextIdx = 0;
  } else if (nextIdx < 0) {
    nextIdx = libraryTracks.length - 1;
  }
  playLibraryTrack(libraryTracks[nextIdx], true);
}

let libPlaySeq = 0;

// Cover thumbnails are fetched only for rows that scroll into view and cached per file version
interface CoverEntry { pending: Promise<string | null>; url?: string | null }
const libCoverCache = new Map<string, CoverEntry>();
const libCoverKey = (item: LibraryTrack) => `${item.path}|${item.modifiedMs}|${item.sizeBytes}`;
function getLibraryCover(item: LibraryTrack): Promise<string | null> {
  const key = libCoverKey(item);
  const cached = libCoverCache.get(key);
  if (cached) return cached.pending;
  if (libCoverCache.size >= 1500) libCoverCache.delete(libCoverCache.keys().next().value!);
  const entry: CoverEntry = {
    pending: invoke<string | null>("get_library_cover", { path: item.path })
      .catch(() => null)
      .then((url) => (entry.url = url)),
  };
  libCoverCache.set(key, entry);
  return entry.pending;
}

function createLibArt(src: string): HTMLImageElement {
  const art = document.createElement("img");
  art.className = "lib-art";
  art.src = src;
  art.alt = "";
  return art;
}

async function playLibraryTrack(item: LibraryTrack, fromQueueNav = false) {
  if (playingLibPath === item.path && libAudio) {
    if (libAudio.paused) {
      pauseAllOtherPlayers("library");
      await libAudio.play();
    } else {
      libAudio.pause();
    }
    syncMiniPlayerUI(); return;
  }
  const mySeq = ++libPlaySeq;
  if (shuffleEnabled && !fromQueueNav) {
    // User clicked a track directly while Shuffle is ON -> start a fresh bag with this track at position 0
    rebuildShuffleQueue(item.path);
  }
  pauseAllOtherPlayers("library");
  // Keep bottom player bar visible during track switch (prevents 0.5s disappear flicker)
  stopLibraryAudio(true);
  const previousPath = playingLibPath;
  playingLibPath = item.path;
  getLibraryCover(item).then((cover) => {
    if (mySeq !== libPlaySeq) return;
    if (cover) miniArt.src = cover;
    miniArt.classList.toggle("hidden", !cover);
    applyAdaptiveArtGlow(cover);
  });
  miniTitleEl.textContent = item.title;
  miniArtistEl.textContent = item.artist || item.ext.toUpperCase();
  miniTimeCur.textContent = "0:00";
  miniTimeDur.textContent = formatSec(item.durationSec);
  miniProgressFill.style.width = "0%";
  miniPlayer.classList.remove("hidden");
  document.body.classList.add("has-docked-player");
  if (previousPath) refreshLibRow(previousPath);
  refreshLibRow(item.path);
  await startLibraryAudio(item, mySeq, shouldStream(item));
}

/** Pending while tags are being written, so a broken stream is not reopened in the middle of it. */
let libFileEdit: Promise<void> = Promise.resolve();
function beginLibFileEdit(): () => void {
  let done!: () => void;
  libFileEdit = new Promise((res) => { done = res; });
  return done;
}

let libMediaKey = "";
function setLibraryMediaMetadata(item: LibraryTrack) {
  libMediaKey = libCoverKey(item);
  setMediaMetadata(item.title, item.artist, item.album, getLibraryCover(item));
}

async function startLibraryAudio(item: LibraryTrack, mySeq: number, streamed: boolean, startSec = 0, autoplay = true) {
  const isStale = () => mySeq !== libPlaySeq || playingLibPath !== item.path;
  let audio: HTMLAudioElement | null = null;
  try {
    if (streamed) {
      audio = createStreamedAudio(item);
      libStreamUrl = localStreamUrl(item);
      const el = audio;
      audio.onerror = async () => {
        await libFileEdit;
        // The path may have changed by a rename since this track was started
        if (libAudio === el && playingLibPath) reopenLibraryAudio({ ...item, path: playingLibPath }, false);
      };
    } else {
      const buf = await invoke<ArrayBuffer>("read_local_audio", { path: item.path });
      if (isStale()) return;
      libAudioUrl = createAudioBlobUrl(buf, item.ext);
      audio = new Audio(libAudioUrl);
    }
    const el = audio;
    el.volume = Math.pow(globalVolume, 2.2);
    attachAudioToVisualizer(el);
    el.onloadedmetadata = () => {
      miniTimeDur.textContent = formatSec(el.duration || item.durationSec);
    };
    el.ontimeupdate = () => {
      if (!isLibScrubbing && el.duration > 0) {
        miniProgressFill.style.width = `${(el.currentTime / el.duration) * 100}%`;
        miniTimeCur.textContent = formatSec(el.currentTime);
        miniTimeDur.textContent = formatSec(el.duration);
      }
    };
    el.onended = () => {
      playAdjacentLibraryTrack(1, true);
    };
    libAudio = el;
    bindMediaSession("library", el, () => setLibraryMediaMetadata(item));
    if (startSec > 0) el.currentTime = startSec;
    if (autoplay) await el.play();
    syncMiniPlayerUI();
  } catch (err) {
    // Replaced by a newer player, paused before it started, or already handled by onerror above
    if (isStale() || (audio && libAudio !== audio) || (streamed && audio?.error)) return;
    if (err instanceof DOMException && err.name === "AbortError") return;
    releaseMediaSession("library");
    showToast(`Playback error: ${err}`, { type: "error" });
  }
}

/** Continue the current track from the same position on a fresh source. */
function reopenLibraryAudio(item: LibraryTrack, streamed: boolean) {
  if (!libAudio) return;
  const startSec = libAudio.currentTime;
  const autoplay = !libAudio.paused;
  stopLibraryAudio(true);
  startLibraryAudio(item, libPlaySeq, streamed, startSec, autoplay);
}

/** After a library refresh: follow changes of the playing file (tags, external edits). */
function syncPlayingLibraryTrack() {
  const item = playingLibPath ? libraryTracks.find((t) => t.path === playingLibPath) : undefined;
  if (!item || !libAudio) return;
  if (mediaOwner === "library" && libMediaKey !== libCoverKey(item)) setLibraryMediaMetadata(item);
  if (libStreamUrl && libStreamUrl !== localStreamUrl(item)) reopenLibraryAudio(item, shouldStream(item));
}

const CLEAN_TITLE_RE = /\s*[\(\[]\s*(official\s+(music\s+)?video|official\s+audio|official\s+lyric\s+video|official\s+visualizer|music\s+video|lyric\s+video|lyrics|visualizer|full\s+audio|audio|video|hd|hq|4k|8k|1080p|explicit|clean\s+version|original\s+mix)\s*[\)\]]/gi;
function cleanMusicTitleClient(raw: string): string {
  return raw.replace(CLEAN_TITLE_RE, "").replace(/\s{2,}/g, " ").trim().replace(/[-|·]+$/, "").trim();
}

/** Lowercase text without accents, so "Żółw" and "zolw" compare equal. */
function foldText(s: string): string {
  return s.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/ł/g, "l").trim();
}

const DUP_MAX_LENGTH_DIFF_SEC = 3;

/** Path -> duplicate group. Same title, artist and length: a trimmed copy or another version is not a duplicate. */
function computeLibraryDuplicateGroups(): Map<string, string> {
  const byName = new Map<string, LibraryTrack[]>();
  for (const it of libraryTracks) {
    if (it.durationSec <= 0) continue; // unknown length: nothing to compare
    const key = `${foldText(cleanMusicTitleClient(it.title))}|${foldText(it.artist)}`;
    const arr = byName.get(key);
    if (arr) arr.push(it);
    else byName.set(key, [it]);
  }
  const groups = new Map<string, string>();
  byName.forEach((items, key) => {
    if (items.length < 2) return;
    items.sort((a, b) => a.durationSec - b.durationSec);
    for (let i = 0; i < items.length; ) {
      let end = i + 1;
      while (end < items.length && items[end].durationSec - items[i].durationSec <= DUP_MAX_LENGTH_DIFF_SEC) end++;
      if (end - i > 1) {
        for (const it of items.slice(i, end)) groups.set(it.path, `${key}|${items[i].durationSec}`);
      }
      i = end;
    }
  });
  return groups;
}

/** Copies made on purpose with Trim or Normalize are never marked for deletion automatically. */
const isPhazmoCopy = (it: LibraryTrack) => /\((trimmed|-14 LUFS)( \d+)?\)\.[^.]+$/i.test(it.filename);

/** Move files to the Recycle Bin; asks before a permanent delete when the drive has no bin. */
async function deleteLibraryFiles(paths: string[]) {
  let deleted = 0;
  const failed: string[] = [];
  const noBin: string[] = [];
  const remove = async (path: string, permanent: boolean) => {
    if (playingLibPath === path) stopLibraryAudio();
    closeModalsForDeletedPath(path);
    try {
      await invoke("delete_library_file", { path, permanent });
      deleted++;
      selectedLibPaths.delete(path);
    } catch (err) {
      if (err === "NO_RECYCLE_BIN") noBin.push(path);
      else failed.push(String(err));
    }
  };
  for (const p of paths) await remove(p, false);
  const recycled = deleted;
  if (noBin.length > 0 && (await confirmDialog({
    title: "Delete Permanently?",
    detail: `This drive has no Recycle Bin. Permanently delete ${noBin.length} ${noBin.length === 1 ? "file" : "files"}? This cannot be undone.`,
    confirmLabel: "Delete Permanently",
    danger: true,
  }))) {
    for (const p of noBin.splice(0)) await remove(p, true);
  }
  const files = (n: number) => `${n} ${n === 1 ? "file" : "files"}`;
  if (failed.length > 0) showToast(`Deleted ${files(deleted)}, ${failed.length} failed: ${failed[0]}`, { type: "error" });
  else if (deleted > 0) showToast(deleted === recycled ? `Moved ${files(deleted)} to Recycle Bin` : `Deleted ${files(deleted)}`);
  await refreshLibrary();
}

async function openTagsModal(item: LibraryTrack) {
  editingTagsPath = item.path;
  editingTagsCustomCover = null;
  const dotIdx = item.filename.lastIndexOf(".");
  const stem = dotIdx > 0 ? item.filename.slice(0, dotIdx) : item.filename;
  const extStr = dotIdx > 0 ? item.filename.slice(dotIdx) : (item.ext ? `.${item.ext}` : "");
  tagsFilename.value = stem;
  tagsFilenameExt.textContent = extStr;
  tagsFileSub.textContent = `${item.filename} · lossless in-place update`;
  tagsTitle.value = item.title;
  tagsArtist.value = item.artist;
  tagsAlbum.value = "";
  tagsYear.value = "";
  tagsArt.src = "";
  tagsModal.classList.remove("hidden");
  try {
    const loaded = await invoke<EditableFileTags>("read_file_tags", { path: item.path });
    if (editingTagsPath !== item.path) return;
    tagsTitle.value = loaded.title;
    tagsArtist.value = loaded.artist;
    tagsAlbum.value = loaded.album;
    tagsYear.value = loaded.year ? String(loaded.year) : "";
    if (loaded.artworkDataUrl) tagsArt.src = loaded.artworkDataUrl;
  } catch (err) {
    showToast(`Read tags failed: ${err}`);
  }
}

let harmonicFilterKey: string | null = null;
const pillHarmonic = $<HTMLButtonElement>("pill-harmonic");
const btnBulkBpm = $<HTMLButtonElement>("btn-bulk-bpm");
const btnExportPlaylist = $<HTMLButtonElement>("btn-export-playlist");
const libCtxMenu = $<HTMLDivElement>("lib-ctx-menu");

function getHarmonicCompatibleKeys(camelot: string): Set<string> {
  const m = /^(\d{1,2})([AB])$/i.exec(camelot.trim());
  if (!m) return new Set([camelot.trim().toUpperCase()]);
  const num = Math.max(1, Math.min(12, parseInt(m[1], 10)));
  const letter = m[2].toUpperCase();
  const prev = num === 1 ? 12 : num - 1;
  const next = num === 12 ? 1 : num + 1;
  const rel = letter === "A" ? "B" : "A";
  return new Set([`${num}${letter}`, `${prev}${letter}`, `${next}${letter}`, `${num}${rel}`]);
}

function closeLibCtxMenu() {
  libCtxMenu.classList.add("hidden");
  libCtxMenu.innerHTML = "";
}

const SOURCE_SITES = [
  "soundcloud.com", "snd.sc", "spotify.com", "youtube.com", "youtu.be", "bandcamp.com", "apple.com",
  "tidal.com", "deezer.com", "mixcloud.com", "tiktok.com", "vimeo.com", "twitch.tv",
];
/** The comment tag may come from any program, so only pages of known music services are opened. */
function isKnownSourceLink(link: string): boolean {
  try {
    const url = new URL(link);
    return /^https?:$/.test(url.protocol) && SOURCE_SITES.some((d) => url.hostname === d || url.hostname.endsWith(`.${d}`));
  } catch {
    return false;
  }
}

async function openReplaceAudio(item: LibraryTrack) {
  const currentUrl = await invoke<string | null>("read_audio_source", { path: item.path }).catch(() => null);
  openSourcePicker({
    query: `${item.artist} ${item.title}`.trim(),
    wantedSec: item.durationSec,
    currentUrl,
    onPick: async (cand) => {
      const ok = await confirmDialog({
        title: "Replace Audio?",
        detail: `"${item.filename}" keeps its name, tags and cover. The old file goes to the Recycle Bin. Cue points and loops saved by DJ programs may not fit the new recording.`,
        confirmLabel: "Replace Audio",
      });
      if (!ok) return;
      try {
        await replaceFileAudio(item.path, cand, `${item.artist}|||${item.title}|||`, currentUrl && isYouTubeUrl(currentUrl) ? currentUrl : null, false);
      } catch (err) {
        showToast(`Audio was not replaced: ${err}`, { type: "error" });
      }
    },
  });
}

let libCtxSeq = 0;
async function openLibCtxMenu(e: MouseEvent, item: LibraryTrack) {
  e.preventDefault();
  e.stopPropagation();
  closeLibCtxMenu();
  const seq = ++libCtxSeq;
  // Reading the tag takes a few ms; a slow drive must not hold the menu back
  const link = await Promise.race([
    invoke<string | null>("read_source_link", { path: item.path }).catch(() => null),
    new Promise<null>((r) => window.setTimeout(() => r(null), 250)),
  ]);
  if (seq !== libCtxSeq) return;
  const source = link && isKnownSourceLink(link) ? link : null;
  const isPlaying = playingLibPath === item.path && libAudio !== null && !libAudio.paused;
  const entries: ({ sep: true } | { label: string; danger?: boolean; run: () => void })[] = [
    { label: isPlaying ? "Pause" : "Play", run: () => playLibraryTrack(item) },
    { label: "Edit Tags (Lossless)", run: () => openTagsModal(item) },
    { label: "Auto-ID Track (Fingerprint)", run: async () => { await openTagsModal(item); document.getElementById("btn-tags-autoid")?.click(); } },
    { label: "Quick Trim Audio", run: () => openLibraryTrimModal(item) },
    { label: "Mini-Spek & LUFS", run: () => openSpekModal(item.title, item.path) },
    { label: "Analyze BPM & Key", run: async () => {
      try {
        const res = await invoke<{ bpm: number; key: string; camelot: string }>("analyze_bpm_key", { path: item.path, trackId: null, writeTags: true });
        bpmKeyCache.set(item.path, res);
        item.bpm = Math.round(res.bpm);
        item.initialKey = `${res.camelot} (${res.key})`;
        refreshLibRowMusical(item.path);
        showToast(`${item.title}: ${Math.round(res.bpm)} BPM · ${res.camelot} (${res.key})`, { type: "ok" });
      } catch (err) { showToast(`BPM error: ${err}`, { type: "error" }); }
    }},
    ...(source
      ? [
          { sep: true as const },
          { label: "Open Original", run: () => { invoke("open_external_url", { url: source }).catch((err) => showToast(String(err), { type: "error" })); } },
          { label: "Get Again…", run: () => {
            switchTab("home");
            urlInput.value = source;
            btnUrlClear.classList.remove("hidden");
            handleResolve();
          } },
        ]
      : []),
    ...(["mp3", "m4a", "flac", "opus", "ogg", "wav"].includes(item.ext)
      ? [{ label: "Replace Audio…", run: () => openReplaceAudio(item) }]
      : []),
    { sep: true },
    { label: "Reveal in Explorer", run: () => { invoke("reveal_in_explorer", { path: item.path }).catch(() => {}); } },
    { label: "Delete File", danger: true, run: async () => {
      if (!(await confirmDialog({ title: "Delete File?", detail: `Move "${item.filename}" to the Recycle Bin?`, confirmLabel: "Move to Recycle Bin", danger: true }))) return;
      await deleteLibraryFiles([item.path]);
    }},
  ];
  for (const ent of entries) {
    if ("sep" in ent) {
      const sep = document.createElement("div");
      sep.className = "lib-ctx-sep";
      libCtxMenu.appendChild(sep);
      continue;
    }
    const b = document.createElement("button");
    b.type = "button";
    b.className = `dm-select-opt${ent.danger ? " danger" : ""}`;
    b.textContent = ent.label;
    b.addEventListener("click", () => { closeLibCtxMenu(); ent.run(); });
    libCtxMenu.appendChild(b);
  }
  libCtxMenu.classList.remove("hidden");
  const mw = libCtxMenu.offsetWidth || 190;
  const mh = libCtxMenu.offsetHeight || 260;
  const left = Math.min(window.innerWidth - mw - 10, Math.max(8, e.clientX));
  const top = Math.min(window.innerHeight - mh - 10, Math.max(8, e.clientY));
  libCtxMenu.style.left = `${left}px`;
  libCtxMenu.style.top = `${top}px`;
}

/** Selected files that the current search or filter does not show. */
function countHiddenSelected(): number {
  const visible = new Set(renderedLibPaths);
  let n = 0;
  selectedLibPaths.forEach((p) => { if (!visible.has(p)) n++; });
  return n;
}

/** Bulk Normalize or BPM analysis in progress; `stop` ends it after the files already started. */
let libBulkJob: { stop: boolean } | null = null;

function setLibBulkJob(job: { stop: boolean } | null) {
  libBulkJob = job;
  [btnKeepBest, btnBulkBpm, btnBulkConvert, btnBulkNormalize, btnBulkDelete].forEach((b) => { b.disabled = job !== null; });
  btnBulkClear.disabled = false;
  btnBulkClear.textContent = job ? "Stop" : "Clear Selection";
}
function beginLibBulkJob(): { stop: boolean } {
  const job = { stop: false };
  setLibBulkJob(job);
  return job;
}
const endLibBulkJob = () => {
  setLibBulkJob(null);
  syncLibrarySelection();
};

function syncLibraryBulkBar(dupTrackCount: number) {
  // Prune any paths no longer in current folder
  const existing = new Set(libraryTracks.map((t) => t.path));
  for (const p of Array.from(selectedLibPaths)) {
    if (!existing.has(p)) selectedLibPaths.delete(p);
  }
  const selCount = selectedLibPaths.size;
  const showKeepBest = dupTrackCount > 0 && (libFilterExt === "dups" || selCount > 0);
  const inDups = libFilterExt === "dups" && dupTrackCount > 0;
  const showBar = selCount > 0 || inDups || libBulkJob !== null;
  libBulkBar.classList.toggle("hidden", !showBar);
  // Floats over the list so rows never move under the cursor; in DUPS it is always there, on top
  libBulkBar.classList.toggle("is-floating", !inDups);
  document.body.classList.toggle("has-lib-bulk", showBar && !inDups && currentTab === "library");
  const hiddenCount = countHiddenSelected();
  libBulkCount.textContent =
    selCount > 0
      ? `${selCount} selected${hiddenCount > 0 ? ` · ${hiddenCount} hidden` : ""}`
      : `${dupTrackCount} duplicate files`;
  btnKeepBest.classList.toggle("hidden", !showKeepBest);
  btnBulkBpm.classList.toggle("hidden", selCount === 0);
  btnBulkConvert.classList.toggle("hidden", selCount === 0);
  btnBulkNormalize.classList.toggle("hidden", selCount === 0);
  btnBulkDelete.classList.toggle("hidden", selCount === 0);
  btnBulkDelete.textContent = `Delete Selected (${selCount})`;
  btnBulkClear.classList.toggle("hidden", selCount === 0 && libBulkJob === null);
}

function qualityRankForTrack(it: LibraryTrack): number {
  const e = it.ext.toLowerCase();
  if (e === "flac") return 5;
  if (e === "wav") return 4;
  if (e === "m4a") return 3;
  if (e === "opus") return 2;
  if (e === "mp3") return 1;
  return 0;
}

function selectLowerQualityDuplicates() {
  const groups = new Map<string, LibraryTrack[]>();
  const { dupGroups } = getLibraryDuplicatesCached();
  for (const it of libraryTracks) {
    const key = dupGroups.get(it.path);
    if (!key) continue;
    const arr = groups.get(key) || [];
    arr.push(it);
    groups.set(key, arr);
  }
  selectedLibPaths.clear();
  let marked = 0;
  groups.forEach((items) => {
    if (items.length < 2) return;
    const sorted = [...items].sort((a, b) => {
      const qr = qualityRankForTrack(b) - qualityRankForTrack(a);
      if (qr !== 0) return qr;
      return b.sizeBytes - a.sizeBytes;
    });
    // Keep sorted[0] (highest quality / largest), mark the rest for deletion
    for (let i = 1; i < sorted.length; i++) {
      if (isPhazmoCopy(sorted[i])) continue;
      selectedLibPaths.add(sorted[i].path);
      marked++;
    }
  });
  syncLibrarySelection();
  showToast(marked > 0 ? `Selected ${marked} lower-quality duplicate${marked === 1 ? "" : "s"}` : "No duplicates found");
}

let cachedLibDupGroups: Map<string, string> | null = null;

function getLibraryDuplicatesCached(): { dupGroups: Map<string, string>; dupTrackCount: number } {
  cachedLibDupGroups ??= computeLibraryDuplicateGroups();
  return { dupGroups: cachedLibDupGroups, dupTrackCount: cachedLibDupGroups.size };
}

// Rows are appended in chunks while scrolling, so big folders open and refresh quickly
const LIB_CHUNK = 120;
let libRowsShown = LIB_CHUNK;
let libViewKey = "";
let appendLibRows: (() => void) | null = null;
let hasMoreLibRows = false;
let buildLibRow: ((item: LibraryTrack, rowIdx: number) => HTMLElement) | null = null;
const libRowEls = new Map<string, { row: HTMLElement; item: LibraryTrack; rowIdx: number }>();

/** Rebuild one visible row after its state changed; the rest of the list stays as it is. */
function refreshLibRow(path: string) {
  const old = libRowEls.get(path);
  if (!old || !buildLibRow) return;
  const wasLast = old.row === libListEl.lastElementChild;
  libRowObserver.unobserve(old.row);
  const row = buildLibRow(old.item, old.rowIdx);
  old.row.replaceWith(row);
  if (wasLast && hasMoreLibRows) libRowObserver.observe(row);
}

/** New BPM or key: sorting and filters may depend on it, otherwise one row is enough. */
function refreshLibRowMusical(path: string) {
  if (harmonicFilterKey || libSortBy === "bpm" || libSortBy === "key" || libSearchInput.value.trim() || !libListEl.classList.contains("has-musical")) {
    renderLibraryList();
  } else refreshLibRow(path);
}

/** Show the current selection on the rows and in the bulk bar. */
function syncLibrarySelection() {
  libRowEls.forEach(({ row }, path) => {
    const selected = selectedLibPaths.has(path);
    if (row.classList.contains("is-selected") === selected) return;
    row.classList.toggle("is-selected", selected);
    const cb = row.querySelector<HTMLInputElement>(".lib-select-cb input");
    if (cb) cb.checked = selected;
  });
  syncLibraryBulkBar(getLibraryDuplicatesCached().dupTrackCount);
}

/** Scroll to a track of the current list and flash it. False when the list does not show it. */
function locateLibraryRow(path: string): boolean {
  const idx = renderedLibPaths.indexOf(path);
  if (idx < 0) return false;
  if (!libRowEls.has(path)) {
    libRowsShown = idx + LIB_CHUNK;
    renderLibraryList();
  }
  const el = libRowEls.get(path)?.row;
  if (!el) return false;
  el.scrollIntoView({ behavior: "smooth", block: "center" });
  el.classList.add("setting-row-flash");
  window.setTimeout(() => el.classList.remove("setting-row-flash"), 900);
  return true;
}

function clearLibraryFilters() {
  libSearchInput.value = "";
  harmonicFilterKey = null;
  libFilterExt = "all";
  document.querySelectorAll<HTMLButtonElement>(".filter-pill").forEach((p) => p.classList.toggle("active", p.dataset.ext === "all"));
}
const libCoverTargets = new WeakMap<Element, LibraryTrack>();
const libRowObserver = new IntersectionObserver(
  (entries) => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      libRowObserver.unobserve(entry.target);
      const item = libCoverTargets.get(entry.target);
      if (!item) {
        appendLibRows?.();
        continue;
      }
      const placeholder = entry.target;
      getLibraryCover(item).then((cover) => {
        if (!cover || !placeholder.isConnected) return;
        placeholder.replaceWith(createLibArt(cover));
      });
    }
  },
  { root: viewLibrary.querySelector(".tab-scroll"), rootMargin: "600px 0px" }
);

/** " · Folder" for tracks from a subfolder of the open one. */
function subfolderLabel(item: LibraryTrack): string {
  if (!libSubfolders) return "";
  const dir = item.path.slice(0, -item.filename.length - 1);
  return dir.length > libCurrentDir.length + 1 ? ` · ${dir.slice(dir.lastIndexOf("\\") + 1)}` : "";
}

/** Ascending by a number; tracks without a value (Infinity) go last. */
function sortLibraryBy(tracks: LibraryTrack[], value: (t: LibraryTrack) => number): LibraryTrack[] {
  return tracks
    .map((t) => ({ t, v: value(t) }))
    .sort((a, b) => (a.v === b.v ? a.t.title.localeCompare(b.t.title) : a.v - b.v))
    .map(({ t }) => t);
}

function renderLibraryList() {
  libCountEl.textContent = String(libraryTracks.length);
  libRowObserver.disconnect();
  libListEl.innerHTML = "";
  libRowEls.clear();
  hasMoreLibRows = false;
  const { dupGroups, dupTrackCount } = getLibraryDuplicatesCached();
  libDupCount.textContent = String(dupTrackCount);
  pillDups.classList.toggle("hidden", dupTrackCount === 0);
  if (libFilterExt === "dups" && dupTrackCount === 0) {
    libFilterExt = "all";
    document.querySelectorAll<HTMLButtonElement>(".filter-pill").forEach((p) => p.classList.toggle("active", p.dataset.ext === "all"));
  }

  const compatibleKeys = harmonicFilterKey ? getHarmonicCompatibleKeys(harmonicFilterKey) : null;
  if (harmonicFilterKey && compatibleKeys) {
    pillHarmonic.textContent = `Harmonic ${harmonicFilterKey} (${Array.from(compatibleKeys).join("·")}) ×`;
    pillHarmonic.classList.remove("hidden");
  } else {
    pillHarmonic.classList.add("hidden");
  }

  const q = foldText(libSearchInput.value);
  const matchingFolders =
    libFilterExt === "all" && !harmonicFilterKey
      ? libraryFolders.filter((f) => !q || foldText(f.name).includes(q))
      : [];
  let filtered = libraryTracks.filter((it) => {
    if (libFilterExt === "dups") {
      if (!dupGroups.has(it.path)) return false;
    } else if (libFilterExt !== "all" && it.ext.toLowerCase() !== libFilterExt) {
      return false;
    }
    if (compatibleKeys) {
      const cached = bpmKeyCache.get(it.path);
      const rawKey = it.initialKey || (cached ? cached.camelot : "");
      const cam = parseCamelotLabel(rawKey).camelot;
      if (!cam || !compatibleKeys.has(cam)) return false;
    }
    if (q) {
      const cached = bpmKeyCache.get(it.path);
      const keyStr = (it.initialKey || (cached ? `${cached.camelot} ${cached.key}` : "")).toLowerCase();
      const bpmStr = String(it.bpm || (cached ? Math.round(cached.bpm) : ""));
      if (
        !foldText(it.title).includes(q) &&
        !foldText(it.artist).includes(q) &&
        !foldText(it.album ?? "").includes(q) &&
        !keyStr.includes(q) &&
        !(bpmStr && bpmStr.includes(q))
      ) {
        return false;
      }
    }
    return true;
  });

  if (libFilterExt === "dups") {
    // Group duplicates together cleanly by title|artist, best quality first
    filtered = [...filtered].sort((a, b) => {
      const ka = dupGroups.get(a.path) ?? "";
      const kb = dupGroups.get(b.path) ?? "";
      if (ka !== kb) return ka.localeCompare(kb);
      const qr = qualityRankForTrack(b) - qualityRankForTrack(a);
      return qr !== 0 ? qr : b.sizeBytes - a.sizeBytes;
    });
  } else if (libSortBy === "name") {
    filtered = [...filtered].sort((a, b) => a.title.localeCompare(b.title));
  } else if (libSortBy === "artist") {
    filtered = [...filtered].sort((a, b) => a.artist.localeCompare(b.artist) || a.title.localeCompare(b.title));
  } else if (libSortBy === "bpm") {
    const bpm = (t: LibraryTrack) => t.bpm || bpmKeyCache.get(t.path)?.bpm || Infinity;
    filtered = sortLibraryBy(filtered, bpm);
  } else if (libSortBy === "key") {
    // Camelot wheel order: 1A, 1B, 2A…
    filtered = sortLibraryBy(filtered, (t) => {
      const cam = parseCamelotLabel(t.initialKey || bpmKeyCache.get(t.path)?.camelot || "").camelot;
      return cam ? parseInt(cam, 10) * 2 + (cam.endsWith("B") ? 1 : 0) : Infinity;
    });
  } else if (libSortBy === "size") {
    filtered = [...filtered].sort((a, b) => b.sizeBytes - a.sizeBytes);
  } else {
    filtered = [...filtered].sort((a, b) => b.modifiedMs - a.modifiedMs);
  }

  renderedLibPaths = filtered.map((t) => t.path);
  // BPM and Key get their own columns as soon as one track of the list has them
  libListEl.classList.toggle(
    "has-musical",
    config?.autoBpmKey !== false && filtered.some((t) => t.bpm || t.initialKey || bpmKeyCache.has(t.path))
  );
  syncLibraryBulkBar(dupTrackCount);

  if (filtered.length === 0 && matchingFolders.length === 0) {
    if (libLoadError) {
      libListEl.innerHTML = `<div class="lib-empty"></div>`;
      (libListEl.firstElementChild as HTMLElement).textContent = `Can't read this folder: ${libLoadError}`;
      return;
    }
    libListEl.innerHTML = `<div class="lib-empty">${q || libFilterExt !== "all" ? "No matching tracks or folders." : "This folder is empty."}</div>`;
    return;
  }

  // Render subfolders first so playlists/albums are neatly grouped and browsable
  matchingFolders.forEach((folder) => {
    const frow = document.createElement("div");
    frow.className = "lib-folder-item";
    frow.title = `Open folder: ${folder.name}`;
    frow.addEventListener("click", () => {
      libCurrentDir = folder.path;
      libSearchInput.value = "";
      selectedLibPaths.clear();
      refreshLibrary();
    });

    const ficon = document.createElement("div");
    ficon.className = "lib-folder-icon";
    ficon.innerHTML = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"></path></svg>`;

    const fmeta = document.createElement("div");
    fmeta.className = "lib-item-meta";
    const ftitle = document.createElement("div");
    ftitle.className = "lib-item-title";
    ftitle.textContent = folder.name;
    const fsub = document.createElement("div");
    fsub.className = "lib-item-sub";
    fsub.textContent = `${folder.trackCount} ${folder.trackCount === 1 ? "track" : "tracks"} · Folder`;
    fmeta.append(ftitle, fsub);

    const chev = document.createElement("span");
    chev.className = "lib-folder-chevron";
    chev.textContent = "›";

    frow.append(ficon, fmeta, chev);
    libListEl.appendChild(frow);
  });

  // Keep the scrolled depth when only row state changed; start over for a different view
  const viewKey = [libCurrentDir, libSubfolders, libFilterExt, libSortBy, harmonicFilterKey, q].join("|");
  if (viewKey !== libViewKey) {
    libViewKey = viewKey;
    libRowsShown = LIB_CHUNK;
  }

  let lastDupGroupKey = "";
  const appendRow = (item: LibraryTrack, rowIdx: number) => {
    const dupKey = dupGroups.get(item.path);
    if (libFilterExt === "dups" && dupKey && dupKey !== lastDupGroupKey) {
      lastDupGroupKey = dupKey;
      const groupHead = document.createElement("div");
      groupHead.className = "lib-dup-group-head";
      groupHead.innerHTML = `<span></span><span>DUPLICATE GROUP</span>`;
      (groupHead.firstElementChild as HTMLElement).textContent = `${item.title}${item.artist ? ` — ${item.artist}` : ""}`;
      libListEl.appendChild(groupHead);
    }
    libListEl.appendChild(buildRow(item, rowIdx));
  };

  const buildRow = (item: LibraryTrack, rowIdx: number): HTMLElement => {
    const dupKey = dupGroups.get(item.path);
    const isSelected = selectedLibPaths.has(item.path);
    const row = document.createElement("div");
    row.className = `lib-item${playingLibPath === item.path ? " playing" : ""}${isSelected ? " is-selected" : ""}`;
    row.draggable = true;
    row.title = "Click to play · Shift+Click checkbox for range select · Drag out to DAW/Desktop";
    row.addEventListener("dragstart", (e) => {
      e.preventDefault();
      draggingLibraryPath = item.path;
      invoke("start_file_drag", { path: item.path })
        .catch(() => {})
        .finally(() => { window.setTimeout(() => { draggingLibraryPath = null; }, 400); });
    });
    row.addEventListener("click", () => playLibraryTrack(item));
    row.addEventListener("contextmenu", (e) => openLibCtxMenu(e, item));

    // Multi-select checkbox with Shift+Click range support
    const cbWrap = document.createElement("label");
    cbWrap.className = "check-row lib-select-cb";
    const cb = document.createElement("input");
    cb.type = "checkbox";
    cb.checked = isSelected;
    const cbBox = document.createElement("span");
    cbBox.className = "check-box";
    cbWrap.addEventListener("click", (e) => {
      e.stopPropagation();
      e.preventDefault();
      const willSelect = !selectedLibPaths.has(item.path);
      if (e.shiftKey && lastClickedLibIdx !== null) {
        const lo = Math.min(lastClickedLibIdx, rowIdx);
        const hi = Math.max(lastClickedLibIdx, rowIdx);
        for (let i = lo; i <= hi; i++) {
          const p = renderedLibPaths[i];
          if (p) {
            if (willSelect) selectedLibPaths.add(p);
            else selectedLibPaths.delete(p);
          }
        }
      } else {
        if (willSelect) selectedLibPaths.add(item.path);
        else selectedLibPaths.delete(item.path);
      }
      lastClickedLibIdx = rowIdx;
      syncLibrarySelection();
    });
    cbWrap.append(cb, cbBox);
    row.appendChild(cbWrap);

    const artWrap = document.createElement("div");
    artWrap.className = "lib-art-wrap";
    const knownCover = libCoverCache.get(libCoverKey(item))?.url;
    if (knownCover) {
      artWrap.appendChild(createLibArt(knownCover));
    } else {
      const ph = document.createElement("div");
      ph.className = "lib-art-placeholder";
      ph.innerHTML = NOTE_ICON;
      artWrap.appendChild(ph);
      libCoverTargets.set(ph, item);
      libRowObserver.observe(ph);
    }
    if (playingLibPath === item.path) {
      const eq = document.createElement("div");
      eq.className = `lib-eq-overlay${!libAudio || libAudio.paused ? " is-paused" : ""}`;
      eq.innerHTML = "<span></span><span></span><span></span>";
      artWrap.appendChild(eq);
    }
    row.appendChild(artWrap);

    const meta = document.createElement("div"); meta.className = "lib-item-meta";
    const t = document.createElement("div"); t.className = "lib-item-title"; t.textContent = item.title;
    if (dupKey) {
      const tag = document.createElement("span");
      tag.className = "lib-dup-tag";
      tag.textContent = "DUP";
      t.appendChild(tag);
    }
    const sizeMb = (item.sizeBytes / (1024 * 1024)).toFixed(1);
    const sub = document.createElement("div"); sub.className = "lib-item-sub";
    sub.textContent = `${item.artist || item.ext.toUpperCase()}${item.durationSec > 0 ? ` · ${formatSec(item.durationSec)}` : ""} · ${item.ext.toUpperCase()} · ${sizeMb} MB${subfolderLabel(item)}`;
    meta.append(t, sub);

    const actions = document.createElement("div");
    actions.className = "lib-row-actions";

    const cachedBpm = bpmKeyCache.get(item.path);
    const showMusical = config?.autoBpmKey !== false;
    const displayBpm = showMusical ? (item.bpm ?? (cachedBpm ? Math.round(cachedBpm.bpm) : undefined)) : undefined;
    const displayKeyRaw = showMusical ? (item.initialKey ?? (cachedBpm ? `${cachedBpm.camelot} (${cachedBpm.key})` : undefined)) : undefined;

    const musicalTags = document.createElement("div");
    musicalTags.className = "lib-musical-tags";
    const bpmSlot = document.createElement("span");
    const keySlot = document.createElement("span");
    musicalTags.append(bpmSlot, keySlot);
    if (displayBpm) {
      const bpmPill = document.createElement("span");
      bpmPill.className = "musical-pill";
      applyPillPalette(bpmPill, getBpmPalette(displayBpm));
      bpmPill.textContent = `${displayBpm} BPM`;
      bpmPill.title = `Tempo: ${displayBpm} BPM`;
      bpmSlot.appendChild(bpmPill);
    }
    if (displayKeyRaw) {
      const parsedKey = parseCamelotLabel(displayKeyRaw);
      const keyPill = document.createElement("button");
      keyPill.type = "button";
      keyPill.className = "bpm-badge";
      applyPillPalette(keyPill, getCamelotPalette(parsedKey.camelot));
      keyPill.textContent = parsedKey.shortLabel;
      keyPill.title = `Key: ${displayKeyRaw} · click for Harmonic Mix Match`;
      keyPill.addEventListener("click", (e) => {
        e.stopPropagation();
        if (parsedKey.camelot) {
          harmonicFilterKey = harmonicFilterKey === parsedKey.camelot ? null : parsedKey.camelot;
          renderLibraryList();
        } else {
          libSearchInput.value = displayKeyRaw;
          renderLibraryList();
        }
      });
      keySlot.appendChild(keyPill);
    }

    const btnTags = document.createElement("button");
    btnTags.type = "button"; btnTags.className = "lib-action-btn"; btnTags.textContent = "Tags";
    btnTags.title = "Edit metadata & cover art (lossless)";
    btnTags.addEventListener("click", (e) => { e.stopPropagation(); openTagsModal(item); });

    const btnTrim = document.createElement("button");
    btnTrim.type = "button"; btnTrim.className = "lib-action-btn"; btnTrim.textContent = "Trim";
    btnTrim.title = "Quick trim audio file";
    btnTrim.addEventListener("click", (e) => { e.stopPropagation(); openLibraryTrimModal(item); });

    const btnBpm = document.createElement("button");
    btnBpm.type = "button";
    btnBpm.className = "lib-action-btn";
    btnBpm.textContent = "BPM";
    btnBpm.title = "Analyze BPM & Camelot Key (writes TBPM/TKEY tags)";
    if (!showMusical || (displayBpm && displayKeyRaw)) btnBpm.classList.add("hidden");
    btnBpm.addEventListener("click", async (e) => {
      e.stopPropagation();
      btnBpm.disabled = true;
      btnBpm.textContent = "…";
      try {
        const res = await invoke<{ bpm: number; key: string; camelot: string }>("analyze_bpm_key", {
          path: item.path,
          trackId: null,
          writeTags: true,
        });
        bpmKeyCache.set(item.path, res);
        item.bpm = Math.round(res.bpm);
        item.initialKey = `${res.camelot} (${res.key})`;
        refreshLibRowMusical(item.path);
        showToast(`${item.title}: ${Math.round(res.bpm)} BPM · ${res.key} (${res.camelot})`);
      } catch (err) {
        btnBpm.textContent = "BPM";
        showToast(`BPM error: ${err}`);
      } finally {
        btnBpm.disabled = false;
      }
    });

    const btnSpek = document.createElement("button");
    btnSpek.type = "button"; btnSpek.className = "lib-action-btn"; btnSpek.textContent = "Spek";
    btnSpek.title = "Inspect real frequency cutoff & spectrogram";
    btnSpek.addEventListener("click", (e) => { e.stopPropagation(); openSpekModal(item.title, item.path); });

    const btnRev = document.createElement("button");
    btnRev.type = "button"; btnRev.className = "lib-action-btn"; btnRev.textContent = "Folder";
    btnRev.title = "Reveal in Explorer";
    btnRev.addEventListener("click", (e) => { e.stopPropagation(); invoke("reveal_in_explorer", { path: item.path }).catch(() => {}); });

    const isConfirming = confirmingDeletePath === item.path;
    const btnDel = document.createElement("button");
    btnDel.type = "button";
    btnDel.className = `lib-action-btn danger${isConfirming ? " confirming" : ""}`;
    btnDel.textContent = isConfirming ? "Confirm?" : "Del";
    btnDel.title = "Move file to the Recycle Bin";
    btnDel.addEventListener("click", async (e) => {
      e.stopPropagation();
      if (confirmingDeletePath !== item.path) {
        const previous = confirmingDeletePath;
        confirmingDeletePath = item.path;
        if (previous) refreshLibRow(previous);
        refreshLibRow(item.path);
        return;
      }
      confirmingDeletePath = null;
      await deleteLibraryFiles([item.path]);
    });

    actions.append(btnBpm, btnTags, btnTrim, btnSpek, btnRev, btnDel);
    row.append(meta, musicalTags, actions);
    libRowEls.set(item.path, { row, item, rowIdx });
    return row;
  };
  buildLibRow = buildRow;

  let shown = 0;
  const appendUpTo = (count: number) => {
    const end = Math.min(count, filtered.length);
    for (; shown < end; shown++) appendRow(filtered[shown], shown);
    const last = libListEl.lastElementChild;
    hasMoreLibRows = shown < filtered.length;
    if (hasMoreLibRows && last) libRowObserver.observe(last);
  };
  appendLibRows = () => {
    libRowsShown = shown + LIB_CHUNK;
    appendUpTo(libRowsShown);
  };
  appendUpTo(libRowsShown);
}

function stopLibraryTrimAudio() {
  if (ltRafId !== null) { cancelAnimationFrame(ltRafId); ltRafId = null; }
  if (ltAudio) { ltAudio.pause(); ltAudio.src = ""; ltAudio = null; }
  if (ltAudioUrl) { URL.revokeObjectURL(ltAudioUrl); ltAudioUrl = null; }
  ltIconPlay.classList.remove("hidden");
  ltIconPause.classList.add("hidden");
}

function closeLibraryTrimModal() {
  stopLibraryTrimAudio();
  ltPath = null;
  trimModal.classList.add("hidden");
}

function drawLibraryTrimWave() {
  const rect = ltWaveWrap.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return;
  const dpr = window.devicePixelRatio || 1;
  const w = Math.round(rect.width * dpr);
  const h = Math.round(rect.height * dpr);
  if (ltWaveCanvas.width !== w || ltWaveCanvas.height !== h) {
    ltWaveCanvas.width = w; ltWaveCanvas.height = h;
  }
  const ctx = ltWaveCanvas.getContext("2d");
  if (!ctx) return;
  ctx.clearRect(0, 0, w, h);

  const bars = ltBars.length > 0 ? ltBars : Array(120).fill(32);
  const n = bars.length;
  const gap = Math.max(1, Math.round(1.5 * dpr));
  const bw = Math.max(1, (w - gap * (n - 1)) / n);
  const cur = ltScrubbing && ltScrubSec !== null ? ltScrubSec : ltAudio ? ltAudio.currentTime : ltStart;
  const dur = Math.max(0.1, ltDur);

  for (let i = 0; i < n; i++) {
    const tSec = ((i + 0.5) / n) * dur;
    const amp = Math.max(4, bars[i]) / 100;
    const bh = Math.max(2 * dpr, amp * h * 0.74);
    const x = i * (bw + gap);
    const y = (h - bh) / 2;
    if (tSec < ltStart || tSec > ltEnd) ctx.fillStyle = "rgba(255,255,255,0.10)";
    else if (tSec <= cur) ctx.fillStyle = "#e78a53";
    else ctx.fillStyle = "#5f8787";
    ctx.fillRect(x, y, bw, bh);
  }
  const px = Math.round((cur / dur) * w);
  ctx.fillStyle = "#f4f4f6";
  ctx.fillRect(px, 0, Math.max(1.5, 1.5 * dpr), h);

  ltHandleStart.style.left = `${(ltStart / dur) * 100}%`;
  ltHandleEnd.style.left = `${(ltEnd / dur) * 100}%`;
  ltStartLbl.textContent = formatSec(ltStart, true);
  ltEndLbl.textContent = formatSec(ltEnd, true);
  ltPlayhead.textContent = formatSec(cur, true);
  const clipLen = Math.max(0, ltEnd - ltStart);
  ltClipDuration.textContent = `Clip: ${formatSec(clipLen, true)}`;
  const cut = ltStart > 0.1 || ltEnd < dur - 0.1;
  ltSummary.textContent = cut ? `CUT ${formatSec(clipLen, true)}` : "";
}

function startLibraryTrimLoop() {
  if (ltRafId !== null) cancelAnimationFrame(ltRafId);
  const tick = () => {
    if (ltAudio && !ltAudio.paused) {
      if (ltAudio.currentTime >= ltEnd) {
        ltAudio.pause(); ltAudio.currentTime = ltStart;
        ltIconPlay.classList.remove("hidden"); ltIconPause.classList.add("hidden");
        drawLibraryTrimWave(); ltRafId = null; return;
      }
      drawLibraryTrimWave();
      ltRafId = requestAnimationFrame(tick);
    } else { ltRafId = null; }
  };
  ltRafId = requestAnimationFrame(tick);
}

let ltLoadSeq = 0;

async function openLibraryTrimModal(item: LibraryTrack) {
  const mySeq = ++ltLoadSeq;
  stopLibraryTrimAudio();
  ltPath = item.path;
  ltTitle.textContent = item.title;
  ltSub.textContent = `${item.filename} · preserves tags & cover art`;
  ltFadeIn.value = "0";
  ltFadeOut.value = "0";
  ltDur = Math.max(1, item.durationSec || 1);
  ltStart = 0;
  ltEnd = ltDur;
  ltBars = [];
  trimModal.classList.remove("hidden");
  requestAnimationFrame(drawLibraryTrimWave);

  try {
    let buf: ArrayBuffer | null = null;
    const readBuf = async () => (buf ??= await invoke<ArrayBuffer>("read_local_audio", { path: item.path }));
    const isStale = () => mySeq !== ltLoadSeq || ltPath !== item.path;
    const load = async (streamed: boolean): Promise<HTMLAudioElement | null> => {
      const blobUrl = streamed ? null : createAudioBlobUrl(await readBuf(), item.ext);
      const el = blobUrl ? new Audio(blobUrl) : createStreamedAudio(item);
      el.volume = Math.pow(globalVolume, 2.2);
      try {
        await new Promise<void>((res, rej) => {
          el.onloadedmetadata = () => res();
          el.onerror = () => rej(new Error("Audio load failed"));
        });
      } catch (e) {
        if (blobUrl) URL.revokeObjectURL(blobUrl);
        throw e;
      }
      if (isStale()) {
        el.src = "";
        if (blobUrl) URL.revokeObjectURL(blobUrl);
        return null;
      }
      ltAudioUrl = blobUrl;
      ltAudio = el;
      return el;
    };
    const audio = shouldStream(item) ? await load(true).catch(() => load(false)) : await load(false);
    if (!audio) return;
    if (!ltAudioUrl) {
      // The file changed under a running stream: continue from a Blob at the same position
      audio.onerror = async () => {
        if (ltAudio !== audio) return;
        const sec = audio.currentTime;
        const wasPlaying = !audio.paused;
        try {
          const el = await load(false);
          if (!el) return;
          el.currentTime = sec;
          if (wasPlaying) { await el.play(); startLibraryTrimLoop(); }
        } catch (err) {
          if (!isStale()) showToast(`Trim load failed: ${err}`);
        }
      };
    }
    if (audio.duration && Number.isFinite(audio.duration)) {
      ltDur = audio.duration;
      ltEnd = ltDur;
    }
    drawLibraryTrimWave();

    // Fast Rust waveform peaks (~70ms) with Web Audio fallback
    try {
      const rustPeaks = await invoke<number[]>("compute_waveform_peaks", { path: item.path, trackId: null });
      if (mySeq === ltLoadSeq && ltPath === item.path && rustPeaks.length > 0) {
        ltBars = rustPeaks;
        drawLibraryTrimWave();
        return;
      }
    } catch {}
    if (mySeq !== ltLoadSeq || ltPath !== item.path) return;

    let ac: AudioContext | null = null;
    try {
      ac = new AudioContext();
      const decoded = await ac.decodeAudioData((await readBuf()).slice(0));
      const ch = decoded.getChannelData(0);
      const totalBars = 140;
      const step = Math.max(1, Math.floor(ch.length / totalBars));
      const stride = Math.max(4, Math.floor(step / 48));
      const peaks: number[] = [];
      let maxP = 0.001;
      for (let i = 0; i < totalBars; i++) {
        let p = 0;
        const st = i * step, en = Math.min(ch.length, st + step);
        for (let j = st; j < en; j += stride) { const v = Math.abs(ch[j]); if (v > p) p = v; }
        peaks.push(p); if (p > maxP) maxP = p;
      }
      if (mySeq === ltLoadSeq && ltPath === item.path) {
        ltBars = peaks.map((p) => Math.round((p / maxP) * 100));
        drawLibraryTrimWave();
      }
    } finally {
      if (ac) await ac.close().catch(() => {});
    }
  } catch (err) {
    if (mySeq === ltLoadSeq) showToast(`Trim load failed: ${err}`);
  }
}

async function openOnboardingModal() {
  obFolder.value = folderInput.value;
  obSelectedFmt = (selectFormat.value as AudioFormat) || "m4a";
  obSelectedQ = (selectQuality.value as AudioQuality) || "best";
  obSelectedSpeed = (selectEncodingSpeed.value as EncodingSpeed) || "balanced";
  document.querySelectorAll<HTMLButtonElement>(".ob-fmt").forEach((b) => {
    b.classList.toggle("active", b.dataset.fmt === obSelectedFmt);
  });
  document.querySelectorAll<HTMLButtonElement>(".ob-speed").forEach((b) => {
    b.classList.toggle("active", b.dataset.speed === obSelectedSpeed);
  });
  obAutoBpmKey.checked = chkAutoBpmKey.checked;
  obNormalize.checked = chkNormalize.checked;
  obDetectedBrowserId = "";
  obCookiesRow.classList.add("hidden");
  invoke<{ id: string; label: string }[]>("detect_installed_browsers")
    .then((browsers) => {
      if (browsers && browsers.length > 0) {
        const cur = selectYtCookies.value;
        const match = browsers.find((b) => b.id === cur) || browsers[0];
        obDetectedBrowserId = match.id;
        obYtCookies.checked = Boolean(cur);
        obYtCookiesLabel.innerHTML = `YouTube 18+ Cookies <span class="mono-dim">(${match.label})</span>`;
        obCookiesRow.classList.remove("hidden");
      }
    })
    .catch(() => {});
  obFfStatus.textContent = "Checking engines…";
  btnObInstallFf.classList.add("hidden");
  onboardingModal.classList.remove("hidden");
  try {
    const deps = await invoke<CoreDepsInfo>("get_core_dependencies");
    const hasFf = Boolean(deps.ffmpegVersion);
    const hasYt = Boolean(deps.ytdlpVersion);
    if (hasFf && hasYt) {
      obFfStatus.textContent = `FFmpeg + yt-dlp v${deps.ytdlpVersion} Ready`;
      btnObInstallFf.classList.add("hidden");
    } else {
      const missing: string[] = [];
      if (!hasFf) missing.push("FFmpeg");
      if (!hasYt) missing.push("yt-dlp");
      obFfStatus.textContent = `Missing: ${missing.join(" & ")}`;
      btnObInstallFf.textContent = "Install Engines";
      btnObInstallFf.disabled = false;
      btnObInstallFf.classList.remove("hidden");
    }
  } catch {
    obFfStatus.textContent = "Install FFmpeg & yt-dlp";
    btnObInstallFf.textContent = "Install Engines";
    btnObInstallFf.classList.remove("hidden");
  }
}

let libRefreshSeq = 0;
let libLoadError = "";

async function refreshLibrary() {
  const targetDir = libCurrentDir || folderInput.value;
  const seq = ++libRefreshSeq;
  try {
    const recursive = libSubfolders;
    const res = await invoke<LibraryBrowseResult>("list_library", { dir: targetDir, recursive });
    if (seq !== libRefreshSeq) return; // a newer refresh, maybe of another folder, is on its way
    libLoadError = "";
    libCurrentDir = res.currentDir;
    libParentDir = res.parentDir ?? null;
    libraryFolders = res.folders;
    libraryTracks = res.tracks;
    showLibraryPath(res.currentDir);
    btnLibBack.classList.toggle("hidden", !libParentDir);
    syncPlayingLibraryTrack();
  } catch (err) {
    if (seq !== libRefreshSeq) return;
    libLoadError = String(err);
    libraryFolders = [];
    libraryTracks = [];
  }
  cachedLibDupGroups = null;
  lastLibRefreshMs = performance.now();
  watchLibraryFolder();
  renderLibraryList();
}

let lastLibRefreshMs = -Infinity;

/** Windows reports changes only for the folder that is on screen. */
function watchLibraryFolder() {
  invoke("watch_library", { dir: currentTab === "library" ? libCurrentDir : null, recursive: libSubfolders }).catch(() => {});
}

function showLibraryPath(path: string) {
  // The marks keep "\" in place while CSS cuts the start of a long path
  libFolderPath.textContent = `\u200E${path}\u200E`;
  btnLibFolder.title = `${path}\nClick to change default Library folder`;
}

async function refreshCoreDeps() {
  try {
    const info = await invoke<CoreDepsInfo>("get_core_dependencies");
    depYtdlpVer.textContent = info.ytdlpVersion ? `v${info.ytdlpVersion}` : "not installed";
    depFfmpegVer.textContent = info.ffmpegVersion ? `v${info.ffmpegVersion}` : "missing";
    depFfmpegState.textContent = info.ffmpegVersion ? "Ready" : "Missing";
  } catch {}
}

async function switchTab(tab: "home" | "library" | "settings") {
  currentTab = tab;
  viewHome.classList.toggle("hidden", tab !== "home");
  viewLibrary.classList.toggle("hidden", tab !== "library");
  viewSettings.classList.toggle("hidden", tab !== "settings");
  navHome.classList.toggle("active", tab === "home");
  navLibrary.classList.toggle("active", tab === "library");
  navSettings.classList.toggle("active", tab === "settings");
  if (tab === "library") await refreshLibrary();
  else {
    watchLibraryFolder();
    document.body.classList.remove("has-lib-bulk");
  }
  if (tab === "settings") refreshCoreDeps();
}

async function refreshFfmpegStatus() {
  const st = await invoke<FfmpegStatus>("check_ffmpeg");
  ffmpegAvailable = st.available;
  ffmpegBanner.classList.toggle("hidden", st.available);
  updateDownloadButton();
}

// Custom Darkmatter Dropdown enhancer (eliminates ugly native OS grey <select> popups)
const dmSelectRefreshers: Array<() => void> = [];
let activeDmMenu: { el: HTMLDivElement; btn: HTMLButtonElement } | null = null;

function closeActiveDmMenu() {
  if (!activeDmMenu) return;
  activeDmMenu.el.remove();
  activeDmMenu.btn.classList.remove("is-open");
  activeDmMenu = null;
}

function syncCustomSelects() {
  dmSelectRefreshers.forEach((fn) => fn());
}

let dmSelectsGlobalBound = false;
function enhanceCustomSelects() {
  if (!dmSelectsGlobalBound) {
    dmSelectsGlobalBound = true;
    document.addEventListener("pointerdown", (e) => {
      if (!activeDmMenu) return;
      const target = e.target as Node;
      if (!activeDmMenu.el.contains(target) && !activeDmMenu.btn.contains(target)) {
        closeActiveDmMenu();
      }
    });
    window.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && activeDmMenu) closeActiveDmMenu();
    });
    window.addEventListener("resize", closeActiveDmMenu);
  }

  document.querySelectorAll<HTMLSelectElement>("select.studio-select, select.fade-select").forEach((sel) => {
    if (sel.dataset.dmEnhanced === "1") return;
    sel.dataset.dmEnhanced = "1";
    const isCompact = sel.classList.contains("fade-select");

    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `dm-select-btn${isCompact ? " is-compact" : ""}`;
    const labelSpan = document.createElement("span");
    const chev = document.createElement("span");
    chev.className = "dm-select-chev";
    chev.innerHTML = `<svg width="${isCompact ? 9 : 11}" height="${isCompact ? 9 : 11}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"></polyline></svg>`;
    btn.append(labelSpan, chev);

    sel.classList.add("dm-native-hidden");
    sel.insertAdjacentElement("afterend", btn);

    const refresh = () => {
      btn.classList.toggle("hidden", sel.classList.contains("hidden"));
      btn.disabled = sel.disabled;
      const opt = sel.options[sel.selectedIndex];
      labelSpan.textContent = opt ? opt.textContent : sel.value;
    };
    dmSelectRefreshers.push(refresh);
    refresh();

    const obs = new MutationObserver(refresh);
    obs.observe(sel, { attributes: true, attributeFilter: ["class", "disabled"] });
    sel.addEventListener("change", refresh);

    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      if (activeDmMenu?.btn === btn) {
        closeActiveDmMenu();
        return;
      }
      closeActiveDmMenu();

      const menu = document.createElement("div");
      menu.className = "dm-select-menu";
      if (isCompact) menu.style.minWidth = "78px";

      Array.from(sel.options).forEach((opt) => {
        const item = document.createElement("button");
        item.type = "button";
        item.className = `dm-select-opt${opt.value === sel.value ? " is-selected" : ""}`;
        item.innerHTML = `<span></span><span class="dm-select-check">✓</span>`;
        (item.firstElementChild as HTMLElement).textContent = opt.textContent || opt.value;
        item.addEventListener("click", (ev) => {
          ev.stopPropagation();
          sel.value = opt.value;
          sel.dispatchEvent(new Event("change", { bubbles: true }));
          refresh();
          closeActiveDmMenu();
        });
        menu.appendChild(item);
      });

      document.body.appendChild(menu);
      const r = btn.getBoundingClientRect();
      const mw = Math.max(r.width, isCompact ? 78 : 176);
      menu.style.minWidth = `${mw}px`;
      const mh = menu.offsetHeight || 160;
      const spaceBelow = window.innerHeight - r.bottom - 10;
      const top = spaceBelow >= mh ? r.bottom + 5 : Math.max(8, r.top - mh - 5);
      const left = Math.min(window.innerWidth - mw - 10, Math.max(8, r.right - mw));
      menu.style.top = `${top}px`;
      menu.style.left = `${left}px`;

      btn.classList.add("is-open");
      activeDmMenu = { el: menu, btn };
    });
  });
}

async function init() {
  config = await invoke<AppConfig>("get_config");
  folderInput.value = config.outputDir;
  showLibraryPath(config.outputDir);
  selectFormat.value = config.format;
  selectQuality.value = config.quality;
  selectFlacLevel.value = String(config.flacCompression ?? 5);
  chkNormalize.checked = !!config.normalizeAudio;
  chkNormalizeSettings.checked = !!config.normalizeAudio;
  templateInput.value = config.filenameTemplate || "{title}";
  chkArtwork.checked = config.embedArtwork;
  chkMetadata.checked = config.embedMetadata;
  chkSmartSplit.checked = config.smartArtistSplit;
  chkPreloadPreview.checked = config.preloadPreview !== false;
  chkMinimizeTray.checked = config.minimizeToTray !== false;
  chkWindowGlass.checked = config.windowGlass !== false;
  chkDownloadLyrics.checked = config.downloadLyrics === true;
  chkAutoBpmKey.checked = config.autoBpmKey !== false;
  chkSponsorblock.checked = config.sponsorblockEnabled === true;
  chkWavMarkers.checked = config.embedWavMarkers === true;
  const syncGhostSyncLabel = () => {
    const n = (config?.watchedPlaylists || []).length;
    ghostSyncCount.textContent = `(${n} watched)`;
  };
  syncGhostSyncLabel();
  btnWinClose.title = chkMinimizeTray.checked ? "Hide to system tray" : "Close";
  chkSkipDups.checked = config.skipDuplicates;
  chkSubfolder.checked = config.createPlaylistSubfolder;
  chkPlaylistFile.checked = config.playlistFile !== false;
  chkSyncOnStart.checked = config.syncOnStart === true;
  chkRememberMatches.checked = config.rememberMatches !== false;
  rangeConcurrency.value = String(config.concurrency);
  concurrencyVal.textContent = String(config.concurrency);
  selectEncodingSpeed.value = config.encodingSpeed || "balanced";
  try {
    const browsers = await invoke<{ id: string; label: string }[]>("detect_installed_browsers");
    if (Array.isArray(browsers) && browsers.length > 0) {
      selectYtCookies.innerHTML = "";
      const offOpt = document.createElement("option");
      offOpt.value = "";
      offOpt.textContent = "Off (Default)";
      selectYtCookies.appendChild(offOpt);
      for (const b of browsers) {
        const opt = document.createElement("option");
        opt.value = b.id;
        opt.textContent = b.label;
        selectYtCookies.appendChild(opt);
      }
      if (
        config.ytCookiesBrowser &&
        !browsers.some((b) => b.id === config.ytCookiesBrowser)
      ) {
        const savedOpt = document.createElement("option");
        savedOpt.value = config.ytCookiesBrowser;
        savedOpt.textContent = config.ytCookiesBrowser;
        selectYtCookies.appendChild(savedOpt);
      }
    }
  } catch {
    // Keep static fallback list if browser detection fails
  }
  selectYtCookies.value = config.ytCookiesBrowser || "";
  oauthInput.value = config.oauthToken;
  syncFormatButtonsUI();
  enhanceCustomSelects();

  const applyWindowGlass = async (enabled: boolean) => {
    try {
      const glassSupported = await invoke<boolean>("set_window_glass", { enabled });
      document.body.classList.toggle("solid-mode", !glassSupported);
    } catch {
      document.body.classList.toggle("solid-mode", !enabled);
    }
  };
  await applyWindowGlass(chkWindowGlass.checked);
  chkWindowGlass.addEventListener("change", async () => {
    await persistConfig();
    await applyWindowGlass(chkWindowGlass.checked);
  });

  const appWindow = getCurrentWindow();
  const syncMaximizeUI = async () => {
    try {
      const isMax = await appWindow.isMaximized();
      document.body.classList.toggle("win-maximized", isMax);
      winIconMax.classList.toggle("hidden", isMax);
      winIconRestore.classList.toggle("hidden", !isMax);
      btnWinMax.title = isMax ? "Restore" : "Maximize";
    } catch {}
  };
  btnWinMin.addEventListener("click", () => appWindow.minimize());
  btnWinMax.addEventListener("click", async () => {
    await appWindow.toggleMaximize();
    await syncMaximizeUI();
  });
  const studioHeader = document.querySelector<HTMLElement>(".studio-header");
  studioHeader?.addEventListener("dblclick", async (e) => {
    if ((e.target as HTMLElement).closest("button, input, nav")) return;
    await appWindow.toggleMaximize();
    await syncMaximizeUI();
  });
  let resizeDebounceTimer: number | undefined;
  await appWindow.onResized(() => {
    window.clearTimeout(resizeDebounceTimer);
    resizeDebounceTimer = window.setTimeout(() => {
      syncMaximizeUI();
      if (waveformBars.length > 0) drawWaveform();
    }, 90);
  });
  if (typeof ResizeObserver !== "undefined") {
    const waveRo = new ResizeObserver(() => {
      if (waveformBars.length > 0) drawWaveform();
    });
    waveRo.observe(waveformWrap);
  }
  await syncMaximizeUI();
  btnWinClose.addEventListener("click", () => appWindow.close());

  // Native Tauri v2 OS Drag & Drop for local audio/video conversion
  await appWindow.onDragDropEvent((ev) => {
    if (ev.payload.type === "over" || ev.payload.type === "enter") {
      deckLeft.classList.add("is-dragover");
    } else if (ev.payload.type === "leave") {
      deckLeft.classList.remove("is-dragover");
    } else if (ev.payload.type === "drop") {
      deckLeft.classList.remove("is-dragover");
      const dropped = ev.payload.paths ?? [];
      if (dropped.length > 0) loadLocalFilesToDeck(dropped);
    }
  });

  btnBrowseLocal.addEventListener("click", async () => {
    const picked = await open({
      multiple: true,
      filters: [{ name: "Audio / Video", extensions: ["mp4", "mkv", "webm", "wav", "flac", "mp3", "m4a", "ogg", "opus"] }],
    });
    if (Array.isArray(picked) && picked.length > 0) {
      await loadLocalFilesToDeck(picked);
    }
  });

  // Library Filter Pills & Sort
  document.querySelectorAll<HTMLButtonElement>(".filter-pill").forEach((pill) => {
    pill.addEventListener("click", () => {
      libFilterExt = pill.dataset.ext || "all";
      document.querySelectorAll<HTMLButtonElement>(".filter-pill").forEach((p) => p.classList.toggle("active", p === pill));
      renderLibraryList();
    });
  });
  const btnLibSubfolders = $<HTMLButtonElement>("btn-lib-subfolders");
  btnLibSubfolders.classList.toggle("active", libSubfolders);
  btnLibSubfolders.addEventListener("click", () => {
    libSubfolders = !libSubfolders;
    localStorage.setItem("phazmo_lib_subfolders", libSubfolders ? "1" : "0");
    btnLibSubfolders.classList.toggle("active", libSubfolders);
    refreshLibrary();
  });
  libSortSelect.addEventListener("change", () => {
    libSortBy = libSortSelect.value as typeof libSortBy;
    renderLibraryList();
  });

  // Template presets & live sync
  document.querySelectorAll<HTMLButtonElement>(".tpl-preset").forEach((btn) => {
    btn.addEventListener("click", async () => {
      templateInput.value = btn.dataset.tpl || "{title}";
      await persistConfig();
      if (resolved?.kind === "track" && resolved.tracks[0] && !filenameManuallyEdited) {
        filenameInput.value = applyFilenameTemplate(resolved.tracks[0]);
      }
      showToast(`Template set: ${templateInput.value}`);
    });
  });
  templateInput.addEventListener("change", async () => {
    await persistConfig();
    if (resolved?.kind === "track" && resolved.tracks[0] && !filenameManuallyEdited) {
      filenameInput.value = applyFilenameTemplate(resolved.tracks[0]);
    }
  });

  // Sync Normalize checkbox between Export Target and Settings
  chkNormalize.addEventListener("change", async () => {
    clearRevealState();
    chkNormalizeSettings.checked = chkNormalize.checked;
    await persistConfig();
  });
  chkNormalizeSettings.addEventListener("change", async () => {
    chkNormalize.checked = chkNormalizeSettings.checked;
    await persistConfig();
  });
  selectFlacLevel.addEventListener("change", async () => {
    clearRevealState();
    updateEstimatedFileSize();
    await persistConfig();
  });

  btnRevealSaved.addEventListener("click", () => {
    if (lastSavedOutputPath) {
      invoke("reveal_in_explorer", { path: lastSavedOutputPath }).catch(() => {});
    }
  });
  btnOpenInLibrary.addEventListener("click", async () => {
    if (!lastSavedOutputPath) return;
    const saved = lastSavedOutputPath;
    const lastSep = Math.max(saved.lastIndexOf("\\"), saved.lastIndexOf("/"));
    const dir = lastSep > 0 ? saved.slice(0, lastSep) : "";
    if (dir) libCurrentDir = dir;
    clearLibraryFilters();
    await switchTab("library");
    locateLibraryRow(saved);
  });
  btnSpekClose.addEventListener("click", () => { spekModal.classList.add("hidden"); spekCurrentPath = null; });
  spekModal.addEventListener("click", (e) => { if (e.target === spekModal) { spekModal.classList.add("hidden"); spekCurrentPath = null; } });
  btnSpekNormalize.addEventListener("click", async () => {
    const targetPath = spekCurrentPath;
    if (!targetPath) return;
    if (playingLibPath === targetPath) stopLibraryAudio(false);
    btnSpekNormalize.disabled = true;
    btnSpekNormalize.textContent = "Normalizing…";
    try {
      await invoke<string>("normalize_local_file", { path: targetPath, overwrite: true });
      showToast("Normalized to -14 LUFS (tags preserved)");
      await refreshLibrary();
      if (spekCurrentPath === targetPath && !spekModal.classList.contains("hidden")) {
        await openSpekModal(spekCurrentTitle, targetPath);
      }
    } catch (err) {
      showToast(`Normalize failed: ${err}`);
      btnSpekNormalize.disabled = false;
      btnSpekNormalize.textContent = "Normalize -14 LUFS";
    }
  });

  // Lossless In-Place Tags Modal bindings
  const closeTagsModal = () => {
    tagsModal.classList.add("hidden");
    editingTagsPath = null;
    editingTagsCustomCover = null;
  };
  btnTagsClose.addEventListener("click", closeTagsModal);
  btnTagsCancel.addEventListener("click", closeTagsModal);
  tagsModal.addEventListener("click", (e) => { if (e.target === tagsModal) closeTagsModal(); });
  const pickTagsModalCover = async () => {
    try {
      const picked = await open({
        multiple: false,
        filters: [{ name: "Cover Image", extensions: ["jpg", "jpeg", "png", "webp"] }],
      });
      if (typeof picked !== "string" || !picked) return;
      const dataUrl = await invoke<string>("read_local_image_data_url", { path: picked });
      editingTagsCustomCover = picked;
      tagsArt.src = dataUrl;
    } catch (err) {
      showToast(`Cover error: ${err}`);
    }
  };
  tagsArtWrap.addEventListener("click", pickTagsModalCover);
  btnTagsCover.addEventListener("click", pickTagsModalCover);
  btnTagsSave.addEventListener("click", async () => {
    if (!editingTagsPath) return;
    const prevPath = editingTagsPath;
    btnTagsSave.disabled = true;
    btnTagsSave.textContent = "SAVING…";
    const editDone = beginLibFileEdit();
    try {
      const yStr = tagsYear.value.replace(/\D/g, "").slice(0, 4);
      const newStem = tagsFilename.value.trim();
      const updatedPath = await invoke<string>("save_file_tags", {
        path: prevPath,
        title: tagsTitle.value.trim(),
        artist: tagsArtist.value.trim(),
        album: tagsAlbum.value.trim() || null,
        year: yStr.length === 4 ? Number(yStr) : null,
        customCoverPath: editingTagsCustomCover,
        newFilename: newStem || null,
      });
      if (playingLibPath === prevPath && updatedPath) {
        playingLibPath = updatedPath;
        miniTitleEl.textContent = tagsTitle.value.trim() || miniTitleEl.textContent;
        miniArtistEl.textContent = tagsArtist.value.trim() || miniArtistEl.textContent;
      }
      closeTagsModal();
      showToast(updatedPath && updatedPath !== prevPath ? "Tags & filename saved (lossless)" : "Tags saved (lossless)");
      await refreshLibrary();
    } catch (err) {
      showToast(`Save failed: ${err}`);
    } finally {
      editDone();
      btnTagsSave.disabled = false;
      btnTagsSave.textContent = "SAVE TAGS";
    }
  });

  // Library Back & direct folder picker chip
  btnLibBack.addEventListener("click", () => {
    if (!libParentDir) return;
    libCurrentDir = libParentDir;
    libSearchInput.value = "";
    refreshLibrary();
  });
  btnLibFolder.addEventListener("click", async () => {
    const dir = await open({ directory: true, defaultPath: libCurrentDir || folderInput.value });
    if (typeof dir === "string" && dir.length > 0) {
      folderInput.value = dir;
      libCurrentDir = dir;
      showLibraryPath(dir);
      await persistConfig();
      await refreshLibrary();
      showToast(`Library folder: ${dir}`);
    }
  });

  // Standalone Library Trim Modal bindings
  btnLtClose.addEventListener("click", closeLibraryTrimModal);
  btnLtCancel.addEventListener("click", closeLibraryTrimModal);
  trimModal.addEventListener("click", (e) => { if (e.target === trimModal) closeLibraryTrimModal(); });
  btnLtPlay.addEventListener("click", async () => {
    if (!ltAudio) return;
    if (ltAudio.paused) {
      pauseAllOtherPlayers("trim");
      if (ltAudio.currentTime < ltStart || ltAudio.currentTime >= ltEnd - 0.1) ltAudio.currentTime = ltStart;
      await ltAudio.play();
      ltIconPlay.classList.add("hidden"); ltIconPause.classList.remove("hidden");
      startLibraryTrimLoop();
    } else {
      ltAudio.pause();
      ltIconPlay.classList.remove("hidden"); ltIconPause.classList.add("hidden");
      drawLibraryTrimWave();
    }
  });
  btnLtSilence.addEventListener("click", () => {
    if (ltBars.length === 0 || ltDur <= 0) return;
    const thr = 6;
    const first = ltBars.findIndex((v) => v > thr);
    let last = ltBars.length - 1;
    while (last > 0 && ltBars[last] <= thr) last--;
    if (first < 0 || last <= first) { showToast("No silence detected"); return; }
    ltStart = Math.max(0, (first / ltBars.length) * ltDur - 0.3);
    ltEnd = Math.min(ltDur, ((last + 1) / ltBars.length) * ltDur + 0.4);
    if (ltAudio) ltAudio.currentTime = ltStart;
    drawLibraryTrimWave();
  });
  btnLtReset.addEventListener("click", () => {
    ltStart = 0; ltEnd = ltDur;
    ltFadeIn.value = "0"; ltFadeOut.value = "0";
    if (ltAudio) ltAudio.currentTime = 0;
    drawLibraryTrimWave();
  });
  const bindLtHandle = (el: HTMLDivElement, which: "start" | "end") => {
    el.addEventListener("pointerdown", (e) => {
      e.stopPropagation();
      el.setPointerCapture(e.pointerId);
      const onMove = (ev: PointerEvent) => {
        const rect = ltWaveWrap.getBoundingClientRect();
        const ratio = Math.max(0, Math.min(1, (ev.clientX - rect.left) / Math.max(1, rect.width)));
        const sec = ratio * ltDur;
        const minGap = Math.min(0.5, ltDur * 0.02);
        if (which === "start") {
          ltStart = Math.max(0, Math.min(sec, ltEnd - minGap));
          if (ltAudio) ltAudio.currentTime = ltStart;
        } else {
          ltEnd = Math.min(ltDur, Math.max(sec, ltStart + minGap));
        }
        drawLibraryTrimWave();
      };
      const onUp = () => {
        el.removeEventListener("pointermove", onMove);
        el.removeEventListener("pointerup", onUp);
        el.removeEventListener("pointercancel", onUp);
      };
      el.addEventListener("pointermove", onMove);
      el.addEventListener("pointerup", onUp);
      el.addEventListener("pointercancel", onUp);
    });
  };
  bindLtHandle(ltHandleStart, "start");
  bindLtHandle(ltHandleEnd, "end");
  ltWaveWrap.addEventListener("pointerdown", (e) => {
    if (e.button !== 0 || ltDur <= 0) return;
    ltWaveWrap.setPointerCapture(e.pointerId);
    ltScrubbing = true;
    ltWaveWrap.classList.add("is-scrubbing");
    const calc = (cx: number) => {
      const rect = ltWaveWrap.getBoundingClientRect();
      return Math.max(0, Math.min(ltDur, ((cx - rect.left) / Math.max(1, rect.width)) * ltDur));
    };
    const apply = (cx: number) => {
      const s = calc(cx);
      ltScrubSec = s;
      if (ltAudio) ltAudio.currentTime = s;
      drawLibraryTrimWave();
    };
    apply(e.clientX);
    const onMove = (ev: PointerEvent) => apply(ev.clientX);
    const onUp = () => {
      ltScrubbing = false; ltScrubSec = null;
      ltWaveWrap.classList.remove("is-scrubbing");
      ltWaveWrap.removeEventListener("pointermove", onMove);
      ltWaveWrap.removeEventListener("pointerup", onUp);
      ltWaveWrap.removeEventListener("pointercancel", onUp);
      drawLibraryTrimWave();
    };
    ltWaveWrap.addEventListener("pointermove", onMove);
    ltWaveWrap.addEventListener("pointerup", onUp);
    ltWaveWrap.addEventListener("pointercancel", onUp);
  });
  const runLibraryTrimSave = async (overwrite: boolean) => {
    if (!ltPath) return;
    const targetPath = ltPath;
    if (overwrite && playingLibPath === targetPath) stopLibraryAudio();
    stopLibraryTrimAudio();
    btnLtCopy.disabled = true; btnLtOverwrite.disabled = true;
    btnLtOverwrite.textContent = "TRIMMING…";
    try {
      const fi = Number(ltFadeIn.value || 0);
      const fo = Number(ltFadeOut.value || 0);
      await invoke<string>("trim_local_file", {
        path: targetPath,
        startSec: ltStart,
        endSec: ltEnd,
        fadeInSec: fi > 0 ? fi : null,
        fadeOutSec: fo > 0 ? fo : null,
        overwrite,
      });
      closeLibraryTrimModal();
      showToast(overwrite ? "Trimmed & overwritten" : "Saved trimmed copy");
      await refreshLibrary();
    } catch (err) {
      showToast(`Trim error: ${err}`);
    } finally {
      btnLtCopy.disabled = false; btnLtOverwrite.disabled = false;
      btnLtOverwrite.textContent = "OVERWRITE FILE";
    }
  };
  btnLtCopy.addEventListener("click", () => runLibraryTrimSave(false));
  btnLtOverwrite.addEventListener("click", async () => {
    const target = ltPath;
    if (!target) return;
    if (!(await confirmDialog({ title: "Overwrite File?", detail: "The original file will be replaced with the trimmed version. This cannot be undone.", confirmLabel: "Overwrite", danger: true }))) return;
    if (ltPath === target) runLibraryTrimSave(true);
  });

  // First-Run Onboarding bindings
  btnOpenOnboarding.addEventListener("click", openOnboardingModal);
  btnObFolder.addEventListener("click", async () => {
    const dir = await open({ directory: true, defaultPath: obFolder.value });
    if (typeof dir === "string" && dir.length > 0) obFolder.value = dir;
  });
  document.querySelectorAll<HTMLButtonElement>(".ob-fmt").forEach((btn) => {
    btn.addEventListener("click", () => {
      obSelectedFmt = (btn.dataset.fmt as AudioFormat) || "m4a";
      obSelectedQ = (btn.dataset.q as AudioQuality) || "best";
      document.querySelectorAll<HTMLButtonElement>(".ob-fmt").forEach((b) => b.classList.toggle("active", b === btn));
    });
  });
  document.querySelectorAll<HTMLButtonElement>(".ob-speed").forEach((btn) => {
    btn.addEventListener("click", () => {
      obSelectedSpeed = (btn.dataset.speed as EncodingSpeed) || "balanced";
      document.querySelectorAll<HTMLButtonElement>(".ob-speed").forEach((b) => b.classList.toggle("active", b === btn));
    });
  });
  btnObInstallFf.addEventListener("click", async () => {
    btnObInstallFf.disabled = true;
    btnObInstallFf.textContent = "Installing…";
    try {
      const st = await invoke<FfmpegStatus>("check_ffmpeg");
      if (!st.available) {
        obFfStatus.textContent = "Downloading FFmpeg…";
        await invoke("install_ffmpeg");
        await refreshFfmpegStatus();
      }
      obFfStatus.textContent = "Downloading yt-dlp…";
      const ytVer = await invoke<string>("update_ytdlp_now");
      obFfStatus.textContent = `FFmpeg + yt-dlp v${ytVer} Ready`;
      btnObInstallFf.classList.add("hidden");
      showToast("FFmpeg & yt-dlp installed");
    } catch (e) {
      obFfStatus.textContent = `Install failed: ${e}`;
      btnObInstallFf.disabled = false;
      btnObInstallFf.textContent = "Retry";
    }
  });
  btnObStart.addEventListener("click", async () => {
    folderInput.value = obFolder.value;
    showLibraryPath(obFolder.value);
    selectFormat.value = obSelectedFmt;
    selectQuality.value = obSelectedQ;
    selectEncodingSpeed.value = obSelectedSpeed;
    chkAutoBpmKey.checked = obAutoBpmKey.checked;
    chkNormalize.checked = obNormalize.checked;
    chkNormalizeSettings.checked = obNormalize.checked;
    if (obDetectedBrowserId) {
      selectYtCookies.value = obYtCookies.checked ? obDetectedBrowserId : "";
    }
    syncFormatButtonsUI();
    enhanceCustomSelects();
    config.onboardingCompleted = true;
    await persistConfig();
    onboardingModal.classList.add("hidden");
    await refreshLibrary();
    showToast("Phazmo ready");
  });

  const renderInlineMarkdown = (parent: HTMLElement, text: string) => {
    // Safely render **bold** and `code` spans via textContent (zero innerHTML XSS)
    const tokenRe = /(\*\*[^*]+\*\*|`[^`]+`)/g;
    let last = 0;
    let m: RegExpExecArray | null;
    while ((m = tokenRe.exec(text)) !== null) {
      if (m.index > last) parent.appendChild(document.createTextNode(text.slice(last, m.index)));
      const tok = m[0];
      if (tok.startsWith("**") && tok.endsWith("**")) {
        const strong = document.createElement("strong");
        strong.textContent = tok.slice(2, -2);
        parent.appendChild(strong);
      } else if (tok.startsWith("`") && tok.endsWith("`")) {
        const code = document.createElement("code");
        code.className = "update-cl-code";
        code.textContent = tok.slice(1, -1);
        parent.appendChild(code);
      }
      last = m.index + tok.length;
    }
    if (last < text.length) parent.appendChild(document.createTextNode(text.slice(last)));
  };

  const openUpdateModal = (info: UpdateCheckResult) => {
    updateModalTitle.textContent = `Phazmo v${info.latestVersion} Available`;
    updateModalSub.textContent = `Current: v${info.currentVersion} → New: v${info.latestVersion}`;
    updateChangelogBody.innerHTML = "";
    const raw = (info.releaseNotes || "").trim();
    if (!raw) {
      const p = document.createElement("div");
      p.textContent = "A new version of Phazmo is ready to download from GitHub Releases.";
      updateChangelogBody.appendChild(p);
    } else {
      for (const rawLine of raw.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line || line === "---") continue;
        if (/^#{1,4}\s+/.test(line)) {
          const h = document.createElement("div");
          h.className = "update-cl-h";
          h.textContent = line.replace(/^#{1,4}\s+/, "");
          updateChangelogBody.appendChild(h);
        } else if (/^[-*•]\s+/.test(line)) {
          const li = document.createElement("div");
          li.className = "update-cl-li";
          renderInlineMarkdown(li, line.replace(/^[-*•]\s+/, ""));
          updateChangelogBody.appendChild(li);
        } else {
          const p = document.createElement("div");
          renderInlineMarkdown(p, line);
          updateChangelogBody.appendChild(p);
        }
      }
    }
    updateModal.classList.remove("hidden");
  };

  btnUpdateClose.addEventListener("click", () => updateModal.classList.add("hidden"));
  btnUpdateLater.addEventListener("click", () => updateModal.classList.add("hidden"));
  updateModal.addEventListener("click", (e) => {
    if (e.target === updateModal) updateModal.classList.add("hidden");
  });
  btnUpdateDownload.addEventListener("click", () => {
    const url = latestUpdateInfo?.releaseUrl || latestUpdateUrl;
    if (url) invoke("open_external_url", { url }).catch(() => {});
    updateModal.classList.add("hidden");
  });

  // App Update Checker (GitHub Releases)
  const runAppUpdateCheck = async (manual = false) => {
    if (manual) {
      btnCheckUpdate.disabled = true;
      btnCheckUpdate.textContent = "Checking…";
      depUpdateState.textContent = "";
    }
    try {
      const res = await invoke<UpdateCheckResult>("check_app_update");
      depAppVer.textContent = `v${res.currentVersion}`;
      if (res.updateAvailable) {
        latestUpdateUrl = res.releaseUrl;
        latestUpdateInfo = res;
        updatePillText.textContent = `Update v${res.latestVersion}`;
        btnUpdatePill.classList.remove("hidden");
        depUpdateState.textContent = `v${res.latestVersion} available`;
        btnCheckUpdate.textContent = `What's New (v${res.latestVersion})`;
        if (manual) openUpdateModal(res);
      } else {
        latestUpdateUrl = null;
        latestUpdateInfo = null;
        btnUpdatePill.classList.add("hidden");
        depUpdateState.textContent = "Up to date";
        btnCheckUpdate.textContent = "Check Updates";
        if (manual) showToast(`Phazmo v${res.currentVersion} is up to date`);
      }
    } catch (err) {
      if (manual) {
        depUpdateState.textContent = "";
        btnCheckUpdate.textContent = "Check Updates";
        showToast(`Update check failed: ${err}`);
      }
    } finally {
      btnCheckUpdate.disabled = false;
    }
  };
  btnUpdatePill.addEventListener("click", () => {
    if (latestUpdateInfo) openUpdateModal(latestUpdateInfo);
    else if (latestUpdateUrl) invoke("open_external_url", { url: latestUpdateUrl }).catch(() => {});
  });
  btnCheckUpdate.addEventListener("click", () => {
    if (latestUpdateInfo) {
      openUpdateModal(latestUpdateInfo);
    } else {
      runAppUpdateCheck(true);
    }
  });
  window.setTimeout(() => runAppUpdateCheck(false), 1800);

  // Core Dependencies: Update yt-dlp button
  btnUpdateYtdlp.addEventListener("click", async () => {
    btnUpdateYtdlp.disabled = true;
    btnUpdateYtdlp.textContent = "Updating…";
    try {
      const newVer = await invoke<string>("update_ytdlp_now");
      depYtdlpVer.textContent = `v${newVer}`;
      showToast(`yt-dlp updated to v${newVer}`);
    } catch (err) {
      showToast(`Update failed: ${err}`);
    } finally {
      btnUpdateYtdlp.disabled = false;
      btnUpdateYtdlp.textContent = "Update yt-dlp";
    }
  });

  // Auto-refresh Library when files change in Windows Explorer (lazy when not on Library tab)
  const LIB_BUSY_REFRESH_MS = 4000;
  let libChangedTimer: number | null = null;
  await listen("library-changed", () => {
    if (currentTab !== "library") return;
    // During downloads and bulk jobs files change all the time: refresh every few seconds at most
    const busy = isDownloading || activeBgItemId !== null || libBulkJob !== null;
    if (libChangedTimer !== null) {
      if (busy) return;
      clearTimeout(libChangedTimer);
    }
    const wait = busy ? Math.max(350, lastLibRefreshMs + LIB_BUSY_REFRESH_MS - performance.now()) : 350;
    libChangedTimer = window.setTimeout(() => {
      libChangedTimer = null;
      if (currentTab === "library") refreshLibrary();
    }, wait);
  });

  navHome.addEventListener("click", () => switchTab("home"));
  navLibrary.addEventListener("click", () => switchTab("library"));
  navSettings.addEventListener("click", () => switchTab("settings"));
  let libSearchTimer: number | null = null;
  libSearchInput.addEventListener("input", () => {
    if (libSearchTimer !== null) clearTimeout(libSearchTimer);
    libSearchTimer = window.setTimeout(() => {
      libSearchTimer = null;
      renderLibraryList();
    }, 120);
  });
  btnLibRefresh.addEventListener("click", refreshLibrary);
function parseFilenamePreviewClient(stem: string, tpl: string): Record<string, string> {
  const norm = tpl
    .replace(/%artist%/gi, "{artist}")
    .replace(/%title%/gi, "{title}")
    .replace(/%album%/gi, "{album}")
    .replace(/%year%/gi, "{year}")
    .replace(/%track%/gi, "{track}");
  const tokenRe = /\{(artist|title|album|year|track)\}/gi;
  const fields: string[] = [];
  let pattern = "^";
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = tokenRe.exec(norm)) !== null) {
    pattern += norm.slice(last, m.index).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    fields.push(m[1].toLowerCase());
    pattern += "(.+?)";
    last = m.index + m[0].length;
  }
  if (fields.length === 0) return {};
  pattern += norm.slice(last).replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "$";
  const lastIdx = pattern.lastIndexOf("(.+?)");
  if (lastIdx >= 0) pattern = pattern.slice(0, lastIdx) + "(.+)" + pattern.slice(lastIdx + 5);
  try {
    const match = new RegExp(pattern).exec(stem.trim());
    if (!match) return {};
    const out: Record<string, string> = {};
    fields.forEach((f, i) => {
      const val = (match[i + 1] || "").trim();
      if (val) out[f] = val;
    });
    return out;
  } catch {
    return {};
  }
}

/** Selected files, or the visible ones when nothing is selected. */
function getBatchTargetTracks(): LibraryTrack[] {
  if (selectedLibPaths.size > 0) {
    const sel = libraryTracks.filter((t) => selectedLibPaths.has(t.path));
    if (sel.length > 0) return sel;
  }
  const visible = new Set(renderedLibPaths);
  return libraryTracks.filter((t) => visible.has(t.path));
}

/** What the library tools will touch, e.g. "5 visible files". */
function batchScopeLabel(count: number): string {
  const files = count === 1 ? "file" : "files";
  if (selectedLibPaths.size > 0) {
    const hidden = countHiddenSelected();
    return `${count} selected ${files}${hidden > 0 ? ` (${hidden} hidden by the current filter)` : ""}`;
  }
  return count < libraryTracks.length ? `${count} visible ${files}` : `all ${count} ${files} in this folder`;
}

function filenameFromTagsClient(tpl: string, it: LibraryTrack, stem: string): string {
  const track = it.trackNumber ? String(it.trackNumber).padStart(2, "0") : "";
  // Replacer functions keep "$" in tags literal
  return sanitizeFilenameClient(
    tpl
      .replace(/%artist%|\{artist\}/gi, () => it.artist || "")
      .replace(/%title%|\{title\}/gi, () => it.title || stem)
      .replace(/%album%|\{album\}/gi, () => it.album || "")
      .replace(/%year%|\{year\}/gi, () => (it.year ? String(it.year) : ""))
      .replace(/%track%|\{track\}/gi, () => track)
      .replace(/^\s*-\s*|\s*-\s*$/g, "")
  );
}

function renderBatchTagsPreview() {
  btPreviewBox.innerHTML = "";
  const tpl = btTemplate.value.trim() || "{artist} - {title}";
  const hasCommonField =
    btCommonArtist.value.trim().length > 0 ||
    btCommonAlbum.value.trim().length > 0 ||
    btCommonYear.value.trim().length === 4;

  const targetTracks = getBatchTargetTracks();

  // Count ONLY matching files across the active target set (selected or visible tracks)
  let matchCount = 0;
  for (const it of targetTracks) {
    const stem = it.filename.replace(/\.[^.]+$/, "");
    if (btMode === "fn2tag") {
      if (Object.keys(parseFilenamePreviewClient(stem, tpl)).length > 0) matchCount++;
    } else if (btMode === "tag2fn") {
      const renamed = filenameFromTagsClient(tpl, it, stem);
      if (renamed && `${renamed}.${it.ext}` !== it.filename) matchCount++;
    } else if (btMode === "clean") {
      const cTitle = cleanMusicTitleClient(it.title || stem);
      const cStem = cleanMusicTitleClient(stem);
      if ((cTitle && cTitle !== (it.title || stem)) || (chkBtCleanRename.checked && cStem && cStem !== stem)) {
        matchCount++;
      }
    } else if (hasCommonField) {
      matchCount++;
    }
  }

  btSub.textContent = `${matchCount} matching of ${batchScopeLabel(targetTracks.length)} · lossless in-place`;
  btnBtApply.textContent = `APPLY (${matchCount})`;
  btnBtApply.disabled = matchCount === 0;

  const sample = targetTracks.slice(0, 6);
  if (sample.length === 0) {
    btPreviewBox.innerHTML = `<div class="bt-prev-row"><span>No audio files to change.</span></div>`;
    return;
  }
  sample.forEach((it) => {
    const stem = it.filename.replace(/\.[^.]+$/, "");
    const row = document.createElement("div");
    row.className = "bt-prev-row";
    let dst = "no match";
    if (btMode === "fn2tag") {
      const p = parseFilenamePreviewClient(stem, tpl);
      const parts = Object.entries(p).map(([k, v]) => `${k}: ${v}`);
      dst = parts.length > 0 ? parts.join(" · ") : "(skipped — doesn't match template)";
    } else if (btMode === "tag2fn") {
      const renamed = filenameFromTagsClient(tpl, it, stem);
      dst = renamed && `${renamed}.${it.ext}` !== it.filename ? `${renamed}.${it.ext}` : "(unchanged)";
    } else if (btMode === "clean") {
      const cTitle = cleanMusicTitleClient(it.title || stem);
      const cStem = cleanMusicTitleClient(stem);
      dst = cTitle !== (it.title || stem) ? cTitle : chkBtCleanRename.checked && cStem !== stem ? `${cStem}.${it.ext}` : "(already clean)";
    } else {
      const updates: string[] = [];
      if (btCommonArtist.value.trim()) updates.push(`artist: ${btCommonArtist.value.trim()}`);
      if (btCommonAlbum.value.trim()) updates.push(`album: ${btCommonAlbum.value.trim()}`);
      if (btCommonYear.value.trim().length === 4) updates.push(`year: ${btCommonYear.value.trim()}`);
      dst = updates.length > 0 ? updates.join(" · ") : "(enter fields above)";
    }
    row.innerHTML = `<span class="bt-prev-src"></span><span class="bt-prev-arrow">→</span><span class="bt-prev-dst"></span>`;
    (row.querySelector(".bt-prev-src") as HTMLElement).textContent = it.filename;
    (row.querySelector(".bt-prev-dst") as HTMLElement).textContent = dst;
    btPreviewBox.appendChild(row);
  });
}

function openBatchTagsModal() {
  // 1.3 Auto-sync default template from Settings FILENAME TEMPLATE
  const settingsTpl = (templateInput.value || config?.filenameTemplate || "{artist} - {title}").trim();
  btTemplate.value = settingsTpl || "{artist} - {title}";
  renderBatchTagsPreview();
  batchTagsModal.classList.remove("hidden");
}

  // Batch Tags Modal bindings
  btnBatchTags.addEventListener("click", openBatchTagsModal);
  btnBtClose.addEventListener("click", () => batchTagsModal.classList.add("hidden"));
  btnBtCancel.addEventListener("click", () => batchTagsModal.classList.add("hidden"));
  batchTagsModal.addEventListener("click", (e) => { if (e.target === batchTagsModal) batchTagsModal.classList.add("hidden"); });
  document.querySelectorAll<HTMLButtonElement>(".bt-tab").forEach((tab) => {
    tab.addEventListener("click", () => {
      btMode = (tab.dataset.mode as "fn2tag" | "tag2fn" | "common" | "clean") || "fn2tag";
      document.querySelectorAll<HTMLButtonElement>(".bt-tab").forEach((t) => t.classList.toggle("active", t === tab));
      btTplSection.classList.toggle("hidden", btMode === "common" || btMode === "clean");
      btCommonSection.classList.toggle("hidden", btMode !== "common");
      btCleanSection.classList.toggle("hidden", btMode !== "clean");
      renderBatchTagsPreview();
    });
  });
  chkBtCleanRename.addEventListener("change", renderBatchTagsPreview);
  document.querySelectorAll<HTMLButtonElement>(".bt-preset").forEach((btn) => {
    btn.addEventListener("click", () => {
      btTemplate.value = btn.dataset.tpl || "{artist} - {title}";
      renderBatchTagsPreview();
    });
  });
  [btTemplate, btCommonArtist, btCommonAlbum, btCommonYear].forEach((el) => {
    el.addEventListener("input", renderBatchTagsPreview);
  });
  btnBtApply.addEventListener("click", async () => {
    const targetTracks = getBatchTargetTracks();
    const paths = targetTracks.map((t) => t.path);
    if (paths.length === 0) return;
    const scopeTxt = batchScopeLabel(paths.length);
    const actionTxt =
      btMode === "fn2tag"
        ? "overwrite metadata tags from filenames"
        : btMode === "tag2fn"
          ? "rename files on disk from tags"
          : btMode === "clean"
            ? "clean junk suffixes from titles"
            : "update common metadata tags";
    if (!(await confirmDialog({ title: "Apply Batch Tag Tools?", detail: `Apply ${actionTxt} to ${scopeTxt}.`, confirmLabel: "Apply" }))) return;
    if ((btMode === "tag2fn" || (btMode === "clean" && chkBtCleanRename.checked)) && playingLibPath && paths.includes(playingLibPath)) {
      stopLibraryAudio();
    }
    btnBtApply.disabled = true;
    btnBtApply.textContent = "APPLYING…";
    const editDone = beginLibFileEdit();
    try {
      let msg = "";
      const summary = (verb: string, r: BatchTagsResult, skipped = 0) => {
        const notes = [skipped > 0 ? `${skipped} skipped` : "", r.failed > 0 ? `${r.failed} failed` : ""].filter(Boolean);
        return `${verb} ${r.updated} ${r.updated === 1 ? "file" : "files"}${notes.length ? ` (${notes.join(", ")})` : ""}`;
      };
      if (btMode === "fn2tag") {
        const res = await invoke<BatchTagsResult>("batch_tags_from_filename", {
          paths,
          template: btTemplate.value.trim(),
        });
        msg = summary("Updated", res, res.skipped);
      } else if (btMode === "tag2fn") {
        const count = await invoke<number>("batch_rename_from_tags", { paths, template: btTemplate.value.trim() });
        msg = `Renamed ${count} ${count === 1 ? "file" : "files"}`;
      } else if (btMode === "clean") {
        msg = summary("Cleaned", await invoke<BatchTagsResult>("batch_clean_titles", { paths, renameFiles: chkBtCleanRename.checked }));
      } else {
        const yStr = btCommonYear.value.replace(/\D/g, "").slice(0, 4);
        const res = await invoke<BatchTagsResult>("batch_set_common_tags", {
          paths,
          artist: btCommonArtist.value.trim() || null,
          album: btCommonAlbum.value.trim() || null,
          year: yStr.length === 4 ? Number(yStr) : null,
        });
        msg = summary("Updated", res);
      }
      batchTagsModal.classList.add("hidden");
      showToast(msg);
      await refreshLibrary();
    } catch (err) {
      showToast(`Batch error: ${err}`);
    } finally {
      editDone();
      btnBtApply.disabled = false;
      renderBatchTagsPreview();
    }
  });

  // Shuffle & Loop controls in Library Docked Player
  syncShuffleLoopUI();
  btnMiniShuffle.addEventListener("click", () => {
    shuffleEnabled = !shuffleEnabled;
    localStorage.setItem("phazmo_shuffle", shuffleEnabled ? "1" : "0");
    if (shuffleEnabled) {
      rebuildShuffleQueue(playingLibPath);
      showToast(`Shuffle ON (${shuffleQueue.length} tracks queued)`);
    } else {
      shuffleQueue = [];
      shufflePos = -1;
      showToast("Shuffle OFF");
    }
    syncShuffleLoopUI();
  });
  btnMiniLoop.addEventListener("click", () => {
    loopMode = loopMode === "off" ? "all" : loopMode === "all" ? "one" : "off";
    localStorage.setItem("phazmo_loop", loopMode);
    syncShuffleLoopUI();
    showToast(loopMode === "one" ? "Loop: Single Track" : loopMode === "all" ? "Loop: All Tracks" : "Loop: Off");
  });

  btnMiniPrev.addEventListener("click", () => playAdjacentLibraryTrack(-1));
  btnMiniNext.addEventListener("click", () => playAdjacentLibraryTrack(1));
  btnMiniPlay.addEventListener("click", async () => {
    if (!libAudio) return;
    if (libAudio.paused) {
      pauseAllOtherPlayers("library");
      await libAudio.play();
    } else {
      libAudio.pause();
    }
    syncMiniPlayerUI();
  });
  btnMiniClose.addEventListener("click", () => stopLibraryAudio(false));

  // Synced Global Volume controls (sliders, mute buttons, and scroll-wheel ±5%)
  applyGlobalVolume(globalVolume, false);
  [trimVol, miniVol].forEach((sl) => {
    sl.addEventListener("input", () => applyGlobalVolume(Number(sl.value), true));
  });
  [btnTrimMute, btnMiniMute].forEach((btn) => {
    btn.addEventListener("click", toggleGlobalMute);
  });
  [trimVolWrap, miniVolWrap].forEach((wrap) => {
    wrap.addEventListener("wheel", (e) => {
      e.preventDefault();
      const delta = e.deltaY < 0 ? 0.05 : -0.05;
      applyGlobalVolume(globalVolume + delta, true);
    }, { passive: false });
  });

  // Interactive draggable & clickable seek bar for Library Player
  const seekLibraryTo = (clientX: number) => {
    if (!libAudio || !Number.isFinite(libAudio.duration) || libAudio.duration <= 0) return;
    const rect = miniSeekTrack.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    libAudio.currentTime = ratio * libAudio.duration;
    miniProgressFill.style.width = `${ratio * 100}%`;
    miniTimeCur.textContent = formatSec(libAudio.currentTime);
  };
  miniSeekTrack.addEventListener("pointerdown", (e) => {
    isLibScrubbing = true;
    miniSeekTrack.classList.add("is-scrubbing");
    miniSeekTrack.setPointerCapture(e.pointerId);
    seekLibraryTo(e.clientX);
    const onMove = (ev: PointerEvent) => seekLibraryTo(ev.clientX);
    const onUp = () => {
      isLibScrubbing = false;
      miniSeekTrack.classList.remove("is-scrubbing");
      miniSeekTrack.removeEventListener("pointermove", onMove);
      miniSeekTrack.removeEventListener("pointerup", onUp);
      miniSeekTrack.removeEventListener("pointercancel", onUp);
    };
    miniSeekTrack.addEventListener("pointermove", onMove);
    miniSeekTrack.addEventListener("pointerup", onUp);
    miniSeekTrack.addEventListener("pointercancel", onUp);
  });

  // 2.2 Library bulk selection & Keep Best Quality
  btnKeepBest.addEventListener("click", selectLowerQualityDuplicates);
  btnBulkConvert.addEventListener("click", async () => {
    const targets = Array.from(selectedLibPaths);
    if (targets.length === 0) return;
    selectedLibPaths.clear();
    await loadLocalFilesToDeck(targets);
  });
  btnBulkNormalize.addEventListener("click", async () => {
    const targets = Array.from(selectedLibPaths);
    if (targets.length === 0) return;
    if (!(await confirmDialog({ title: "Normalize Selected Files?", detail: `Normalize ${targets.length} selected ${targets.length === 1 ? "file" : "files"} to -14 LUFS in-place. Tags & cover art are preserved.`, confirmLabel: "Normalize" }))) return;
    const job = beginLibBulkJob();
    let ok = 0;
    let fail = 0;
    for (let i = 0; i < targets.length && !job.stop; i++) {
      const p = targets[i];
      btnBulkNormalize.textContent = `Normalizing ${i + 1}/${targets.length}…`;
      if (playingLibPath === p) stopLibraryAudio(false);
      try {
        await invoke<string>("normalize_local_file", { path: p, overwrite: true });
        selectedLibPaths.delete(p);
        ok++;
      } catch {
        fail++;
      }
    }
    btnBulkNormalize.textContent = "Normalize -14 LUFS";
    endLibBulkJob();
    if (job.stop) showToast(`Stopped · ${ok} done · ${targets.length - ok} left`);
    else showToast(fail > 0 ? `Normalized ${ok} tracks (${fail} failed)` : `Normalized ${ok} ${ok === 1 ? "track" : "tracks"} to -14 LUFS`);
    await refreshLibrary();
  });
  btnBulkClear.addEventListener("click", () => {
    if (libBulkJob) {
      libBulkJob.stop = true;
      btnBulkClear.disabled = true;
      btnBulkClear.textContent = "Stopping…";
      return;
    }
    selectedLibPaths.clear();
    syncLibrarySelection();
  });
  btnBulkDelete.addEventListener("click", async () => {
    const targets = Array.from(selectedLibPaths);
    if (targets.length === 0) return;
    if (!(await confirmDialog({ title: "Delete Selected Files?", detail: `Move ${batchScopeLabel(targets.length)} to the Recycle Bin?`, confirmLabel: "Move to Recycle Bin", danger: true }))) return;
    btnBulkDelete.disabled = true;
    btnBulkDelete.textContent = "Deleting…";
    await deleteLibraryFiles(targets);
    btnBulkDelete.disabled = false;
  });

  // 2.5 Playlist real-time filter (debounced 100ms for smooth 200+ track filtering)
  let plFilterTimer: number | undefined;
  playlistFilter.addEventListener("input", () => {
    window.clearTimeout(plFilterTimer);
    plFilterTimer = window.setTimeout(renderTracklist, 100);
  });

  // 2.1 Background Queue Drawer
  let queueLoaded = false; // nothing is saved before the previous queue was read
  let quitting = false;
  let queueBase: { stamp: string; ids: Set<string>; batches: Set<string> } | null = null;
  let lastQueueState = "";
  let queueSaveTimer: number | null = null;
  let queueSaveChain: Promise<void> = Promise.resolve();
  const btnQueueRetryFailed = $<HTMLButtonElement>("btn-queue-retry-failed");
  const btnQueueFilterFailed = $<HTMLButtonElement>("btn-queue-filter-failed");
  const btnQueueClearFailed = $<HTMLButtonElement>("btn-queue-clear-failed");
  const queueResumeBanner = $<HTMLDivElement>("queue-resume-banner");
  const queueResumeText = $<HTMLSpanElement>("queue-resume-text");
  const queueCanceledBanner = $<HTMLDivElement>("queue-canceled-banner");
  const queueCanceledText = $<HTMLSpanElement>("queue-canceled-text");
  const queueFailedBar = $<HTMLDivElement>("queue-failed-bar");
  const queueSummaries = $<HTMLDivElement>("queue-summaries");
  const openQueueDrawer = () => {
    queueBackdrop.classList.remove("hidden");
    queueDrawer.classList.remove("hidden");
    renderQueueDrawer();
  };
  queueDrawerRenderer = renderQueueDrawer;
  const closeQueueDrawer = () => {
    queueBackdrop.classList.add("hidden");
    queueDrawer.classList.add("hidden");
  };
  btnQueueDrawer.addEventListener("click", openQueueDrawer);
  btnQueueClose.addEventListener("click", closeQueueDrawer);
  queueBackdrop.addEventListener("click", closeQueueDrawer);
  btnQueuePause.addEventListener("click", () => {
    bgQueuePaused = !bgQueuePaused;
    invoke("set_queue_paused", { paused: bgQueuePaused }).catch(() => {});
    btnQueuePause.textContent = bgQueuePaused ? "Resume" : "Pause";
    renderQueueDrawer();
    if (!bgQueuePaused) pumpBackgroundQueue();
  });
  btnQueueClear.addEventListener("click", () => {
    bgQueue = bgQueue.filter((it) => it.status !== "done");
    renderQueueDrawer();
  });

function formatElapsedShort(ms: number): string {
  const s = Math.max(0.1, ms / 1000);
  if (s < 60) return `${s.toFixed(1)}s`;
  const m = Math.floor(s / 60);
  if (m >= 60) return `${Math.floor(m / 60)}h ${m % 60}m`;
  const rem = Math.floor(s % 60);
  return `${m}m ${rem}s`;
}

  type QueueCardRefs = {
    card: HTMLDivElement;
    titleEl: HTMLDivElement;
    subEl: HTMLDivElement;
    actsEl: HTMLDivElement;
    fillEl: HTMLDivElement;
    checkEl?: HTMLDivElement;
    lastStatus: string;
    lastOutputPath?: string;
  };
  const queueCardMap = new Map<string, QueueCardRefs>();
  /** Items of the previous session that wait for Resume. */
  let unresumedItems: BgQueueItem[] = [];
  /** Shows only failed items; a reason and a batch narrow it further. */
  let queueFilter: { batchId?: string; reason?: string; check?: boolean } | null = null;

  /** Saved, but the recording may be another version or another song. */
  const needsCheck = (it: BgQueueItem) => it.status === "done" && Boolean(it.source?.reasons.length) && !it.source!.confirmed;

  const matchesQueueFilter = (it: BgQueueItem, f = queueFilter) =>
    !f ||
    ((!f.batchId || it.batchId === f.batchId) &&
      (f.check ? needsCheck(it) : it.status === "error" && (!f.reason || errorReason(it.error) === f.reason)));

  /** Failed items the buttons act on: those of the active filter. */
  const failedItems = () => bgQueue.filter((it) => it.status === "error" && (queueFilter?.check || matchesQueueFilter(it)));

  function resumeQueue() {
    renderQueueDrawer();
    if (activeBgItemId === null && !bgQueuePaused) pumpBackgroundQueue();
  }

  /** Put a finished item back in the queue; a new id keeps late events of the old run away from it. */
  function requeueItem(item: BgQueueItem) {
    const batch = queueBatches.find((b) => b.id === item.batchId);
    if (batch) batch.closed = false;
    activeBgBatchByJobId.delete(item.id);
    item.id = `bg-${bgSeq++}`;
    item.status = "queued";
    item.progress = 0;
    item.speedMbps = 0;
    item.error = undefined;
    item.willRetry = undefined;
    item.startedAtMs = undefined;
    item.elapsedMs = undefined;
  }

  function renderQueueCardActions(refs: QueueCardRefs, item: BgQueueItem) {
    refs.actsEl.innerHTML = "";
    if (item.status === "queued" || item.status === "running") {
      const bCancel = document.createElement("button");
      bCancel.type = "button"; bCancel.className = "lib-action-btn danger"; bCancel.textContent = "Cancel";
      bCancel.addEventListener("click", () => {
        // Only this track stops; the rest of the batch keeps downloading
        item.status = "canceled";
        invoke("cancel_track", { jobId: item.id }).catch(() => {});
        renderQueueDrawer();
      });
      refs.actsEl.appendChild(bCancel);
    } else if (item.status === "error" || item.status === "canceled") {
      const bRetry = document.createElement("button");
      bRetry.type = "button"; bRetry.className = "lib-action-btn"; bRetry.textContent = "Retry";
      bRetry.addEventListener("click", () => {
        requeueItem(item);
        renderQueueDrawer();
        pumpBackgroundQueue();
      });
      const canFind = item.status === "error" && canPickSource(item.track) && !["Network", "File problem"].includes(errorReason(item.error));
      if (canFind) {
        const bFind = document.createElement("button");
        bFind.type = "button"; bFind.className = "lib-action-btn"; bFind.textContent = "Find Source";
        bFind.addEventListener("click", () => findSourceForItem(item));
        refs.actsEl.appendChild(bFind);
      }
      refs.actsEl.appendChild(bRetry);
    } else if (item.status === "done" && item.outputPath) {
      const bOpen = document.createElement("button");
      bOpen.type = "button"; bOpen.className = "lib-action-btn"; bOpen.textContent = "Folder";
      bOpen.addEventListener("click", () => {
        invoke("reveal_in_explorer", { path: item.outputPath }).catch(() => {});
      });
      refs.actsEl.appendChild(bOpen);
    }
    refs.checkEl?.remove();
    refs.checkEl = needsCheck(item) ? createCheckRow(item) : undefined;
    if (refs.checkEl) refs.card.insertBefore(refs.checkEl, refs.card.lastElementChild);
    refs.lastStatus = cardState(item);
    refs.lastOutputPath = item.outputPath;
  }

  const cardState = (item: BgQueueItem) => `${item.status}${needsCheck(item) ? "?" : ""}`;

  /** Failed track: pick a recording by hand, then download it with the same settings. */
  function findSourceForItem(item: BgQueueItem) {
    openSourcePicker({
      query: `${item.track.artist} ${item.track.title}`.trim(),
      wantedSec: matchLengthOf(item.track),
      onPick: async (cand) => {
        if (item.status !== "error") return;
        try {
          await useSourceForTrack(item.track, cand);
        } catch (err) {
          showToast(`Switch source failed: ${err}`, { type: "error" });
          return;
        }
        requeueItem(item);
        resumeQueue();
      },
    });
  }

  /** What was found instead of the wanted recording, with Play, Keep and Replace. */
  function createCheckRow(item: BgQueueItem): HTMLDivElement {
    const source = item.source!;
    const row = document.createElement("div");
    row.className = "queue-check";
    const text = document.createElement("div");
    text.className = "queue-item-sub";
    const badge = document.createElement("span");
    badge.className = `badge-dup${source.weak ? " is-weak" : ""}`;
    badge.textContent = source.reasons.join(" · ");
    const length = source.durationSec ? ` · ${formatDuration(source.durationSec * 1000)}` : "";
    const wanted = source.wantedSec ? ` (wanted ${formatDuration(source.wantedSec * 1000)})` : "";
    text.append(badge, ` ${source.title}`);
    const where = document.createElement("div");
    where.className = "queue-item-sub";
    where.textContent = `${source.channel}${length}${wanted}`;
    text.title = `${source.title}\n${where.textContent}`;
    const acts = document.createElement("div");
    acts.className = "queue-item-actions";
    const add = (label: string, title: string, run: () => void) => {
      const b = document.createElement("button");
      b.type = "button"; b.className = "lib-action-btn"; b.textContent = label; b.title = title;
      b.addEventListener("click", run);
      acts.appendChild(b);
    };
    add("Play", "Play or pause the saved file", async () => {
      try {
        await playLibraryTrack(await invoke<LibraryTrack>("get_library_track", { path: item.outputPath }));
      } catch (err) {
        showToast(`Playback failed: ${err}`, { type: "error" });
      }
    });
    add("Keep", "This is the right recording", async () => {
      source.confirmed = true;
      renderQueueDrawer();
      await invoke("confirm_match", { spec: matchSpecOf(item.track), source, replaced: null }).catch(() => {});
    });
    const isEdited = item.trimStartSec !== null || item.trimEndSec !== null || item.fadeInSec !== null || item.fadeOutSec !== null;
    if (!isEdited) {
      add("Replace", "Put another recording into this file", () => {
        openSourcePicker({
          query: `${item.track.artist} ${item.track.title}`.trim(),
          wantedSec: source.wantedSec,
          currentUrl: source.url,
          onPick: async (cand) => {
            try {
              await replaceFileAudio(item.outputPath!, cand, matchSpecOf(item.track), source.url, item.normalizeAudio);
              item.source = pickedMatch(cand, source.wantedSec);
            } catch (err) {
              showToast(`Audio was not replaced: ${err}`, { type: "error" });
            }
            renderQueueDrawer();
          },
        });
      });
    }
    row.append(text, where, acts);
    return row;
  }

  function queueHoldText(hold: QueueHold): string {
    if (hold.kind === "offline") return "Waiting for connection · continues on its own";
    const drive = /^[a-z]:/i.exec(hold.path)?.[0].toUpperCase() ?? hold.path;
    return `Disk full · ${formatBytes(hold.freeBytes)} free on ${drive}, needs ${formatBytes(hold.neededBytes)}`;
  }

  function renderQueueDrawer() {
    const activeCount = bgQueue.filter((it) => it.status === "queued" || it.status === "running").length;
    const pendingCount = activeCount + unresumedItems.length;
    queueBadge.textContent = String(pendingCount);
    queueBadge.classList.toggle("hidden", pendingCount === 0);
    const failedCount = bgQueue.filter((it) => it.status === "error").length;
    queueErrorBadge.textContent = String(failedCount);
    queueErrorBadge.classList.toggle("hidden", failedCount === 0);
    scheduleQueueSave();
    btnQueueDrawer.classList.toggle("has-active", activeCount > 0);
    btnQueuePause.textContent = bgQueuePaused ? "Resume" : "Pause";

    // Skip expensive DOM updates when the Queue Drawer is closed!
    if (queueDrawer.classList.contains("hidden")) return;

    const canceledCount = bgQueue.filter((it) => it.status === "canceled").length;
    queueCanceledBanner.classList.toggle("hidden", canceledCount < 2);
    queueCanceledText.textContent = `${canceledCount} canceled`;
    queueResumeBanner.classList.toggle("hidden", unresumedItems.length === 0);
    queueResumeText.textContent = `${unresumedItems.length} interrupted ${unresumedItems.length === 1 ? "download" : "downloads"} saved`;
    renderBatchSummaries();
    if (queueFilter && !bgQueue.some((it) => matchesQueueFilter(it))) queueFilter = null;
    queueFailedBar.classList.toggle("hidden", failedCount === 0);
    btnQueueFilterFailed.classList.toggle("active", queueFilter !== null);
    btnQueueClearFailed.classList.toggle("hidden", queueFilter === null);

    if (bgQueue.length === 0) {
      queueCardMap.clear();
      queueSub.textContent = "Idle · drop links anytime";
      queueList.innerHTML = `<div class="queue-empty">Queue is empty.<br/>Export tracks to run downloads in the background.</div>`;
      return;
    }
    const doneCount = bgQueue.filter((it) => it.status === "done").length;
    const runningCount = bgQueue.filter((it) => it.status === "running").length;
    queueSub.textContent = bgQueuePaused
      ? runningCount > 0
        ? `Pausing · finishing ${runningCount} started · ${activeCount - runningCount} waiting`
        : `Paused · ${activeCount} pending · ${doneCount} done`
      : queueHold && activeCount > 0
        ? queueHoldText(queueHold)
      : activeCount > 0
        ? `${activeCount} active · ${doneCount} completed`
        : lastBatchElapsedSummary
          ? `All done · ${doneCount} completed (${lastBatchElapsedSummary})`
          : `All done · ${doneCount} completed`;

    // Clear empty-state placeholder if transitioning from empty -> non-empty
    const emptyEl = queueList.querySelector(".queue-empty");
    if (emptyEl) emptyEl.remove();

    const aliveIds = new Set<string>();
    bgQueue.forEach((item) => {
      aliveIds.add(item.id);
      let refs = queueCardMap.get(item.id);
      if (!refs) {
        const card = document.createElement("div");
        const top = document.createElement("div");
        top.className = "queue-item-top";
        const meta = document.createElement("div");
        meta.className = "queue-item-meta";
        const titleEl = document.createElement("div");
        titleEl.className = "queue-item-title";
        const subEl = document.createElement("div");
        subEl.className = "queue-item-sub";
        meta.append(titleEl, subEl);
        const actsEl = document.createElement("div");
        actsEl.className = "queue-item-actions";
        top.append(meta, actsEl);
        const bar = document.createElement("div");
        bar.className = "queue-item-bar";
        const fillEl = document.createElement("div");
        fillEl.className = "queue-item-fill";
        bar.appendChild(fillEl);
        card.append(top, bar);
        queueList.appendChild(card);
        refs = { card, titleEl, subEl, actsEl, fillEl, lastStatus: "", lastOutputPath: undefined };
        queueCardMap.set(item.id, refs);
      }

      refs.card.className = `queue-item${item.status === "done" ? " is-done" : ""}${item.status === "error" ? " is-error" : ""}${matchesQueueFilter(item) ? "" : " hidden"}`;
      const title = item.customFilename || item.track.title;
      refs.titleEl.textContent = title;
      const artist = item.track.artist && !foldText(title).includes(foldText(item.track.artist)) ? `${item.track.artist} · ` : "";

      if (item.status === "running") {
        const spd = item.speedMbps > 0 ? ` · ${item.speedMbps.toFixed(1)} MB/s` : "";
        refs.subEl.textContent = `${artist}${item.format.toUpperCase()} · ${Math.round(item.progress)}%${spd}`;
        refs.subEl.title = "";
      } else if (item.status === "queued") {
        refs.subEl.textContent = `${artist}${item.format.toUpperCase()} · ${item.willRetry ? "Will retry at the end" : "Queued"}`;
        refs.subEl.title = item.error || "";
      } else if (item.status === "done") {
        const dt = item.elapsedMs ? ` · ${formatElapsedShort(item.elapsedMs)}` : "";
        refs.subEl.textContent = `${artist}${item.format.toUpperCase()} · Saved ✓${dt}`;
        refs.subEl.title = "";
      } else if (item.status === "canceled") {
        refs.subEl.textContent = `${artist}${item.format.toUpperCase()} · Canceled`;
        refs.subEl.title = "";
      } else {
        refs.subEl.textContent = `${artist}${item.error || "Download failed"}`;
        refs.subEl.title = item.error || "";
      }

      if (refs.lastStatus !== cardState(item) || refs.lastOutputPath !== item.outputPath) {
        renderQueueCardActions(refs, item);
      }
      refs.fillEl.style.width = `${item.status === "done" ? 100 : Math.max(0, Math.min(100, item.progress))}%`;
    });

    // Remove DOM nodes for cleared items
    for (const [id, refs] of Array.from(queueCardMap.entries())) {
      if (!aliveIds.has(id)) {
        refs.card.remove();
        queueCardMap.delete(id);
      }
    }
  }

  /** Worth keeping after a restart. */
  const isUnsettled = (it: BgQueueItem) => it.status !== "done" || needsCheck(it);

  const batchItems = (batch: QueueBatch) => [...unresumedItems, ...bgQueue].filter((it) => it.batchId === batch.id);

  /** Forget batches whose result was closed and which have nothing left to finish. */
  function pruneBatches() {
    queueBatches = queueBatches.filter((b) => (!b.closed && b.saved > 0) || batchItems(b).some(isUnsettled));
  }

  function renderBatchSummaries() {
    queueSummaries.innerHTML = "";
    const finished = queueBatches.filter(
      (b) => !b.closed && !batchItems(b).some((it) => it.status === "queued" || it.status === "running")
    );
    finished.reverse().forEach((batch) => {
      const items = batchItems(batch);
      const failed = items.filter((it) => it.status === "error");
      const toCheck = items.filter(needsCheck).length;
      const canceled = items.filter((it) => it.status === "canceled").length;
      const row = document.createElement("div");
      row.className = "queue-summary";
      const top = document.createElement("div");
      top.className = "queue-item-top";
      const text = document.createElement("div");
      text.className = "queue-item-meta";
      const title = document.createElement("div");
      title.className = "queue-item-title";
      title.textContent = title.title = batch.title;
      const sub = document.createElement("div");
      sub.className = "queue-item-sub";
      sub.textContent = [
        `${batch.saved} saved`,
        failed.length > 0 ? `${failed.length} failed` : "",
        canceled > 0 ? `${canceled} canceled` : "",
        batch.elapsedMs > 0 ? formatElapsedShort(batch.elapsedMs) : "",
      ].filter(Boolean).join(" · ");
      text.append(title, sub);
      const close = document.createElement("button");
      close.type = "button"; close.className = "win-btn"; close.title = "Close"; close.textContent = "×";
      close.addEventListener("click", () => {
        batch.closed = true;
        if (queueFilter?.batchId === batch.id) queueFilter = null;
        pruneBatches();
        renderQueueDrawer();
      });
      top.append(text, close);
      row.appendChild(top);

      const chips = document.createElement("div");
      chips.className = "queue-summary-reasons";
      const addChip = (label: string, title: string, active: boolean, filter: NonNullable<typeof queueFilter>) => {
        const chip = document.createElement("button");
        chip.type = "button";
        chip.className = `btn-sec btn-xs${active ? " active" : ""}`;
        chip.textContent = label;
        chip.title = title;
        chip.addEventListener("click", () => {
          queueFilter = active ? null : filter;
          renderQueueDrawer();
        });
        chips.appendChild(chip);
      };
      const isBatchFilter = queueFilter?.batchId === batch.id;
      if (toCheck > 0) {
        addChip(`Check matches ${toCheck}`, "Saved tracks that may be another version or another song", isBatchFilter && Boolean(queueFilter?.check), { batchId: batch.id, check: true });
      }
      if (failed.length > 0) {
        const reasons = new Map<string, BgQueueItem[]>();
        failed.forEach((it) => {
          const reason = errorReason(it.error);
          reasons.set(reason, [...(reasons.get(reason) ?? []), it]);
        });
        reasons.forEach((list, reason) => {
          const title = reason === "Other" ? [...new Set(list.map((it) => it.error || "Download failed"))].slice(0, 8).join("\n") : `Show: ${reason}`;
          addChip(`${reason} ${list.length}`, title, isBatchFilter && queueFilter?.reason === reason, { batchId: batch.id, reason });
        });
      }
      if (chips.childElementCount > 0) row.appendChild(chips);
      queueSummaries.appendChild(row);
    });
  }

  function createQueueBatch(title: string, outputDir: string, order?: PlaylistEntry[]): QueueBatch {
    pruneBatches();
    const batch: QueueBatch = {
      id: `batch-${Date.now()}-${bgSeq++}`, title, outputDir, order, saved: 0, elapsedMs: 0, closed: false,
    };
    queueBatches.push(batch);
    return batch;
  }

  const playlistOrder = (tracks: TrackInfo[]): PlaylistEntry[] =>
    tracks.map((t) => ({
      title: t.title, artist: t.artist, permalinkUrl: t.permalinkUrl, fileName: applyFilenameTemplate(t), durationMs: Math.round(t.durationMs),
    }));

  async function writePlaylistFile(outputDir: string, title: string, entries: PlaylistEntry[]) {
    if (!chkPlaylistFile.checked) return;
    try {
      await invoke("write_playlist_file", { outputDir, title, entries });
    } catch (err) {
      showToast(`Could not save the playlist file: ${err}`, { type: "warn" });
    }
  }

  function writeBatchPlaylist(batch: QueueBatch) {
    if (!batch.order) return;
    const saved = new Map(batchItems(batch).filter((it) => it.outputPath).map((it) => [it.track.permalinkUrl, it.outputPath]));
    writePlaylistFile(batch.outputDir, batch.title, batch.order.map((e) => ({ ...e, path: e.permalinkUrl ? saved.get(e.permalinkUrl) : undefined })));
  }

  let activeBgBatchIds: string[] = [];
  let activeBgBatchByJobId = new Map<string, BgQueueItem>();

  async function pumpBackgroundQueue() {
    if (bgQueuePaused || activeBgItemId !== null) return;
    const first = bgQueue.find((it) => it.status === "queued");
    if (!first) {
      isDownloading = false;
      updateDownloadButton();
      finishTaskbarProgress();
      renderQueueDrawer();
      return;
    }

    // Send ALL compatible queued tracks at once so Rust's decoupled I/O + CPU pools run a
    // continuous sliding window with ZERO batch-boundary stalls (no waiting for groups of 3)!
    const maxBatch = Math.max(1, Number(rangeConcurrency.value || config?.concurrency || 4));
    const batch = bgQueue.filter(
      (it) =>
        it.status === "queued" &&
        it.outputDir === first.outputDir &&
        it.format === first.format &&
        it.quality === first.quality &&
        it.playlistTitle === first.playlistTitle &&
        it.createPlaylistSubfolder === first.createPlaylistSubfolder &&
        it.normalizeAudio === first.normalizeAudio &&
        it.embedArtwork === first.embedArtwork &&
        it.embedMetadata === first.embedMetadata &&
        it.flacCompression === first.flacCompression &&
        it.downloadLyrics === first.downloadLyrics &&
        it.encodingSpeed === first.encodingSpeed &&
        it.ytCookiesBrowser === first.ytCookiesBrowser &&
        it.sponsorblockEnabled === first.sponsorblockEnabled &&
        it.embedWavMarkers === first.embedWavMarkers
    );

    activeBgItemId = first.id;
    activeBgBatchIds = batch.map((b) => b.id);
    activeBgBatchByJobId = new Map<string, BgQueueItem>();
    for (const b of batch) {
      activeBgBatchByJobId.set(b.id, b);
    }
    activeBatchStartMs = performance.now();
    setTaskbarProgress(ProgressBarStatus.Normal, 0);
    lastBatchElapsedSummary = "";
    // Keep items as "queued" until Rust actually starts downloading/converting them!
    renderQueueDrawer();

    try {
      await invoke("start_download", {
        request: {
          playlistTitle: first.playlistTitle,
          tracks: batch.map((b) => ({
            jobId: b.id,
            track: b.track,
            customFilename: b.customFilename,
            trimStartSec: b.trimStartSec,
            trimEndSec: b.trimEndSec,
            fadeInSec: b.fadeInSec,
            fadeOutSec: b.fadeOutSec,
          })),
          outputDir: first.outputDir,
          format: first.format,
          quality: first.quality,
          embedArtwork: first.embedArtwork,
          embedMetadata: first.embedMetadata,
          createPlaylistSubfolder: first.createPlaylistSubfolder,
          concurrency: maxBatch,
          normalizeAudio: first.normalizeAudio,
          flacCompression: first.flacCompression,
          downloadLyrics: first.downloadLyrics,
          encodingSpeed: first.encodingSpeed,
          ytCookiesBrowser: first.ytCookiesBrowser,
          sponsorblockEnabled: first.sponsorblockEnabled,
          embedWavMarkers: first.embedWavMarkers,
        },
      });
    } catch (err) {
      batch.forEach((b) => {
        b.status = "error";
        b.error = String(err);
      });
      taskbarFailed = true;
      activeBgItemId = null;
      activeBgBatchIds = [];
      activeBgBatchByJobId.clear();
      renderQueueDrawer();
      pumpBackgroundQueue();
    }
  }

  await listen<FfmpegDownloadEvent>("ffmpeg-download", (ev) => {
    ffmpegBannerMsg.textContent = ev.payload.message;
    ffmpegProgressFill.style.width = `${ev.payload.progress}%`;
  });

  await listen<DownloadProgressEvent>("download-progress", (ev) => {
    queueJobs.set(ev.payload.jobId, ev.payload);
    if (activeBgBatchByJobId.size > 0) {
      const cur = activeBgBatchByJobId.get(ev.payload.jobId);
      // "done" wins over a cancel that came too late: the file was saved
      if (cur && (cur.status !== "canceled" || ev.payload.stage === "done")) {
        cur.progress = ev.payload.progress;
        cur.speedMbps = ev.payload.speedMbps;
        if (ev.payload.outputPath) cur.outputPath = ev.payload.outputPath;
        if (ev.payload.stage === "downloading" || ev.payload.stage === "converting" || ev.payload.stage === "tagging") {
          if (!cur.startedAtMs) cur.startedAtMs = performance.now();
          cur.status = "running";
        } else if (ev.payload.stage === "done") {
          if (cur.startedAtMs && !cur.elapsedMs) cur.elapsedMs = performance.now() - cur.startedAtMs;
          const batch = cur.status !== "done" ? queueBatches.find((b) => b.id === cur.batchId) : undefined;
          if (batch) batch.saved++;
          cur.status = "done";
          cur.source = ev.payload.source;
          cur.progress = 100;
        } else if (ev.payload.stage === "queued" || ev.payload.stage === "retry") {
          // Put back by the engine: a lost connection, a full disk, or a second try later
          cur.status = "queued";
          cur.startedAtMs = undefined;
          if (ev.payload.stage === "retry") {
            cur.willRetry = true;
            cur.error = ev.payload.error;
          }
        } else if (ev.payload.stage === "cancelled") {
          cur.status = "canceled";
        } else if (ev.payload.stage === "error") {
          cur.status = "error";
          cur.error = ev.payload.error || "Download failed";
        }
        // Throttled via scheduleProgressUiRefresh() in updateExportProgressFromQueue()
      }
    }
    updateExportProgressFromQueue();
  });

  await listen<QueueHold | null>("queue-hold", (ev) => {
    queueHold = ev.payload;
    if (queueHold) showToast(queueHoldText(queueHold), { type: "warn" });
    renderQueueDrawer();
    updateExportProgressFromQueue();
  });

  await listen<string | null>("download-batch-finished", (ev) => {
    let firstErr: string | null = ev.payload;
    let hadCancelled = false;
    let doneInBatch = 0;
    queueJobs.forEach((j) => {
      if (j.stage === "error" && !firstErr) firstErr = j.error || "Track download failed";
      if (j.stage === "cancelled") hadCancelled = true;
    });
    if (activeBgBatchIds.length > 0) {
      const batchIdSet = new Set(activeBgBatchIds);
      for (const cur of bgQueue) {
        if (!batchIdSet.has(cur.id)) continue;
        if (cur.status === "running" || cur.status === "queued") {
          // Every track reports its own result, so one still open here never finished
          cur.status = "error";
          cur.error = ev.payload || "Download did not finish";
          firstErr = firstErr || cur.error;
        }
      }
      let finishedCount = 0;
      let errInBatch = 0;
      for (const cur of bgQueue) {
        if (!batchIdSet.has(cur.id)) continue;
        if (cur.status !== "canceled") finishedCount++;
        if (cur.status === "done") doneInBatch++;
        else if (cur.status === "error") errInBatch++;
      }
      const elapsedBatch = activeBatchStartMs ? performance.now() - activeBatchStartMs : 0;
      if (elapsedBatch > 0 && doneInBatch > 0) {
        lastBatchElapsedSummary = formatElapsedShort(elapsedBatch);
        const msg =
          errInBatch > 0
            ? `Downloaded ${doneInBatch}/${finishedCount} tracks in ${lastBatchElapsedSummary} (${errInBatch} failed)`
            : finishedCount > 1
              ? `Downloaded ${finishedCount} tracks in ${lastBatchElapsedSummary}`
              : `Saved track in ${lastBatchElapsedSummary}`;
        showToast(msg);
      }
      queueBatches
        .filter((b) => bgQueue.some((it) => it.batchId === b.id && batchIdSet.has(it.id)))
        .forEach((b) => {
          b.elapsedMs += elapsedBatch;
          if (!batchItems(b).some((it) => it.status === "queued")) writeBatchPlaylist(b);
        });
      activeBgItemId = null;
      activeBgBatchIds = [];
      activeBgBatchByJobId.clear();
      activeBatchStartMs = null;
      queueJobs.clear();
      renderQueueDrawer();
      if (currentTab === "library") refreshLibrary();

      if (firstErr) taskbarFailed = true;
      const hasMore = !bgQueuePaused && bgQueue.some((it) => it.status === "queued");
      if (hasMore) {
        pumpBackgroundQueue();
        return;
      }
    }

    isDownloading = false;
    finishTaskbarProgress();
    if (firstErr) {
      triggerExportErrorState(firstErr);
    } else if (hadCancelled && doneInBatch === 0) {
      exportButtonState = "idle";
      updateDownloadButton();
    } else {
      triggerExportSuccessPop();
    }
  });

  btnInstallFfmpeg.addEventListener("click", async () => {
    btnInstallFfmpeg.disabled = true; btnInstallFfmpeg.textContent = "Downloading…";
    ffmpegProgressTrack.classList.remove("hidden");
    try { await invoke("install_ffmpeg"); await refreshFfmpegStatus(); }
    catch (e) { ffmpegBannerMsg.textContent = `FFmpeg error: ${e}`; btnInstallFfmpeg.disabled = false; btnInstallFfmpeg.textContent = "Retry"; }
  });

  btnResolve.addEventListener("click", handleResolve);
  urlInput.addEventListener("input", () => {
    btnUrlClear.classList.toggle("hidden", urlInput.value.length === 0);
    syncAnalyzeButtonState();
  });
  btnUrlClear.addEventListener("click", (e) => {
    e.stopPropagation();
    urlInput.value = "";
    btnUrlClear.classList.add("hidden");
    urlError.classList.add("hidden");
    syncAnalyzeButtonState();
    urlInput.focus();
  });
  urlInput.addEventListener("keydown", (e) => { if (e.key === "Enter") handleResolve(); });
  urlInput.addEventListener("paste", (e) => {
    const pasted = e.clipboardData?.getData("text")?.trim() ?? "";
    const urls = extractUrlsFromText(pasted);
    if (urls.length >= 1) {
      e.preventDefault();
      const joined = urls.join(" ");
      urlInput.value = joined;
      btnUrlClear.classList.remove("hidden");
      handleResolve();
    }
  });

  // Drag & Drop of Spotify playlists / albums / tracks & web links directly from Spotify Desktop or any browser!
  const normalizeDraggedUrl = (raw: string): string | null => {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    const spUri = trimmed.match(/spotify:(track|playlist|album):([A-Za-z0-9]+)/i);
    if (spUri) return `https://open.spotify.com/${spUri[1].toLowerCase()}/${spUri[2]}`;
    const httpMatch = trimmed.match(/https?:\/\/[^\s"'<>]+/i);
    if (httpMatch && isSupportedStreamingUrl(httpMatch[0])) return httpMatch[0];
    return null;
  };
  const extractDroppedUrl = (dt: DataTransfer | null): string | null => {
    if (!dt) return null;
    const uriList = dt.getData("text/uri-list");
    if (uriList) {
      for (const line of uriList.split(/\r?\n/)) {
        if (line.startsWith("#")) continue;
        const u = normalizeDraggedUrl(line);
        if (u) return u;
      }
    }
    const plain = dt.getData("text/plain");
    if (plain) {
      const u = normalizeDraggedUrl(plain);
      if (u) return u;
    }
    const html = dt.getData("text/html");
    if (html) {
      const u = normalizeDraggedUrl(html);
      if (u) return u;
    }
    return null;
  };
  let urlDragDepth = 0;
  document.addEventListener("dragenter", (e) => {
    if (!e.dataTransfer) return;
    urlDragDepth++;
    if (Array.from(e.dataTransfer.types).includes("Files")) {
      idleStage.classList.add("is-dragover");
      deckLeft.classList.add("is-dragover");
    } else {
      urlBarEl.classList.add("url-drop-active");
    }
  });
  document.addEventListener("dragover", (e) => {
    if (!e.dataTransfer) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "copy";
  });
  document.addEventListener("dragleave", () => {
    urlDragDepth = Math.max(0, urlDragDepth - 1);
    if (urlDragDepth === 0) {
      urlBarEl.classList.remove("url-drop-active");
      idleStage.classList.remove("is-dragover");
      deckLeft.classList.remove("is-dragover");
    }
  });
  document.addEventListener("drop", async (e) => {
    urlDragDepth = 0;
    urlBarEl.classList.remove("url-drop-active");
    idleStage.classList.remove("is-dragover");
    deckLeft.classList.remove("is-dragover");
    if (!e.dataTransfer) return;
    e.preventDefault();

    // 1. Local audio/video files dropped from Library or Windows Explorer
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      if (draggingLibraryPath) {
        const libPath = draggingLibraryPath;
        draggingLibraryPath = null;
        if (currentTab !== "home") switchTab("home");
        await loadLocalFilesToDeck([libPath]);
        return;
      }
      const files = Array.from(e.dataTransfer.files).filter((f) =>
        /\.(mp4|mkv|webm|mov|avi|wav|flac|mp3|m4a|aac|ogg|opus)$/i.test(f.name)
      );
      if (files.length === 0) {
        showToast("Unsupported file format (use .mp4, .mkv, .wav, .flac, .mp3, .m4a, .ogg, .opus)", { type: "warn" });
        return;
      }
      if (currentTab !== "home") switchTab("home");
      try {
        const resolvedPaths = await Promise.all(
          files.map(async (f) => {
            // Prefer the REAL original file path in Library/outputDir before staging a temp copy!
            const inMem = libraryTracks.find(
              (tr) => tr.filename.toLowerCase() === f.name.toLowerCase() && (tr.sizeBytes === f.size || f.size === 0)
            );
            if (inMem) return inMem.path;
            const onDisk = await invoke<string | null>("find_local_file_in_library", {
              filename: f.name,
              sizeBytes: f.size,
            }).catch(() => null);
            if (onDisk) return onDisk;
            const buf = await f.arrayBuffer();
            return invoke<string>("stage_dropped_local_file", buf, {
              headers: { "x-filename": encodeURIComponent(f.name) },
            });
          })
        );
        await loadLocalFilesToDeck(resolvedPaths);
      } catch (err) {
        showToast(`Drop failed: ${err}`, { type: "error" });
      }
      return;
    }

    // 2. Spotify Desktop playlists / albums / tracks & browser links
    const url = extractDroppedUrl(e.dataTransfer);
    if (!url) return;
    if (currentTab !== "home") switchTab("home");
    urlInput.value = url;
    btnUrlClear.classList.remove("hidden");
    handleResolve();
  });

  // Switch YouTube Audio Source modal (for Spotify / YT single tracks)
  btnSourceClose.addEventListener("click", () => sourceModal.classList.add("hidden"));
  sourceModal.addEventListener("click", (e) => { if (e.target === sourceModal) sourceModal.classList.add("hidden"); });
  btnSwitchSource.addEventListener("click", () => {
    const t = getActiveDeckTrack();
    if (!t) return;
    openSourcePicker({
      query: `${t.artist || ""} ${t.title || ""}`.trim(),
      wantedSec: matchLengthOf(t),
      currentUrl: t.bestStream?.url.startsWith("ytdlp::") ? t.bestStream.url.slice("ytdlp::".length) : undefined,
      onPick: async (cand) => {
        const active = getActiveDeckTrack();
        if (!active || active.id !== t.id) return;
        stopAndResetPreviewAudio();
        try {
          await useSourceForTrack(active, cand);
        } catch (err) {
          showToast(`Switch source failed: ${err}`, { type: "error" });
          return;
        }
        if (cand.durationSec > 0) active.durationMs = cand.durationSec * 1000;
        if (getActiveDeckTrack() === active) renderPreview();
        showToast(`Source switched: ${cand.channel}`);
      },
    });
  });

  // Format 2x2 grid
  document.querySelectorAll<HTMLButtonElement>(".fmt-btn[data-fmt]:not(.ob-fmt)").forEach((btn) => {
    btn.addEventListener("click", async () => {
      clearRevealState();
      selectFormat.value = btn.dataset.fmt || "m4a";
      selectQuality.value = btn.dataset.q || "best";
      syncFormatButtonsUI();
  enhanceCustomSelects();
      await persistConfig();
    });
  });
  selectQuality.addEventListener("change", async () => {
    clearRevealState();
    updateEstimatedFileSize();
    updateUpscaleWarning();
    await persistConfig();
  });
  selectFadeIn.addEventListener("change", () => { clearRevealState(); drawWaveform(); });
  selectFadeOut.addEventListener("change", () => { clearRevealState(); drawWaveform(); });
  chkWavMarkers.addEventListener("change", persistConfig);

  // Pro Trimmer: Loop Selection (L), Drag Slice to DAW, Experimental Chapters
  const toggleTrimLoop = () => {
    trimLoopEnabled = !trimLoopEnabled;
    btnTrimLoop.classList.toggle("active", trimLoopEnabled);
    showToast(trimLoopEnabled ? "Loop Selection ON" : "Loop Selection OFF");
  };
  btnTrimLoop.addEventListener("click", toggleTrimLoop);

  btnDragSlice.addEventListener("click", async () => {
    const t = getActiveDeckTrack();
    if (!t) return;
    btnDragSlice.disabled = true;
    btnDragSlice.textContent = "Slicing…";
    try {
      const localSrc = t.bestStream?.url?.startsWith("local::")
        ? t.bestStream.url.slice("local::".length)
        : null;
      const wavPath = await invoke<string>("export_drag_slice", {
        trackId: t.id,
        title: filenameInput.value.trim() || t.title || "slice",
        localSourcePath: localSrc,
        trimStartSec: trimStartSec > 0.05 ? trimStartSec : null,
        trimEndSec: trimEndSec < trackDurationSec - 0.05 ? trimEndSec : null,
        totalDurationSec: trackDurationSec,
        fadeInSec: Number(selectFadeIn.value || 0) > 0 ? Number(selectFadeIn.value) : null,
        fadeOutSec: Number(selectFadeOut.value || 0) > 0 ? Number(selectFadeOut.value) : null,
      });
      showToast("WAV slice ready — dragging to DAW / Explorer");
      await invoke("start_file_drag", { path: wavPath });
    } catch (err) {
      showToast(`Drag Slice: ${err}`);
    } finally {
      btnDragSlice.disabled = false;
      btnDragSlice.textContent = "Drag Slice";
    }
  });

  // Experimental 3.3: Chapter / Setlist Splitter
  btnChaptersClose.addEventListener("click", () => chaptersModal.classList.add("hidden"));
  chaptersModal.addEventListener("click", (e) => { if (e.target === chaptersModal) chaptersModal.classList.add("hidden"); });
  btnChapters.addEventListener("click", async () => {
    const t = getActiveDeckTrack();
    if (!t) return;
    const rawUrl = t.bestStream?.url?.replace(/^ytdlp::/, "") || t.permalinkUrl;
    chaptersSub.textContent = "Scanning chapters…";
    chaptersList.innerHTML = `<div class="bt-prev-row"><span>Detecting chapters…</span></div>`;
    chaptersModal.classList.remove("hidden");
    try {
      const chs = await invoke<{ title: string; startSec: number; endSec: number }[]>("detect_track_chapters", { url: rawUrl });
      chaptersList.innerHTML = "";
      if (!chs.length) {
        chaptersSub.textContent = "No chapters found on this track";
        chaptersList.innerHTML = `<div class="bt-prev-row"><span>No YouTube/SoundCloud chapters embedded.</span></div>`;
        return;
      }
      chaptersSub.textContent = `${chs.length} chapters found — click one to select its trim range`;
      chs.forEach((ch, idx) => {
        const b = document.createElement("button");
        b.type = "button";
        b.className = "source-item";
        b.innerHTML = `<div class="source-meta"><span class="source-title"></span><span class="source-sub"></span></div>`;
        (b.querySelector(".source-title") as HTMLElement).textContent = `${idx + 1}. ${ch.title}`;
        (b.querySelector(".source-sub") as HTMLElement).textContent = `${formatSec(ch.startSec, false)} → ${formatSec(ch.endSec, false)}`;
        b.addEventListener("click", () => {
          trimStartSec = Math.max(0, ch.startSec);
          trimEndSec = Math.min(trackDurationSec, ch.endSec);
          filenameInput.value = sanitizeFilenameClient(ch.title);
          drawWaveform();
          chaptersModal.classList.add("hidden");
          showToast(`Selected chapter: ${ch.title}`);
        });
        chaptersList.appendChild(b);
      });
    } catch (err) {
      chaptersSub.textContent = "Chapter scan failed";
      chaptersList.innerHTML = `<div class="bt-prev-row"><span></span></div>`;
      (chaptersList.querySelector("span") as HTMLElement).textContent = String(err);
    }
  });

  // Phazmo Beam (Wi-Fi LAN Transfer PC -> Phone)
  const closeBeamModal = async () => {
    beamModal.classList.add("hidden");
    await invoke("stop_beam_server").catch(() => {});
  };
  btnBeamClose.addEventListener("click", closeBeamModal);
  beamModal.addEventListener("click", (e) => { if (e.target === beamModal) closeBeamModal(); });
  btnBeamLib.addEventListener("click", async () => {
    const targets = getBatchTargetTracks();
    if (!targets.length) {
      showToast("No visible audio files to beam");
      return;
    }
    try {
      const info = await invoke<{ url: string; pin: string; trackCount: number; qrSvg: string }>("start_beam_server", {
        paths: targets.map((t) => t.path),
      });
      beamSub.textContent = `Beaming ${info.trackCount} ${info.trackCount === 1 ? "track" : "tracks"} over local Wi-Fi (${batchScopeLabel(targets.length)}) — scan QR on Android or iPhone`;
      beamQrWrap.innerHTML = info.qrSvg;
      beamUrl.textContent = info.url.split("?")[0];
      beamPin.textContent = `PIN: ${info.pin}`;
      beamModal.classList.remove("hidden");
    } catch (err) {
      showToast(`Beam error: ${err}`);
    }
  });

  // Ghost Sync (Watched Playlists)
  btnWatchPlaylist.addEventListener("click", async () => {
    if (!resolved || resolved.kind === "track" || !config) return;
    const url = urlInput.value.trim() || resolved.permalinkUrl;
    if (!url) return;
    const list = config.watchedPlaylists || [];
    const idx = list.findIndex((w) => w.url === url);
    if (idx >= 0) {
      list.splice(idx, 1);
      btnWatchPlaylist.textContent = "Watch";
      showToast(`Removed "${resolved.title}" from Ghost Sync`);
    } else {
      list.push({
        url,
        title: resolved.title,
        format: selectFormat.value as AudioFormat,
        quality: selectQuality.value as AudioQuality,
        lastSyncedMs: Date.now(),
      });
      btnWatchPlaylist.textContent = "Watching ✓";
      showToast(`Watching "${resolved.title}"`, { type: "ok", actionLabel: "Sync Now", onAction: () => btnGhostSyncNow.click() });
    }
    config.watchedPlaylists = list;
    syncGhostSyncLabel();
    await persistConfig();
  });

  btnGhostSyncNow.addEventListener("click", () => {
    const list = config?.watchedPlaylists || [];
    if (!list.length) {
      showToast("No watched playlists yet — click 'Watch' on any playlist first");
      return;
    }
    syncWatchedPlaylists(list);
  });

  let ghostSyncRunning = false;
  /** `quiet` is the check at startup: it speaks only when there is something to say. */
  async function syncWatchedPlaylists(list: WatchedPlaylist[], quiet = false) {
    if (ghostSyncRunning) return;
    ghostSyncRunning = true;
    btnGhostSyncNow.disabled = true;
    btnGhostSyncNow.textContent = "Syncing…";
    let added = 0;
    let failed = 0;
    try {
      for (const wp of list) {
        let res: ResolveResult;
        try {
          res = await invoke<ResolveResult>("resolve_url", { url: wp.url });
        } catch (err) {
          failed++;
          console.warn(`Ghost Sync: ${wp.title}`, err);
          continue;
        }
        const pendingIds = new Set(
          [...unresumedItems, ...bgQueue].filter((it) => it.status === "queued" || it.status === "running").map((it) => it.track.id)
        );
        const order = chkSubfolder.checked && res.kind !== "track" ? playlistOrder(res.tracks) : undefined;
        const fresh = res.tracks.filter((tr) => tr.duplicateStatus === "none" && !pendingIds.has(tr.id));
        if (fresh.length === 0) {
          if (order) await writePlaylistFile(folderInput.value, res.title, order);
        } else {
          const batch = createQueueBatch(res.title, folderInput.value, order);
          fresh.forEach((tr) => {
            bgQueue.push({
              id: `bg-${bgSeq++}`,
              batchId: batch.id,
              track: tr,
              customFilename: applyFilenameTemplate(tr),
              trimStartSec: null,
              trimEndSec: null,
              fadeInSec: null,
              fadeOutSec: null,
              playlistTitle: chkSubfolder.checked ? res.title : null,
              outputDir: folderInput.value,
              format: wp.format,
              quality: wp.quality,
              embedArtwork: chkArtwork.checked,
              embedMetadata: chkMetadata.checked,
              createPlaylistSubfolder: chkSubfolder.checked,
              normalizeAudio: chkNormalize.checked,
              flacCompression: Number(selectFlacLevel.value || 5),
              downloadLyrics: chkDownloadLyrics.checked,
              encodingSpeed: (selectEncodingSpeed.value as EncodingSpeed) || "balanced",
              ytCookiesBrowser: selectYtCookies.value || "",
              sponsorblockEnabled: chkSponsorblock.checked,
              embedWavMarkers: chkWavMarkers.checked,
              status: "queued",
              progress: 0,
              speedMbps: 0,
            });
          });
          added += fresh.length;
        }
        wp.lastSyncedMs = Date.now();
      }
      await persistConfig();
      if (added > 0) {
        renderQueueDrawer();
        if (activeBgItemId === null && !bgQueuePaused) pumpBackgroundQueue();
        showToast(`Ghost Sync: queued ${added} new ${added === 1 ? "track" : "tracks"}!`);
      } else if (failed === 0 && !quiet) {
        showToast("Ghost Sync: all watched playlists are up to date");
      }
      if (failed > 0) showToast(`Ghost Sync: ${failed} ${failed === 1 ? "playlist" : "playlists"} could not be checked`, { type: "warn" });
    } catch (err) {
      showToast(`Ghost Sync error: ${err}`);
    } finally {
      ghostSyncRunning = false;
      btnGhostSyncNow.disabled = false;
      btnGhostSyncNow.textContent = "Sync Now";
    }
  }

  // Command Palette (Ctrl+K) with full Arrow/Enter navigation & contextual deck commands
  let cmdActiveIdx = 0;
  const btnCmdOpen = $<HTMLButtonElement>("btn-cmd-open");
  const syncCmdActive = () => {
    const items = Array.from(cmdList.querySelectorAll<HTMLButtonElement>(".cmd-item"));
    if (items.length === 0) return;
    cmdActiveIdx = ((cmdActiveIdx % items.length) + items.length) % items.length;
    items.forEach((b, idx) => b.classList.toggle("active", idx === cmdActiveIdx));
    items[cmdActiveIdx]?.scrollIntoView({ block: "nearest" });
  };
  const renderCmdPalette = () => {
    const q = cmdInput.value.trim().toLowerCase();
    cmdList.innerHTML = "";
    cmdActiveIdx = 0;
    const activeTrack = getActiveDeckTrack();
    const actions: { label: string; sub: string; kbd?: string; run: () => void }[] = [];
    if (activeTrack) {
      actions.push(
        { label: `Export "${activeTrack.title}"`, sub: "Deck", run: () => btnDownload.click() },
        { label: "Toggle Loop Selection", sub: "Deck", kbd: "L", run: () => btnTrimLoop.click() },
        { label: "Trim Silence", sub: "Deck", run: () => btnAutoTrim.click() },
        { label: "Drag Slice to DAW (WAV)", sub: "Deck", run: () => btnDragSlice.click() },
      );
      if (!btnSwitchSource.classList.contains("hidden")) {
        actions.push({ label: "Switch YouTube Audio Source", sub: "Deck", run: () => btnSwitchSource.click() });
      }
    }
    actions.push(
      { label: "Switch Format → M4A (Best)", sub: "Format", run: () => { selectFormat.value = "m4a"; selectQuality.value = "best"; syncFormatButtonsUI(); persistConfig(); } },
      { label: "Switch Format → MP3 320k", sub: "Format", run: () => { selectFormat.value = "mp3"; selectQuality.value = "320"; syncFormatButtonsUI(); persistConfig(); } },
      { label: "Switch Format → FLAC Lossless", sub: "Format", run: () => { selectFormat.value = "flac"; selectQuality.value = "best"; syncFormatButtonsUI(); persistConfig(); } },
      { label: "Switch Format → OPUS Original", sub: "Format", run: () => { selectFormat.value = "opus"; selectQuality.value = "best"; syncFormatButtonsUI(); persistConfig(); } },
      { label: "Switch Format → WAV 24-bit (DAW)", sub: "Format", run: () => { selectFormat.value = "wav"; selectQuality.value = "best"; syncFormatButtonsUI(); persistConfig(); } },
      { label: "Toggle Normalize (-14 LUFS)", sub: "Audio", run: () => { chkNormalize.checked = !chkNormalize.checked; chkNormalizeSettings.checked = chkNormalize.checked; persistConfig(); showToast(`Normalize: ${chkNormalize.checked ? "ON" : "OFF"}`); } },
      { label: "Open Phazmo Beam (Wi-Fi Sync)", sub: "Library", run: () => { switchTab("library"); btnBeamLib.click(); } },
      { label: "Export Library Playlist (.m3u8 / Rekordbox XML)", sub: "Library", run: () => { switchTab("library"); btnExportPlaylist.click(); } },
      { label: "Run Ghost Sync Now", sub: "Sync", run: () => { btnGhostSyncNow.click(); } },
      { label: "Open Batch Tag Tools", sub: "Library", run: () => { switchTab("library"); openBatchTagsModal(); } },
      { label: "Open Queue Drawer", sub: "Queue", run: () => openQueueDrawer() },
      { label: "Go to Settings", sub: "Navigation", run: () => switchTab("settings") },
    );
    const matchingTracks = q
      ? libraryTracks.filter((t) => `${t.title} — ${t.artist}`.toLowerCase().includes(q)).slice(0, 14)
      : libraryTracks.slice(0, 14);
    for (const tr of matchingTracks) {
      actions.push({
        label: `${tr.title} — ${tr.artist}`,
        sub: `${tr.ext.toUpperCase()} · Play`,
        run: () => { switchTab("library"); playLibraryTrack(tr); },
      });
    }
    const filtered = actions.filter((a) => !q || a.label.toLowerCase().includes(q) || a.sub.toLowerCase().includes(q)).slice(0, 14);
    filtered.forEach((item, i) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = `cmd-item${i === 0 ? " active" : ""}`;
      const left = document.createElement("span");
      left.textContent = item.label;
      const right = document.createElement("span");
      right.className = "cmd-item-sub";
      if (item.kbd) {
        right.innerHTML = `${item.sub} <kbd class="cmd-kbd">${item.kbd}</kbd>`;
      } else {
        right.textContent = item.sub;
      }
      b.append(left, right);
      b.addEventListener("mouseenter", () => { cmdActiveIdx = i; syncCmdActive(); });
      b.addEventListener("click", () => { cmdModal.classList.add("hidden"); item.run(); });
      cmdList.appendChild(b);
    });
  };
  btnCmdOpen.addEventListener("click", () => {
    cmdInput.value = "";
    renderCmdPalette();
    cmdModal.classList.remove("hidden");
    cmdInput.focus();
  });
  cmdInput.addEventListener("input", renderCmdPalette);
  cmdInput.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown") { e.preventDefault(); cmdActiveIdx++; syncCmdActive(); }
    else if (e.key === "ArrowUp") { e.preventDefault(); cmdActiveIdx--; syncCmdActive(); }
    else if (e.key === "Enter") {
      const active = cmdList.querySelectorAll<HTMLButtonElement>(".cmd-item")[cmdActiveIdx];
      if (active) { e.preventDefault(); active.click(); }
    }
  });
  cmdModal.addEventListener("click", (e) => { if (e.target === cmdModal) cmdModal.classList.add("hidden"); });

  btnSelectFolder.addEventListener("click", async () => {
    const dir = await open({ directory: true, defaultPath: folderInput.value });
    if (typeof dir === "string" && dir.length > 0) {
      folderInput.value = dir; await persistConfig(); await refreshLibrary();
    }
  });
  btnOpenFolder.addEventListener("click", () => invoke("open_folder", { path: folderInput.value }).catch(() => {}));

  // Metadata bindings (works for both single tracks AND playlist track inspector!)
  btnBackPlaylist.addEventListener("click", () => {
    saveActivePlaylistEdits();
    inspectingPlaylistIdx = null;
    renderPreview();
  });
  metaTitleInput.addEventListener("input", () => {
    const t = getActiveDeckTrack();
    if (!t) return;
    const old = t.title;
    t.title = metaTitleInput.value;
    if (!t.album || t.album === old) { t.album = t.title; metaAlbumInput.value = t.title; }
    const clean = applyFilenameTemplate(t);
    t.suggestedFilename = clean;
    if (resolved?.kind === "track" && !filenameManuallyEdited) filenameInput.value = clean;
    syncSingleTrackHeader();
  });
  metaArtistInput.addEventListener("input", () => {
    const t = getActiveDeckTrack();
    if (!t) return;
    t.artist = metaArtistInput.value;
    const clean = applyFilenameTemplate(t);
    t.suggestedFilename = clean;
    if (resolved?.kind === "track" && !filenameManuallyEdited) filenameInput.value = clean;
    syncSingleTrackHeader();
  });
  metaAlbumInput.addEventListener("input", () => {
    const t = getActiveDeckTrack();
    if (!t) return;
    t.album = metaAlbumInput.value.trim() || undefined;
    const clean = applyFilenameTemplate(t);
    t.suggestedFilename = clean;
    if (resolved?.kind === "track" && !filenameManuallyEdited) filenameInput.value = clean;
  });
  metaYearInput.addEventListener("input", () => {
    const t = getActiveDeckTrack();
    if (!t) return;
    const d = metaYearInput.value.replace(/\D/g, "").slice(0, 4);
    metaYearInput.value = d;
    t.year = d.length === 4 ? Number(d) : undefined;
    const clean = applyFilenameTemplate(t);
    t.suggestedFilename = clean;
    if (resolved?.kind === "track" && !filenameManuallyEdited) filenameInput.value = clean;
  });
  // Cover Art Editor (pick custom JPG/PNG/WEBP from disk)
  const pickCustomCoverArt = async () => {
    const t = getActiveDeckTrack();
    if (!t) return;
    try {
      const picked = await open({
        multiple: false,
        filters: [{ name: "Cover Image", extensions: ["jpg", "jpeg", "png", "webp"] }],
      });
      if (typeof picked !== "string" || !picked) return;
      const dataUrl = await invoke<string>("read_local_image_data_url", { path: picked });
      t.artworkUrl = dataUrl;
      t.artworkUrlHiRes = `local::${picked}`;
      previewArt.src = dataUrl;
      clearRevealState();
      showToast("Cover art updated");
    } catch (err) {
      showToast(`Cover error: ${err}`);
    }
  };
  previewArtWrap.addEventListener("click", () => {
    if (getActiveDeckTrack()) pickCustomCoverArt();
  });
  btnChangeCover.addEventListener("click", pickCustomCoverArt);

  btnSwapMeta.addEventListener("click", () => {
    const t = getActiveDeckTrack();
    if (!t) return;
    const prev = t.title; t.title = t.artist; t.artist = prev;
    metaTitleInput.value = t.title; metaArtistInput.value = t.artist;
    const clean = applyFilenameTemplate(t);
    t.suggestedFilename = clean;
    if (resolved?.kind === "track" && !filenameManuallyEdited) filenameInput.value = clean;
    syncSingleTrackHeader();
  });
  btnUseUploader.addEventListener("click", () => {
    const t = getActiveDeckTrack();
    if (!t) return;
    t.artist = t.uploader;
    metaArtistInput.value = t.uploader;
    const clean = applyFilenameTemplate(t);
    t.suggestedFilename = clean;
    if (resolved?.kind === "track" && !filenameManuallyEdited) filenameInput.value = clean;
    syncSingleTrackHeader();
  });
  filenameInput.addEventListener("input", () => { filenameManuallyEdited = true; });

  // Waveform & Zoom bindings (works for both single tracks AND playlist track inspector!)
  btnPlayPreview.addEventListener("click", async () => {
    const t = getActiveDeckTrack();
    if (!t) return;
    if (previewAudio && previewTrackId === t.id) {
      if (previewAudio.paused) {
        pauseLibraryIfPlaying();
        if (previewAudio.currentTime < trimStartSec || previewAudio.currentTime >= trimEndSec - 0.1) previewAudio.currentTime = trimStartSec;
        await previewAudio.play(); syncPlayButtonUI(); startPlayheadLoop();
      } else { previewAudio.pause(); syncPlayButtonUI(); drawWaveform(); }
      return;
    }
    const audio = await ensurePreviewAudioLoaded(t);
    if (audio) { pauseLibraryIfPlaying(); audio.currentTime = trimStartSec; await audio.play(); syncPlayButtonUI(); startPlayheadLoop(); }
  });
  btnAutoTrim.addEventListener("click", async () => {
    const t = getActiveDeckTrack();
    if (waveformBars.length === 0 && t) await ensurePreviewAudioLoaded(t);
    const prevStart = trimStartSec;
    const prevEnd = trimEndSec;
    autoTrimSilence();
    if (Math.abs(trimStartSec - prevStart) > 0.05 || Math.abs(trimEndSec - prevEnd) > 0.05) {
      showToast(`Trimmed silence (${formatSec(trimStartSec, true)} → ${formatSec(trimEndSec, true)})`, {
        type: "ok",
        actionLabel: "Undo",
        onAction: () => {
          trimStartSec = prevStart;
          trimEndSec = prevEnd;
          drawWaveform();
          updateEstimatedFileSize();
        },
      });
    }
  });
  btnResetTrim.addEventListener("click", () => {
    trimStartSec = 0; trimEndSec = trackDurationSec;
    selectFadeIn.value = "0";
    selectFadeOut.value = "0";
    syncCustomSelects();
    animateZoomTo(1, trackDurationSec / 2);
    if (previewAudio) previewAudio.currentTime = 0;
    drawWaveform();
    updateEstimatedFileSize();
  });

  const bindHandle = (handle: HTMLDivElement, which: "start" | "end") => {
    handle.addEventListener("pointerdown", (e) => {
      e.stopPropagation(); handle.setPointerCapture(e.pointerId);
      let autoZoomed = false; const startZ = zoomLevel;
      if (holdZoomTimer !== null) clearTimeout(holdZoomTimer);
      holdZoomTimer = window.setTimeout(() => {
        if (zoomLevel < 3.5) { autoZoomed = true; animateZoomTo(4.5, which === "start" ? trimStartSec : trimEndSec); }
      }, 320);
      const onMove = (ev: PointerEvent) => {
        const rect = waveformWrap.getBoundingClientRect();
        const ratio = Math.max(0, Math.min(1, (ev.clientX - rect.left) / rect.width));
        const { viewStart, viewEnd } = getViewWindow();
        const sec = viewStart + ratio * (viewEnd - viewStart);
        const minGap = Math.min(1.0, trackDurationSec * 0.02);
        if (which === "start") {
          trimStartSec = Math.max(0, Math.min(sec, trimEndSec - minGap));
          if (previewAudio) previewAudio.currentTime = trimStartSec;
        } else {
          trimEndSec = Math.min(trackDurationSec, Math.max(sec, trimStartSec + minGap));
          if (previewAudio && previewAudio.currentTime > trimEndSec) previewAudio.currentTime = Math.max(trimStartSec, trimEndSec - 1);
        }
        const activeSec = which === "start" ? trimStartSec : trimEndSec;
        const pct = Math.max(6, Math.min(94, ((activeSec - viewStart) / Math.max(0.01, viewEnd - viewStart)) * 100));
        waveformHud.textContent = `${formatSec(activeSec, true)} · Clip ${formatSec(Math.max(0, trimEndSec - trimStartSec), true)}`;
        waveformHud.style.left = `${pct}%`;
        waveformHud.classList.remove("hidden");
        drawWaveform();
        updateEstimatedFileSize();
      };
      const onUp = () => {
        if (holdZoomTimer !== null) { clearTimeout(holdZoomTimer); holdZoomTimer = null; }
        waveformHud.classList.add("hidden");
        handle.removeEventListener("pointermove", onMove);
        handle.removeEventListener("pointerup", onUp);
        handle.removeEventListener("pointercancel", onUp);
        if (autoZoomed) animateZoomTo(startZ, which === "start" ? trimStartSec : trimEndSec);
      };
      handle.addEventListener("pointermove", onMove);
      handle.addEventListener("pointerup", onUp);
      handle.addEventListener("pointercancel", onUp);
    });
  };
  bindHandle(trimHandleStart, "start");
  bindHandle(trimHandleEnd, "end");

  waveformWrap.addEventListener("wheel", (e) => {
    if (trackDurationSec <= 0) return;
    e.preventDefault();
    const rect = waveformWrap.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const { viewStart, viewEnd } = getViewWindow();
    if (e.shiftKey && zoomLevel > 1.05) {
      const span = viewEnd - viewStart;
      const panDelta = (e.deltaY > 0 ? 1 : -1) * span * 0.18;
      animateZoomTo(targetZoom, Math.max(0, Math.min(trackDurationSec, zoomCenterSec + panDelta)));
      return;
    }
    const cSec = viewStart + ratio * (viewEnd - viewStart);
    const nextZoom = Math.max(1, Math.min(20, e.deltaY < 0 ? targetZoom * 1.45 : targetZoom / 1.45));
    const newSpan = trackDurationSec / nextZoom;
    const anchoredCenter = Math.max(0, Math.min(trackDurationSec, cSec + (0.5 - ratio) * newSpan));
    animateZoomTo(nextZoom, anchoredCenter);
  }, { passive: false });
  waveformWrap.addEventListener("pointermove", (e) => {
    if (isWaveScrubbing || trackDurationSec <= 0) return;
    const rect = waveformWrap.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
    const { viewStart, viewEnd } = getViewWindow();
    waveHoverSec = Math.max(0, Math.min(trackDurationSec, viewStart + ratio * (viewEnd - viewStart)));
    waveformHud.textContent = formatSec(waveHoverSec, true);
    waveformHud.style.left = `${Math.max(4, Math.min(96, ratio * 100))}%`;
    waveformHud.classList.remove("hidden");
    drawWaveform();
  });
  waveformWrap.addEventListener("pointerleave", () => {
    if (isWaveScrubbing) return;
    waveHoverSec = null;
    waveformHud.classList.add("hidden");
    drawWaveform();
  });
  waveformWrap.addEventListener("dblclick", () => animateZoomTo(1, trackDurationSec / 2));
  waveformWrap.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    const t = getActiveDeckTrack();
    if (!t || trackDurationSec <= 0) return;

    waveformWrap.setPointerCapture(e.pointerId);
    isWaveScrubbing = true;
    waveformWrap.classList.add("is-scrubbing");

    const startX = e.clientX;
    let moved = false;

    const calcSec = (clientX: number) => {
      const rect = waveformWrap.getBoundingClientRect();
      const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));
      const { viewStart, viewEnd } = getViewWindow();
      return Math.max(0, Math.min(trackDurationSec, viewStart + ratio * (viewEnd - viewStart)));
    };

    const applyScrub = (clientX: number) => {
      const sec = calcSec(clientX);
      scrubPreviewSec = sec;
      const rect = waveformWrap.getBoundingClientRect();
      const pct = Math.max(4, Math.min(96, ((clientX - rect.left) / Math.max(1, rect.width)) * 100));
      waveformHud.textContent = formatSec(sec, true);
      waveformHud.style.left = `${pct}%`;
      waveformHud.classList.remove("hidden");
      if (previewAudio && previewTrackId === t.id) {
        previewAudio.currentTime = sec;
      }
      drawWaveform();
      return sec;
    };

    let lastSec = applyScrub(e.clientX);

    const onMove = (ev: PointerEvent) => {
      if (Math.abs(ev.clientX - startX) > 3) moved = true;
      lastSec = applyScrub(ev.clientX);
    };

    const onUp = async () => {
      isWaveScrubbing = false;
      waveformWrap.classList.remove("is-scrubbing");
      waveformHud.classList.add("hidden");
      waveformWrap.removeEventListener("pointermove", onMove);
      waveformWrap.removeEventListener("pointerup", onUp);
      waveformWrap.removeEventListener("pointercancel", onUp);

      const targetSec = lastSec;
      scrubPreviewSec = null;

      if (previewAudio && previewTrackId === t.id) {
        previewAudio.currentTime = targetSec;
        if (!moved && previewAudio.paused) {
          pauseLibraryIfPlaying();
          await previewAudio.play();
          syncPlayButtonUI();
          startPlayheadLoop();
        } else {
          drawWaveform();
        }
      } else {
        const audio = await ensurePreviewAudioLoaded(t);
        if (audio) {
          pauseLibraryIfPlaying();
          audio.currentTime = targetSec;
          await audio.play();
          syncPlayButtonUI();
          startPlayheadLoop();
        }
      }
    };

    waveformWrap.addEventListener("pointermove", onMove);
    waveformWrap.addEventListener("pointerup", onUp);
    waveformWrap.addEventListener("pointercancel", onUp);
  });

  // Settings & Playlist buttons
  [chkArtwork, chkMetadata, chkSmartSplit, chkPreloadPreview, chkMinimizeTray, chkDownloadLyrics, chkAutoBpmKey, chkSponsorblock, chkSkipDups, chkSubfolder, chkPlaylistFile, chkSyncOnStart, chkRememberMatches].forEach((el) => {
    el.addEventListener("change", async () => {
      await persistConfig();
      if (el === chkSubfolder && resolved && resolved.kind !== "track") renderPreview();
      if (el === chkAutoBpmKey) {
        renderLibraryList();
        const activeSingle = getActiveDeckTrack();
        if (activeSingle) {
          renderSingleTrackStats(activeSingle);
          if (chkAutoBpmKey.checked) {
            const sUrl = activeSingle.bestStream?.url || "";
            autoAnalyzeSingleTrackMusical(activeSingle, sUrl.startsWith("local::") ? sUrl.slice("local::".length) : null);
          }
        }
      }
    });
  });

  // Live Settings Search filter
  const settingsSearchInput = document.getElementById("settings-search") as HTMLInputElement | null;
  const settingsEmptyEl = document.getElementById("settings-empty") as HTMLDivElement | null;
  if (settingsSearchInput) {
    settingsSearchInput.addEventListener("input", () => {
      const q = settingsSearchInput.value.trim().toLowerCase();
      const accs = Array.from(document.querySelectorAll<HTMLDetailsElement>("#view-settings .settings-acc"));
      let visibleAccs = 0;
      for (const acc of accs) {
        const titleText = (acc.querySelector(".settings-acc-head")?.textContent || "").toLowerCase();
        const rows = Array.from(acc.querySelectorAll<HTMLElement>(".settings-acc-body > *"));
        if (!q) {
          acc.classList.remove("hidden");
          rows.forEach((r) => r.classList.remove("hidden"));
          visibleAccs++;
          continue;
        }
        const headMatches = titleText.includes(q);
        let anyRowMatches = false;
        for (const r of rows) {
          const match = headMatches || (r.textContent || "").toLowerCase().includes(q);
          r.classList.toggle("hidden", !match);
          if (match) anyRowMatches = true;
        }
        const showAcc = headMatches || anyRowMatches;
        acc.classList.toggle("hidden", !showAcc);
        if (showAcc) {
          acc.open = true;
          visibleAccs++;
        }
      }
      settingsEmptyEl?.classList.toggle("hidden", visibleAccs > 0 || !q);
    });
  }
  rangeConcurrency.addEventListener("input", () => { concurrencyVal.textContent = rangeConcurrency.value; });
  rangeConcurrency.addEventListener("change", persistConfig);
  selectEncodingSpeed.addEventListener("change", persistConfig);
  selectYtCookies.addEventListener("change", persistConfig);
  oauthInput.addEventListener("change", persistConfig);
  // Manual time editing on START / END labels
  const bindInlineTimeEdit = (el: HTMLElement, which: "start" | "end") => {
    el.addEventListener("click", () => {
      if (trackDurationSec <= 0 || el.querySelector("input")) return;
      const cur = which === "start" ? trimStartSec : trimEndSec;
      const inp = document.createElement("input");
      inp.type = "text";
      inp.className = "time-inline-input";
      inp.value = formatSec(cur, true);
      el.textContent = "";
      el.appendChild(inp);
      inp.focus();
      inp.select();
      const commit = () => {
        const parsed = parseTimeString(inp.value);
        if (parsed !== null) {
          const minGap = Math.min(0.5, trackDurationSec * 0.02);
          if (which === "start") {
            trimStartSec = Math.max(0, Math.min(parsed, trimEndSec - minGap));
            if (previewAudio) previewAudio.currentTime = trimStartSec;
          } else {
            trimEndSec = Math.min(trackDurationSec, Math.max(parsed, trimStartSec + minGap));
          }
        }
        drawWaveform();
        updateEstimatedFileSize();
      };
      inp.addEventListener("keydown", (ev) => {
        if (ev.key === "Enter") { ev.preventDefault(); inp.blur(); }
        if (ev.key === "Escape") { inp.value = ""; inp.blur(); }
      });
      inp.addEventListener("blur", commit);
    });
  };
  bindInlineTimeEdit(trimStartLabel, "start");
  bindInlineTimeEdit(trimEndLabel, "end");

  // Global & Deck Keyboard Shortcuts (Escape, Space, Ctrl+V, I, O)
  window.addEventListener("keydown", async (e) => {
    // 1. Escape closes any open modal or Queue Drawer first (even when typing inside a modal input)
    if (e.key === "Escape") {
      if (!trimModal.classList.contains("hidden")) {
        e.preventDefault();
        closeLibraryTrimModal();
        return;
      }
      if (!tagsModal.classList.contains("hidden")) {
        e.preventDefault();
        editingTagsPath = null;
        editingTagsCustomCover = null;
        tagsModal.classList.add("hidden");
        return;
      }
      if (!spekModal.classList.contains("hidden")) {
        e.preventDefault();
        spekCurrentPath = null;
        spekModal.classList.add("hidden");
        return;
      }
      if (!batchTagsModal.classList.contains("hidden")) {
        e.preventDefault();
        batchTagsModal.classList.add("hidden");
        return;
      }
      if (!onboardingModal.classList.contains("hidden")) {
        e.preventDefault();
        onboardingModal.classList.add("hidden");
        return;
      }
      if (!updateModal.classList.contains("hidden")) {
        e.preventDefault();
        updateModal.classList.add("hidden");
        return;
      }
      if (!sourceModal.classList.contains("hidden")) {
        e.preventDefault();
        sourceModal.classList.add("hidden");
        return;
      }
      if (!beamModal.classList.contains("hidden")) {
        e.preventDefault();
        closeBeamModal();
        return;
      }
      if (!cmdModal.classList.contains("hidden")) {
        e.preventDefault();
        cmdModal.classList.add("hidden");
        return;
      }
      if (!chaptersModal.classList.contains("hidden")) {
        e.preventDefault();
        chaptersModal.classList.add("hidden");
        return;
      }
      const gsModal = document.getElementById("ghost-sync-modal");
      if (gsModal && !gsModal.classList.contains("hidden")) {
        e.preventDefault();
        gsModal.classList.add("hidden");
        return;
      }
      if (!queueDrawer.classList.contains("hidden")) {
        e.preventDefault();
        closeQueueDrawer();
        return;
      }
    }

    const active = document.activeElement;
    const typing = active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement || active instanceof HTMLSelectElement;

    const gsModalEl = document.getElementById("ghost-sync-modal");
    const anyModalOpen =
      !trimModal.classList.contains("hidden") ||
      !tagsModal.classList.contains("hidden") ||
      !spekModal.classList.contains("hidden") ||
      !batchTagsModal.classList.contains("hidden") ||
      !onboardingModal.classList.contains("hidden") ||
      !updateModal.classList.contains("hidden") ||
      !sourceModal.classList.contains("hidden") ||
      !beamModal.classList.contains("hidden") ||
      !cmdModal.classList.contains("hidden") ||
      !chaptersModal.classList.contains("hidden") ||
      !confirmModal.classList.contains("hidden") ||
      Boolean(gsModalEl && !gsModalEl.classList.contains("hidden"));

    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
      e.preventDefault();
      if (cmdModal.classList.contains("hidden")) {
        cmdInput.value = "";
        renderCmdPalette();
        cmdModal.classList.remove("hidden");
        cmdInput.focus();
      } else {
        cmdModal.classList.add("hidden");
      }
      return;
    }

    if (!typing && !anyModalOpen && currentTab === "home" && e.key.toLowerCase() === "l" && !e.ctrlKey && !e.metaKey && !e.altKey) {
      if (resolved && !trimPanel.classList.contains("hidden")) {
        e.preventDefault();
        toggleTrimLoop();
        return;
      }
    }

    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "v" && currentTab === "home" && !typing && !anyModalOpen) {
      e.preventDefault();
      try {
        const clip = (await invoke<string>("read_clipboard")).trim();
        if (isSupportedStreamingUrl(clip)) {
          urlInput.value = clip;
          btnUrlClear.classList.remove("hidden");
          await handleResolve();
        }
      } catch {}
      return;
    }

    if (typing) return;

    // 2. When Standalone Trim Modal is open, Space / Arrows / I / O control ONLY the trim player!
    if (!trimModal.classList.contains("hidden")) {
      if (e.code === "Space") {
        e.preventDefault();
        btnLtPlay.click();
      } else if (e.key === "ArrowLeft" && ltAudio) {
        e.preventDefault();
        const step = e.shiftKey ? 10 : 2;
        ltAudio.currentTime = Math.max(ltStart, ltAudio.currentTime - step);
        drawLibraryTrimWave();
      } else if (e.key === "ArrowRight" && ltAudio) {
        e.preventDefault();
        const step = e.shiftKey ? 10 : 2;
        ltAudio.currentTime = Math.min(ltEnd, ltAudio.currentTime + step);
        drawLibraryTrimWave();
      } else if (e.key.toLowerCase() === "i" && ltAudio && ltDur > 0) {
        e.preventDefault();
        ltStart = Math.max(0, Math.min(ltAudio.currentTime, ltEnd - 0.5));
        drawLibraryTrimWave();
        showToast(`START set to ${formatSec(ltStart, true)}`);
      } else if (e.key.toLowerCase() === "o" && ltAudio && ltDur > 0) {
        e.preventDefault();
        ltEnd = Math.min(ltDur, Math.max(ltAudio.currentTime, ltStart + 0.5));
        drawLibraryTrimWave();
        showToast(`END set to ${formatSec(ltEnd, true)}`);
      }
      return;
    }
    if (anyModalOpen) return;

    // Library shortcuts: Ctrl+F (focus search), Ctrl+A (select all visible), Delete (bulk delete)
    if (currentTab === "library") {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "f") {
        e.preventDefault();
        libSearchInput.focus();
        libSearchInput.select();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "a") {
        e.preventDefault();
        renderedLibPaths.forEach((p) => selectedLibPaths.add(p));
        syncLibrarySelection();
        return;
      }
      if (e.key === "Delete" && selectedLibPaths.size > 0) {
        e.preventDefault();
        btnBulkDelete.click();
        return;
      }
    }

    if (e.key === "ArrowLeft" && !e.ctrlKey && !e.metaKey && !e.altKey) {
      const step = e.shiftKey ? 10 : 2;
      if (currentTab === "home" && previewAudio && getActiveDeckTrack() !== null) {
        e.preventDefault();
        previewAudio.currentTime = Math.max(trimStartSec, previewAudio.currentTime - step);
        drawWaveform();
        return;
      } else if (libAudio && Number.isFinite(libAudio.duration)) {
        e.preventDefault();
        libAudio.currentTime = Math.max(0, libAudio.currentTime - step);
        return;
      }
    }
    if (e.key === "ArrowRight" && !e.ctrlKey && !e.metaKey && !e.altKey) {
      const step = e.shiftKey ? 10 : 2;
      if (currentTab === "home" && previewAudio && getActiveDeckTrack() !== null) {
        e.preventDefault();
        previewAudio.currentTime = Math.min(trimEndSec, previewAudio.currentTime + step);
        drawWaveform();
        return;
      } else if (libAudio && Number.isFinite(libAudio.duration)) {
        e.preventDefault();
        libAudio.currentTime = Math.min(libAudio.duration, libAudio.currentTime + step);
        return;
      }
    }

    if (e.key === "Backspace" && currentTab === "library" && libParentDir) {
      e.preventDefault();
      libCurrentDir = libParentDir;
      libSearchInput.value = "";
      refreshLibrary();
      return;
    }

    if (e.key.toLowerCase() === "m" && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault();
      toggleGlobalMute();
      return;
    }
    if (e.key === "ArrowUp" && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault();
      applyGlobalVolume(globalVolume + 0.05, true);
      return;
    }
    if (e.key === "ArrowDown" && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault();
      applyGlobalVolume(globalVolume - 0.05, true);
      return;
    }

    if (e.code === "Space") {
      if (currentTab === "home" && getActiveDeckTrack() !== null) {
        e.preventDefault();
        btnPlayPreview.click();
      } else if (libAudio) {
        e.preventDefault();
        btnMiniPlay.click();
      }
      return;
    }

    if (currentTab === "home" && getActiveDeckTrack() !== null && trackDurationSec > 0) {
      const k = e.key.toLowerCase();
      if (k === "i") {
        e.preventDefault();
        const pos = previewAudio ? previewAudio.currentTime : trimStartSec;
        trimStartSec = Math.max(0, Math.min(pos, trimEndSec - 0.5));
        drawWaveform();
        updateEstimatedFileSize();
        showToast(`START set to ${formatSec(trimStartSec, true)}`);
      } else if (k === "o") {
        e.preventDefault();
        const pos = previewAudio ? previewAudio.currentTime : trimEndSec;
        trimEndSec = Math.min(trackDurationSec, Math.max(pos, trimStartSec + 0.5));
        drawWaveform();
        updateEstimatedFileSize();
        showToast(`END set to ${formatSec(trimEndSec, true)}`);
      }
    }
  });

  btnClearArchive.addEventListener("click", async () => {
    if (!(await confirmDialog({ title: "Clear Download History?", detail: "Clear the entire duplicate download history archive?", confirmLabel: "Clear History", danger: true }))) return;
    await invoke("clear_duplicate_archive");
    showToast("Duplicate history cleared");
  });

  $<HTMLButtonElement>("btn-clear-matches").addEventListener("click", async () => {
    if (!(await confirmDialog({ title: "Clear Remembered Matches?", detail: "Phazmo will search for every song again. Your own picks are removed too.", confirmLabel: "Clear Matches", danger: true }))) return;
    try {
      await invoke("clear_matches");
      showToast("Remembered matches cleared");
    } catch (err) {
      showToast(`Could not clear matches: ${err}`, { type: "error" });
    }
  });

  btnSelectNew.addEventListener("click", () => {
    if (!resolved) return; selectedTrackIndices.clear();
    resolved.tracks.forEach((t, i) => { if (t.duplicateStatus === "none") selectedTrackIndices.add(i); });
    renderTracklist(); updateDownloadButton(); updateEstimatedFileSize();
  });
  $<HTMLButtonElement>("btn-select-all").addEventListener("click", () => {
    if (!resolved) return;
    const isFiltered = Boolean(playlistFilter.value.trim() || plHideLong);
    if (!isFiltered) selectedTrackIndices.clear();
    const targetIndices = isFiltered ? visiblePlIndices : resolved.tracks.map((_, i) => i);
    targetIndices.forEach((i) => selectedTrackIndices.add(i));
    renderTracklist(); updateDownloadButton(); updateEstimatedFileSize();
  });
  const btnPlHideLong = $<HTMLButtonElement>("btn-pl-hide-long");
  btnPlHideLong.addEventListener("click", () => {
    plHideLong = !plHideLong;
    btnPlHideLong.classList.toggle("trim-loop-btn", plHideLong);
    btnPlHideLong.classList.toggle("active", plHideLong);
    renderTracklist();
  });
  $<HTMLButtonElement>("btn-select-none").addEventListener("click", () => {
    selectedTrackIndices.clear(); renderTracklist(); updateDownloadButton(); updateEstimatedFileSize();
  });

  btnCancel.addEventListener("click", async () => {
    if (isDownloading) {
      activeBgBatchIds.forEach((id) => {
        const it = bgQueue.find((q) => q.id === id);
        if (it && (it.status === "queued" || it.status === "running")) it.status = "canceled";
      });
      await invoke("cancel_downloads");
      renderQueueDrawer();
    } else {
      resolved = null; urlInput.value = ""; btnUrlClear.classList.add("hidden"); urlError.classList.add("hidden");
      exportErrorEl.classList.add("hidden");
      clearRevealState();
      exportButtonState = "idle";
      queueJobs.clear();
      trackJobMap.clear();
      renderPreview();
    }
  });

  btnDownload.addEventListener("click", async () => {
    if (!resolved || selectedTrackIndices.size === 0) return;
    saveActivePlaylistEdits();
    await persistConfig();
    const isSingle = resolved.kind === "track";
    const trimActive = isSingle && isTrimActive();
    const fadeIn = isSingle ? Number(selectFadeIn.value || 0) : 0;
    const fadeOut = isSingle ? Number(selectFadeOut.value || 0) : 0;
    const playlistTitle = !isSingle ? (filenameInput.value.trim() || resolved.title) : null;

    const newItems: BgQueueItem[] = Array.from(selectedTrackIndices)
      .sort((a, b) => a - b)
      .map((idx) => {
        const tr = resolved!.tracks[idx];
        const pe = !isSingle ? playlistTrackEdits.get(idx) : undefined;
        return {
          id: `bg-${bgSeq++}`,
          track: tr,
          customFilename: isSingle ? filenameInput.value.trim() || applyFilenameTemplate(tr) : applyFilenameTemplate(tr),
          trimStartSec: isSingle ? (trimActive && trimStartSec > 0.1 ? trimStartSec : null) : (pe?.trimStartSec ?? null),
          trimEndSec: isSingle ? (trimActive && trimEndSec < trackDurationSec - 0.1 ? trimEndSec : null) : (pe?.trimEndSec ?? null),
          fadeInSec: isSingle ? (fadeIn > 0 ? fadeIn : null) : (pe?.fadeInSec ?? null),
          fadeOutSec: isSingle ? (fadeOut > 0 ? fadeOut : null) : (pe?.fadeOutSec ?? null),
          playlistTitle,
          outputDir: folderInput.value,
          format: selectFormat.value as AudioFormat,
          quality: selectQuality.value as AudioQuality,
          embedArtwork: chkArtwork.checked,
          embedMetadata: chkMetadata.checked,
          createPlaylistSubfolder: chkSubfolder.checked && !isSingle,
          normalizeAudio: chkNormalize.checked,
          flacCompression: Number(selectFlacLevel.value || 5),
          downloadLyrics: chkDownloadLyrics.checked,
          encodingSpeed: (selectEncodingSpeed.value as EncodingSpeed) || "balanced",
          ytCookiesBrowser: selectYtCookies.value || "",
          sponsorblockEnabled: chkSponsorblock.checked,
          embedWavMarkers: chkWavMarkers.checked,
          status: "queued",
          progress: 0,
          speedMbps: 0,
        };
      });

    const folder = playlistTitle && chkSubfolder.checked && !isLocalDeck();
    const order = folder ? playlistOrder(resolved.tracks) : undefined;
    if (!(await confirmDiskSpace(newItems))) return;
    if (playlistTitle && newItems.length > 1) {
      const batch = createQueueBatch(playlistTitle, folderInput.value, order);
      newItems.forEach((it) => { it.batchId = batch.id; });
    }
    bgQueue.push(...newItems);
    exportErrorEl.classList.add("hidden");
    renderQueueDrawer();

    if (activeBgItemId !== null || bgQueuePaused) {
      showToast(
        bgQueuePaused
          ? `Added ${newItems.length} ${newItems.length === 1 ? "track" : "tracks"} to paused Queue`
          : `Added ${newItems.length} ${newItems.length === 1 ? "track" : "tracks"} to Queue`
      );
      return;
    }

    clearRevealState();
    dlPct.textContent = "0%";
    isDownloading = true;
    updateDownloadButton(0);
    pumpBackgroundQueue();
  });

  // --- v0.6.0 Wiring: Harmonic Filter, Bulk BPM, Export Playlist, Auto-ID, Docked Player, Ghost Sync Manager & Queue Persistence ---
  document.addEventListener("click", closeLibCtxMenu);
  pillHarmonic.addEventListener("click", () => {
    harmonicFilterKey = null;
    renderLibraryList();
  });

  btnBulkBpm.addEventListener("click", async () => {
    const targets = Array.from(selectedLibPaths).filter((p) => {
      const tr = libraryTracks.find((x) => x.path === p);
      return !(tr?.bpm && tr?.initialKey);
    });
    if (targets.length === 0) {
      showToast("All selected tracks already have BPM & Key tags", { type: "ok" });
      return;
    }
    const job = beginLibBulkJob();
    let done = 0;
    let fail = 0;
    const queueCopy = [...targets];
    const worker = async () => {
      while (queueCopy.length > 0 && !job.stop) {
        const p = queueCopy.shift()!;
        try {
          const res = await invoke<{ bpm: number; key: string; camelot: string }>("analyze_bpm_key", {
            path: p,
            trackId: null,
            writeTags: true,
          });
          bpmKeyCache.set(p, res);
          const tr = libraryTracks.find((x) => x.path === p);
          if (tr) { tr.bpm = Math.round(res.bpm); tr.initialKey = `${res.camelot} (${res.key})`; }
          selectedLibPaths.delete(p);
          done++;
        } catch {
          fail++;
        }
        btnBulkBpm.textContent = `BPM ${done + fail}/${targets.length}…`;
      }
    };
    await Promise.all([worker(), worker(), worker()]);
    btnBulkBpm.textContent = "Analyze BPM/Key";
    endLibBulkJob();
    renderLibraryList();
    if (job.stop) showToast(`Stopped · ${done} done · ${targets.length - done} left`);
    else showToast(fail > 0 ? `Analyzed ${done} tracks (${fail} failed)` : `Analyzed BPM & Key for ${done} tracks`, { type: fail > 0 ? "warn" : "ok" });
  });

  btnExportPlaylist.addEventListener("click", async () => {
    const rendered = new Set(renderedLibPaths);
    const chosen = selectedLibPaths.size > 0
      ? libraryTracks.filter((t) => selectedLibPaths.has(t.path))
      : libraryTracks.filter((t) => rendered.has(t.path));
    if (chosen.length === 0) {
      showToast("No tracks to export", { type: "warn" });
      return;
    }
    const dest = await save({
      defaultPath: "Phazmo_Crate.m3u8",
      filters: [
        { name: "M3U8 Playlist", extensions: ["m3u8"] },
        { name: "Rekordbox XML Crate", extensions: ["xml"] },
      ],
    });
    if (!dest) return;
    try {
      const fmt = dest.toLowerCase().endsWith(".xml") ? "rekordbox" : "m3u8";
      const n = await invoke<number>("export_library_playlist", { destPath: dest, format: fmt, tracks: chosen });
      showToast(`Exported ${n} tracks (${fmt === "rekordbox" ? "Rekordbox XML" : "M3U8"})`, { type: "ok" });
    } catch (err) {
      showToast(`Export failed: ${err}`, { type: "error" });
    }
  });

  // W2: Acoustic Fingerprint & Smart Catalog Auto-ID in Tag Editor
  const btnTagsAutoId = $<HTMLButtonElement>("btn-tags-autoid");
  btnTagsAutoId.addEventListener("click", async () => {
    if (!editingTagsPath) return;
    const targetPath = editingTagsPath;
    btnTagsAutoId.disabled = true;
    btnTagsAutoId.textContent = "Identifying…";
    try {
      const id = await invoke<{ title: string; artist: string; album?: string; year?: number; artworkUrl?: string; source: string }>(
        "identify_audio_track",
        { path: targetPath }
      );
      if (editingTagsPath !== targetPath) return;
      tagsTitle.value = id.title;
      tagsArtist.value = id.artist;
      if (id.album) tagsAlbum.value = id.album;
      if (id.year) tagsYear.value = String(id.year);
      showToast(`Identified via ${id.source}: ${id.artist} — ${id.title}`, { type: "ok" });
    } catch (err) {
      showToast(`Auto-ID: ${err}`, { type: "error" });
    } finally {
      btnTagsAutoId.disabled = false;
      btnTagsAutoId.textContent = "Auto-ID";
    }
  });

  // C3: Docked Player micro-interactions (hover timecode, click-to-locate, quick Spek/Trim)
  const dockLeftLocate = $<HTMLDivElement>("dock-left-locate");
  const miniSeekThumb = $<HTMLDivElement>("mini-seek-thumb");
  const miniSeekTip = $<HTMLSpanElement>("mini-seek-tip");
  const btnMiniSpek = $<HTMLButtonElement>("btn-mini-spek");
  const btnMiniTrim = $<HTMLButtonElement>("btn-mini-trim");
  dockLeftLocate.addEventListener("click", async () => {
    if (!playingLibPath) return;
    if (currentTab !== "library") await switchTab("library");
    if (playingLibPath) locateLibraryRow(playingLibPath);
  });
  miniSeekTrack.addEventListener("pointermove", (e) => {
    if (!libAudio || !Number.isFinite(libAudio.duration) || libAudio.duration <= 0) return;
    const rect = miniSeekTrack.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
    const sec = ratio * libAudio.duration;
    miniSeekThumb.style.left = `${ratio * 100}%`;
    miniSeekTip.style.left = `${Math.max(4, Math.min(96, ratio * 100))}%`;
    miniSeekTip.textContent = formatSec(sec);
    miniSeekTip.classList.remove("hidden");
  });
  miniSeekTrack.addEventListener("pointerleave", () => {
    miniSeekTip.classList.add("hidden");
  });
  btnMiniSpek.addEventListener("click", () => {
    if (!playingLibPath) return;
    const tr = libraryTracks.find((x) => x.path === playingLibPath);
    openSpekModal(tr?.title || miniTitleEl.textContent || "Playing Track", playingLibPath);
  });
  btnMiniTrim.addEventListener("click", () => {
    if (!playingLibPath) return;
    const tr = libraryTracks.find((x) => x.path === playingLibPath);
    if (tr) openLibraryTrimModal(tr);
  });

  // C4: Ghost Sync Manager Modal
  const ghostSyncModal = $<HTMLDivElement>("ghost-sync-modal");
  const gsList = $<HTMLDivElement>("gs-list");
  const gsSub = $<HTMLDivElement>("gs-sub");
  const btnGsClose = $<HTMLButtonElement>("btn-gs-close");
  const btnGhostSyncManage = $<HTMLButtonElement>("btn-ghost-sync-manage");
  const renderGhostSyncManager = () => {
    const list = config?.watchedPlaylists || [];
    gsSub.textContent = `${list.length} watched ${list.length === 1 ? "playlist" : "playlists"}`;
    gsList.innerHTML = "";
    if (list.length === 0) {
      gsList.innerHTML = `<div class="lib-empty">No watched playlists yet.<br/>Open any Spotify / YouTube / SoundCloud playlist and click <strong>Watch</strong>.</div>`;
      return;
    }
    list.forEach((wp, idx) => {
      const row = document.createElement("div");
      row.className = "source-item";
      const meta = document.createElement("div");
      meta.className = "source-meta";
      const tEl = document.createElement("div");
      tEl.className = "source-title";
      tEl.textContent = wp.title;
      const dStr = wp.lastSyncedMs ? new Date(wp.lastSyncedMs).toLocaleString() : "Never";
      const sEl = document.createElement("div");
      sEl.className = "source-sub";
      sEl.textContent = `${wp.format.toUpperCase()} · Last synced: ${dStr}`;
      meta.append(tEl, sEl);
      const acts = document.createElement("div");
      acts.className = "update-row-right";
      const btnDel = document.createElement("button");
      btnDel.type = "button";
      btnDel.className = "lib-action-btn danger";
      btnDel.textContent = "Remove";
      btnDel.addEventListener("click", async () => {
        config.watchedPlaylists?.splice(idx, 1);
        await persistConfig();
        renderGhostSyncManager();
        const cnt = config.watchedPlaylists?.length || 0;
        const gsCount = document.getElementById("ghost-sync-count");
        if (gsCount) gsCount.textContent = `(${cnt} watched)`;
        showToast(`Removed "${wp.title}" from Ghost Sync`);
      });
      acts.appendChild(btnDel);
      row.append(meta, acts);
      gsList.appendChild(row);
    });
  };
  btnGhostSyncManage.addEventListener("click", () => {
    renderGhostSyncManager();
    ghostSyncModal.classList.remove("hidden");
  });
  btnGsClose.addEventListener("click", () => ghostSyncModal.classList.add("hidden"));
  ghostSyncModal.addEventListener("click", (e) => { if (e.target === ghostSyncModal) ghostSyncModal.classList.add("hidden"); });

  // Unfinished queue on disk: the full list is written when tracks are added, later only what changed
  const LEGACY_QUEUE_KEY = "phazmo_saved_queue_v1";
  interface QueueState {
    stamp: string;
    /** Tracks of the full list that are saved or removed. */
    gone: string[];
    status: Record<string, Pick<BgQueueItem, "status" | "error" | "outputPath" | "source">>;
    batches: Omit<QueueBatch, "order">[];
  }

  function scheduleQueueSave() {
    if (queueSaveTimer === null) queueSaveTimer = window.setTimeout(saveQueue, 1000);
  }

  function saveQueue() {
    if (queueSaveTimer !== null) { clearTimeout(queueSaveTimer); queueSaveTimer = null; }
    if (quitting || !queueLoaded) return; // already saved; quitting cancels the running tracks
    const items = [...unresumedItems, ...bgQueue].filter(isUnsettled);
    if (items.length === 0 && queueBatches.length === 0) {
      if (queueBase) queueSaveChain = queueSaveChain.then(() => invoke<void>("clear_saved_queue")).catch(() => {});
      queueBase = null;
      lastQueueState = "";
      return;
    }

    let base: string | null = null;
    const old = queueBase;
    if (!old || items.some((it) => !old.ids.has(it.id)) || queueBatches.some((b) => !old.batches.has(b.id))) {
      const stamp = `${Date.now()}-${bgSeq}`;
      base = packQueue(stamp, items, queueBatches);
      queueBase = { stamp, ids: new Set(items.map((it) => it.id)), batches: new Set(queueBatches.map((b) => b.id)) };
    }
    const alive = new Set(items.map((it) => it.id));
    const state: QueueState = {
      stamp: queueBase!.stamp,
      gone: [...queueBase!.ids].filter((id) => !alive.has(id)),
      status: Object.fromEntries(
        items
          .filter((it) => it.status !== "queued" && it.status !== "running")
          .map(({ id, status, error, outputPath, source }) => [id, { status, error, outputPath, source }])
      ),
      batches: queueBatches.map(({ order, ...rest }) => rest),
    };
    const text = JSON.stringify(state);
    if (base === null && text === lastQueueState) return;
    lastQueueState = text;
    queueSaveChain = queueSaveChain
      .then(() => invoke<void>("save_queue", { base, state: text }))
      .catch((err) => {
        // Start over with the full list next time
        console.warn("Queue was not saved", err);
        queueBase = null;
        lastQueueState = "";
      });
  }

  /** Covers of local files are large data URLs and repeat, so each is stored once. */
  function packQueue(stamp: string, items: BgQueueItem[], batches: QueueBatch[]): string {
    const covers = new Map<string, number>();
    const pack = (url?: string) => {
      if (!url?.startsWith("data:")) return url;
      if (!covers.has(url)) covers.set(url, covers.size);
      return `cover:${covers.get(url)}`;
    };
    const packed = items.map((it) => ({
      ...it, progress: 0, speedMbps: 0,
      track: { ...it.track, artworkUrl: pack(it.track.artworkUrl), artworkUrlHiRes: pack(it.track.artworkUrlHiRes) },
    }));
    return JSON.stringify({ stamp, items: packed, batches, covers: [...covers.keys()] });
  }

  async function loadSavedQueue(): Promise<{ items: BgQueueItem[]; batches: QueueBatch[] }> {
    const legacy = localStorage.getItem(LEGACY_QUEUE_KEY);
    if (legacy) return { items: JSON.parse(legacy) as BgQueueItem[], batches: [] };
    const [baseText, stateText] = await invoke<[string | null, string | null]>("load_queue");
    if (!baseText) return { items: [], batches: [] };
    const base = JSON.parse(baseText) as { stamp: string; items: BgQueueItem[]; batches: QueueBatch[]; covers: string[] };
    const unpack = (url?: string) => (url?.startsWith("cover:") ? base.covers[Number(url.slice(6))] : url);
    let state: QueueState | null = null;
    try {
      state = stateText ? (JSON.parse(stateText) as QueueState) : null;
    } catch {}
    if (state?.stamp !== base.stamp) state = null; // belongs to an older list
    const gone = new Set(state?.gone);
    const items = base.items.filter((it) => !gone.has(it.id));
    items.forEach((it) => {
      it.track.artworkUrl = unpack(it.track.artworkUrl);
      it.track.artworkUrlHiRes = unpack(it.track.artworkUrlHiRes);
      if (state) {
        Object.assign(it, { status: "queued", error: undefined }, state.status[it.id]);
      }
    });
    const batches = base.batches
      .map((b) => ({ ...b, ...state?.batches.find((s) => s.id === b.id) }))
      .filter((b) => !state || state.batches.some((s) => s.id === b.id));
    return { items, batches };
  }

  window.addEventListener("beforeunload", saveQueue);
  await listen("app-quitting", () => {
    saveQueue();
    quitting = true;
  });

  btnQueueClearFailed.addEventListener("click", () => {
    const cleared = new Set(failedItems());
    bgQueue = bgQueue.filter((it) => !cleared.has(it));
    queueFilter = null;
    pruneBatches();
    renderQueueDrawer();
  });
  btnQueueFilterFailed.addEventListener("click", () => {
    queueFilter = queueFilter ? null : {};
    renderQueueDrawer();
  });
  btnQueueRetryFailed.addEventListener("click", () => {
    const failed = failedItems();
    if (failed.length === 0) return;
    failed.forEach(requeueItem);
    resumeQueue();
    showToast(`Retrying ${failed.length} failed ${failed.length === 1 ? "download" : "downloads"}`, { type: "ok" });
  });
  $<HTMLButtonElement>("btn-queue-canceled-go").addEventListener("click", () => {
    const canceled = bgQueue.filter((it) => it.status === "canceled");
    canceled.forEach(requeueItem);
    resumeQueue();
    showToast(`Resumed ${canceled.length} downloads`, { type: "ok" });
  });
  $<HTMLButtonElement>("btn-queue-canceled-dismiss").addEventListener("click", () => {
    bgQueue = bgQueue.filter((it) => it.status !== "canceled");
    pruneBatches();
    renderQueueDrawer();
  });
  $<HTMLButtonElement>("btn-queue-resume-go").addEventListener("click", () => {
    const n = unresumedItems.length;
    bgQueue.push(...unresumedItems);
    unresumedItems = [];
    resumeQueue();
    showToast(`Resumed ${n} ${n === 1 ? "download" : "downloads"}`, { type: "ok" });
  });
  $<HTMLButtonElement>("btn-queue-resume-dismiss").addEventListener("click", () => {
    unresumedItems = [];
    renderQueueDrawer();
  });

  try {
    const saved = await loadSavedQueue();
    const canceledCount = saved.items.filter((it) => it.status === "canceled").length;
    const items = saved.items.filter((it) => it.status !== "canceled" || canceledCount > 1);
    items.forEach((it) => {
      it.id = `bg-${bgSeq++}`;
      it.startedAtMs = undefined;
    });
    queueBatches = saved.batches;
    // Failed, canceled and unchecked tracks come back as they were; the rest waits for Resume
    const finished = (it: BgQueueItem) => it.status !== "queued" && it.status !== "running";
    bgQueue.unshift(...items.filter(finished));
    unresumedItems = items.filter((it) => !finished(it));
    unresumedItems.forEach((it) => { it.status = "queued"; });
    queueLoaded = true;
    saveQueue();
    if (localStorage.getItem(LEGACY_QUEUE_KEY)) {
      await queueSaveChain;
      if (queueBase || items.length === 0) localStorage.removeItem(LEGACY_QUEUE_KEY);
    }
  } catch (err) {
    console.warn("Saved queue could not be read", err);
  }
  queueLoaded = true;
  renderQueueDrawer();

  if (chkSyncOnStart.checked) {
    const SYNC_START_DELAY_MS = 8000;
    const SYNC_MIN_AGE_MS = 60 * 60 * 1000;
    window.setTimeout(() => {
      const due = (config.watchedPlaylists || []).filter((w) => Date.now() - (w.lastSyncedMs || 0) > SYNC_MIN_AGE_MS);
      if (due.length > 0) syncWatchedPlaylists(due, true);
    }, SYNC_START_DELAY_MS);
  }

  startSemi3dAsciiCd();
  await refreshFfmpegStatus();
  await refreshLibrary();
  if (!config.onboardingCompleted) {
    await openOnboardingModal();
  }
}

init();
