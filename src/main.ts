import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow, ProgressBarStatus } from "@tauri-apps/api/window";
import { open, save } from "@tauri-apps/plugin-dialog";
import { createBpmPill, createKeyPill, getHarmonicCompatibleKeys, parseCamelotLabel } from "./camelot";
import { setAsciiStage, setWindowShown, startAsciiArt } from "./asciiArt";
import { initAsciiCoverMorph } from "./asciiCoverMorph";
import { initDeckTransition } from "./deckTransition";
import { bindBeam, closeBeam, isBeamOpen } from "./beam";
import { analyzeDownloaded, analyzeList, bindAnalyze, syncAnalyzeWithQueue } from "./analyze";
import { bindBatchTags, closeBatchTags, isBatchTagsOpen, openBatchTags, UNDO_TOAST_MS, type BatchReport } from "./batchTags";
import { bindChapters, canHaveChapters, openChapters, pageUrlOf, type Chapter } from "./chapters";
import { fitCanvas, type SharpCanvas } from "./canvas";
import { bindCommandPalette, closeCommandPalette, isCommandPaletteOpen, toggleCommandPalette, type PaletteCommand } from "./commandPalette";
import { createArt } from "./containerArt";
import { bindContextMenus, closeMenu, isMenuOpen, openMenu, placeInWindow, requestMenu, textBoxOf, type MenuEntry } from "./contextMenu";
import { closeActiveDmMenu, enhanceCustomSelects, isSelectOpen, syncCustomSelects } from "./customSelect";
import { bindDetails, setDetails } from "./details";
import { $, setText } from "./dom";
import { EQ_BANDS, type Spectrum } from "./spectrum";
import {
  bindQueue, closeQueueDrawer, createQueueBatch, isEngineBusy, listenToQueue, openQueueDrawer, playlistOrder, pumpBackgroundQueue, queue, queueDrawer,
  renderQueueDrawer, renderQueueProgress, restoreQueue, writePlaylistFile,
  type QueueHost,
} from "./queue";
import { friendlyError, NOT_A_LINK, resultText } from "./errors";
import { ACTION_ICONS, CLOSE_ICON, EDIT_ICON, HEART_FILLED_ICON, HEART_ICON, NOTE_ICON, PAUSE_ICON, PLAY_ICON, SPINNER } from "./icons";
import { FOLDER_COLORS, folderColor, saveFolderColor } from "./folderColors";
import { beginLibraryDrag, endLibraryDrag, makeCollectionDraggable, type LibraryDrag } from "./libraryDrag";
import { bindHeader, renderHeader } from "./libraryHeader";
import { bindSidebar, renderSidebar, type SideTarget } from "./librarySidebar";
import {
  camelotOf, duplicateGroups, folderColumns, lowerQualityDuplicates, mixNoteFor, sortsByTempo, visibleTracks,
  type HarmonicMix, type LibrarySort, type LibraryView,
} from "./libraryView";
import {
  createAudioBlobUrl, createStreamedAudio, createThumb, decodePeaks, localStreamUrl, PLAY_AGAIN_SEC, previewBlobUrl, releaseAudio, STREAM_MIN_BYTES, thumbUrl, type DiskAudio,
} from "./localAudio";
import { bindListening, closeListening, isListeningOpen, openListening, syncListening, syncListeningTime, toggleListeningFullscreen } from "./listeningMode";
import { bindLyrics, closeLyrics, isLyricsOpen, syncLyricsTime, syncLyricsTrack, toggleLyrics } from "./lyrics";
import { clearMediaPanel, listenToMediaButtons, showMediaSong, syncMediaPlayback, type MediaButton, type MediaSong } from "./mediaControls";
import { bindTabIndicator, crossfade, flashRow, flip } from "./motion";
import { folderBelow, isInsideRoot, NavHistory, parentInsideRoot, type NavPlace } from "./navigation";
import {
  askForNewFolder, askForNewName, askForPlaylist, bindPlaylists, closeFolderPopover, closePlaylistWindow, deleteFolder, FAVORITES_ID, folderById,
  isFavorite, isFolderPopoverOpen, isPlaylistWindowOpen, loadPlaylists, openFolderPopover, openPlaylist, removeCollection, removeFromOpenPlaylist,
  renameInPlaylists, setFolderPicture, setOpenPlaylist, toggleFavorite, userFolders,
} from "./playlists";
import { isDownloaded, ownCoverOf } from "./playlistCover";
import { PlayQueue, type LoopMode } from "./playQueue";
import { bindRecentSources, recentSources, rememberSource } from "./recentSources";
import { bindReport } from "./report";
import { clearPlayerSession, loadPlayerSession, loadToolsOpen, savePlayerSession, saveToolsOpen, type PlayerSession } from "./sessionState";
import { bindShortcuts, closeShortcuts, isShortcutsOpen, openShortcuts } from "./shortcuts";
import { bindSourcePicker, closeSourcePicker, isSourcePickerOpen, openSourcePicker, pauseSourcePreview } from "./sourcePicker";
import { autoIdentify, bindTagEditor, closeTagEditor, isEditingTagsOf, isTagEditorOpen, openTagEditor, requestCloseTagEditor } from "./tagEditor";
import { buildSet, keySteps, SET_PROFILES, summarizeSet, type SetProfile } from "./setBuilder";
import { formatBpm, keyRelation, matchTempo, mixNote, TEMPO_RANGES } from "./tempo";
import {
  cleanMusicTitleClient, dupLabel, foldText, formatBytes, formatDuration, formatMs, formatSec, formatTrimTime, isSupportedStreamingUrl,
  linksInText, sanitizeFilenameClient, toLink,
} from "./text";
import { resolveTracklist, songTextOf, takeTracklist } from "./tracklist";
import {
  MIN_CLIP_SEC, bindTimeEdit, clampEnd, clampStart, fadeGain, fadeLengths, isTrimmed, nudgeSeconds, setFadeValue, trimPoints, type TrimEdits,
} from "./trim";
import { bindTrimWindow, closeTrimWindow, handleTrimWindowKey, isTrimmingFile, isTrimWindowOpen, openTrimWindow, pauseTrimWindow, setTrimWindowVolume } from "./trimWindow";
import { bindUpNext, closeUpNext, isUpNextOpen, renderUpNext, toggleUpNext } from "./upNext";
import { bindUpdateWindow, closeUpdateWindow, isUpdateWindowOpen } from "./updateWindow";
import { bindUsbCopy, closeUsbCopy, isUsbCopyOpen, openUsbCopy } from "./usbCopy";
import type {
  AudioFormat, AudioQuality, EncodingSpeed, StreamCandidate, TrackInfo, SourceMatch, SourceCandidate, ResolveResult,
  WatchedPlaylist, AppConfig, FfmpegStatus, FfmpegDownloadEvent, LibraryTrack, LibraryFolder, LibraryBrowseResult, LocalPlaylist,
  AudioQualityReport, CoreDepsInfo, BgQueueItem, PlaylistEntry, AudioMetrics, HotCue, SpectralWave, TrackStructure,
} from "./types";
import {
  beatGrid, checkSpectral, clipText, CUE_COLORS, drawBeatGrid, drawSnapFlash, hotCueAt, drawFade, drawHotCues, drawPlayhead, drawSilhouette, drawTimeAxis, drawWave, endAfterBars, silhouette, snapToBeat, withoutSilence,
} from "./waveform";

let config: AppConfig;
let resolved: ResolveResult | null = null;
let selectedTrackIndices = new Set<number>();
let inspectingPlaylistIdx: number | null = null;
const playlistTrackEdits = new Map<number, TrimEdits>();
/** Folder names typed for a playlist; opening one of its tracks must not lose them. */
const playlistFolders = new WeakMap<ResolveResult, string>();
/** Tags typed by hand, which Chapters and Switch Source leave alone. */
const handEdited = new WeakMap<TrackInfo, Set<"title" | "artist" | "album">>();
/** The chapter a track is cut to, with the data to go back to on Reset. */
interface ChapterPick {
  startSec: number;
  endSec: number;
  base: Pick<TrackInfo, "title" | "artist" | "album" | "bpm" | "initialKey">;
}
const chapterPicks = new WeakMap<TrackInfo, ChapterPick>();
let filenameManuallyEdited = false;
let isDownloading = false;
let ffmpegAvailable = false;
let lastResolvedRawInput = "";
let lastSavedOutputPath: string | null = null;
let currentTab: "home" | "library" | "settings" = "home";
// Library filter, sort & multi-select state
let libFilterExt = "all";
let libSortBy: LibrarySort = "newest";
let libSubfolders = localStorage.getItem("phazmo_lib_subfolders") === "1";
let confirmingDeletePath: string | null = null;
let confirmDeleteTimer = 0;
const selectedLibPaths = new Set<string>();
let renderedLibPaths: string[] = [];
let lastClickedLibIdx: number | null = null;

// Audio preview & zoom state
let waveformBars: number[] = [];
let trackDurationSec = 0;
let trimStartSec = 0;
let trimEndSec = 0;
let lastTrimHandle: "start" | "end" = "start";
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
/** Only the deck preview goes through it: Live A/B of the -14 LUFS setting. */
let previewGainNode: GainNode | null = null;
let vizDataArray: Float32Array<ArrayBuffer> | null = null;
const connectedMediaSources = new WeakMap<HTMLMediaElement, MediaElementAudioSourceNode>();

/** Windows keeps the sound device open as long as the graph runs, so it rests when nothing plays. */
const AUDIO_REST_MS = 10_000;
let audioRestTimer = 0;
function restAudioGraph() {
  window.clearTimeout(audioRestTimer);
  audioRestTimer = window.setTimeout(() => {
    if (!isPlayerRunning() && !audition) vizAudioCtx?.suspend().catch(() => {});
  }, AUDIO_REST_MS);
}
/** Also after a restart: a player made without a click is silent until the first Play. */
function wakeAudioGraph() {
  window.clearTimeout(audioRestTimer);
  vizAudioCtx?.resume().catch(() => {});
}

function openAudioGraph() {
  if (!vizAudioCtx || !vizAnalyser || !previewGainNode) {
    vizAudioCtx = new AudioContext();
    vizAnalyser = vizAudioCtx.createAnalyser();
    vizAnalyser.fftSize = 2048;
    vizAnalyser.smoothingTimeConstant = 0; // The equalizer moves its bars by itself
    vizAnalyser.connect(vizAudioCtx.destination);
    vizDataArray = new Float32Array(vizAnalyser.frequencyBinCount);
    previewGainNode = vizAudioCtx.createGain();
    previewGainNode.connect(vizAnalyser);
  }
  wakeAudioGraph();
  restAudioGraph(); // a player may be made and never started
  return { ctx: vizAudioCtx, analyser: vizAnalyser, previewGain: previewGainNode };
}

function attachAudioToVisualizer(el: HTMLAudioElement, isPreview = false) {
  try {
    const { ctx, analyser, previewGain } = openAudioGraph();
    if (!connectedMediaSources.has(el)) {
      const src = ctx.createMediaElementSource(el);
      src.connect(isPreview ? previewGain : analyser);
      connectedMediaSources.set(el, src);
      el.addEventListener("play", wakeAudioGraph);
      el.addEventListener("pause", restAudioGraph);
    }
  } catch {}
}

/** What plays now, for the equalizers. */
function readSpectrum(): Spectrum | null {
  if (!vizAnalyser || !vizDataArray) return null;
  vizAnalyser.getFloatFrequencyData(vizDataArray);
  return { db: vizDataArray, sampleRate: vizAnalyser.context.sampleRate, gain: Math.pow(globalVolume, 2.2) };
}

const isPlayerRunning = () => [previewAudio, libAudio].some((audio) => audio && !audio.paused);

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
/** Every song below the library folder. */
let allTracks: LibraryTrack[] = [];
/** The songs of the open place; its collections are not opened here. */
let libraryTracks: LibraryTrack[] = [];
/** All songs known to the Library, by path. */
let tracksByPath = new Map<string, LibraryTrack>();
/** Folders of the disk inside of the open place, and the songs in them. */
let libContainers: LibraryFolder[] = [];
/** The folders of the disk in the sidebar. */
let libCollections: LibraryFolder[] = [];
let libContainerTracks: LibraryTrack[] = [];
/** The open place: All Tracks, a folder kept by Phazmo (`openPlaylist()`), or else this folder of the disk. */
let isAllTracks = true;
let libCurrentDir = "";
/** Kind and covers of the open folder of the disk. */
let libOpenFolder: LibraryFolder | null = null;
/** Folders of the disk seen so far, by `dirKey`. */
const knownFolders = new Map<string, LibraryFolder>();
const navHistory = new NavHistory();
let libAudio: HTMLAudioElement | null = null;
let libAudioUrl: string | null = null;
let libStreamUrl: string | null = null;
let playingLibPath: string | null = null;
/** The track in the player as it was when it started; it may come from another folder than the open one. */
let playingLibTrack: LibraryTrack | null = null;

const playQueue = new PlayQueue();
let shuffleEnabled = localStorage.getItem("phazmo_shuffle") === "1";
let loopMode: LoopMode = (() => {
  const v = localStorage.getItem("phazmo_loop");
  return v === "all" || v === "one" ? v : "off";
})();
playQueue.setShuffle(shuffleEnabled);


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
const btnQuickDl = $<HTMLButtonElement>("btn-quick-dl");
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

const idleStage = $<HTMLDivElement>("idle-stage");
const btnBackPlaylist = $<HTMLButtonElement>("btn-back-playlist");
const plStepEl = $<HTMLSpanElement>("pl-step");
const btnPrevTrack = $<HTMLButtonElement>("btn-prev-track");
const btnNextTrack = $<HTMLButtonElement>("btn-next-track");
const miniCdStrip = $<HTMLDivElement>("mini-cd-strip");
const eqSilhouette = $<HTMLCanvasElement>("mini-eq-silhouette");
const deckRangeReadout = $<HTMLSpanElement>("deck-range-readout");

const previewSection = $<HTMLDivElement>("preview-section");
const previewArtWrap = $<HTMLDivElement>("preview-art-wrap");
const previewArt = $<HTMLImageElement>("preview-art");
const previewTitle = $<HTMLHeadingElement>("preview-title");
const previewArtist = $<HTMLParagraphElement>("preview-artist");
const previewStats = $<HTMLDivElement>("preview-stats");

const trimPanel = $<HTMLDivElement>("trim-panel");
const btnPlayPreview = $<HTMLButtonElement>("btn-play-preview");
const iconPlay = $<SVGElement>("icon-play");
const iconPause = $<SVGElement>("icon-pause");
const playSpinner = $<HTMLSpanElement>("play-spinner");
const trimPlayheadEl = $<HTMLSpanElement>("trim-playhead");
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
const fmtLine = $<HTMLParagraphElement>("fmt-line");
const upscaleWarnEl = $<HTMLParagraphElement>("upscale-warn");
let selectedFormat: AudioFormat = "m4a";
const selectQuality = $<HTMLSelectElement>("select-quality");
const selectFlacLevel = $<HTMLSelectElement>("select-flac-level");
const chkNormalize = $<HTMLInputElement>("chk-normalize");
const folderInput = $<HTMLInputElement>("folder-input");
const btnSelectFolder = $<HTMLButtonElement>("btn-select-folder");
const btnOpenFolder = $<HTMLButtonElement>("btn-open-folder");
const btnOpenSlices = $<HTMLButtonElement>("btn-open-slices");
const filenameInput = $<HTMLInputElement>("filename-input");
const filenameExt = $<HTMLSpanElement>("filename-ext");

const exportErrorEl = $<HTMLDivElement>("export-error");
const beamWrap = $<HTMLDivElement>("beam-wrap");
const btnCancel = $<HTMLButtonElement>("btn-cancel");
const btnDownload = $<HTMLButtonElement>("btn-download");
const btnRevealSaved = $<HTMLButtonElement>("btn-reveal-saved");
const btnOpenInLibrary = $<HTMLButtonElement>("btn-open-in-library");
const btnDeckSpek = $<HTMLButtonElement>("btn-deck-spek");
const btnDeckDelete = $<HTMLButtonElement>("btn-deck-delete");
const dlIdle = $<HTMLSpanElement>("dl-idle");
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
const btnMiniHeart = $<HTMLButtonElement>("btn-mini-heart");
const btnMiniLoop = $<HTMLButtonElement>("btn-mini-loop");
const miniLoopOne = $<HTMLSpanElement>("mini-loop-one");

const urlBarEl = $<HTMLDivElement>("url-bar");
const btnSwitchSource = $<HTMLButtonElement>("btn-switch-source");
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
const chaptersModal = $<HTMLDivElement>("chapters-modal");
let trimLoopEnabled = false;
/** By recording and chapter: another source or part of a set has its own BPM and key. */
const deckMusicalCache = new Map<string, { bpm: number; key: string; camelot: string }>();
const deckMusicalInFlight = new Set<string>();
const musicalKeyOf = (t: TrackInfo) => {
  const pick = chapterPicks.get(t);
  return `${t.id}|${t.bestStream?.url ?? ""}|${pick ? `${pick.startSec}-${pick.endSec}` : ""}`;
};


function renderSingleTrackStats(t: TrackInfo) {
  previewStats.innerHTML = "";
  const durEl = document.createElement("span");
  const pick = chapterPicks.get(t);
  durEl.textContent = trackLength(pick ? (pick.endSec - pick.startSec) * 1000 : t.durationMs);
  previewStats.appendChild(durEl);

  if (t.duplicateStatus !== "none") {
    const dupEl = document.createElement("span");
    dupEl.className = "badge-dup";
    dupEl.textContent = dupLabel(t.duplicateStatus);
    previewStats.appendChild(dupEl);
  }

  const cached = deckMusicalCache.get(musicalKeyOf(t));
  const bpmVal = t.bpm ?? cached?.bpm;
  const keyRaw = t.initialKey ?? (cached ? `${cached.camelot} (${cached.key})` : undefined);

  if (config?.autoBpmKey !== false && bpmVal) {
    const bpmEl = createBpmPill(bpmVal);
    previewStats.appendChild(bpmEl);
  }
  if (config?.autoBpmKey !== false && keyRaw) {
    const keyEl = createKeyPill(keyRaw);
    previewStats.appendChild(keyEl);
  }
}

function autoAnalyzeSingleTrackMusical(t: TrackInfo, localPath: string | null) {
  if (config?.autoBpmKey === false) return;
  const key = musicalKeyOf(t);
  const apply = (res: { bpm: number; key: string; camelot: string }) => {
    const active = getActiveDeckTrack();
    for (const tr of new Set([t, active])) {
      // The source or the chapter may have changed during the analysis
      if (!tr || musicalKeyOf(tr) !== key) continue;
      tr.bpm = res.bpm;
      tr.initialKey = `${res.camelot} (${res.key})`;
      if (tr === active) {
        renderSingleTrackStats(tr);
        drawWaveform(); // the length of the clip is told in bars too
      }
    }
  };
  const existing = deckMusicalCache.get(key);
  if (existing) {
    apply(existing);
    return;
  }
  if (deckMusicalInFlight.has(key)) return;
  deckMusicalInFlight.add(key);
  const pick = chapterPicks.get(t);
  (pick
    ? invoke<{ bpm: number; key: string; camelot: string }>("analyze_clip_musical", {
        trackId: t.id, localSourcePath: localPath, startSec: pick.startSec, endSec: pick.endSec,
      })
    : invoke<{ bpm: number; key: string; camelot: string }>("analyze_bpm_key", {
        path: localPath,
        trackId: localPath ? null : t.id,
        writeTags: false,
      })
  )
    .then((res) => {
      deckMusicalCache.set(key, res);
      apply(res);
    })
    .catch(() => {})
    .finally(() => {
      deckMusicalInFlight.delete(key);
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
const chkAnalyzeAfter = $<HTMLInputElement>("chk-analyze-after");
const selectBpmRange = $<HTMLSelectElement>("select-bpm-range");
const selectKeyTag = $<HTMLSelectElement>("select-key-tag");
const chkSponsorblock = $<HTMLInputElement>("chk-sponsorblock");
const chkSkipDups = $<HTMLInputElement>("chk-skip-dups");
const chkSubfolder = $<HTMLInputElement>("chk-subfolder");
const chkPlaylistFile = $<HTMLInputElement>("chk-playlist-file");
const chkSyncOnStart = $<HTMLInputElement>("chk-sync-on-start");
const chkRememberMatches = $<HTMLInputElement>("chk-remember-matches");
const chkPasteTracklist = $<HTMLInputElement>("chk-paste-tracklist");
const chkDjTools = $<HTMLInputElement>("chk-dj-tools");
const templateExample = $<HTMLSpanElement>("template-example");
const rangeConcurrency = $<HTMLInputElement>("range-concurrency");
const concurrencyVal = $<HTMLSpanElement>("concurrency-val");
const selectEncodingSpeed = $<HTMLSelectElement>("select-encoding-speed");
const selectYtCookies = $<HTMLSelectElement>("select-yt-cookies");
const rowYtCookies = $<HTMLDivElement>("row-yt-cookies");
const oauthInput = $<HTMLInputElement>("oauth-input");
const acoustidKeyInput = $<HTMLInputElement>("acoustid-key-input");
const btnGetAcoustidKey = $<HTMLButtonElement>("btn-get-acoustid-key");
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
const btnBulkFlow = $<HTMLButtonElement>("btn-bulk-flow");
const btnBulkUsb = $<HTMLButtonElement>("btn-bulk-usb");
const btnBulkPlaylist = $<HTMLButtonElement>("btn-bulk-playlist");
const btnBulkUnlist = $<HTMLButtonElement>("btn-bulk-unlist");
const btnBulkAll = $<HTMLButtonElement>("btn-bulk-all");
const btnBulkClear = $<HTMLButtonElement>("btn-bulk-clear");
const miniVolTip = $<HTMLSpanElement>("mini-vol-tip");
const depYtdlpVer = $<HTMLSpanElement>("dep-ytdlp-ver");
const depFfmpegVer = $<HTMLSpanElement>("dep-ffmpeg-ver");
const depFfmpegState = $<HTMLSpanElement>("dep-ffmpeg-state");
const btnUpdateYtdlp = $<HTMLButtonElement>("btn-update-ytdlp");

let volTipTimer: number | undefined;

const libScroll = viewLibrary.querySelector<HTMLElement>(".tab-scroll")!;
const btnLibFilter = $<HTMLButtonElement>("btn-lib-filter");
const libFilterPop = $<HTMLDivElement>("lib-filter-pop");
const btnLibSubfolders = $<HTMLButtonElement>("btn-lib-subfolders");
const chipExt = $<HTMLButtonElement>("chip-ext");
const chipSubfolders = $<HTMLButtonElement>("chip-subfolders");
const filenameLabel = $<HTMLLabelElement>("filename-label");
const btnOpenOnboarding = $<HTMLButtonElement>("btn-open-onboarding");

// First-Run Onboarding Modal elements
const onboardingModal = $<HTMLDivElement>("onboarding-modal");
const obFolder = $<HTMLInputElement>("ob-folder");
const btnObFolder = $<HTMLButtonElement>("btn-ob-folder");
const obFfStatus = $<HTMLElement>("ob-ff-status");
const btnObSkip = $<HTMLButtonElement>("btn-ob-skip");
const btnObStart = $<HTMLButtonElement>("btn-ob-start");
const obAutoBpmKey = $<HTMLInputElement>("ob-auto-bpm-key");
const obNormalize = $<HTMLInputElement>("ob-normalize");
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
  setTrimWindowVolume(gain);
  audition?.setVolume(gain);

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
  syncListening();
  if (flashTip) showVolumeTooltip();
}

function toggleGlobalMute() {
  if (globalVolume > 0.005) {
    lastNonZeroVolume = globalVolume;
    applyGlobalVolume(0, true);
  } else {
    applyGlobalVolume(lastNonZeroVolume, true);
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
  btnQuickDl.classList.toggle("hidden", matchesLoaded || linksInText(inputVal).length === 0);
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
  playlistTrackEdits.set(inspectingPlaylistIdx, deckEdits());
}

/** Trim and fades of the track on the deck. */
const deckEdits = (): TrimEdits => ({
  ...trimPoints(trimStartSec, trimEndSec, trackDurationSec),
  fadeInSec: Number(selectFadeIn.value) || undefined,
  fadeOutSec: Number(selectFadeOut.value) || undefined,
});

/** Shows one track of the playlist on the deck, or the list again. */
function openPlaylistTrack(idx: number | null, isInstant = false) {
  saveActivePlaylistEdits();
  if (exportSuccessTimer !== null) { clearTimeout(exportSuccessTimer); exportSuccessTimer = null; }
  exportErrorEl.classList.add("hidden");
  clearRevealState();
  inspectingPlaylistIdx = idx;
  // The button follows what is on the screen: another track can be added while one downloads
  const shown = idx !== null ? [resolved?.tracks[idx]] : resolved?.tracks ?? [];
  isDownloading = shown.some((t) => t && isTrackActive(t));
  exportButtonState = "idle";
  renderPreview(isInstant);
}

const isTrackActive = (t: TrackInfo): boolean =>
  Array.from(queue.activeById.values()).some((it) => it.track.id === t.id && (it.status === "queued" || it.status === "running"));

const isPlaylistTrackOpen = () => Boolean(resolved) && resolved!.kind !== "track" && inspectingPlaylistIdx !== null;

const playlistFolderName = (list: ResolveResult) => playlistFolders.get(list)?.trim() || list.title;

function syncDeckFilename(t: TrackInfo) {
  t.suggestedFilename = applyFilenameTemplate(t);
  if (!filenameManuallyEdited) filenameInput.value = t.suggestedFilename;
}

function markEdited(t: TrackInfo, ...fields: ("title" | "artist" | "album")[]) {
  const set = handEdited.get(t) ?? new Set();
  fields.forEach((f) => set.add(f));
  handEdited.set(t, set);
}

/** New tags for a track, except those typed by hand. */
function applyTags(t: TrackInfo, tags: Pick<TrackInfo, "title" | "artist" | "album">) {
  const kept = handEdited.get(t);
  if (!kept?.has("title")) t.title = tags.title;
  if (!kept?.has("artist")) t.artist = tags.artist;
  if (!kept?.has("album")) t.album = tags.album;
}

function showDeckTags(t: TrackInfo) {
  metaTitleInput.value = t.title;
  metaArtistInput.value = t.artist;
  metaAlbumInput.value = t.album ?? "";
  syncDeckFilename(t);
  syncSingleTrackHeader();
  renderSingleTrackStats(t);
}

const localPathOf = (t: TrackInfo): string | null =>
  t.bestStream?.url.startsWith("local::") ? t.bestStream.url.slice("local::".length) : null;

function pickChapter(t: TrackInfo, ch: Chapter) {
  const { title, artist, album, bpm, initialKey } = t;
  const base = chapterPicks.get(t)?.base ?? { title, artist, album, bpm, initialKey };
  const startSec = clampStart(ch.startSec, trackDurationSec);
  const endSec = clampEnd(ch.endSec, startSec, trackDurationSec);
  chapterPicks.set(t, { startSec, endSec, base });
  applyTags(t, { title: ch.title, artist: ch.artist || base.artist, album: base.title });
  t.bpm = undefined;
  t.initialKey = undefined;
  if (previewAudio) previewAudio.currentTime = startSec;
  setTrim(startSec, endSec);
  clearRevealState();
  showDeckTags(t);
  if (localPathOf(t) || previewTrackId === t.id) autoAnalyzeSingleTrackMusical(t, localPathOf(t));
  showToast(`Selected chapter: ${ch.title}`);
}

/** Back to the whole recording with its own tags, BPM and key. */
function dropChapterPick(t: TrackInfo) {
  const pick = chapterPicks.get(t);
  if (!pick) return;
  chapterPicks.delete(t);
  applyTags(t, pick.base);
  t.bpm = pick.base.bpm;
  t.initialKey = pick.base.initialKey;
}

/** Every chosen chapter becomes a file of its own. The set is downloaded once (engine: shared_sources). */
async function exportChapters(t: TrackInfo, all: Chapter[], chosen: number[]) {
  // A preview that is still loading brings the same audio
  if (previewLoading && previewLoadingTrackId === t.id) await previewInflightPromise;
  const total = trackDurationSec;
  const { title: setTitle, artist: setArtist } = chapterPicks.get(t)?.base ?? t;
  const pageUrl = pageUrlOf(t);
  const width = Math.max(2, String(all.length).length);
  const parts = all.map((ch, i) => {
    const at = Math.floor(ch.startSec);
    const track: TrackInfo = {
      ...t,
      title: ch.title,
      rawTitle: ch.title,
      artist: ch.artist || setArtist,
      album: setTitle,
      trackNumber: i + 1,
      trackTotal: all.length,
      durationMs: Math.round((ch.endSec - ch.startSec) * 1000),
      // The playlist file finds saved tracks by their link, so every part needs its own
      permalinkUrl: pageUrl && isYouTubeUrl(pageUrl) ? `${pageUrl}${pageUrl.includes("?") ? "&" : "?"}t=${at}s` : `${t.permalinkUrl}#t=${at}`,
      bpm: undefined,
      initialKey: undefined,
    };
    const fileName = `${String(i + 1).padStart(width, "0")} - ${applyFilenameTemplate(track)}`;
    return { ch, track, fileName };
  });
  await persistConfig();
  const items = chosen.map((i) => {
    const { ch, track, fileName } = parts[i];
    // Cutting out sponsor parts would move all later times
    return { ...newQueueItem(track, fileName, { ...trimPoints(ch.startSec, ch.endSec, total), trimEndSec: Math.min(ch.endSec, total) }, setTitle), sponsorblockEnabled: false };
  });
  const order: PlaylistEntry[] | undefined = chkSubfolder.checked
    ? parts.map(({ track, fileName }) => ({
        title: track.title, artist: track.artist, permalinkUrl: track.permalinkUrl, fileName, durationMs: track.durationMs,
      }))
    : undefined;
  await queueExport(items, setTitle, order);
}

/** Playlists downloaded before covers were kept get theirs when the link is opened again. */
function keepPlaylistCover(list: ResolveResult) {
  const url = ownCoverOf(list);
  if (!url || !chkSubfolder.checked || !isDownloaded(list)) return;
  invoke("save_playlist_cover", { outputDir: folderInput.value, title: list.title, url }).catch(() => {});
}

/** Queue item with the current export settings. */
function newQueueItem(track: TrackInfo, customFilename: string, edits: TrimEdits, playlistTitle: string | null, playlistCover: string | null = null): BgQueueItem {
  return {
    id: `bg-${queue.seq++}`,
    track: { ...track }, // later edits on the deck belong to the next export
    customFilename,
    trimStartSec: edits.trimStartSec ?? null,
    trimEndSec: edits.trimEndSec ?? null,
    fadeInSec: edits.fadeInSec ?? null,
    fadeOutSec: edits.fadeOutSec ?? null,
    playlistTitle,
    playlistCover,
    outputDir: folderInput.value,
    format: selectedFormat,
    quality: selectQuality.value as AudioQuality,
    embedArtwork: chkArtwork.checked,
    embedMetadata: chkMetadata.checked,
    createPlaylistSubfolder: chkSubfolder.checked && playlistTitle !== null,
    normalizeAudio: chkNormalize.checked,
    flacCompression: Number(selectFlacLevel.value || 5),
    downloadLyrics: chkDownloadLyrics.checked,
    encodingSpeed: (selectEncodingSpeed.value as EncodingSpeed) || "balanced",
    ytCookiesBrowser: selectYtCookies.value || "",
    sponsorblockEnabled: chkSponsorblock.checked,
    embedWavMarkers: chkWavMarkers.checked,
    hotCues: chkDjTools.checked ? cuesOf(track) : undefined,
    status: "queued",
    progress: 0,
    speedMbps: 0,
  };
}

/** Adds items to the queue and starts it; more than one item with a title becomes a batch. */
async function queueExport(newItems: BgQueueItem[], batchTitle: string | null, order?: PlaylistEntry[]): Promise<boolean> {
  if (!(await confirmDiskSpace(newItems))) return false;
  if (batchTitle && newItems.length > 1) {
    const batch = createQueueBatch(batchTitle, folderInput.value, order);
    newItems.forEach((it) => { it.batchId = batch.id; });
  }
  queue.items.push(...newItems);
  exportErrorEl.classList.add("hidden");
  renderQueueDrawer();

  if (isEngineBusy() || queue.paused) {
    showToast(
      queue.paused
        ? `Added ${newItems.length} ${newItems.length === 1 ? "track" : "tracks"} to paused Queue`
        : `Added ${newItems.length} ${newItems.length === 1 ? "track" : "tracks"} to Queue`
    );
    return true;
  }

  clearRevealState();
  dlPct.textContent = "0%";
  isDownloading = true;
  updateDownloadButton(0);
  pumpBackgroundQueue();
  return true;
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

/** Toasts stand under the left panel of the Downloader, so they never cover Clear and Export. */
function placeToasts() {
  const panel = currentTab === "home" ? deckLeft.getBoundingClientRect() : null;
  const inPanel = panel !== null && panel.width > 0;
  toastStackEl.style.left = inPanel ? `${panel.left + panel.width / 2}px` : "";
  toastStackEl.style.maxWidth = inPanel ? `${Math.min(620, panel.width - 24)}px` : "";
}

const TOAST_LEAVE_MS = 130;
/** The toast fades out, then the ones above it slide down. */
function dismissToast(el: HTMLElement) {
  if (el.classList.contains("is-leaving")) return;
  el.classList.add("is-leaving");
  window.setTimeout(() => {
    if (el.isConnected) flip(toastStackEl, ".toast-item", () => el.remove(), 140);
  }, TOAST_LEAVE_MS);
}

function showToast(
  msg: string,
  /** A newer toast with the same key replaces the older one. */
  opts?: { type?: "info" | "ok" | "warn" | "error"; key?: string; actionLabel?: string; onAction?: () => void; durationMs?: number; /** Stays until its × is clicked. */ sticky?: boolean; /** Work in progress: shows a spinner. */ busy?: boolean; /** Long text, shown whole. */ isDetails?: boolean }
) {
  const inferredType =
    opts?.type ||
    (/error|failed|unable|missing/i.test(msg)
      ? "error"
      : /saved|ready|downloaded|normalized|updated|identified|exported|synced|cleared|copied|trimmed/i.test(msg)
        ? "ok"
        : "info");
  const el = document.createElement("div");
  el.className = `toast-item ${opts?.busy ? "is-busy" : `is-${inferredType}`}`;
  el.classList.toggle("is-details", Boolean(opts?.isDetails));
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
      dismissToast(el);
    });
    el.appendChild(actBtn);
  }
  const key = opts?.key ?? msg;
  el.dataset.key = key;
  for (const old of Array.from(toastStackEl.children)) {
    if ((old as HTMLElement).dataset.key === key) old.remove();
  }
  placeToasts();
  const shown = [...toastStackEl.querySelectorAll<HTMLElement>(".toast-item:not(.is-leaving)")];
  if (shown.length >= 3) dismissToast(shown.find((t) => !t.classList.contains("is-sticky")) ?? shown[0]);
  toastStackEl.appendChild(el);
  if (opts?.sticky) {
    el.classList.add("is-sticky");
    const close = document.createElement("button");
    close.type = "button";
    close.className = "toast-close-btn";
    close.innerHTML = CLOSE_ICON;
    close.setAttribute("aria-label", "Close");
    close.addEventListener("click", () => dismissToast(el));
    el.appendChild(close);
    return;
  }
  const ttl = opts?.durationMs ?? (opts?.actionLabel ? 4800 : 2800);
  let timer = window.setTimeout(() => dismissToast(el), ttl);
  el.addEventListener("mouseenter", () => window.clearTimeout(timer));
  el.addEventListener("mouseleave", () => { timer = window.setTimeout(() => dismissToast(el), 1400); });
}

function applyFilenameTemplate(track: Pick<TrackInfo, "title" | "artist" | "album" | "year">): string {
  const tpl = (templateInput.value || config?.filenameTemplate || "{title}").trim() || "{title}";
  const replaced = tpl
    .replace(/\{title\}/gi, track.title || "Untitled")
    .replace(/\{artist\}/gi, track.artist || "Unknown Artist")
    .replace(/\{album\}/gi, track.album || track.title || "Album")
    .replace(/\{year\}/gi, track.year ? String(track.year) : "");
  const cleaned = sanitizeFilenameClient(replaced.replace(/^\s*-\s*|\s*-\s*$/g, ""));
  return cleaned || sanitizeFilenameClient(track.title) || "track";
}

/** The file name the pattern gives, for the track on the deck or a made-up one. */
function syncTemplateExample() {
  const track = resolved?.tracks[0] ?? { title: "Midnight Drive", artist: "Nova Lane", album: "City Lights", year: 2024 };
  templateExample.textContent = `${applyFilenameTemplate(track)}.${selectedFormat}`;
}

function clearRevealState() {
  lastSavedOutputPath = null;
  btnRevealSaved.classList.add("hidden");
  btnOpenInLibrary.classList.add("hidden");
  syncDeckFileButtons();
}

/** The file just saved from the track on the deck. */
function deckSavedPath(): string | null {
  const t = getActiveDeckTrack();
  const job = t && queue.trackJobs.get(t.id);
  return (lastSavedOutputPath && job?.stage === "done" && job.outputPath) || null;
}

/** What Delete takes from the deck: the saved file, or else the opened one. The engine deletes only audio inside of the library folder. */
function deckDeletablePath(): string | null {
  const t = getActiveDeckTrack();
  if (!t || isTrackActive(t)) return null;
  const path = deckSavedPath() ?? (resolved!.kind === "track" ? localPathOf(t) : null);
  return path && /\.(m4a|mp3|flac|opus|ogg|wav|aac)$/i.test(path) && isInsideRoot(path, libRoot()) ? path : null;
}

function syncDeckFileButtons() {
  btnDeckSpek.classList.toggle("hidden", !getActiveDeckTrack()?.bestStream);
  btnDeckDelete.classList.toggle("hidden", deckDeletablePath() === null);
}

/** Spectrogram of the saved file, the opened file, or the preview of a track that is not downloaded yet. */
async function openDeckSpek() {
  const t = getActiveDeckTrack();
  if (!t) return;
  const saved = deckSavedPath();
  if (saved) return openSpekModal(t.title, saved);
  const local = localPathOf(t);
  if (local) return openSpekModal(t.title, local, { canNormalize: false });
  btnDeckSpek.disabled = true;
  const preview = await ensurePreviewAudioLoaded(t).finally(() => { btnDeckSpek.disabled = false; });
  if (preview && getActiveDeckTrack() === t) await openSpekModal(t.title, `preview:${t.id}`, { trackId: t.id, canNormalize: false });
}

async function deleteDeckFile() {
  const path = deckDeletablePath();
  const t = getActiveDeckTrack();
  if (!path || !t) return;
  const isOpened = path === localPathOf(t);
  if (isOpened) stopAndResetPreviewAudio();
  btnDeckDelete.disabled = true;
  try {
    // Windows does not let the file go while it is being read
    if (spekScan?.path === path) await spekScan.done;
    const deleted = await deleteLibraryFiles([path]);
    if (deleted > 0 && isOpened && getActiveDeckTrack() === t) clearDeck();
  } finally {
    btnDeckDelete.disabled = false;
  }
}

function clearDeck() {
  resolved = null;
  urlInput.value = "";
  btnUrlClear.classList.add("hidden");
  urlError.classList.add("hidden");
  exportErrorEl.classList.add("hidden");
  clearRevealState();
  exportButtonState = "idle";
  queue.jobs.clear();
  queue.trackJobs.clear();
  renderPreview();
}

/** A saved file has moved, or is gone without `newPath`. */
function followSavedFile(path: string, newPath?: string) {
  for (const job of [...queue.jobs.values(), ...queue.trackJobs.values()]) if (job.outputPath === path) job.outputPath = newPath;
  if (lastSavedOutputPath !== path) return;
  if (newPath) lastSavedOutputPath = newPath;
  else clearRevealState();
}

/** Only for a real trap: a lossless format cannot give back what a lossy source has lost. The signal path tells the rest. */
function updateUpscaleWarning() {
  const t = resolved?.tracks[0];
  const codec = t && sourceCodec(t);
  const fmt = selectedFormat;
  const isTrap = codec !== undefined && !isLosslessCodec(codec) && (fmt === "flac" || fmt === "wav");
  upscaleWarnEl.classList.toggle("hidden", !isTrap);
  if (!isTrap) return;
  const native = { aac: "M4A", opus: "OPUS", mp3: "MP3" }[codec] ?? "M4A / OPUS";
  upscaleWarnEl.textContent = `Lossy source — ${fmt.toUpperCase()} adds file size without extra detail. ${native} recommended.`;
}

/** The running Spek scan. It keeps its file open, also after the window is closed. */
let spekScan: { path: string; done: Promise<unknown> } | null = null;

/** `trackId`: the preview of this deck track is read, and `path` only names it. */
async function openSpekModal(title: string, path: string, { trackId, canNormalize = true }: { trackId?: number; canNormalize?: boolean } = {}) {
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
    const scan = invoke<AudioQualityReport>("analyze_audio_quality", {
      path: trackId === undefined ? path : null,
      trackId,
      includeSpectrogram: true,
    });
    spekScan = { path, done: scan.catch(() => {}) };
    const rep = await scan;
    if (spekCurrentPath !== path) return;
    spekDot.className = `spek-dot ${rep.tier}`;
    spekDot.dataset.tip = rep.badge;
    const lufsPart =
      typeof rep.integratedLufs === "number"
        ? ` · ${rep.integratedLufs.toFixed(1)} LUFS${typeof rep.truePeakDb === "number" ? ` (${rep.truePeakDb.toFixed(1)} dBTP)` : ""}`
        : "";
    spekMeta.textContent = `~${rep.cutoffKhz.toFixed(0)} kHz ceiling · ${rep.bitrateKbps > 0 ? `${rep.bitrateKbps} kbps` : "VBR"} · ${(rep.sampleRateHz / 1000).toFixed(1)} kHz${lufsPart}`;
    // Compared as shown, with one decimal: ±0.6 LU cannot be heard
    const isNormal = typeof rep.integratedLufs === "number" && Math.round(Math.abs(rep.integratedLufs + 14) * 10) <= 6;
    btnSpekNormalize.disabled = isNormal;
    btnSpekNormalize.textContent = isNormal ? "Already at -14 LUFS" : "Normalize -14 LUFS";
    btnSpekNormalize.classList.toggle("hidden", !canNormalize);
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
    if (spekCurrentPath !== path) return;
    spekLoading.classList.add("hidden");
    spekMeta.textContent = `Analysis failed: ${friendlyError(err).text}`;
  }
}

/** Codec the audio is most likely downloaded in; undefined when only the download will tell. */
function sourceCodec(t: TrackInfo): string | undefined {
  const url = t.bestStream?.url ?? "";
  if (url.startsWith("local::")) return { m4a: "aac", mp3: "mp3", opus: "opus", flac: "flac", wav: "wav" }[url.split(".").pop()!.toLowerCase()];
  if (url.startsWith("ytmatch::") || (url.startsWith("ytdlp::") && isYouTubeUrl(url.slice("ytdlp::".length)))) return "opus";
  return t.bestStream && t.bestStream.codec !== "original" ? t.bestStream.codec : undefined;
}

/** Tracks whose preview was fetched. The export takes the audio that is already here. */
const previewedAudio = new Set<string>();
const audioIdOf = (t: TrackInfo) => `${t.id}|${t.bestStream?.url ?? ""}`;

const CODEC_NAMES: Record<string, string> = { aac: "AAC", opus: "Opus", mp3: "MP3", flac: "FLAC", wav: "WAV" };
const isLosslessCodec = (codec?: string) => codec === "flac" || codec === "wav";

interface ExportPlan {
  codec?: string;
  /** `unknown`: only the download tells the codec */
  how: "copy" | "encode" | "unpack" | "unknown";
  /** For example "AAC 256" */
  target: string;
}

/** What the engine does with this track (ffmpeg.rs, `can_lossless_remux`): it copies only an untouched stream of the same codec. */
function exportPlan(t: TrackInfo | undefined, isTrackEdited: boolean): ExportPlan {
  const fmt = selectedFormat;
  const isBest = selectQuality.value === "best";
  const isEdited = chkNormalize.checked || isTrackEdited;
  let codec = t && sourceCodec(t);
  // YouTube has an AAC stream too. It is taken for an untouched M4A, unless the Opus one is here already
  if (t && codec === "opus" && !localPathOf(t) && fmt === "m4a" && isBest && !isEdited && !chkSponsorblock.checked && !chkPreloadPreview.checked && !previewedAudio.has(audioIdOf(t))) codec = "aac";
  if (fmt === "flac") return { codec, how: "unpack", target: "FLAC" };
  if (fmt === "wav") return { codec, how: "unpack", target: "WAV 24-bit" };
  const own = fmt === "m4a" ? "aac" : fmt;
  const kbps = isBest ? { m4a: "256", mp3: "320", opus: "192" }[fmt] : selectQuality.value;
  const target = `${CODEC_NAMES[own]} ${kbps}`;
  if (isBest && !isEdited && codec === own) return { codec, how: "copy", target: CODEC_NAMES[own] };
  return { codec, how: isBest && !isEdited && !codec ? "unknown" : "encode", target };
}

function sourceSite(t: TrackInfo): string {
  if (localPathOf(t)) return "Local file";
  const url = t.bestStream?.url ?? "";
  if (url.startsWith("ytmatch::") || isYouTubeUrl(url.replace(/^ytdlp::/, ""))) return "YouTube";
  const host = /^(?:ytdlp::)?https?:\/\/([^/:]+)/i.exec(t.permalinkUrl || url)?.[1].toLowerCase() ?? "";
  if (/(^|\.)(soundcloud\.com|sndcdn\.com|snd\.sc)$/.test(host)) return "SoundCloud";
  const name = host.split(".").slice(-2)[0];
  return name ? name[0].toUpperCase() + name.slice(1) : "Source";
}

const signalRow = $<HTMLDivElement>("signal-row");
const signalPathEl = $<HTMLSpanElement>("signal-path");
/** One line from the source to the file. Amber only for a lossless format made from a lossy sound, which is a waste of space. */
function syncSignalPath() {
  const t = getActiveDeckTrack();
  signalRow.classList.toggle("hidden", !t);
  if (!t) return;
  const { codec, how, target } = exportPlan(t, isTrimActive() || hasFades());
  const isLossless = isLosslessCodec(codec);
  const result = {
    copy: "exact copy",
    encode: isLossless ? "1 encode" : codec ? "1 re-encode" : "encoded",
    unpack: codec === undefined ? "uncompressed or lossless" : isLossless ? "no lossy step" : "lossy source",
    unknown: "copied when the source has the same codec",
  }[how];
  signalPathEl.textContent = `${sourceSite(t)} · ${codec ? CODEC_NAMES[codec] ?? codec.toUpperCase() : "Audio"} → ${target} · ${result}`;
  signalPathEl.classList.toggle("is-warn", how === "unpack" && codec !== undefined && !isLossless);
}

/** Everything that tells what the export will do with the sound. */
function syncStreamCopyPill() {
  syncSignalPath();
  syncLiveGain();
  const fmt = selectedFormat;
  if (fmt !== "m4a" && fmt !== "opus") return;
  const deck = getActiveDeckTrack();
  const { how, target } = exportPlan(deck ?? resolved?.tracks[0], Boolean(deck && (isTrimActive() || hasFades())));
  streamCopyPill.textContent = how === "copy" ? "Original / Stream Copy" : how === "unknown" ? "Stream Copy if possible" : `Re-encoded · ${target}k`;
}

// ============================================================
// SOUND OF THE FILE ON THE DECK
// ============================================================
/** Picture in three bands; null until it is here, or when the engine could not make it. */
let deckSpectral: SpectralWave | null = null;
let deckMetrics: AudioMetrics | null = null;
let deckStructure: TrackStructure | null = null;
let deckBeats: number[] = [];
/** File with the audio of the deck, the user's own or the downloaded preview. */
let deckAudioPath: string | null = null;

const metricsPill = $<HTMLSpanElement>("audio-metrics");
const fakeLosslessPill = $<HTMLSpanElement>("fake-lossless");
const liveAbEl = $<HTMLSpanElement>("live-ab");
const FAKE_LOSSLESS_KHZ = 16.5;
const TARGET_LUFS = -14;
/** The export keeps true peaks under this level. */
const TARGET_PEAK_DB = -1.5;

function resetDeckAnalysis() {
  deckSpectral = null;
  deckMetrics = null;
  deckStructure = null;
  deckBeats = [];
  deckAudioPath = null;
  syncMetrics();
  syncDjRow();
}

function syncMetrics() {
  const m = deckMetrics;
  const lufs = m?.integratedLufs;
  const parts = m ? [...(m.cutoffKhz > 0 ? [`${m.cutoffKhz.toFixed(1)} kHz`] : []), ...(typeof lufs === "number" ? [`${lufs.toFixed(1)} LUFS`] : [])] : [];
  metricsPill.textContent = parts.join(" · ");
  setDetails(metricsPill, m && `Measured in the whole recording: highest frequency and loudness${typeof m.truePeakDb === "number" ? ` · true peak ${m.truePeakDb.toFixed(1)} dB` : ""}`);
  metricsPill.classList.toggle("hidden", parts.length === 0);
  const t = getActiveDeckTrack();
  const isFake = Boolean(m && t && localPathOf(t) && isLosslessCodec(sourceCodec(t)) && m.cutoffKhz > 0 && m.cutoffKhz <= FAKE_LOSSLESS_KHZ);
  fakeLosslessPill.classList.toggle("hidden", !isFake);
  syncLiveGain();
}

/** The preview plays as loud as the export will be while Normalize is on. */
function syncLiveGain() {
  const lufs = deckMetrics?.integratedLufs;
  let db = 0;
  let isCapped = false;
  if (chkNormalize.checked && typeof lufs === "number" && Number.isFinite(lufs)) {
    db = TARGET_LUFS - lufs;
    // A quiet file with loud peaks would distort here; the export has a limiter for them
    const room = typeof deckMetrics?.truePeakDb === "number" ? TARGET_PEAK_DB - deckMetrics.truePeakDb : 0;
    if (db > 0 && db > room) {
      db = Math.max(0, room);
      isCapped = true;
    }
  }
  const isLive = chkNormalize.checked && typeof lufs === "number";
  liveAbEl.classList.toggle("hidden", !isLive);
  liveAbEl.textContent = `Live A/B ${db < 0 ? "−" : "+"}${Math.abs(db).toFixed(1)} dB`;
  setDetails(liveAbEl, `You hear the preview at the loudness of the export. Switch "Same Volume for All Songs" to compare${isCapped ? ". The peaks leave no room for more here, so the export will be louder" : ""}`);
  if (vizAudioCtx && previewGainNode) previewGainNode.gain.setTargetAtTime(10 ** (db / 20), vizAudioCtx.currentTime, 0.015);
}

/** Measures the audio of the deck. Every part is optional: without it the deck works as before. */
async function analyzeDeckAudio(track: TrackInfo, localPath: string | null, mySeq: number) {
  const isCurrent = () => mySeq === previewLoadSeq && getActiveDeckTrack() === track;
  const path = localPath ?? (await invoke<DiskAudio | null>("prepare_audio_preview", { track, minBytes: 0 }).catch(() => null))?.path;
  if (!path || !isCurrent()) return;
  deckAudioPath = path;
  loadDeckStructure();
  invoke<SpectralWave>("compute_spectral_waveform", { path, bins: 4000 })
    .then((wave) => {
      if (!isCurrent()) return;
      deckSpectral = checkSpectral(wave);
      drawWaveform();
    })
    .catch(() => {});
  invoke<AudioMetrics>("quick_audio_metrics", { path })
    .then((metrics) => {
      if (!isCurrent()) return;
      deckMetrics = metrics;
      syncMetrics();
    })
    .catch(() => {});
}

/** Beats and cue points, only for DJ Tools. */
async function loadDeckStructure() {
  const path = deckAudioPath;
  if (!path || !chkDjTools.checked || deckStructure) return;
  const structure = await invoke<TrackStructure>("analyze_track_structure", { path }).catch(() => null);
  if (!structure || deckAudioPath !== path) return;
  deckStructure = structure;
  deckBeats = beatGrid(structure.beatTimesSec ?? [], structure.bpm, structure.firstBeatSec, trackDurationSec);
  if (typeof structure.firstBeatSec === "number") firstBeats.set(cuePathKey(path), structure.firstBeatSec);
  syncDjRow();
  drawWaveform();
}

// Hot cues (DJ Tools). Those of files are kept by path, so an export from the Library finds them
const HOT_CUES_KEY = "phazmo_hot_cues";
const HOT_CUE_COUNT = 4;
const cuePathKey = (path: string) => path.toLowerCase();
const cueKeyOf = (t: TrackInfo) => {
  const path = localPathOf(t);
  return path ? cuePathKey(path) : audioIdOf(t);
};
const hotCues = new Map<string, HotCue[]>((() => {
  try {
    return Object.entries(JSON.parse(localStorage.getItem(HOT_CUES_KEY) ?? "{}") as Record<string, HotCue[]>).filter(([, cues]) => Array.isArray(cues));
  } catch {
    return [];
  }
})());
/** First beat of files that were on the deck, for the beat grid in Rekordbox. */
const firstBeats = new Map<string, number>();
/** Cues from before a trim, for Undo */
const cuesBeforeTrim = new Map<string, HotCue[]>();
const cuesOf = (t: TrackInfo): HotCue[] => hotCues.get(cueKeyOf(t)) ?? [];

function setCues(key: string, cues: HotCue[]) {
  if (cues.length > 0) hotCues.set(key, [...cues].sort((a, b) => a.num - b.num));
  else hotCues.delete(key);
  // Links are forgotten with the session, only files stay
  const ofFiles = [...hotCues].filter(([k]) => /^(?:[a-z]:\\|\\\\)/i.test(k));
  try {
    localStorage.setItem(HOT_CUES_KEY, JSON.stringify(Object.fromEntries(ofFiles)));
  } catch {}
}

/** Cues in the time of a clip; those outside of it are gone. */
const cuesInClip = (cues: HotCue[], startSec: number, lengthSec: number) =>
  cues.map((c) => ({ ...c, startSec: c.startSec - startSec })).filter((c) => c.startSec >= -0.001 && c.startSec <= lengthSec)
    .map((c) => ({ ...c, startSec: Math.max(0, c.startSec) }));

/** Files that were just saved get the cues that were set on the deck. */
function keepCuesOfSaved(paths: string[]) {
  const saved = new Set(paths);
  for (const it of queue.items) {
    if (!it.hotCues?.length || !it.outputPath || !saved.has(it.outputPath)) continue;
    setCues(cuePathKey(it.outputPath), cuesInClip(it.hotCues, it.trimStartSec ?? 0, itemSeconds(it)));
  }
}

const btnSnap = $<HTMLButtonElement>("btn-snap");
const btnAutoCues = $<HTMLButtonElement>("btn-auto-cues");
const hotCuesEl = $<HTMLSpanElement>("hot-cues");
let isSnapOn = localStorage.getItem("phazmo_snap") === "1";
/** The beat that was snapped to last; its line flashes for a moment. */
let snapFlash = { sec: -1, atMs: -Infinity };
const SNAP_FLASH_MS = 240;
function snapSec(sec: number): number {
  if (!chkDjTools.checked || !isSnapOn) return sec;
  const beat = Math.min(snapToBeat(deckBeats, sec), trackDurationSec);
  if (beat !== sec && beat !== snapFlash.sec) {
    snapFlash = { sec: beat, atMs: performance.now() };
    playWaveAccents();
  }
  return beat;
}
/** When each hot cue was pressed; its marker lights up together with the pad. */
const cuePressedMs = Array<number>(HOT_CUE_COUNT).fill(-Infinity);
const CUE_ACCENT_MS = 140;
/** 1 at the start, 0 when it is over. */
const accentLeft = (startMs: number, ms: number) => Math.max(0, 1 - (performance.now() - startMs) / ms);

let waveAccentFrame: number | null = null;
/** Draws the waveform until the flash of a beat or a cue is over. */
function playWaveAccents() {
  waveAccentFrame ??= requestAnimationFrame(() => {
    waveAccentFrame = null;
    drawWaveFrame();
    if (accentLeft(snapFlash.atMs, SNAP_FLASH_MS) || cuePressedMs.some((at) => accentLeft(at, CUE_ACCENT_MS))) playWaveAccents();
  });
}
const deckPositionSec = () => previewAudio?.currentTime ?? trimStartSec;

const cueButtons = Array.from({ length: HOT_CUE_COUNT }, (_, num) => {
  const b = document.createElement("button");
  b.type = "button";
  b.className = "cue-btn";
  b.style.setProperty("--cue", CUE_COLORS[num]);
  b.addEventListener("click", (e) => (e.shiftKey ? clearHotCue(num) : pressHotCue(num)));
  b.addEventListener("contextmenu", (e) => { e.preventDefault(); clearHotCue(num); });
  hotCuesEl.appendChild(b);
  return b;
});

function syncDjRow() {
  const t = getActiveDeckTrack();
  const cues = t ? cuesOf(t) : [];
  cueButtons.forEach((b, num) => {
    const cue = cues.find((c) => c.num === num);
    b.classList.toggle("is-set", Boolean(cue));
    setText(b, cue ? `${num + 1} ${formatSec(cue.startSec, true)}` : String(num + 1));
    b.setAttribute("aria-label", cue ? `Hot cue ${num + 1}: ${cue.name}, ${formatSec(cue.startSec, true)}` : `Set hot cue ${num + 1}`);
  });
  btnAutoCues.classList.toggle("hidden", !deckStructure?.autoCues?.length || cues.length >= HOT_CUE_COUNT);
  btnSnap.classList.toggle("active", isSnapOn);
  btnSnap.setAttribute("aria-pressed", String(isSnapOn));
}

function changeCues(t: TrackInfo, cues: HotCue[]) {
  setCues(cueKeyOf(t), cues);
  syncDjRow();
  drawWaveform();
}

/** Sets an empty cue at the playhead, or jumps to one that is set. */
function pressHotCue(num: number) {
  const t = getActiveDeckTrack();
  if (!t || !isLengthKnown(t)) return;
  const cues = cuesOf(t);
  const cue = cues.find((c) => c.num === num);
  if (!cue) {
    const startSec = Math.round(snapSec(deckPositionSec()) * 1000) / 1000;
    changeCues(t, [...cues, { name: `Cue ${num + 1}`, startSec, num }]);
  } else if (previewAudio) {
    previewAudio.currentTime = cue.startSec;
  }
  cuePressedMs[num] = performance.now();
  cueButtons[num].animate({ filter: ["brightness(1.25)", "none"] }, { duration: CUE_ACCENT_MS, easing: "ease-out" });
  playWaveAccents();
}

function clearHotCue(num: number) {
  const t = getActiveDeckTrack();
  if (t) changeCues(t, cuesOf(t).filter((c) => c.num !== num));
}

function fillAutoCues() {
  const t = getActiveDeckTrack();
  if (!t || !deckStructure) return;
  const cues = [...cuesOf(t)];
  for (const auto of deckStructure.autoCues) {
    const num = cueButtons.findIndex((_, n) => !cues.some((c) => c.num === n));
    if (num < 0) break;
    if (cues.some((c) => Math.abs(c.startSec - auto.startSec) < 0.05)) continue;
    cues.push({ name: auto.name || `Cue ${num + 1}`, startSec: auto.startSec, num });
  }
  changeCues(t, cues);
}

function toggleSnap() {
  isSnapOn = !isSnapOn;
  localStorage.setItem("phazmo_snap", isSnapOn ? "1" : "0");
  syncDjRow();
  if (isSnapOn && deckBeats.length === 0) showToast("Snap to Beat is on. It works as soon as the beats of a track are known", { key: "snap" });
}

/** Clip of whole bars from START. */
function setClipBars(bars: number) {
  const t = getActiveDeckTrack();
  if (!t || !isLengthKnown(t)) return;
  const bpm = deckStructure?.bpm || t.bpm;
  if (deckBeats.length === 0 && !bpm) {
    showToast("The tempo of this track is not known yet", { type: "warn", key: "bars" });
    return;
  }
  const start = snapSec(trimStartSec);
  const byTempo = start + (bars * 4 * 60) / (bpm || 120);
  const end = deckBeats.length > 0 ? endAfterBars(deckBeats, start, bars, trackDurationSec) : byTempo <= trackDurationSec ? byTempo : null;
  if (end === null) {
    showToast(`There are no ${bars} bars left after START`, { type: "warn", key: "bars" });
    return;
  }
  lastTrimHandle = "end";
  clearRevealState();
  setTrim(start, end);
}

function updateEstimatedFileSize() {
  const seq = ++estSizeSeq;
  syncStreamCopyPill();
  if (!resolved) {
    estSizeEl.textContent = "";
    return;
  }
  let totalSec = 0;
  const shown = getActiveDeckTrack();
  if (shown) {
    totalSec = isLengthKnown(shown) ? Math.max(MIN_CLIP_SEC, trimEndSec - trimStartSec) : UNKNOWN_LENGTH_SEC;
  } else {
    selectedTrackIndices.forEach((idx) => {
      const t = resolved!.tracks[idx];
      const edits = playlistTrackEdits.get(idx);
      if (t) totalSec += Math.max(MIN_CLIP_SEC, (edits?.trimEndSec ?? trackSeconds(t)) - (edits?.trimStartSec ?? 0));
    });
  }
  if (totalSec <= 0) {
    estSizeEl.textContent = "";
    return;
  }
  estimateDownloadSize(totalSec)
    .then((est) => { if (seq === estSizeSeq) estSizeEl.textContent = `~${formatBytes(est.neededBytes)}`; })
    .catch(() => {});
}
let estSizeSeq = 0;

/** A pasted song has no length until its audio is loaded; most songs are about this long. */
const UNKNOWN_LENGTH_SEC = 210;
const isLengthKnown = (t: TrackInfo) => t.durationMs > 0;
const trackSeconds = (t: TrackInfo) => (isLengthKnown(t) ? t.durationMs / 1000 : UNKNOWN_LENGTH_SEC);
const trackLength = (ms: number) => (ms > 0 ? formatDuration(ms) : "--:--");

/** Expected size with the current export settings. The engine learns it from every file it saves. */
function estimateDownloadSize(seconds: number) {
  return invoke<{ neededBytes: number; freeBytes: number | null }>("estimate_download_size", {
    seconds,
    format: selectedFormat,
    quality: selectQuality.value,
    normalize: chkNormalize.checked,
    flacLevel: Number(selectFlacLevel.value || 5),
    dir: folderInput.value,
  });
}

/** Length of what one queue item saves. The parts of a split set carry their own length. */
const itemSeconds = (it: BgQueueItem) =>
  it.trimEndSec !== null ? it.trimEndSec - (it.trimStartSec ?? 0) : Math.max(0, trackSeconds(it.track) - (it.trimStartSec ?? 0));

/** Asks before a download that probably does not fit on the drive, counting what is already queued. */
async function confirmDiskSpace(items: BgQueueItem[]): Promise<boolean> {
  const seconds = [...queue.items.filter((it) => it.status === "queued" || it.status === "running"), ...items].reduce(
    (sum, it) => sum + itemSeconds(it),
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

const MAX_ZOOM = 8;

function animateZoomTo(newZoom: number, centerSec: number) {
  targetZoom = Math.max(1, Math.min(MAX_ZOOM, newZoom));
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

const hasFades = () => Number(selectFadeIn.value) > 0 || Number(selectFadeOut.value) > 0;

function isTrimActive(): boolean {
  return isTrimmed(trimStartSec, trimEndSec, trackDurationSec);
}

function setTrim(startSec: number, endSec: number) {
  trimStartSec = startSec;
  trimEndSec = endSec;
  drawWaveform();
  updateEstimatedFileSize();
}

/** Moves one end of the selection. */
function moveTrimHandle(which: "start" | "end", sec: number) {
  const t = getActiveDeckTrack();
  // Before the audio of a pasted song is loaded there is nothing to trim
  if (!t || !isLengthKnown(t)) return;
  lastTrimHandle = which;
  if (which === "start") {
    const start = clampStart(sec, trimEndSec);
    if (previewAudio) previewAudio.currentTime = start;
    setTrim(start, trimEndSec);
  } else {
    const end = clampEnd(sec, trimStartSec, trackDurationSec);
    if (previewAudio && previewAudio.currentTime > end) previewAudio.currentTime = Math.max(trimStartSec, end - 1);
    setTrim(trimStartSec, end);
  }
}

// A slice is a WAV of exactly the current selection; any change of it makes the slice useless.
let slice: { path: string; sig: string } | null = null;
let isSlicing = false;
const sliceSig = () =>
  [getActiveDeckTrack()?.id, getActiveDeckTrack()?.bestStream?.url, trimStartSec, trimEndSec, selectFadeIn.value, selectFadeOut.value].join("|");

function syncSliceButton() {
  if (slice && slice.sig !== sliceSig()) slice = null;
  const label = isSlicing ? "Slicing…" : slice ? "Drag to DAW" : "Make WAV Slice";
  if (btnDragSlice.textContent === label) return;
  btnDragSlice.textContent = label;
  btnDragSlice.disabled = isSlicing;
  btnDragSlice.draggable = Boolean(slice);
  btnDragSlice.classList.toggle("is-ready", Boolean(slice));
}

async function prepareSlice() {
  const t = getActiveDeckTrack();
  if (!t || isSlicing) return;
  if (slice) {
    showToast("Drag this button into your DAW or a folder");
    return;
  }
  isSlicing = true;
  syncSliceButton();
  try {
    if (!localPathOf(t) && !(await ensurePreviewAudioLoaded(t))) return;
    const sig = sliceSig();
    const outputDir = folderInput.value;
    const edits = deckEdits();
    const path = await invoke<string>("export_drag_slice", {
      trackId: t.id,
      title: filenameInput.value.trim() || t.title || "slice",
      outputDir,
      localSourcePath: localPathOf(t),
      trimStartSec: edits.trimStartSec ?? null,
      trimEndSec: edits.trimEndSec ?? null,
      totalDurationSec: trackDurationSec,
      fadeInSec: edits.fadeInSec ?? null,
      fadeOutSec: edits.fadeOutSec ?? null,
    });
    localStorage.setItem("phazmo_has_slices", "1");
    btnOpenSlices.classList.remove("hidden");
    slice = { path, sig };
    showToast(sig === sliceSig() ? "WAV slice ready: drag the button into your DAW" : "Slice saved, but the selection changed meanwhile", {
      type: "ok", actionLabel: "Open Folder", onAction: openSlicesFolder,
    });
  } catch (err) {
    showToast(`WAV slice: ${err}`, { type: "error" });
  } finally {
    isSlicing = false;
    syncSliceButton();
  }
}

function openSlicesFolder() {
  invoke("open_folder", { path: `${folderInput.value.replace(/[\\/]+$/, "")}\\Slices` })
    .catch((err) => showToast(`Could not open the folder: ${err}`, { type: "error" }));
}

/** Hand a file to the system, so it can be dropped into another program. `drag` is what a folder of the sidebar takes instead. */
function startFileDrag(e: DragEvent, path: string, drag?: LibraryDrag) {
  e.preventDefault();
  draggingLibraryPath = path;
  if (drag) beginLibraryDrag(drag);
  invoke("start_file_drag", { path })
    .catch(() => {})
    .finally(() => {
      window.setTimeout(() => {
        draggingLibraryPath = null;
        if (drag) endLibraryDrag(drag);
      }, 400);
    });
}

// Bumped on every load/reset, so a slow load of a previous track can never replace the current one.
let previewLoadSeq = 0;

function stopAndResetPreviewAudio() {
  previewLoadSeq++;
  if (animFrameId !== null) { cancelAnimationFrame(animFrameId); animFrameId = null; }
  if (previewAudio) { disconnectAudioFromVisualizer(previewAudio); previewAudio.pause(); releaseAudio(previewAudio); previewAudio = null; }
  if (previewObjectUrl) { URL.revokeObjectURL(previewObjectUrl); previewObjectUrl = null; }
  previewTrackId = null; previewLoading = false;
  resetDeckAnalysis();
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
  waveRevealT = 0;
  const start = performance.now();
  const dur = 240;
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
const fadeHandleIn = $<HTMLDivElement>("fade-handle-in");
const fadeHandleOut = $<HTMLDivElement>("fade-handle-out");
/** The diamonds stand inside of the selection, next to the trim handles. */
const FADE_HANDLE_OFFSET_PX = 12;
const waveZoomTrack = $<HTMLDivElement>("wave-zoom-track");
const waveZoomThumb = $<HTMLDivElement>("wave-zoom-thumb");

/** Height of the bar that moves a zoomed view; the times stand over it. */
const ZOOM_TRACK_PX = 9;

/** Shown until the bars of a track are known. */
const FLAT_BARS = Array<number>(140).fill(35);
const deckFades = () => fadeLengths(trimStartSec, trimEndSec, Number(selectFadeIn.value), Number(selectFadeOut.value));
const isWaveZoomed = () => zoomLevel > 1.05;
const deckShownSec = () => (isWaveScrubbing && scrubPreviewSec !== null ? scrubPreviewSec : deckPositionSec());

/**
 * The waveform without anything that moves, once as not played and once as played. The parts of both that lie before
 * and after the playhead make the picture, so playing draws no bars.
 */
const waveLayers = [-Infinity, Infinity].map((now) => ({ now, ctx: document.createElement("canvas").getContext("2d")! }));
let waveLayersOf: unknown[] = [];

function syncWaveLayers({ w, h, dpr }: SharpCanvas) {
  const { viewStart, viewEnd } = getViewWindow();
  const isDj = chkDjTools.checked;
  const zoomed = isWaveZoomed();
  const drawnFrom = [
    w, h, dpr, viewStart, viewEnd, trackDurationSec, trimStartSec, trimEndSec, selectFadeIn.value, selectFadeOut.value,
    isDj, zoomed, waveformBars, deckSpectral, deckBeats, waveRevealT,
  ];
  if (drawnFrom.every((value, i) => value === waveLayersOf[i])) return;
  waveLayersOf = drawnFrom;

  const bars = waveformBars.length > 0 ? waveformBars : FLAT_BARS;
  const view = { start: viewStart, end: viewEnd, total: trackDurationSec };
  const xOf = (sec: number) => ((sec - viewStart) / Math.max(0.01, viewEnd - viewStart)) * w;
  const fades = deckFades();
  // The bars rise from left to right and slow down at their height
  const reveal = (i: number, count: number) => {
    const local = Math.max(0, Math.min(1, (waveRevealT - (i / count) * 0.35) / 0.65));
    return 1 - Math.pow(1 - local, 3);
  };
  for (const { now, ctx } of waveLayers) {
    Object.assign(ctx.canvas, { width: w, height: h }); // This clears it too
    const layer: SharpCanvas = { ctx, w, h, dpr };
    drawWave(layer, { bars, spectral: deckSpectral }, view, { start: trimStartSec, end: trimEndSec, now }, waveRevealT < 1 ? reveal : undefined);
    if (isDj) drawBeatGrid(layer, deckBeats, view);
    if (trackDurationSec > 1) drawTimeAxis(layer, view, zoomed ? ZOOM_TRACK_PX : 0);
    if (fades.fadeIn) drawFade(layer, xOf(trimStartSec), xOf(trimStartSec + fades.fadeIn), true);
    if (fades.fadeOut) drawFade(layer, xOf(trimEndSec - fades.fadeOut), xOf(trimEndSec), false);
  }
}

/** The picture of this moment: the ready waveform, and over it only what moves. Touches no element besides the canvas and the time. */
function drawWaveFrame() {
  const canvas = fitCanvas(waveformCanvas, waveformWrap);
  if (!canvas) return;
  const { ctx, w, h, dpr } = canvas;
  syncWaveLayers(canvas);
  const { viewStart, viewEnd } = getViewWindow();
  const view = { start: viewStart, end: viewEnd, total: trackDurationSec };
  const xOf = (sec: number) => ((sec - viewStart) / Math.max(0.01, viewEnd - viewStart)) * w;
  const currentSec = deckShownSec();
  const [rest, played] = waveLayers;
  ctx.clearRect(0, 0, w, h);
  ctx.drawImage(rest.ctx.canvas, 0, 0);
  const playedW = Math.max(0, Math.min(w, Math.round(xOf(currentSec))));
  if (playedW > 0) {
    ctx.clearRect(0, 0, playedW, h);
    ctx.drawImage(played.ctx.canvas, 0, 0, playedW, h, 0, 0, playedW, h);
  }

  const deckTrack = getActiveDeckTrack();
  if (chkDjTools.checked && deckTrack) {
    drawSnapFlash(canvas, snapFlash.sec, view, accentLeft(snapFlash.atMs, SNAP_FLASH_MS));
    drawHotCues(canvas, cuesOf(deckTrack), view, (num) => accentLeft(cuePressedMs[num], CUE_ACCENT_MS));
  }
  // Draw subtle hover crosshair hairline when hovering over waveform
  if (!isWaveScrubbing && waveHoverSec !== null && waveHoverSec >= viewStart && waveHoverSec <= viewEnd) {
    ctx.fillStyle = "rgba(244, 244, 246, 0.28)";
    ctx.fillRect(Math.round(xOf(waveHoverSec)), 0, Math.max(1, dpr), h);
  }
  if (currentSec >= viewStart && currentSec <= viewEnd) drawPlayhead(canvas, xOf(currentSec));
  setText(trimPlayheadEl, formatTrimTime(currentSec, isWaveZoomed() || isTrimActive()));
}

/** After any change of the view, the selection or the track: the picture, the handles and the times. */
function drawWaveform() {
  drawWaveFrame();
  const cssW = waveformWrap.getBoundingClientRect().width;
  if (cssW <= 0) return;
  const { viewStart, viewEnd } = getViewWindow();
  const viewSpan = Math.max(0.01, viewEnd - viewStart);
  const zoomed = isWaveZoomed();
  waveformWrap.classList.toggle("is-zoomed", zoomed);
  zoomBadge.classList.toggle("hidden", !zoomed);
  if (zoomed) zoomBadge.textContent = `${zoomLevel.toFixed(1)}× ZOOM`;
  waveZoomTrack.classList.toggle("hidden", !zoomed);
  if (zoomed && trackDurationSec > 0) {
    waveZoomThumb.style.left = `${(viewStart / trackDurationSec) * 100}%`;
    waveZoomThumb.style.width = `${Math.max(4, (viewSpan / trackDurationSec) * 100)}%`;
  }

  const deckTrack = getActiveDeckTrack();
  const fades = deckFades();
  const startPct = ((trimStartSec - viewStart) / viewSpan) * 100;
  const endPct = ((trimEndSec - viewStart) / viewSpan) * 100;
  const startVis = startPct >= -1 && startPct <= 101;
  const endVis = endPct >= -1 && endPct <= 101;
  trimHandleStart.classList.toggle("hidden", !startVis);
  trimHandleEnd.classList.toggle("hidden", !endVis);
  if (startVis) trimHandleStart.style.left = `${Math.max(0, Math.min(100, startPct))}%`;
  if (endVis) trimHandleEnd.style.left = `${Math.max(0, Math.min(100, endPct))}%`;

  for (const [el, sec, len, side] of [
    [fadeHandleIn, trimStartSec + fades.fadeIn, fades.fadeIn, 1],
    [fadeHandleOut, trimEndSec - fades.fadeOut, fades.fadeOut, -1],
  ] as const) {
    const x = ((sec - viewStart) / viewSpan) * cssW;
    el.classList.toggle("hidden", !deckTrack || !isLengthKnown(deckTrack) || x < -1 || x > cssW + 1);
    el.classList.toggle("is-set", len > 0);
    el.style.left = `${x + side * FADE_HANDLE_OFFSET_PX}px`;
  }

  const precise = zoomed || isTrimActive();
  const time = (sec: number) => formatTrimTime(sec, precise);
  // Do not remove the input of a time that is being typed
  if (!trimStartLabel.querySelector("input")) setText(trimStartLabel, time(trimStartSec));
  if (!trimEndLabel.querySelector("input")) setText(trimEndLabel, time(trimEndSec));
  trimPlayheadEl.style.minWidth = `${formatMs(trackDurationSec).length}ch`;
  const clipSec = Math.max(0, trimEndSec - trimStartSec);
  const trimmed = isTrimActive();
  setText(trimClipDuration, clipText(clipSec, deckStructure?.bpm || deckTrack?.bpm));
  trimClipDuration.classList.toggle("hidden", !trimmed);
  setText(deckRangeReadout, trimmed ? `${time(trimStartSec)} → ${time(trimEndSec)}` : "");

  btnResetTrim.classList.toggle("is-off", !trimmed && !zoomed && !hasFades());
  syncSliceButton();
}

/** As many as the equalizer has, so its bars grow out of these. */
const SILHOUETTE_BARS = EQ_BANDS;
let silhouetteOf: { bars: number[]; spectral: SpectralWave | null; w: number; h: number } | null = null;

/** While nothing plays, the equalizer strip shows the shape of the track on the deck. */
function syncEqSilhouette() {
  if (miniCdStrip.classList.contains("hidden")) return;
  const isOnDeck = getActiveDeckTrack() !== null;
  const hasShape = isOnDeck && (deckSpectral !== null || waveformBars.length > 0);
  const isLive = isDownloading || isPlayerRunning();
  miniCdStrip.classList.toggle("has-shape", hasShape);
  miniCdStrip.classList.toggle("is-live", isLive);
  if (!hasShape || isLive) return;
  const canvas = fitCanvas(eqSilhouette);
  if (!canvas) return;
  const { w, h } = canvas;
  const was = silhouetteOf;
  if (was && was.bars === waveformBars && was.spectral === deckSpectral && was.w === w && was.h === h) return;
  silhouetteOf = { bars: waveformBars, spectral: deckSpectral, w, h };
  drawSilhouette(canvas, silhouette({ bars: waveformBars, spectral: deckSpectral }, SILHOUETTE_BARS));
}

/** The preview belongs to the deck, not to a row of the playlist, which plays without selection and fades. */
const isDeckPlaying = () => previewAudio !== null && !previewAudio.paused && previewTrackId === getActiveDeckTrack()?.id;

/** Keeps the playing deck inside of the selection, with its loop and fades. False when it has come to the end. */
function followSelection(audio: HTMLAudioElement): boolean {
  if (audio.currentTime >= trimEndSec) {
    if (!trimLoopEnabled) {
      audio.pause();
      audio.currentTime = trimStartSec;
      audio.volume = Math.pow(globalVolume, 2.2);
      syncPlayButtonUI();
      drawWaveFrame();
      return false;
    }
    audio.currentTime = trimStartSec;
  }
  // Real-time audible Fade In / Fade Out auditioning!
  const gain = fadeGain(audio.currentTime, trimStartSec, trimEndSec, Number(selectFadeIn.value), Number(selectFadeOut.value));
  audio.volume = Math.pow(globalVolume, 2.2) * gain;
  return true;
}

let isWindowShown = true;
function startPlayheadLoop() {
  if (animFrameId !== null) cancelAnimationFrame(animFrameId);
  animFrameId = null;
  const tick = () => {
    animFrameId = null;
    // Without a window to draw in, `timeupdate` alone follows the selection
    if (!isWindowShown || !previewAudio || previewAudio.paused || !followSelection(previewAudio)) return;
    drawWaveFrame();
    animFrameId = requestAnimationFrame(tick);
  };
  if (isWindowShown) animFrameId = requestAnimationFrame(tick);
}

interface OpenedPreview { audio: HTMLAudioElement; objectUrl: string | null }

/** Opens the audio of a track: streamed from `file`, or as a copy in memory. */
async function openPreview(track: TrackInfo, file: DiskAudio | null): Promise<OpenedPreview> {
  let objectUrl: string | null = null;
  if (!file) {
    const buf = await invoke<ArrayBuffer>("load_audio_preview", { track });
    objectUrl = previewBlobUrl(buf);
  }
  const audio = file ? createStreamedAudio(file) : new Audio(objectUrl!);
  audio.volume = Math.pow(globalVolume, 2.2);
  audio.preload = "auto";
  try {
    await new Promise<void>((res, rej) => {
      audio.onloadedmetadata = () => res();
      audio.onerror = () => rej(new Error("Preview playback failed"));
    });
  } catch (err) {
    closePreview({ audio, objectUrl });
    throw err;
  }
  audio.onerror = null;
  return { audio, objectUrl };
}

function closePreview(opened: OpenedPreview | null) {
  if (!opened) return;
  opened.audio.onerror = null;
  releaseAudio(opened.audio);
  if (opened.objectUrl) URL.revokeObjectURL(opened.objectUrl);
}

/** Bars from the Rust side (~100 ms); decoding here is only the way out when that fails. */
async function loadWaveform(track: TrackInfo, localPath: string | null) {
  const isOnDeck = () => getActiveDeckTrack()?.id === track.id;
  syncWaveformSkeleton(true, "Generating waveform…");
  try {
    let peaks = await invoke<number[]>("compute_waveform_peaks", { path: localPath, trackId: localPath ? null : track.id }).catch(() => []);
    if (!isOnDeck()) return;
    if (peaks.length === 0) peaks = await decodePeaks(await invoke<ArrayBuffer>("load_audio_preview", { track }), 200);
    if (!isOnDeck()) return;
    waveformBars = peaks;
    syncWaveformSkeleton(false);
    triggerWaveformReveal();
  } catch {
    if (isOnDeck()) syncWaveformSkeleton(false);
  }
}

async function ensurePreviewAudioLoaded(track: TrackInfo, allowPlaylistInline = false): Promise<HTMLAudioElement | null> {
  if (previewAudio && previewTrackId === track.id) return previewAudio;
  // If this exact track is ALREADY preloading in the background, await that promise instead of dropping the click!
  if (previewLoading && previewLoadingTrackId === track.id && previewInflightPromise) {
    return previewInflightPromise;
  }
  stopAndResetPreviewAudio();
  const mySeq = ++previewLoadSeq;
  previewLoading = true;
  previewLoadingTrackId = track.id;
  syncPlayButtonUI();
  if (!allowPlaylistInline && waveformBars.length === 0) {
    syncWaveformSkeleton(true, "Fetching audio preview…");
  }

  const isStale = () => mySeq !== previewLoadSeq || (!allowPlaylistInline && getActiveDeckTrack()?.id !== track.id);

  const adopt = ({ audio, objectUrl }: OpenedPreview) => {
    attachAudioToVisualizer(audio, true);
    if (!localPathOf(track)) previewedAudio.add(audioIdOf(track));
    if (!allowPlaylistInline) syncStreamCopyPill();
    audio.onended = () => {
      // The end of the file can come before the next frame of the loop
      if (trimLoopEnabled && !allowPlaylistInline && previewAudio === audio) {
        audio.currentTime = trimStartSec;
        audio.play().then(startPlayheadLoop).catch(() => {});
        return;
      }
      syncPlayButtonUI();
      if (!allowPlaylistInline) drawWaveform();
      if (resolved && resolved.kind !== "track" && inspectingPlaylistIdx === null) renderTracklist();
    };
    previewAudio = audio; previewObjectUrl = objectUrl; previewTrackId = track.id;
    audio.addEventListener("timeupdate", () => {
      if (previewAudio === audio && animFrameId === null && isDeckPlaying()) followSelection(audio);
    });
    bindMediaSession("preview", audio, () => ({
      title: track.title, artist: track.artist, album: track.album, coverPath: localPathOf(track), durationSec: track.durationMs / 1000,
    }));
    if (objectUrl) return;
    // The file changed under a running stream: continue from a copy in memory at the same position
    audio.onerror = async () => {
      await libFileEdit;
      if (previewAudio !== audio) return;
      const sec = audio.currentTime;
      const wasPlaying = !audio.paused;
      const copy = await openPreview(track, null).catch(() => null);
      if (previewAudio !== audio) { closePreview(copy); return; }
      if (!copy) {
        stopAndResetPreviewAudio();
        showToast("Preview stopped: the file cannot be read any more", { type: "error" });
        return;
      }
      disconnectAudioFromVisualizer(audio);
      adopt(copy);
      copy.audio.currentTime = sec;
      if (wasPlaying) {
        await copy.audio.play().catch(() => {});
        startPlayheadLoop();
      }
      syncPlayButtonUI();
    };
  };

  let isRowOutdated = false;
  const run = async (): Promise<HTMLAudioElement | null> => {
    try {
      const file = await invoke<DiskAudio | null>("prepare_audio_preview", { track, minBytes: STREAM_MIN_BYTES });
      if (isStale()) return null;
      const opened = file ? await openPreview(track, file).catch(() => openPreview(track, null)) : await openPreview(track, null);
      if (isStale()) { closePreview(opened); return null; }
      const { audio } = opened;
      if (audio.duration && Number.isFinite(audio.duration)) {
        if (!isLengthKnown(track)) {
          track.durationMs = Math.round(audio.duration * 1000);
          isRowOutdated = true;
        }
        if (!allowPlaylistInline) {
          const isEndFree = !isTrimmed(0, trimEndSec, trackDurationSec);
          trackDurationSec = audio.duration;
          trimEndSec = isEndFree ? trackDurationSec : Math.min(trimEndSec, trackDurationSec);
          renderSingleTrackStats(track);
          updateEstimatedFileSize();
        }
      }
      if (!allowPlaylistInline && trimStartSec > 0) audio.currentTime = trimStartSec;
      adopt(opened);

      const localPath = track.bestStream?.url.startsWith("local::")
        ? track.bestStream.url.slice("local::".length)
        : null;
      // Auto-analyze BPM & Camelot Key silently in background once audio is cached
      if (!allowPlaylistInline) {
        autoAnalyzeSingleTrackMusical(track, localPath);
        analyzeDeckAudio(track, localPath, mySeq);
      }
      if (!allowPlaylistInline && waveformBars.length === 0) {
        loadWaveform(track, localPath);
      }

      return audio;
    } catch (err) {
      if (mySeq !== previewLoadSeq) return null;
      if (!allowPlaylistInline) syncWaveformSkeleton(false);
      showToast(`Preview: ${friendlyError(err).text}`, { type: "error" });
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
      if (resolved && resolved.kind !== "track" && inspectingPlaylistIdx === null) renderTracklist(isRowOutdated);
    }
  };

  previewInflightPromise = run();
  return previewInflightPromise;
}

function autoTrimSilence() {
  if (waveformBars.length === 0 || trackDurationSec <= 0) {
    showToast("No waveform data yet"); return;
  }
  const loud = withoutSilence(waveformBars, trackDurationSec);
  if (!loud) { showToast("No silence detected"); return; }
  const { start: newStart, end: newEnd } = loud;
  if (newStart < 0.5 && trackDurationSec - newEnd < 0.5) { showToast("Track has no leading or trailing silence"); return; }
  if (previewAudio) previewAudio.currentTime = newStart;
  setTrim(newStart, newEnd);
}

// ============================================================
// UI SYNC & CONFIG
// ============================================================
/** One line about the chosen format, under the row of formats. */
function syncFormatLine() {
  const kbps = selectQuality.value === "best" ? "320" : selectQuality.value;
  setText(fmtLine, {
    m4a: "M4A · Compatible AAC — Recommended",
    mp3: `MP3 · ${kbps} kbps — Plays everywhere`,
    flac: "FLAC · Lossless — Large files",
    opus: "OPUS · Original — Smallest files",
    wav: "WAV · 24-bit for DAWs — No tags",
  }[selectedFormat]);
}

function syncFormatButtonsUI() {
  const fmt = selectedFormat;
  syncFormatLine();
  filenameExt.textContent = `.${fmt}`;
  document.querySelectorAll<HTMLButtonElement>(".fmt-btn[data-fmt]:not(.ob-fmt)").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.fmt === fmt);
  });

  // Format-dependent Bitrate / Compression / Stream Copy / WAV Markers UI
  wavMarkersRow.classList.toggle("hidden", fmt !== "wav");
  metaEditor.classList.toggle("is-wav", fmt === "wav");
  if (fmt === "flac") {
    qualityLabel.textContent = "COMPRESSION";
    selectQuality.classList.add("hidden");
    streamCopyPill.classList.add("hidden");
    selectFlacLevel.classList.remove("hidden");
  } else if (fmt === "m4a" || fmt === "opus" || fmt === "wav") {
    qualityLabel.textContent = fmt === "wav" ? "PCM DEPTH" : "BITRATE";
    selectQuality.classList.add("hidden");
    selectFlacLevel.classList.add("hidden");
    if (fmt === "wav") streamCopyPill.textContent = "24-bit · 48 kHz Uncompressed";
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
    format: selectedFormat,
    quality: selectQuality.value as AudioQuality,
    embedArtwork: chkArtwork.checked,
    embedMetadata: chkMetadata.checked,
    smartArtistSplit: chkSmartSplit.checked,
    skipDuplicates: chkSkipDups.checked,
    createPlaylistSubfolder: chkSubfolder.checked,
    concurrency: Number(rangeConcurrency.value),
    oauthToken: oauthInput.value.trim(),
    acoustidUserKey: acoustidKeyInput.value.trim(),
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
    analyzeAfterDownload: chkAnalyzeAfter.checked,
    bpmRange: selectBpmRange.value,
    keyTag: selectKeyTag.value as "Am" | "8A",
    watchedPlaylists: config.watchedPlaylists || [],
    syncOnStart: chkSyncOnStart.checked,
    playlistFile: chkPlaylistFile.checked,
    rememberMatches: chkRememberMatches.checked,
    pasteTracklist: chkPasteTracklist.checked,
    djTools: chkDjTools.checked,
  };
  btnWinClose.setAttribute("aria-label", chkMinimizeTray.checked ? "Hide to system tray" : "Close");
  await invoke("update_config", { config });
}

function updateDownloadButton(pct?: number) {
  syncDeckFileButtons();
  if (isDownloading) {
    if (exportSuccessTimer !== null) { clearTimeout(exportSuccessTimer); exportSuccessTimer = null; }
    exportButtonState = "loading";
    beamWrap.classList.remove("is-success", "is-error");
    beamWrap.classList.add("is-loading");
    btnDownload.disabled = true;
    dlIdle.classList.add("hidden");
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
    dlIdle.classList.add("hidden");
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
    dlIdle.classList.add("hidden");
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
  dlIdle.classList.remove("hidden");
  btnCancel.textContent = "Clear";
  const isOneOfList = isPlaylistTrackOpen();
  const isList = !isOneOfList && resolved !== null && resolved.tracks.length > 1;
  const verb = isLocalDeck() && !isList ? "EXPORT" : "DOWNLOAD";
  const canExport = isOneOfList ? Boolean(getActiveDeckTrack()?.bestStream) : selectedTrackIndices.size > 0;
  // The buttons of the saved file leave no room for the long label
  const oneLabel = deckSavedPath() ? verb : `${verb} THIS TRACK`;
  if (!resolved || !canExport || !ffmpegAvailable) {
    btnDownload.disabled = true;
    dlLabel.textContent = isOneOfList ? oneLabel : verb;
    syncAnalyzeButtonState();
    return;
  }
  btnDownload.disabled = false;
  dlLabel.textContent = isOneOfList
    ? oneLabel
    : isList
      ? `${verb} (${selectedTrackIndices.size})`
      : verb;
  syncAnalyzeButtonState();
}

function triggerExportSuccessPop() {
  exportErrorEl.classList.add("hidden");
  exportButtonState = "success";
  dlPct.textContent = "100%"; // The number that fades out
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

function jumpToCookiesSetting() {
  switchTab("settings");
  const section = rowYtCookies.closest("details")!;
  const wasOpen = section.open;
  section.open = true;
  // Until the section has unfolded, the page may be too short to scroll that far
  window.setTimeout(() => {
    rowYtCookies.scrollIntoView({ behavior: "smooth", block: "center" });
    flashRow(rowYtCookies);
  }, wasOpen ? 0 : 200);
}

function triggerExportErrorState(message: string) {
  const friendly = friendlyError(message);
  exportErrorEl.innerHTML = "";
  const txt = document.createElement("span");
  txt.className = "export-error-text";
  txt.textContent = friendly.text;
  setDetails(txt, message);
  exportErrorEl.appendChild(txt);
  if (friendly.isAgeGate) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "export-error-link";
    btn.textContent = "Cookies →";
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

let artGlowSeq = 0;
function applyAdaptiveArtGlow(imgUrl?: string | null) {
  const seq = ++artGlowSeq;
  if (!imgUrl || document.body.classList.contains("solid-mode")) {
    document.documentElement.style.setProperty("--art-glow", "transparent");
    return;
  }
  const img = new Image();
  img.crossOrigin = "anonymous";
  img.onload = () => {
    if (seq !== artGlowSeq) return; // a slower cover of an earlier song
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

interface TrackRowRefs { idx: number; track: TrackInfo; isDup: boolean; wrap: HTMLElement; right: HTMLElement; cb: HTMLInputElement; play: HTMLButtonElement; playSig?: string; status?: HTMLElement; bar?: HTMLElement; sig?: string }
let trackRowRefs: TrackRowRefs[] = [];

/** Show a track's download state on its row; skips rows whose state did not change. */
function syncTrackRowJob(r: TrackRowRefs) {
  const job = queue.trackJobs.get(r.track.id);
  // Only a duplicate that will be skipped is dimmed
  r.wrap.classList.toggle("is-dup", (r.isDup || Boolean(r.track.skipReason)) && !job && !selectedTrackIndices.has(r.idx));
  const sig = job ? `${job.stage}|${Math.round(job.progress)}` : "";
  if (r.sig === sig) return;
  r.sig = sig;
  r.wrap.classList.toggle("is-done", job?.stage === "done");
  r.wrap.classList.toggle("is-error", job?.stage === "error");

  let status = r.status;
  if (job) {
    status ??= document.createElement("span");
    status.className = `track-status-pill${job.stage === "done" ? " done" : job.stage === "error" ? " error" : " active"}`;
    if (job.stage === "done") status.textContent = "SAVED ✓";
    else if (job.stage === "error") status.textContent = "ERROR";
    else if (job.stage === "queued") status.textContent = "QUEUED";
    else status.textContent = `${Math.round(job.progress)}%`;
    setDetails(status, job.stage === "error" && job.error ? `${friendlyError(job.error).text}\n${job.error}` : null);
  } else if (r.isDup || r.track.skipReason) {
    status ??= document.createElement("span");
    setDetails(status);
    status.className = "badge-dup";
    status.textContent = r.isDup ? dupLabel(r.track.duplicateStatus) : r.track.skipReason!;
  } else {
    status?.remove();
    status = undefined;
  }
  if (status && !r.status) r.right.prepend(status);
  r.status = status;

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

/** Play, pause or loading icon of a row's preview button. */
function syncTrackRowPlay(r: TrackRowRefs) {
  const isLoading = previewLoading && previewLoadingTrackId === r.track.id;
  const isPlaying = previewTrackId === r.track.id && previewAudio !== null && !previewAudio.paused;
  const sig = isLoading ? "loading" : isPlaying ? "playing" : "idle";
  if (r.playSig === sig) return;
  r.playSig = sig;
  r.play.classList.toggle("playing", sig !== "idle");
  r.play.innerHTML = isLoading ? SPINNER : isPlaying ? PAUSE_ICON : PLAY_ICON;
}

let plHideLong = false;
/** Hidden by the ">10m" filter. */
const isHiddenLong = (t: TrackInfo) => plHideLong && t.durationMs > 600_000;
let lastClickedPlIdx: number | null = null;
let visiblePlIndices: number[] = [];

function syncPlaylistCount() {
  if (!resolved) return;
  const total = resolved.tracks.length;
  const shown = visiblePlIndices.length;
  const hidden = selectedTrackIndices.size - visiblePlIndices.filter((i) => selectedTrackIndices.has(i)).length;
  playlistSelectedCount.textContent =
    `${selectedTrackIndices.size} / ${total} selected${shown < total ? ` · ${shown} shown` : ""}${hidden > 0 ? ` · ${hidden} hidden but selected` : ""}`;
}

/** Shows the current filter, selection and playback on the rows. `rebuild` is for changed tracks. */
function renderTracklist(rebuild = false) {
  if (!resolved) return;
  if (resolved.duplicateCount > 0) {
    playlistDupBadge.textContent = `${resolved.duplicateCount} dup`;
    playlistDupBadge.classList.remove("hidden");
  } else {
    playlistDupBadge.classList.add("hidden");
  }
  if (rebuild || trackRowRefs[0]?.track !== resolved.tracks[0]) buildTrackRows();

  const fq = playlistFilter.value.trim().toLowerCase();
  visiblePlIndices = [];
  trackRowRefs.forEach((r) => {
    const { track, idx } = r;
    const matches = !fq || track.title.toLowerCase().includes(fq) || track.artist.toLowerCase().includes(fq);
    const visible = matches && !isHiddenLong(track);
    if (visible) visiblePlIndices.push(idx);
    r.wrap.classList.toggle("hidden", !visible);
    r.cb.checked = selectedTrackIndices.has(idx);
    syncTrackRowPlay(r);
    syncTrackRowJob(r);
  });
  tracklistEl.querySelector(".lib-empty")?.remove();
  if (visiblePlIndices.length === 0) {
    tracklistEl.appendChild(createEmptyState("No matching tracks.", "Clear Filter", () => {
      playlistFilter.value = "";
      if (plHideLong) $<HTMLButtonElement>("btn-pl-hide-long").click();
      else renderTracklist();
    }));
  }
  syncPlaylistCount();
}

function buildTrackRows() {
  tracklistEl.innerHTML = "";
  trackRowRefs = [];
  const rows = document.createDocumentFragment();
  resolved!.tracks.forEach((track, idx) => {
    const isDup = track.duplicateStatus !== "none";
    const wrap = document.createElement("div");
    wrap.className = "track-item-wrap";
    const row = document.createElement("div");
    row.className = "track-row";

    const cbLbl = document.createElement("label");
    cbLbl.className = "check-row";
    const cb = document.createElement("input");
    cb.type = "checkbox";
    cb.disabled = !track.bestStream;
    cb.addEventListener("click", (ev) => {
      if (ev.shiftKey && lastClickedPlIdx !== null) {
        const a = visiblePlIndices.indexOf(lastClickedPlIdx);
        const b = visiblePlIndices.indexOf(idx);
        if (a >= 0 && b >= 0) {
          const [lo, hi] = a < b ? [a, b] : [b, a];
          for (let k = lo; k <= hi; k++) {
            if (cb.checked && resolved?.tracks[visiblePlIndices[k]].bestStream) selectedTrackIndices.add(visiblePlIndices[k]);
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

    // Inline Play/Pause button, see syncTrackRowPlay
    const playBtn = document.createElement("button");
    playBtn.type = "button";
    playBtn.className = "track-play-btn";
    playBtn.style.fontSize = "9px";
    playBtn.setAttribute("aria-label", `Play / Pause ${track.title}`);
    playBtn.addEventListener("click", async (e) => {
      e.stopPropagation();
      if (previewTrackId === track.id && previewAudio) {
        if (previewAudio.paused) {
          pauseAllOtherPlayers("preview");
          await previewAudio.play();
        } else {
          previewAudio.pause();
        }
        renderTracklist();
        return;
      }
      const loading = ensurePreviewAudioLoaded(track, true);
      renderTracklist();
      const audio = await loading;
      if (audio) {
        pauseAllOtherPlayers("preview");
        await audio.play();
      }
      renderTracklist();
    });

    let thumb: HTMLElement;
    if (track.artworkUrl) {
      const img = document.createElement("img");
      img.className = "track-thumb"; img.alt = ""; img.loading = "lazy"; img.src = track.artworkUrl;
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
    info.addEventListener("click", () => openPlaylistTrack(idx));

    const right = document.createElement("div");
    right.className = "track-right";
    const dur = document.createElement("span"); dur.className = "track-dur"; dur.textContent = trackLength(track.durationMs);
    right.appendChild(dur);

    const ed = document.createElement("button");
    ed.type = "button"; ed.className = "track-edit-btn";
    ed.innerHTML = EDIT_ICON;
    ed.setAttribute("aria-label", "Open on the deck");
    ed.addEventListener("click", () => openPlaylistTrack(idx));
    right.appendChild(ed);

    row.append(cbLbl, num, playBtn, thumb, info, right);
    wrap.appendChild(row);

    trackRowRefs.push({ idx, track, isDup, wrap, right, cb, play: playBtn });
    rows.appendChild(wrap);
  });
  tracklistEl.appendChild(rows);
}

const watchUrlOf = (list: ResolveResult) => urlInput.value.trim() || list.permalinkUrl;

/** Ghost Sync: the number of watched playlists, and whether the open one is among them. */
function syncWatched() {
  const watched = config?.watchedPlaylists || [];
  ghostSyncCount.textContent = `(${watched.length} watched)`;
  if (resolved) {
    const url = watchUrlOf(resolved);
    btnWatchPlaylist.textContent = watched.some((w) => w.url === url) ? "Watching ✓" : "Watch";
  }
}

const swapDeck = initDeckTransition(initAsciiCoverMorph(), () => waveformBars);
/** What the deck shows: a new link or another track of the playlist moves in, a new setting does not. */
let shownDeck: ResolveResult | TrackInfo | null = null;

function renderPreview(isInstant = false) {
  const next = getActiveDeckTrack() ?? resolved;
  if (next === shownDeck) return drawPreview();
  shownDeck = next;
  swapDeck(drawPreview, isInstant);
}

function drawPreview() {
  stopAndResetPreviewAudio();
  if (!resolved) {
    inspectingPlaylistIdx = null;
    btnBackPlaylist.classList.add("hidden");
    plStepEl.classList.add("hidden");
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
    plStepEl.classList.toggle("hidden", !isFromPlaylist);
    const at = isFromPlaylist ? visiblePlIndices.indexOf(inspectingPlaylistIdx!) : -1;
    btnPrevTrack.disabled = at <= 0;
    btnNextTrack.disabled = at < 0 || at >= visiblePlIndices.length - 1;
    previewArtWrap.classList.add("editable");
    previewArt.src = t.artworkUrl || resolved.artworkUrl || "";
    syncSingleTrackHeader();
    renderSingleTrackStats(t);
    const streamUrl = t.bestStream?.url || "";
    if (streamUrl.startsWith("local::") && !t.bpm) {
      autoAnalyzeSingleTrackMusical(t, streamUrl.slice("local::".length));
    }
    btnSwitchSource.classList.toggle("hidden", !canPickSource(t));
    btnChapters.classList.toggle("hidden", !canHaveChapters(t));
    applyAdaptiveArtGlow(t.artworkUrlHiRes || t.artworkUrl || resolved.artworkUrl);

    const savedEdits = isFromPlaylist && inspectingPlaylistIdx !== null ? playlistTrackEdits.get(inspectingPlaylistIdx) : undefined;
    trackDurationSec = Math.max(1, t.durationMs / 1000);
    lastTrimHandle = "start";
    trimStartSec = savedEdits?.trimStartSec ?? 0;
    trimEndSec = savedEdits?.trimEndSec ?? trackDurationSec;
    setFadeValue(selectFadeIn, savedEdits?.fadeInSec ?? 0);
    setFadeValue(selectFadeOut, savedEdits?.fadeOutSec ?? 0);
    syncCustomSelects();

    waveformBars = []; resetZoomInstant();
    trimPanel.classList.remove("hidden");
    syncDjRow();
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
    plStepEl.classList.add("hidden");
    btnSwitchSource.classList.add("hidden");
    previewArtWrap.classList.remove("editable");
    previewArt.src = resolved.artworkUrl || resolved.tracks[0]?.artworkUrl || "";
    previewTitle.textContent = resolved.title;
    previewArtist.textContent = resolved.artist;
    syncWatched();
    // Only a single link can be checked again later
    btnWatchPlaylist.classList.toggle("hidden", !/^https?:\/\/\S+$/.test(watchUrlOf(resolved)));
    btnSelectNew.classList.toggle("hidden", isLocalDeck());
    const totalMs = resolved.tracks.reduce((a, b) => a + b.durationMs, 0);
    previewStats.textContent = `${resolved.tracks.length} tracks${totalMs > 0 ? ` · ${formatDuration(totalMs)}` : ""}`;
    deckRangeReadout.textContent = `${resolved.tracks.length} TRACKS`;
    trimPanel.classList.add("hidden");
    metaEditor.classList.add("hidden");
    playlistPanel.classList.remove("hidden");
    if (chkSubfolder.checked) {
      filenameLabel.textContent = "PLAYLIST FOLDER";
      filenameInput.readOnly = false;
      filenameInput.value = playlistFolderName(resolved);
      filenameExt.classList.add("hidden");
    } else {
      filenameLabel.textContent = "OUTPUT FILENAME";
      filenameInput.readOnly = true;
      filenameInput.value = "Per-track title";
      filenameExt.classList.remove("hidden");
    }
    renderTracklist(true);
  }
  updateDownloadButton();
  updateEstimatedFileSize();
  updateUpscaleWarning();
  syncAnalyzeButtonState();
}

function showUrlError(text: string, details = text) {
  urlError.textContent = text;
  setDetails(urlError, details === text ? null : details);
  urlError.classList.remove("hidden");
}

/** The URL field holds plain text without any link: search for a song with this name. */
function openPlainText(text: string) {
  supersedeResolve();
  if (/^\S+[/\\]\S*$/.test(text)) return showUrlError(NOT_A_LINK); // a part of an address or a path
  urlError.classList.add("hidden");
  openSourcePicker({ query: text, title: "Search YouTube", onPick: (cand) => openPasted(cand.url) });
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
  showToast(`Loading ${valid.length} local files…`, { key: "load-files" });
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
      showUrlError("None of the selected files could be loaded as audio/video.");
      return;
    }
    if (resolvedTracks.length === 1) {
      await loadLocalFileToDeck(lastLoadedPath);
      return;
    }
    if (isEngineBusy()) {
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
    queue.trackJobs.clear();
    selectedTrackIndices.clear();
    resolvedTracks.forEach((_, idx) => selectedTrackIndices.add(idx));
    urlInput.value = `${resolvedTracks.length} local files loaded`;
    lastResolvedRawInput = urlInput.value;
    btnUrlClear.classList.remove("hidden");
    switchTab("home");
    renderPreview();
    showToast(`Loaded ${resolvedTracks.length} local files for batch conversion`, { type: "ok", key: "load-files" });
  } catch (err) {
    if (mySeq === resolveSeq) showUrlError(friendlyError(err).text, String(err));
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
    if (isEngineBusy()) {
      isDownloading = false;
      exportButtonState = "idle";
    }
    resolved = res;
    inspectingPlaylistIdx = null;
    playlistTrackEdits.clear();
    queue.trackJobs.clear();
    selectedTrackIndices.clear();
    selectedTrackIndices.add(0);
    urlInput.value = filePath;
    btnUrlClear.classList.remove("hidden");
    switchTab("home");
    renderPreview();
  } catch (err) {
    if (mySeq === resolveSeq) showUrlError(friendlyError(err).text, String(err));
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

/** A song from a streaming service keeps its own tags; a video gets the data of the new one. */
function applySourceTags(t: TrackInfo, cand: SourceCandidate) {
  dropChapterPick(t);
  t.bpm = undefined;
  t.initialKey = undefined;
  if (cand.durationSec > 0) t.durationMs = Math.round(cand.durationSec * 1000);
  if (!isYouTubeUrl(t.permalinkUrl)) return;
  const title = cleanMusicTitleClient(cand.title);
  const split = chkSmartSplit.checked ? /^(.+?)\s+[-–—]\s+(.+)$/.exec(title) : null;
  const channel = cand.channel.replace(/\s+-\s+Topic$/, "");
  applyTags(t, { title: split?.[2] ?? title, artist: split?.[1] ?? channel, album: undefined });
  t.uploader = channel;
}

/** Put another recording into a finished file. BPM and key are measured again. */
async function replaceFileAudio(path: string, cand: SourceCandidate, spec: string, replaced: string | null, normalize: boolean) {
  if (playingLibPath === path) stopLibraryAudio();
  showToast("Replacing audio…", { key: "replace-audio" });
  await invoke("replace_library_audio", { path, url: cand.url, normalize });
  await invoke("confirm_match", { spec, source: pickedMatch(cand), replaced });
  try {
    await invoke("analyze_bpm_key", { path, trackId: null, writeTags: true });
  } catch (err) {
    showToast(`BPM & Key could not be measured: ${friendlyError(err).text}`, { type: "warn" });
  }
  showAudioUndoToast(`Audio replaced: ${cand.channel}`, [path], "replace-audio");
  if (currentTab === "library") refreshLibrary();
}

/** Success message for files whose original can be brought back. */
function showAudioUndoToast(msg: string, paths: string[], key = "audio-edit", type: "ok" | "warn" = "ok") {
  if (paths.length === 0) showToast(msg, { type, key });
  else showToast(msg, { type, key, actionLabel: "Undo", onAction: () => undoAudioEdits(paths), durationMs: UNDO_TOAST_MS });
}

/** Bring back the audio from before Trim, Normalize or Replace Audio. */
async function undoAudioEdits(paths: string[]) {
  if (playingLibPath && paths.includes(playingLibPath)) stopLibraryAudio();
  if (paths.some(isTrimmingFile)) closeTrimWindow();
  const editDone = beginLibFileEdit();
  try {
    if (spekScan && paths.includes(spekScan.path)) {
      // Windows does not let the file be replaced while it is being read
      showToast("Restoring…", { key: "audio-edit" });
      await spekScan.done;
    }
    const report = await invoke<BatchReport>("undo_audio_edits", { paths });
    showToast(resultText("Restored", report), { type: report.failed > 0 ? "warn" : "ok", key: "audio-edit" });
    for (const key of paths.map(cuePathKey)) {
      const cues = cuesBeforeTrim.get(key);
      if (cues && report.failed === 0) setCues(key, cues);
      cuesBeforeTrim.delete(key);
    }
  } catch (err) {
    showToast(`Undo failed: ${friendlyError(err).text}`, { type: "error", key: "audio-edit" });
  } finally {
    editDone();
  }
  if (currentTab === "library") await refreshLibrary();
  const spekPath = spekCurrentPath;
  if (spekPath && paths.includes(spekPath)) openSpekModal(spekCurrentTitle, spekPath);
}

let progressTimer: number | null = null;
/** The engine reports many times a second; the screen follows a few times a second. */
function scheduleProgress() {
  progressTimer ??= window.setTimeout(() => {
    showProgress();
    if (resolved && resolved.kind !== "track" && inspectingPlaylistIdx === null && !viewHome.classList.contains("hidden")) {
      trackRowRefs.forEach(syncTrackRowJob);
    }
    renderQueueProgress();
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

/** Brings the rows, the export button and the taskbar up to date with the last events. */
function showProgress() {
  if (progressTimer !== null) clearTimeout(progressTimer);
  progressTimer = null;
  if (queue.jobs.size === 0) return;
  let sum = 0;
  let counted = 0;
  queue.jobs.forEach((j) => {
    if (j.stage === "cancelled") {
      if (queue.trackJobs.get(j.trackId)?.jobId === j.jobId) queue.trackJobs.delete(j.trackId);
      return;
    }
    counted++;
    sum += j.progress;
    queue.trackJobs.set(j.trackId, j);
    if (j.stage === "done" && j.outputPath) {
      lastSavedOutputPath = j.outputPath;
    }
  });
  const avg = Math.min(100, Math.round(sum / Math.max(1, counted)));
  if (isDownloading) {
    const own = isPlaylistTrackOpen() ? queue.trackJobs.get(getActiveDeckTrack()!.id) : undefined;
    updateDownloadButton(own ? Math.round(own.progress) : avg);
  }
  if (isEngineBusy()) setTaskbarProgress(ProgressBarStatus.Normal, avg);
}

let resolveSeq = 0;
/** Playlist trims that already went into an export, so replacing them needs no question. */
let exportedEdits = "";
const editedTracks = () => [...playlistTrackEdits].filter(([, e]) => Object.values(e).some((v) => v !== undefined)).map(([idx]) => idx);
const playlistEditsState = () => JSON.stringify(editedTracks().map((idx) => [idx, playlistTrackEdits.get(idx)]));

/** Every paste ends here, also Ctrl+V outside the URL field. False when there is nothing to open. */
function takePaste(text: string): boolean {
  const label = chkPasteTracklist.checked ? takeTracklist(text) : null;
  const urls = label ? [] : linksInText(text);
  if (!label && urls.length === 0) return false;
  openPasted(label ?? urls.join(" "));
  return true;
}

async function openPasted(input: string) {
  saveActivePlaylistEdits();
  const edits = playlistEditsState();
  if (edits !== "[]" && edits !== exportedEdits) {
    const ok = await confirmDialog({
      title: "Replace This Playlist?",
      detail: "You trimmed tracks of this playlist and did not export them. The new one removes these changes.",
      confirmLabel: "Replace",
    });
    if (!ok) return;
  }
  if (currentTab !== "home") switchTab("home");
  urlInput.value = input;
  btnUrlClear.classList.remove("hidden");
  await handleResolve();
}

/** Invalidate a pending URL resolve (its own cleanup is skipped once superseded). */
function supersedeResolve(): number {
  btnResolve.disabled = false;
  resolveArrow.classList.remove("hidden");
  resolveSpinner.classList.add("hidden");
  return ++resolveSeq;
}

const LINKS_AT_ONCE = 5;
/** Like `Promise.allSettled`, in the order of `items`, but only a few run at once. None starts after `isWanted` turns false. */
async function settleInTurn<T, R>(items: T[], isWanted: () => boolean, run: (item: T) => Promise<R>): Promise<PromiseSettledResult<R>[]> {
  const results: PromiseSettledResult<R>[] = [];
  let next = 0;
  const work = async () => {
    while (next < items.length && isWanted()) {
      const i = next++;
      [results[i]] = await Promise.allSettled([run(items[i])]);
    }
  };
  await Promise.all(Array.from({ length: LINKS_AT_ONCE }, work));
  return results;
}

/** True when the link was opened on the deck. */
async function handleResolve(): Promise<boolean> {
  let raw = urlInput.value.trim();
  if (!raw) return false;
  // "4 local files loaded" is a label, not a link
  if (resolved && resolved.kind !== "track" && raw === lastResolvedRawInput && isLocalDeck()) return false;
  if (/^[a-z]:\\/i.test(raw)) {
    await loadLocalFileToDeck(raw);
    return false;
  }
  const songText = chkPasteTracklist.checked ? songTextOf(raw) : null;
  const multiUrls = songText ? [] : linksInText(raw);
  if (!songText && multiUrls.length === 0) {
    openPlainText(raw);
    return false;
  }
  // Shows the https:// that was missing
  if (!songText && toLink(raw)) urlInput.value = raw = multiUrls[0];
  const mySeq = ++resolveSeq;
  urlError.classList.add("hidden");
  exportErrorEl.classList.add("hidden");
  clearRevealState();
  btnResolve.disabled = true;
  resolveArrow.classList.add("hidden");
  resolveSpinner.classList.remove("hidden");

  try {
    let res: ResolveResult;

    if (multiUrls.length >= 2) {
      // 2.4 Batch URL resolution: resolve multiple pasted links into one virtual playlist queue
      const allTracks: TrackInfo[] = [];
      let totalDups = 0;
      let firstArt: string | undefined;
      let failedCount = 0;
      let firstError = "";
      let missing = 0;

      const results = await settleInTurn(multiUrls, () => mySeq === resolveSeq, (u) =>
        invoke<ResolveResult>("resolve_url", {
          url: u,
          outputDir: folderInput.value,
          smartArtistSplit: chkSmartSplit.checked,
          createPlaylistSubfolder: false,
        })
      );
      if (mySeq !== resolveSeq) return false;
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
          firstError ||= String(r.reason);
        }
      }
      if (allTracks.length === 0) {
        throw firstError;
      }
      if (failedCount > 0) {
        showToast(`Resolved ${allTracks.length} tracks (${failedCount} link${failedCount > 1 ? "s" : ""} failed)`);
      }
      res = {
        kind: "links",
        title: `Batch Queue (${multiUrls.length} links)`,
        artist: `${allTracks.length} tracks`,
        artworkUrl: firstArt,
        permalinkUrl: raw,
        tracks: allTracks,
        duplicateCount: totalDups,
        missingCount: missing,
      };
    } else if (songText) {
      res = await resolveTracklist(songText, folderInput.value, chkSubfolder.checked);
      if (mySeq !== resolveSeq) return false;
    } else {
      res = await invoke<ResolveResult>("resolve_url", {
        url: multiUrls[0],
        outputDir: folderInput.value,
        smartArtistSplit: chkSmartSplit.checked,
        createPlaylistSubfolder: chkSubfolder.checked,
      });
      if (mySeq !== resolveSeq) return false;
      keepPlaylistCover(res);
    }

    if (res.missingCount) {
      showToast(
        `${res.missingCount} ${res.missingCount === 1 ? "track" : "tracks"} could not be loaded. Analyze the link again to retry.`,
        { type: "warn", durationMs: 8000 }
      );
    }
    lastResolvedRawInput = raw;
    playlistFilter.value = "";
    if (isEngineBusy()) {
      isDownloading = false;
      exportButtonState = "idle";
    }
    resolved = res;
    inspectingPlaylistIdx = null;
    playlistTrackEdits.clear();
    queue.trackJobs.clear();
    selectedTrackIndices.clear();
    res.tracks.forEach((t, idx) => {
      t.suggestedFilename = applyFilenameTemplate(t);
      if (t.skipReason || (res.kind !== "track" && isHiddenLong(t))) return;
      if (res.kind === "track" || !chkSkipDups.checked || t.duplicateStatus === "none") {
        selectedTrackIndices.add(idx);
      }
    });
    // Before the recent links change: they lie on the empty deck, which has to stand still until it leaves
    renderPreview();
    if (multiUrls.length === 1) {
      const count = res.kind === "track" ? "" : `${res.tracks.length} tracks`;
      rememberSource({ url: multiUrls[0], title: res.title || res.tracks[0]?.title || multiUrls[0], sub: [res.artist, count].filter(Boolean).join(" · ") });
    }
    return true;
  } catch (err) {
    if (mySeq !== resolveSeq) return false;
    showUrlError(friendlyError(err).text, String(err));
    return false;
  } finally {
    if (mySeq === resolveSeq) {
      btnResolve.disabled = false;
      resolveArrow.classList.remove("hidden");
      resolveSpinner.classList.add("hidden");
      syncAnalyzeButtonState();
    }
  }
}

/** Open the link when it is not open yet, and download it with the current settings. */
async function quickDownload() {
  const raw = urlInput.value.trim();
  const isOpen = resolved !== null && (raw === "" || raw === resolved.permalinkUrl || raw === lastResolvedRawInput);
  if (!isOpen && !(await handleResolve())) return;
  if (!ffmpegAvailable) showToast("Install FFmpeg first, with the button at the top", { type: "warn", key: "quick-dl" });
  else if (!isDownloading && selectedTrackIndices.size === 0) showToast("Nothing to download: every track is a duplicate or not selected", { type: "warn", key: "quick-dl" });
  else btnDownload.click();
}

// Media panel and media keys of Windows. The player started last owns them.
type MediaOwner = "library" | "preview";
let mediaOwner: MediaOwner | null = null;
let mediaAudio: HTMLAudioElement | null = null;
/** The song of the last session stands in the player, and nothing has played yet. */
let isRestoredSongWaiting = false;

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

function pressMediaButton(button: MediaButton) {
  if (!mediaAudio) {
    if (!isRestoredSongWaiting) return;
    if (button === "next") btnMiniNext.click();
    else if (button === "previous") btnMiniPrev.click();
    else if ((button === "toggle" || button === "play") && libAudio?.paused) btnMiniPlay.click();
    return;
  }
  if (button === "next" || button === "previous") {
    if (mediaOwner === "library") playAdjacentLibraryTrack(button === "next" ? 1 : -1);
  } else if (button === "toggle") toggleFromMediaKey(mediaAudio.paused);
  else toggleFromMediaKey(button === "play");
}

const isMediaAudio = (audio: HTMLAudioElement) => audio === mediaAudio && (audio === libAudio || audio === previewAudio);
function syncMediaState(audio: HTMLAudioElement) {
  if (isMediaAudio(audio)) syncMediaPlayback(audio);
}

/** Follows the element's own events, so every way of starting or pausing it is covered. */
function bindMediaSession(owner: MediaOwner, audio: HTMLAudioElement, song: () => MediaSong) {
  audio.addEventListener("play", () => {
    if (audio !== (owner === "library" ? libAudio : previewAudio)) return;
    if (audio === mediaAudio) {
      syncMediaState(audio);
      return;
    }
    mediaOwner = owner;
    isRestoredSongWaiting = false;
    mediaAudio = audio;
    showMediaSong(song(), audio);
  });
  for (const ev of ["pause", "seeked"]) audio.addEventListener(ev, () => syncMediaState(audio));
}

function releaseMediaSession(owner: MediaOwner) {
  if (mediaOwner !== owner) return;
  mediaOwner = null;
  mediaAudio = null;
  clearMediaPanel();
}

// Library
function pauseAllOtherPlayers(except: "preview" | "library" | "trim" | "source" | "audition") {
  if (except !== "audition") audition?.stop();
  if (except !== "source") pauseSourcePreview();
  if (except !== "preview" && previewAudio && !previewAudio.paused) {
    previewAudio.pause();
    syncPlayButtonUI();
  }
  if (except !== "library" && libAudio && !libAudio.paused) {
    libAudio.pause();
    syncMiniPlayerUI();
  }
  if (except !== "trim") pauseTrimWindow();
  // These players have no overlay of their own, so media keys must not resume the paused player
  if (except === "trim" || except === "source" || except === "audition") {
    isRestoredSongWaiting = false;
    if (mediaOwner) releaseMediaSession(mediaOwner);
  }
}

function pauseLibraryIfPlaying() {
  pauseAllOtherPlayers("preview");
}

function closeModalsForDeletedPath(path: string) {
  if (isTrimmingFile(path)) closeTrimWindow();
  if (isEditingTagsOf(path)) closeTagEditor();
}

function stopLibraryAudio(keepVisible = false) {
  if (libAudio) { disconnectAudioFromVisualizer(libAudio); libAudio.pause(); releaseAudio(libAudio); libAudio = null; }
  if (libAudioUrl) { URL.revokeObjectURL(libAudioUrl); libAudioUrl = null; }
  libStreamUrl = null;
  if (!keepVisible) {
    releaseMediaSession("library");
    const stoppedPath = playingLibPath;
    playingLibPath = null;
    playingLibTrack = null;
    syncLyricsTrack();
    syncListening();
    miniPlayer.classList.add("hidden");
    document.body.classList.remove("has-docked-player");
    if (isUpNextOpen()) closeUpNext();
    if (stoppedPath) refreshLibRow(stoppedPath);
  }
}

function syncMiniPlayerUI() {
  const playing = libAudio !== null && !libAudio.paused;
  miniIconPlay.classList.toggle("hidden", playing);
  miniIconPause.classList.toggle("hidden", !playing);
  const row = playingLibPath ? libNodes.get(playingLibPath)?.el : undefined;
  if (row) showRowPlaying(row, true);
  renderUpNext();
  syncListening();
}

function syncShuffleLoopUI() {
  btnMiniShuffle.classList.toggle("active", shuffleEnabled);
  btnMiniShuffle.setAttribute("aria-pressed", String(shuffleEnabled));
  btnMiniLoop.classList.toggle("active", loopMode !== "off");
  btnMiniLoop.setAttribute("aria-pressed", String(loopMode !== "off"));
  miniLoopOne.classList.toggle("hidden", loopMode !== "one");
  btnMiniLoop.setAttribute("aria-label", loopMode === "one" ? "Loop: Single Track" : loopMode === "all" ? "Loop: All Tracks" : "Loop: Off");
  syncListening();
}

function setShuffle(isOn: boolean) {
  shuffleEnabled = isOn;
  localStorage.setItem("phazmo_shuffle", isOn ? "1" : "0");
  playQueue.setShuffle(isOn);
  renderUpNext();
  syncShuffleLoopUI();
}

/** The newest data of a file; it may be outside of the library, or gone. */
const readTrack = async (path: string): Promise<LibraryTrack | null> =>
  tracksByPath.get(path) ?? (await invoke<LibraryTrack>("get_library_track", { path }).catch(() => null));

/** Plays a track to which the queue has moved, also when it is the playing one. */
async function startFromQueue(item: LibraryTrack) {
  if (item.path !== playingLibPath || !libAudio) return playLibraryTrack(item, { fromQueue: true });
  pauseAllOtherPlayers("library");
  libAudio.currentTime = 0;
  await libAudio.play().catch(() => {});
  renderUpNext();
  syncMiniPlayerUI();
}

/** A click in the Up Next drawer. */
async function jumpInQueue(take: () => LibraryTrack | null) {
  const target = take();
  if (!target) return;
  const seq = ++libMoveSeq;
  const item = await readTrack(target.path);
  if (seq !== libMoveSeq) return;
  if (item) return startFromQueue(item);
  playQueue.remove(target.path);
  renderUpNext();
  showToast(`"${target.title}" is not on the disk any more`, { type: "warn" });
}

let libMoveSeq = 0;
async function playAdjacentLibraryTrack(delta: 1 | -1, fromAutoEnd = false) {
  if (!playingLibPath) return;
  if (fromAutoEnd && loopMode === "one" && libAudio) {
    libAudio.currentTime = 0;
    libAudio.play().catch(() => {});
    return;
  }
  const seq = ++libMoveSeq;
  const playSeq = libPlaySeq;
  let next = playQueue.move(delta, loopMode, fromAutoEnd);
  while (next) {
    const { path } = next;
    // The list may be from another folder, where files have changed or gone since then
    const item = await readTrack(path);
    if (seq !== libMoveSeq || playSeq !== libPlaySeq) return;
    if (item) return startFromQueue(item);
    playQueue.remove(path);
    next = playQueue.move(delta, loopMode, fromAutoEnd);
  }
  renderUpNext();
  syncMiniPlayerUI();
}

/** Play these before the rest of the list. With an empty player they start at once. */
function addUpNext(tracks: LibraryTrack[], first: boolean) {
  const [now, ...rest] = tracks;
  if (!now) return;
  playQueue.add(playingLibPath ? tracks : rest, first);
  if (!playingLibPath) {
    playLibraryTrack(now);
    return;
  }
  renderUpNext();
  const what = tracks.length === 1 ? `"${now.title}"` : `${tracks.length} tracks`;
  showToast(first ? `Plays next: ${what}` : `Added to Up Next: ${what}`, { type: "ok", key: "up-next" });
}

/** The player's track with its newest tags. */
const playingTrack = () => (playingLibPath !== null && tracksByPath.get(playingLibPath)) || playingLibTrack;

// Continue Listening: the last track, the place in it, and the list it was played from
const OLD_SESSION_KEY = "phazmo_last_played"; // up to 0.7.2
const SAVE_POSITION_MS = 5000;
let positionSavedAt = 0;
/** Where the list in the player comes from. */
let playedFrom: LibraryPlace = { dir: "", playlistId: null, allTracks: true };

function savePosition() {
  if (!playingLibPath || !libAudio) return;
  positionSavedAt = performance.now();
  savePlayerSession({
    trackPath: playingLibPath,
    positionSec: Math.round(libAudio.currentTime * 10) / 10,
    contextLabel: playQueue.contextLabel(),
    contextDir: playedFrom.dir,
    contextPlaylistId: playedFrom.playlistId,
    contextAllTracks: playedFrom.allTracks,
    savedAtMs: Date.now(),
  });
}

/** The session of an older Phazmo knows only the file and the position. */
function takeOldSession(): Pick<PlayerSession, "trackPath" | "positionSec"> | null {
  try {
    const last = JSON.parse(localStorage.getItem(OLD_SESSION_KEY) ?? "null") as { path?: unknown; sec?: unknown } | null;
    localStorage.removeItem(OLD_SESSION_KEY);
    return typeof last?.path === "string" ? { trackPath: last.path, positionSec: Number(last.sec) || 0 } : null;
  } catch {
    return null;
  }
}

/** Put the last track of the previous session in the player, paused. */
async function restoreLastPlayed() {
  const session = loadPlayerSession();
  const old = takeOldSession();
  const last = session ?? old;
  if (!last) return;
  const item = await readTrack(last.trackPath);
  if (!item || playingLibPath) return;
  const place: LibraryPlace = session
    ? { dir: session.contextDir, playlistId: session.contextPlaylistId, allTracks: session.contextAllTracks }
    : { dir: "", playlistId: null, allTracks: true };
  const list = await tracksOfPlace(place);
  if (playingLibPath) return;
  playQueue.start(item, list);
  playQueue.setContextLabel(session?.contextLabel ?? "All Tracks");
  playedFrom = place;
  const isAtEnd = item.durationSec > 0 && last.positionSec > item.durationSec - 3;
  isRestoredSongWaiting = true;
  await playLibraryTrack(item, { fromQueue: true, startSec: isAtEnd ? 0 : last.positionSec, autoplay: false });
}

let libPlaySeq = 0;

// The lists show small covers straight from the engine (`createThumb`). Only what reads the pixels or needs to know
// whether there is a cover asks for one as text: the glow, the listening mode and the pictures of collections
const MAX_COVERS = 32;
const libCoverCache = new Map<string, Promise<string | null>>();
const readCover = (path: string) => invoke<string | null>("get_library_cover", { path }).catch(() => null);
/** Cover of a file that may be known only by its path. */
const coverOfPath = (path: string): Promise<string | null> => {
  const item = tracksByPath.get(path);
  return item ? getLibraryCover(item) : readCover(path);
};
const libCoverKey = (item: LibraryTrack) => `${item.path}|${item.modifiedMs}|${item.sizeBytes}`;
function getLibraryCover(item: LibraryTrack): Promise<string | null> {
  const key = libCoverKey(item);
  const cached = libCoverCache.get(key);
  if (cached) return cached;
  if (libCoverCache.size >= MAX_COVERS) libCoverCache.delete(libCoverCache.keys().next().value!);
  const cover = readCover(item.path);
  libCoverCache.set(key, cover);
  return cover;
}

/** The small cover is there at once; the glow behind the player follows when the pixels are read. */
function showMiniCover(item: LibraryTrack, mySeq: number) {
  crossfade(miniArt, () => {
    miniArt.onerror = async () => {
      miniArt.onerror = null;
      const cover = await getLibraryCover(item);
      if (mySeq !== libPlaySeq) return;
      if (cover) miniArt.src = cover;
      miniArt.classList.toggle("hidden", !cover);
    };
    miniArt.src = thumbUrl(item);
    miniArt.classList.remove("hidden");
  });
  getLibraryCover(item).then((cover) => {
    if (mySeq !== libPlaySeq) return;
    applyAdaptiveArtGlow(cover);
  });
}

interface PlayOptions {
  /** Next, Previous or the end of a track: the list being played stays. */
  fromQueue?: boolean;
  startSec?: number;
  autoplay?: boolean;
}
async function playLibraryTrack(item: LibraryTrack, { fromQueue = false, startSec = 0, autoplay = true }: PlayOptions = {}) {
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
  if (!fromQueue) {
    // The list on the screen, or all songs when it does not show this track (command palette, downloads)
    const isHere = libraryTracks.includes(item) || libraryTracks.some((t) => t.path === item.path);
    const lists = [tracksToPlay(), isHere ? libraryTracks : allTracks];
    playQueue.start(item, lists.find((list) => list.some((t) => t.path === item.path)) ?? [item]);
    playQueue.setContextLabel(isHere ? placeName() : "All Tracks");
    playedFrom = isHere ? currentPlace() : ALL_TRACKS;
  }
  pauseAllOtherPlayers("library");
  // Keep bottom player bar visible during track switch (prevents 0.5s disappear flicker)
  stopLibraryAudio(true);
  const previousPath = playingLibPath;
  playingLibPath = item.path;
  playingLibTrack = item;
  renderUpNext();
  syncLyricsTrack();
  syncListening();
  showMiniCover(item, mySeq);
  crossfade(miniTitleEl.parentElement!, () => {
    miniTitleEl.textContent = item.title;
    miniArtistEl.textContent = item.artist || item.ext.toUpperCase();
  });
  miniTimeCur.textContent = formatSec(startSec);
  miniTimeDur.textContent = formatSec(item.durationSec);
  miniProgressFill.style.width = `${item.durationSec > 0 ? Math.min(100, (startSec / item.durationSec) * 100) : 0}%`;
  miniPlayer.classList.remove("hidden");
  document.body.classList.add("has-docked-player");
  syncMiniHeart();
  if (previousPath) refreshLibRow(previousPath);
  refreshLibRow(item.path);
  // Streamed, so the sound starts with the first part of the file and not after a copy of all of it.
  // After an edit of the file the player goes on from a copy in memory (`onerror`)
  await startLibraryAudio(item, mySeq, true, startSec, autoplay);
}

/** Pending while tags are being written, so a broken stream is not reopened in the middle of it. */
let libFileEdit: Promise<void> = Promise.resolve();
function beginLibFileEdit(): () => void {
  let done!: () => void;
  libFileEdit = new Promise((res) => { done = res; });
  return done;
}

let libMediaKey = "";
function librarySong(item: LibraryTrack): MediaSong {
  libMediaKey = libCoverKey(item);
  return { title: item.title, artist: item.artist, album: item.album, coverPath: item.path, durationSec: item.durationSec };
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
      if (libAudio !== el) return;
      syncLyricsTime(el.currentTime);
      syncListeningTime(el.currentTime);
      if (performance.now() - positionSavedAt > SAVE_POSITION_MS) {
        savePosition();
        syncMediaState(el); // Windows does not move the time in its panel by itself
      }
    };
    el.addEventListener("pause", () => { if (libAudio === el) savePosition(); });
    el.onended = () => {
      playAdjacentLibraryTrack(1, true);
    };
    libAudio = el;
    bindMediaSession("library", el, () => librarySong(playingTrack() ?? item));
    if (startSec > 0) el.currentTime = startSec;
    const started = autoplay ? el.play() : null;
    syncMiniPlayerUI(); // Shown as playing at once, not when the first part has been read
    await started;
  } catch (err) {
    // Replaced by a newer player, paused before it started, or already handled by onerror above
    if (isStale() || (audio && libAudio !== audio) || (streamed && audio?.error)) return;
    if (err instanceof DOMException && err.name === "AbortError") return;
    releaseMediaSession("library");
    syncMiniPlayerUI();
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

/** All of the song is in memory, so it plays to its end whatever happens to the file. */
const isFullyLoaded = ({ buffered, duration }: HTMLAudioElement) =>
  buffered.length === 1 && buffered.start(0) <= 0.1 && buffered.end(0) >= duration - 0.1;

/** After a library refresh: follow changes of the playing file (tags, external edits). */
function syncPlayingLibraryTrack() {
  playQueue.refresh([...allTracks, ...libraryTracks]);
  renderUpNext();
  const item = playingLibPath ? tracksByPath.get(playingLibPath) : undefined;
  if (!item || !libAudio) return;
  playingLibTrack = item;
  if (mediaOwner === "library" && libMediaKey !== libCoverKey(item)) showMediaSong(librarySong(item), libAudio);
  if (libStreamUrl && libStreamUrl !== localStreamUrl(item) && !isFullyLoaded(libAudio)) reopenLibraryAudio(item, true);
}

/** Move files to the Recycle Bin; asks before a permanent delete when the drive has no bin. Returns how many are gone. */
async function deleteLibraryFiles(paths: string[]): Promise<number> {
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
      playQueue.remove(path);
      followSavedFile(path);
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
  if (failed.length > 0) showToast(resultText("Deleted", { updated: deleted, failed: failed.length, firstError: failed[0] }), { type: "error" });
  else if (deleted > 0) showToast(deleted === recycled ? `Moved ${files(deleted)} to Recycle Bin` : `Deleted ${files(deleted)}`);
  renderUpNext();
  await refreshLibrary();
  return deleted;
}

/** Move files on the disk into a collection; an empty `dir` is the library folder itself. */
async function moveTracks(paths: string[], dir: string) {
  const target = dir || libRoot();
  const editDone = beginLibFileEdit();
  try {
    const report = await invoke<BatchReport>("move_library_files", { paths, dir: target });
    const moved = report.files.filter((f) => f.path !== f.newPath);
    const playing = moved.find((f) => f.path === playingLibPath);
    if (playing) {
      playingLibPath = playing.newPath;
      if (playingLibTrack) playingLibTrack = { ...playingLibTrack, path: playing.newPath };
      savePosition();
    }
    followRenamedFiles(moved);
    // They may have left the list on the screen, and hidden files must not stay selected
    moved.forEach((f) => selectedLibPaths.delete(f.newPath));
    if (playing) syncLyricsTrack();
    const name = `"${nameOfDir(target)}"`;
    if (moved.length === 0 && report.failed === 0) showToast(`Already in ${name}`, { type: "info", key: "move" });
    else showToast(`${resultText("Moved", report)}${report.failed > 0 ? "" : ` to ${name}`}`, { type: report.failed > 0 ? "warn" : "ok", key: "move" });
  } catch (err) {
    showToast(`Not moved: ${friendlyError(err).text}`, { type: "error", key: "move" });
  } finally {
    editDone();
  }
  await refreshLibrary();
}

/** The menu of folders to which these tracks can be moved. */
function openMoveMenu(at: MouseEvent, paths: string[]) {
  const dirs = new Set(paths.map((p) => dirKey(p.slice(0, p.lastIndexOf("\\")))));
  const place = (label: string, dir: string): MenuEntry => ({
    label, disabled: dirs.size === 1 && dirs.has(dirKey(dir || libRoot())), run: () => { moveTracks(paths, dir); },
  });
  openMenu(at, [
    place(`${nameOfDir(libRoot())} (library folder)`, ""),
    ...(libCollections.length > 0 ? [{ sep: true as const }] : []),
    ...libCollections.map((f) => place(f.name, f.path)),
  ]);
}

/** Selected and queued files stay so under their new names. */
function followRenamedFiles(files: { path: string; newPath: string }[]) {
  renameInPlaylists(files);
  playQueue.rename(files);
  for (const f of files) {
    if (f.path !== f.newPath) followSavedFile(f.path, f.newPath);
    const cues = f.path !== f.newPath ? hotCues.get(cuePathKey(f.path)) : undefined;
    if (!cues) continue;
    setCues(cuePathKey(f.path), []);
    setCues(cuePathKey(f.newPath), cues);
  }
  const renamed = files.filter((f) => f.path !== f.newPath && selectedLibPaths.has(f.path));
  renamed.forEach((f) => selectedLibPaths.delete(f.path));
  renamed.forEach((f) => selectedLibPaths.add(f.newPath));
}

/** Tracks for tools and exports, in the order of the list on screen; selected ones hidden by a filter go last. */
function tracksOnScreen(selectedOnly: boolean): LibraryTrack[] {
  if (!selectedOnly) return libTracksInView;
  const byPath = new Map(libraryTracks.map((t) => [t.path, t]));
  const paths = [...renderedLibPaths.filter((p) => selectedLibPaths.has(p)), ...selectedLibPaths];
  return [...new Set(paths)].flatMap((p) => byPath.get(p) ?? []);
}

/** Selected files, or the visible ones when nothing is selected. */
function getBatchTargetTracks(): LibraryTrack[] {
  const selected = tracksOnScreen(true);
  return selected.length > 0 ? selected : tracksOnScreen(false);
}

/** New BPM and key of a file that is already in the list. */
function setTrackMusical(path: string, bpm?: number | null, key?: string | null) {
  const track = tracksByPath.get(path);
  if (!track) return;
  if (bpm) track.bpm = bpm;
  if (key) track.initialKey = key;
}

const analyzing = new Set<string>();
async function analyzeTrack(item: LibraryTrack) {
  if (analyzing.has(item.path)) return; // a second click while it runs
  analyzing.add(item.path);
  const key = `analyze:${item.path}`;
  showToast(`Analyzing… ${item.title}`, { key, busy: true, durationMs: 120_000 });
  try {
    const res = await invoke<{ bpm: number; key: string; camelot: string }>("analyze_bpm_key", { path: item.path, trackId: null, writeTags: true });
    setTrackMusical(item.path, res.bpm, `${res.camelot} (${res.key})`);
    refreshLibRowMusical(item.path);
    const tempo = res.bpm > 0 ? `${formatBpm(res.bpm)} BPM · ` : "";
    showToast(`${item.title}: ${tempo}${res.camelot} (${res.key})`, { type: "ok", key });
  } catch (err) {
    showToast(`BPM & Key: ${friendlyError(err).text}`, { type: "error", key });
  } finally {
    analyzing.delete(item.path);
  }
}

/** Correct a tempo that was measured at half or double speed. */
async function scaleBpm(tracks: LibraryTrack[], factor: number) {
  const paths = tracks.map((t) => t.path);
  const editDone = beginLibFileEdit();
  try {
    const results = await invoke<{ path: string; status: "updated" | "skipped" | "failed"; reason: string | null; bpm: number | null }[]>("scale_bpm", { paths, factor });
    const count = (status: string) => results.filter((r) => r.status === status).length;
    results.forEach((r) => { if (r.status === "updated") setTrackMusical(r.path, r.bpm); });
    renderLibraryList();
    const failed = count("failed");
    const reason = results.find((r) => r.status === (failed > 0 ? "failed" : "skipped"))?.reason;
    const label = factor > 1 ? "BPM ×2:" : "BPM ÷2:";
    const text = resultText(label, { updated: count("updated"), skipped: count("skipped"), failed, firstError: reason });
    showToast(failed === 0 && count("updated") === 0 && reason ? `${label} ${reason}` : text, { type: failed > 0 || count("updated") === 0 ? "warn" : "ok" });
  } catch (err) {
    showToast(`BPM was not changed: ${friendlyError(err).text}`, { type: "error" });
  } finally {
    editDone();
  }
}

let harmonicFor: HarmonicMix | null = null;
const TEMPO_RANGE_KEY = "phazmo_mix_range";
/** Shows only tracks within this many percent of the tempo; 0 shows all. */
let harmonicRange = Number(localStorage.getItem(TEMPO_RANGE_KEY)) || 0;
const libTempoRange = $<HTMLDivElement>("lib-tempo-range");
const pillHarmonic = $<HTMLButtonElement>("pill-harmonic");
const btnBulkBpm = $<HTMLButtonElement>("btn-bulk-bpm");
const btnExportPlaylist = $<HTMLButtonElement>("btn-export-playlist");

/** The sort menu has no meaning while the closest tempo is on top, so the tempo switch takes its place. */
function syncTempoRange(byTempo: boolean) {
  libSortSelect.classList.toggle("hidden", byTempo);
  libTempoRange.classList.toggle("hidden", !byTempo);
  libTempoRange.querySelectorAll<HTMLButtonElement>("button").forEach((b) => {
    const active = Number(b.dataset.range) === harmonicRange;
    b.classList.toggle("active", active);
    b.setAttribute("aria-pressed", String(active));
  });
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
        showToast(`Audio was not replaced: ${friendlyError(err).text}`, { type: "error" });
      }
    },
  });
}

async function openLibCtxMenu(e: MouseEvent, item: LibraryTrack) {
  e.preventDefault();
  e.stopPropagation();
  const asked = requestMenu();
  // Reading the tag takes a few ms; a slow drive must not hold the menu back
  const inTime = <T,>(work: Promise<T>) => Promise.race([work.catch(() => null), new Promise<null>((r) => window.setTimeout(() => r(null), 250))]);
  const [link, undoable] = await Promise.all([
    inTime(invoke<string | null>("read_source_link", { path: item.path })),
    inTime(invoke<{ path: string; action: string }[]>("list_audio_undo")),
  ]);
  const source = link && isKnownSourceLink(link) ? link : null;
  const isCurrent = playingLibPath === item.path && libAudio !== null;
  const isPlaying = isCurrent && !libAudio!.paused;
  const lastEdit = undoable?.find((u) => u.path.toLowerCase() === item.path.toLowerCase())?.action;
  // A click on a selected file corrects the whole selection
  const scaled = selectedLibPaths.has(item.path) && selectedLibPaths.size > 1 ? tracksOnScreen(true) : [item];
  const scaledLabel = scaled.length > 1 ? ` (${scaled.length} files)` : "";
  const paths = scaled.map((t) => t.path);
  openMenu(e, [
    { label: isPlaying ? "Pause" : "Play", run: () => playLibraryTrack(item) },
    { label: `Play Next${scaledLabel}`, run: () => addUpNext(scaled, true) },
    { label: `Add to Up Next${scaledLabel}`, run: () => addUpNext(scaled, false) },
    { sep: true },
    { label: isFavorite(item.path) ? "Remove from Favorites" : "Add to Favorites", run: () => { toggleFavorite(item.path); } },
    { label: `Add to Folder…${scaledLabel}`, run: () => askForPlaylist(paths) },
    { label: `Move to Collection…${scaledLabel}`, run: () => openMoveMenu(e, paths) },
    ...(openPlaylist() && openPlaylist()!.id !== FAVORITES_ID
      ? [{ label: `Remove from Folder${scaledLabel}`, run: () => { removeFromOpenPlaylist(paths); } }]
      : []),
    ...(isCurrent ? [{ label: isLyricsOpen() ? "Close Lyrics Panel" : "Lyrics Beside the List", run: toggleLyrics }] : []),
    { sep: true },
    { label: "Edit Tags (Lossless)", run: () => openTagEditor(item) },
    { label: "Auto-ID Track (Fingerprint)", run: async () => { await openTagEditor(item); autoIdentify(); } },
    { label: "Quick Trim Audio", run: () => openTrimWindow(item) },
    { label: "Mini-Spek & LUFS", run: () => openSpekModal(item.title, item.path) },
    { label: "Analyze BPM & Key", run: () => analyzeTrack(item) },
    ...(scaled.some((t) => t.bpm)
      ? [
          { label: `BPM ×2${scaledLabel}`, run: () => scaleBpm(scaled, 2) },
          { label: `BPM ÷2${scaledLabel}`, run: () => scaleBpm(scaled, 0.5) },
        ]
      : []),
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
    ...(lastEdit
      ? [{ label: `Undo ${{ trim: "Trim", normalize: "Normalize" }[lastEdit] ?? "Replace Audio"}`, run: () => undoAudioEdits([item.path]) }]
      : []),
    { sep: true },
    { label: "Reveal in Explorer", run: () => { invoke("reveal_in_explorer", { path: item.path }).catch(() => {}); } },
    { label: "Delete File", danger: true, run: async () => {
      if (!(await confirmDialog({ title: "Delete File?", detail: `Move "${item.filename}" to the Recycle Bin?`, confirmLabel: "Move to Recycle Bin", danger: true }))) return;
      await deleteLibraryFiles([item.path]);
    }},
  ], asked);
}

const bulkDeleteCount = document.createTextNode("");
btnBulkDelete.append(bulkDeleteCount);

/** Selected files that the current search or filter does not show. */
function countHiddenSelected(): number {
  const visible = new Set(renderedLibPaths);
  let n = 0;
  selectedLibPaths.forEach((p) => { if (!visible.has(p)) n++; });
  return n;
}

/** Bulk Normalize or BPM analysis in progress; `stop` ends it after the files already started. */
interface BulkJob { stop: boolean; onStop?: () => void }
let libBulkJob: BulkJob | null = null;

function setLibBulkJob(job: BulkJob | null) {
  libBulkJob = job;
  [btnKeepBest, btnBulkBpm, btnBulkConvert, btnBulkNormalize, btnBulkFlow, btnBulkUsb, btnBulkPlaylist, btnBulkUnlist, btnBulkDelete, btnBulkAll].forEach((b) => { b.disabled = job !== null; });
  btnBulkClear.disabled = false;
  btnBulkClear.textContent = job ? "Stop" : "Clear Selection";
}
/** Show progress on a button of the bulk bar; the result puts its label back. */
function borrowBulkLabel(btn: HTMLButtonElement): () => void {
  const label = Array.from(btn.childNodes);
  return () => btn.replaceChildren(...label);
}
function beginLibBulkJob(): BulkJob {
  const job: BulkJob = { stop: false };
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
  libListEl.classList.toggle("has-selection", selCount > 0);
  // Floats over the list so rows never move under the cursor; in DUPS it is always there, on top
  libBulkBar.classList.toggle("is-floating", !inDups);
  document.body.classList.toggle("has-lib-bulk", showBar && !inDups && currentTab === "library");
  if (!showBar) return; // It goes away with the labels it had
  const hiddenCount = countHiddenSelected();
  libBulkCount.textContent =
    selCount > 0
      ? `${selCount} selected${hiddenCount > 0 ? ` · ${hiddenCount} hidden` : ""}`
      : `${dupTrackCount} duplicate files`;
  btnKeepBest.classList.toggle("hidden", !showKeepBest);
  [btnBulkBpm, btnBulkConvert, btnBulkNormalize, btnBulkFlow, btnBulkUsb, btnBulkPlaylist, btnBulkDelete].forEach((b) => b.classList.toggle("hidden", selCount === 0));
  btnBulkUnlist.classList.toggle("hidden", selCount === 0 || !openPlaylist());
  bulkDeleteCount.data = ` (${selCount})`;
  btnBulkAll.textContent = `Select All (${renderedLibPaths.length})`;
  btnBulkAll.classList.toggle("hidden", selCount === 0 || selCount - hiddenCount === renderedLibPaths.length);
  btnBulkClear.classList.toggle("hidden", selCount === 0 && libBulkJob === null);
}

function selectLowerQualityDuplicates() {
  const worse = lowerQualityDuplicates(libraryTracks, getLibraryDuplicatesCached());
  selectedLibPaths.clear();
  worse.forEach((p) => selectedLibPaths.add(p));
  syncLibrarySelection();
  showToast(worse.length > 0 ? `Selected ${worse.length} lower-quality duplicate${worse.length === 1 ? "" : "s"}` : "No duplicates found");
}

let cachedLibDupGroups: Map<string, string> | null = null;

const getLibraryDuplicatesCached = () => (cachedLibDupGroups ??= duplicateGroups(libraryTracks));

/** The tracks of the current view; only those near the screen have a row (`syncLibWindow`). */
let libTracksInView: LibraryTrack[] = [];
/** Rows, folders and group headings on the screen. An element stays as long as its signature, which covers everything it shows. */
const libNodes = new Map<string, { el: HTMLElement; signature: string }>();

function libNode(key: string, signature: string, build: () => HTMLElement): HTMLElement {
  let node = libNodes.get(key);
  if (node?.signature !== signature) libNodes.set(key, (node = { el: build(), signature }));
  return node.el;
}

function libRowFor(item: LibraryTrack): HTMLElement {
  const isPlaying = playingLibPath === item.path;
  const isConfirming = confirmingDeletePath === item.path;
  const isDup = getLibraryDuplicatesCached().has(item.path);
  const showMusical = config?.autoBpmKey !== false;
  const note = harmonicFor && item.path !== harmonicFor.path ? mixNoteFor(harmonicFor, item) : null;
  const folder = subfolderLabel(item);
  const isLiked = isFavorite(item.path);
  const signature = JSON.stringify([item, isConfirming, isDup, showMusical, note, folder, isLiked]);
  const row = libNode(item.path, signature, () => buildLibRow(item, { isConfirming, isDup, showMusical, note, folder, isLiked }));
  showRowPlaying(row, isPlaying);
  showRowSelected(row, selectedLibPaths.has(item.path));
  return row;
}

/** Marks the row of the playing song. The row itself stays, so its cover does not blink. */
function showRowPlaying(row: HTMLElement, isPlaying: boolean) {
  const isRunning = isPlaying && libAudio !== null && !libAudio.paused;
  if (row.classList.contains("playing") !== isPlaying) {
    row.classList.toggle("playing", isPlaying);
    if (isPlaying) {
      const eq = document.createElement("div");
      eq.className = "lib-eq-overlay";
      eq.innerHTML = "<span></span><span></span><span></span>";
      row.querySelector(".lib-tile-play")!.before(eq);
    } else {
      row.querySelector(".lib-eq-overlay")?.remove();
    }
  }
  row.querySelector(".lib-eq-overlay")?.classList.toggle("is-paused", !isRunning);
  if (row.classList.contains("is-running") !== isRunning) {
    row.classList.toggle("is-running", isRunning);
    row.querySelector(".lib-tile-play")!.innerHTML = isRunning ? PAUSE_ICON : PLAY_ICON;
  }
}

// --- The window of the list: rows exist only near the screen, two empty blocks stand for the others ---

/** One line of the list: tracks side by side, or the heading of a duplicate group in front of track `from`. */
interface LibLine { from: number; to: number; group?: string }
let libLines: LibLine[] = [];
/** Where each line starts, in px from the first one; the last entry is the end of the list. */
let libLineTops: number[] = [0];
/** Lines that have elements now, without `last`. */
let libShown = { first: 0, last: 0 };
/** Folders and names of the columns, which stand over the lines. */
let libTopEls: HTMLElement[] = [];
/** `row` and `head` are the heights of lines together with the gap under them. */
let libSizes = { columns: 1, row: 52, head: 44, gap: 0 };
let isLibMeasured = false;
let libMeasuredFor = "";

/** Elements are made this far from the screen, and made again when less than the second value is left. */
const LIB_AHEAD_PX = 700;
const LIB_SPARE_PX = 250;
/** Margin of a duplicate heading that is not the first element of a list; the grid has a gap instead. */
const GROUP_HEAD_MARGIN_PX = 10;

const createSpacer = () => {
  const el = document.createElement("div");
  el.style.gridColumn = "1 / -1";
  return el;
};
const libSpaceAbove = createSpacer();
const libSpaceBelow = createSpacer();

function layLibLines() {
  const { columns, row, head } = libSizes;
  const groups = libFilterExt === "dups" ? getLibraryDuplicatesCached() : null;
  libLines = [];
  libLineTops = [0];
  const add = (line: LibLine, height: number) => {
    libLines.push(line);
    libLineTops.push(libLineTops[libLineTops.length - 1] + height);
  };
  for (let from = 0; from < libTracksInView.length; ) {
    let end = libTracksInView.length;
    const group = groups?.get(libTracksInView[from].path);
    if (groups && group) {
      end = from + 1;
      while (end < libTracksInView.length && groups.get(libTracksInView[end].path) === group) end++;
      add({ from, to: from, group }, from === 0 && libLayout !== "grid" ? head - GROUP_HEAD_MARGIN_PX : head);
    }
    for (; from < end; from += columns) add({ from, to: Math.min(end, from + columns) }, row);
  }
}

const libLineEl = (line: LibLine) => libNodes.get(line.group ? `group|${line.group}` : libTracksInView[line.from].path)?.el;

/** Reads the real sizes from the lines on the screen. True when they are not the ones that were used. */
function measureLibSizes(): boolean {
  if (isLibMeasured || libListEl.clientWidth === 0) return false;
  const style = getComputedStyle(libListEl);
  const isGrid = libLayout === "grid";
  const sizes = {
    ...libSizes,
    columns: isGrid ? Math.max(1, style.gridTemplateColumns.split(" ").length) : 1,
    gap: isGrid ? parseFloat(style.rowGap) || 0 : 0,
  };
  const boxOf = (i: number) => libLineEl(libLines[i])?.getBoundingClientRect();
  let isRowKnown = false;
  let isHeadKnown = false;
  for (let i = libShown.first; i < libShown.last && !(isRowKnown && isHeadKnown); i++) {
    const isHead = Boolean(libLines[i].group);
    if (isHead ? isHeadKnown : isRowKnown) continue;
    const box = boxOf(i);
    if (!box || box.height === 0) continue;
    if (isHead) {
      sizes.head = box.height + sizes.gap + (isGrid ? 0 : GROUP_HEAD_MARGIN_PX);
      isHeadKnown = true;
    } else {
      sizes.row = box.height + sizes.gap;
      isRowKnown = true;
    }
  }
  isLibMeasured = isRowKnown;
  const isNew = (Object.keys(sizes) as (keyof typeof sizes)[]).some((key) => Math.abs(sizes[key] - libSizes[key]) > 0.01);
  libSizes = sizes;
  return isNew;
}

/** The first line that ends below `px`. */
function libLineAt(px: number): number {
  let [low, high] = [0, libLines.length];
  while (low < high) {
    const mid = (low + high) >> 1;
    if (libLineTops[mid + 1] > px) high = mid;
    else low = mid + 1;
  }
  return low;
}

/** The part of the list that is on the screen, in px from its first line. */
function libViewport(): { top: number; bottom: number } {
  const view = libScroll.getBoundingClientRect();
  const firstEl = libShown.first === 0 && libLines.length > 0 ? libLineEl(libLines[0]) : undefined;
  const anchor = [libSpaceAbove, firstEl, libListEl].find((el) => el?.isConnected)!;
  const top = Math.max(0, view.top - anchor.getBoundingClientRect().top);
  return { top, bottom: top + (view.height || window.innerHeight) };
}

function drawLibWindow(first: number, last: number) {
  libShown = { first, last };
  const rowsEnd = libLineTops[libLines.length];
  const space = (el: HTMLElement, height: number) => {
    el.style.height = `${Math.max(0, height - libSizes.gap)}px`;
    return el;
  };
  const els = libLines.slice(first, last).flatMap(({ from, to, group }) => {
    if (!group) return libTracksInView.slice(from, to).map(libRowFor);
    const { title, artist } = libTracksInView[from];
    const text = `${title}${artist ? ` — ${artist}` : ""}`;
    return [libNode(`group|${group}`, text, () => buildLibGroupHead(text))];
  });
  // The numbers of the rows are a CSS counter, which has to count the rows that are not there
  if (first > 0) libSpaceAbove.style.counterIncrement = `row ${libLines[first]?.from ?? 0}`;
  placeInLibList([
    ...libTopEls,
    ...(first > 0 ? [space(libSpaceAbove, libLineTops[first])] : []),
    ...els,
    ...(last < libLines.length ? [space(libSpaceBelow, rowsEnd - libLineTops[last])] : []),
  ]);
}

/** Gives rows to the tracks near the screen. `isChanged`: the list itself is another one, not only the position in it. */
function syncLibWindow(isChanged = false) {
  if (libLines.length === 0) return;
  let mustDraw = isChanged;
  // More than one pass only when the real sizes turn out to be different
  for (let pass = 0; pass < 3; pass++) {
    const { top, bottom } = libViewport();
    const { first, last } = libShown;
    const isCovered = (first === 0 || libLineTops[first] <= top - LIB_SPARE_PX) && (last >= libLines.length || libLineTops[last] >= bottom + LIB_SPARE_PX);
    if (isCovered && !mustDraw) return;
    const from = Math.min(libLineAt(top - LIB_AHEAD_PX), libLines.length - 1);
    const to = Math.min(libLines.length, libLineAt(bottom + LIB_AHEAD_PX) + 1);
    // Rows that only fly by do not ask for their covers
    if (!isChanged && (from >= last || to <= first)) delayLibThumbs();
    drawLibWindow(from, to);
    if (isLibMeasured) return;
    mustDraw = measureLibSizes();
    if (mustDraw) layLibLines();
  }
}

let libThumbsTimer = 0;
let libThumbsWaiting: (() => void)[] = [];
const LIB_THUMBS_DELAY_MS = 90;
/** Covers wait until the list has stopped jumping over whole screens. */
function delayLibThumbs() {
  window.clearTimeout(libThumbsTimer);
  libThumbsWaiting = []; // those rows are gone
  libThumbsTimer = window.setTimeout(() => {
    libThumbsTimer = 0;
    libThumbsWaiting.splice(0).forEach((load) => load());
  }, LIB_THUMBS_DELAY_MS);
}
const startLibThumb = (load: () => void) => {
  if (libThumbsTimer) libThumbsWaiting.push(load);
  else load();
};

/** The width, the layout or the size of the tiles has changed. */
function relayLibWindow() {
  isLibMeasured = false;
  if (libLines.length === 0) return;
  measureLibSizes(); // the number of columns is known at once
  layLibLines();
  libShown = { first: 0, last: 0 };
  isLibMeasured = false;
  syncLibWindow(true);
}

let libScrollFrame = 0;
/** Scrolling comes in more often than the screen is drawn. */
const queueLibWindow = () => {
  libScrollFrame ||= requestAnimationFrame(() => {
    libScrollFrame = 0;
    syncLibWindow();
  });
};
libScroll.addEventListener("scroll", queueLibWindow, { passive: true });

/** Names of the columns, in the order of the parts of a row; a click sorts by one. */
function buildLibTableHead(): HTMLElement {
  const head = document.createElement("div");
  head.className = "lib-table-head";
  const cell = (label: string, className = "", sort?: LibrarySort) => {
    const el = document.createElement(sort ? "button" : "span");
    el.className = className;
    el.textContent = label;
    if (sort && el instanceof HTMLButtonElement) {
      el.type = "button";
      el.classList.toggle("active", libSortBy === sort);
      el.addEventListener("click", () => setLibrarySort(sort));
    }
    return el;
  };
  const musical = document.createElement("div");
  musical.className = "lib-musical-tags";
  musical.append(cell("BPM", "", "bpm"), cell("Key", "", "key"));
  head.append(
    cell("#", "lib-head-num"), cell(""), cell("Title", "", "name"), cell("Artist", "lib-cell-artist", "artist"), cell(""), musical,
    cell("Format", "lib-cell lib-cell-format"), cell("Size (MB)", "lib-cell lib-cell-size", "size"), cell("Time", "lib-cell lib-cell-time"),
  );
  return head;
}

function setLibrarySort(sort: LibrarySort) {
  libSortBy = sort;
  libSortSelect.value = sort;
  syncCustomSelects();
  renderLibraryList();
}

/** A folder kept by Phazmo opens in its own order; the sorting of the disk comes back after it. */
const manualSortOption = new Option("Folder order", "manual");
let sortBeforePlaylist: LibrarySort | null = null;
let sortedPlaylistId: string | null = null;
function syncPlaylistSort() {
  const id = openPlaylist()?.id ?? null;
  if (id === sortedPlaylistId) return;
  sortedPlaylistId = id;
  if (id) {
    sortBeforePlaylist ??= libSortBy;
    libSortSelect.prepend(manualSortOption);
    libSortBy = "manual";
  } else {
    manualSortOption.remove();
    libSortBy = sortBeforePlaylist ?? "newest";
    sortBeforePlaylist = null;
  }
  libSortSelect.value = libSortBy;
  syncCustomSelects();
}

function buildLibGroupHead(title: string): HTMLElement {
  const head = document.createElement("div");
  head.className = "lib-dup-group-head";
  head.innerHTML = `<span></span><span>DUPLICATE GROUP</span>`;
  (head.firstElementChild as HTMLElement).textContent = title;
  return head;
}

/** Makes these elements the content of the list. Those already in place are not touched. */
function placeInLibList(els: HTMLElement[]) {
  const wanted = new Set<Element>(els);
  for (const el of [...libListEl.children]) if (!wanted.has(el)) el.remove();
  libNodes.forEach(({ el }, key) => { if (!wanted.has(el)) libNodes.delete(key); });
  let next = libListEl.firstElementChild;
  for (const el of els) {
    if (el === next) next = next.nextElementSibling;
    else libListEl.insertBefore(el, next);
  }
}

/** Show one visible row again after its state changed; the rest of the list stays as it is. */
function refreshLibRow(path: string) {
  const old = libNodes.get(path)?.el;
  const item = old && tracksByPath.get(path);
  if (!item) return;
  const row = libRowFor(item);
  if (row !== old) old.replaceWith(row);
}

/** New BPM or key: sorting and filters may depend on it, otherwise one row is enough. */
function refreshLibRowMusical(path: string) {
  if (harmonicFor || libSortBy === "bpm" || libSortBy === "key" || libSearchInput.value.trim() || !libListEl.classList.contains("has-musical")) {
    renderLibraryList();
  } else refreshLibRow(path);
}

function showRowSelected(row: HTMLElement, selected: boolean) {
  if (row.classList.contains("is-selected") === selected) return;
  row.classList.toggle("is-selected", selected);
  row.querySelector<HTMLInputElement>(".lib-select-cb input")!.checked = selected;
}

/** Show the current selection on the rows and in the bulk bar. */
function syncLibrarySelection() {
  for (const [key, { el }] of libNodes) if (el.classList.contains("lib-item")) showRowSelected(el, selectedLibPaths.has(key));
  syncLibraryBulkBar(getLibraryDuplicatesCached().size);
}

function selectAllTracks() {
  renderedLibPaths.forEach((p) => selectedLibPaths.add(p));
  syncLibrarySelection();
}

/** Scroll to a track of the current list and flash it. False when the list does not show it. */
function locateLibraryRow(path: string): boolean {
  const idx = renderedLibPaths.indexOf(path);
  if (idx < 0) return false;
  const isNear = libNodes.has(path);
  if (!isNear) {
    // Too far for a smooth way there
    const line = libLines.findIndex(({ from, to }) => idx >= from && idx < to);
    libScroll.scrollTop += libLineTops[line] - libViewport().top - libScroll.clientHeight / 2;
    syncLibWindow();
  }
  const el = libNodes.get(path)?.el;
  if (!el) return false;
  el.scrollIntoView({ behavior: isNear ? "smooth" : "instant", block: "center" });
  flashRow(el);
  return true;
}

const libFilterPills = () => document.querySelectorAll<HTMLButtonElement>("#lib-filter-pills .filter-pill[data-ext]");

function clearLibraryFilters() {
  libSearchInput.value = "";
  harmonicFor = null;
  libFilterExt = "all";
}

/** " · Collection" for tracks from a subfolder of the open one, or of the library folder in All Tracks, Favorites and folders of the user. */
function subfolderLabel(item: LibraryTrack): string {
  const folder = folderBelow(item.path.slice(0, -item.filename.length - 1), libCurrentDir);
  return folder && ` · ${folder}`;
}

/** "16 tracks · 1 h 12 min · 210 MB" */
function totalsOf(tracks: LibraryTrack[], label = `${tracks.length} ${tracks.length === 1 ? "track" : "tracks"}`): string {
  const minutes = Math.round(tracks.reduce((sum, t) => sum + Math.max(0, t.durationSec), 0) / 60);
  const bytes = tracks.reduce((sum, t) => sum + t.sizeBytes, 0);
  const hours = Math.floor(minutes / 60);
  const length = [hours > 0 ? `${hours} h` : "", minutes % 60 > 0 ? `${minutes % 60} min` : ""].filter(Boolean).join(" ");
  // Tenths of a megabyte say nothing about a whole folder
  const size = bytes > 0 ? formatBytes(bytes).replace(/\.\d(?= MB)/, "") : "";
  return [label, length, size].filter(Boolean).join(" · ");
}

const isFiltered = () => libFilterExt !== "all" || harmonicFor !== null || libSearchInput.value.trim() !== "";
const uniqueTracks = (tracks: LibraryTrack[]) => [...new Map(tracks.map((t) => [t.path.toLowerCase(), t])).values()];

/** What Play starts here: the list on the screen, then the songs of the collections shown over it. */
const tracksToPlay = () => (isFiltered() ? libTracksInView : uniqueTracks([...libTracksInView, ...libContainerTracks]));

const KIND_LABELS = { album: "ALBUM", playlist: "PLAYLIST", folder: "FOLDER" };
function renderPlaceHeader() {
  const list = openPlaylist();
  const everything = uniqueTracks([...libraryTracks, ...libContainerTracks]);
  const shown = tracksToPlay();
  const counted = isFiltered() ? totalsOf(shown, `${shown.length} of ${everything.length} tracks`) : totalsOf(everything);
  const missing = playlistMissing > 0 ? ` · ${playlistMissing} not found on the disk` : "";
  const art = list
    ? list.id === FAVORITES_ID
      ? { kind: "favorites" as const, label: "FAVORITES", paths: [] }
      : { kind: "folder" as const, label: "FOLDER", paths: [], file: list.picture, color: folderColor(list.id) }
    : isAllTracks
      ? null
      : { kind: libOpenFolder?.kind ?? "folder", label: KIND_LABELS[libOpenFolder?.kind ?? "folder"], paths: libOpenFolder?.coverPaths ?? [], file: libOpenFolder?.picture?.file };
  renderHeader({
    key: placeKey(),
    name: placeName(),
    art,
    // Only what lies between the library folder and a nested one; the sidebar leads to the rest
    crumbs: list || isAllTracks ? [] : crumbsOf(libCurrentDir, libRoot()).slice(1, -1),
    stats: counted + missing,
    canPlay: shown.length > 0,
  });
}

/** The filters in use stand beside the Filter button, each with an × to take it off. */
function syncFilterChips() {
  const chip = (el: HTMLButtonElement, isOn: boolean, text: string) => {
    el.classList.toggle("hidden", !isOn);
    if (!isOn) return;
    el.innerHTML = `<span></span>${CLOSE_ICON}`;
    el.firstElementChild!.textContent = text;
  };
  const isDisk = !isAllTracks && !openPlaylist();
  chip(chipExt, libFilterExt !== "all", libFilterExt.toUpperCase());
  chip(chipSubfolders, isDisk && libSubfolders, "Subfolders");
  btnLibSubfolders.classList.toggle("active", libSubfolders || isAllTracks);
  btnLibSubfolders.disabled = !isDisk;
  libFilterPills().forEach((p) => p.classList.toggle("active", p.dataset.ext === libFilterExt));
}

function toggleFilterMenu(isOpen = libFilterPop.classList.contains("hidden")) {
  libFilterPop.classList.toggle("hidden", !isOpen);
  btnLibFilter.classList.toggle("is-open", isOpen);
  btnLibFilter.setAttribute("aria-expanded", String(isOpen));
  const { left, bottom } = btnLibFilter.getBoundingClientRect();
  if (isOpen) placeInWindow(libFilterPop, left, bottom + 5);
}

function renderLibraryList() {
  const dupGroups = getLibraryDuplicatesCached();
  libCountEl.textContent = String(allTracks.length);
  libDupCount.textContent = String(dupGroups.size);
  pillDups.classList.toggle("hidden", dupGroups.size === 0);
  $("lib-filter-dot").classList.toggle("hidden", dupGroups.size === 0);
  if (libFilterExt === "dups" && dupGroups.size === 0) libFilterExt = "all";

  if (harmonicFor) {
    // Its BPM or key may have been corrected since the click
    const now = tracksByPath.get(harmonicFor.path);
    if (now) harmonicFor = { path: now.path, key: camelotOf(now) || harmonicFor.key, bpm: now.bpm };
    pillHarmonic.innerHTML = `<span></span>${CLOSE_ICON}`;
    pillHarmonic.firstElementChild!.textContent = `Harmonic ${harmonicFor.key} (${Array.from(getHarmonicCompatibleKeys(harmonicFor.key)).join("·")})`;
  }
  pillHarmonic.classList.toggle("hidden", !harmonicFor);

  const q = foldText(libSearchInput.value);
  const view: LibraryView = { ext: libFilterExt, sort: libSortBy, text: q, mix: harmonicFor, tempoRange: harmonicRange };
  syncTempoRange(sortsByTempo(view));
  libTracksInView = visibleTracks(libraryTracks, view, dupGroups);
  renderedLibPaths = libTracksInView.map((t) => t.path);
  syncFilterChips();
  renderPlaceHeader();
  const folders = libFilterExt === "all" && !harmonicFor ? libContainers.filter((f) => !q || foldText(f.name).includes(q)) : [];
  // BPM and Key get their own columns as soon as one track of the list has them
  libListEl.classList.toggle(
    "has-musical",
    config?.autoBpmKey !== false && libTracksInView.some((t) => t.bpm || t.initialKey)
  );
  syncLibraryBulkBar(dupGroups.size);

  const focused = document.activeElement?.closest(".lib-select-cb input") ?? null;
  const focusedPath = focused && libTracksInView.find((t) => libNodes.get(t.path)?.el.contains(focused))?.path;
  // Collections of a folder stand over its loose tracks
  libTopEls = [
    ...(folders.length === 0 ? [] : [libNode("folders", JSON.stringify([placeKey(), folders]), () => buildLibFolders(folders))]),
    ...(libLayout === "table" && libTracksInView.length > 0 ? [libNode("table-head", libSortBy, buildLibTableHead)] : []),
  ];
  const measuredFor = [libLayout, libListEl.clientWidth, harmonicFor !== null, libFilterExt === "dups"].join();
  if (measuredFor !== libMeasuredFor) {
    libMeasuredFor = measuredFor;
    isLibMeasured = false;
  }
  layLibLines();
  if (libLines.length > 0) syncLibWindow(true);
  else {
    libShown = { first: 0, last: 0 };
    placeInLibList(libTopEls.length > 0 ? libTopEls : [buildLibEmptyState(q)]);
  }
  syncFolderColumns();
  queueLibWindow(); // The folders may take another height now than when the rows were chosen
  // A moved or new row does not have the keyboard focus of the old one
  if (focusedPath) libNodes.get(focusedPath)?.el.querySelector<HTMLInputElement>(".lib-select-cb input")?.focus({ preventScroll: true });
}

function buildLibEmptyState(q: string): HTMLElement {
  if (libLoadError) {
    return createEmptyState(`Could not open this folder: ${friendlyError(libLoadError).text}`, "Retry", refreshLibrary);
  }
  if (q) {
    return createEmptyState("No matching tracks or collections.", "Clear Search", () => {
      libSearchInput.value = "";
      renderLibraryList();
    });
  }
  if (libFilterExt !== "all" || harmonicFor) {
    return createEmptyState("No matching tracks.", "Show All", () => {
      clearLibraryFilters();
      renderLibraryList();
    });
  }
  const empty = document.createElement("div");
  empty.className = "lib-empty";
  const list = openPlaylist();
  empty.textContent = list?.id === FAVORITES_ID
    ? "No favorites yet. Click the heart of a track."
    : list ? "This folder is empty. Drag tracks and collections onto it in the sidebar, or click + on a track." : isAllTracks ? "No music here yet. Downloads show up on their own." : "This folder is empty.";
  return empty;
}

function buildLibFolders(folders: LibraryFolder[]): HTMLElement {
  const grid = document.createElement("div");
  grid.className = "lib-folder-grid";
  grid.append(...folders.map(buildLibFolder));
  return grid;
}

function syncFolderColumns() {
  const grid = libListEl.querySelector<HTMLElement>(".lib-folder-grid");
  if (grid && libListEl.clientWidth > 0) grid.style.setProperty("--folder-cols", String(folderColumns(grid.childElementCount, libListEl.clientWidth)));
}

function buildLibFolder(folder: LibraryFolder): HTMLElement {
  const isGone = folder.modifiedMs < 0;
  const card = document.createElement("button");
  card.type = "button";
  card.className = `lib-folder-item${isGone ? " is-gone" : ""}`;
  if (isGone) setDetails(card, `Not found on the disk: ${folder.path}`);
  if (!isGone) {
    card.addEventListener("click", () => openLibFolder(folder.path));
    makeCollectionDraggable(card, folder.path);
  }
  card.addEventListener("contextmenu", (e) => openPlaceMenu(e, { kind: "disk", folder }, openPlaylist()?.id));
  const meta = document.createElement("span");
  meta.className = "lib-item-meta";
  const title = document.createElement("span");
  title.className = "lib-item-title";
  title.textContent = folder.name;
  const sub = document.createElement("span");
  sub.className = "lib-item-sub";
  sub.textContent = isGone ? "Not found" : `${folder.trackCount} ${folder.trackCount === 1 ? "track" : "tracks"}`;
  meta.append(title, sub);
  card.append(createArt(folder.kind, folder.coverPaths, coverOfPath, folder.picture?.file), meta);
  return card;
}

interface LibRowState {
  isConfirming: boolean;
  isDup: boolean;
  showMusical: boolean;
  /** How the track fits in Harmonic Mix */
  note: string | null;
  folder: string;
  isLiked: boolean;
}

function noMusicalValue(): HTMLElement {
  const dash = document.createElement("span");
  dash.className = "lib-musical-none";
  dash.textContent = "—";
  return dash;
}

function syncHeart(btn: HTMLButtonElement, isLiked: boolean) {
  btn.innerHTML = isLiked ? HEART_FILLED_ICON : HEART_ICON;
  btn.classList.toggle("is-liked", isLiked);
  btn.setAttribute("aria-label", isLiked ? "Remove from Favorites" : "Add to Favorites");
  btn.setAttribute("aria-pressed", String(isLiked));
}
const syncMiniHeart = () => syncHeart(btnMiniHeart, playingLibPath !== null && isFavorite(playingLibPath));

/** Icon button of a Library row; `tip` is its name in the bubble and for screen readers. */
function createRowAction(icon: string, tip: string, run: () => unknown): HTMLButtonElement {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "lib-action-btn";
  btn.innerHTML = icon;
  btn.dataset.tip = tip;
  btn.setAttribute("aria-label", tip);
  btn.addEventListener("click", (e) => { e.stopPropagation(); run(); });
  return btn;
}

function buildLibRow(item: LibraryTrack, { isConfirming, isDup, showMusical, note, folder, isLiked }: LibRowState): HTMLElement {
  const row = document.createElement("div");
  row.className = "lib-item";
  row.draggable = true;
  row.addEventListener("dragstart", (e) => {
    const isSelected = selectedLibPaths.has(item.path);
    startFileDrag(e, item.path, { paths: isSelected ? tracksOnScreen(true).map((t) => t.path) : [item.path], dirs: [] });
  });
  row.addEventListener("click", () => playLibraryTrack(item));
  row.addEventListener("contextmenu", (e) => openLibCtxMenu(e, item));

  // The number of the row (a CSS counter) and the checkbox share one place
  const lead = document.createElement("div");
  lead.className = "lib-lead";
  // Multi-select checkbox with Shift+Click range support
  const cbWrap = document.createElement("label");
  cbWrap.className = "check-row lib-select-cb";
  const cb = document.createElement("input");
  cb.type = "checkbox";
  const cbBox = document.createElement("span");
  cbBox.className = "check-box";
  cbWrap.addEventListener("click", (e) => {
    e.stopPropagation();
    e.preventDefault();
    const willSelect = !selectedLibPaths.has(item.path);
    const rowIdx = renderedLibPaths.indexOf(item.path);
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
    // Space on the checkbox itself: the browser takes its change back after preventDefault
    if (e.target === cb) setTimeout(() => { cb.checked = selectedLibPaths.has(item.path); });
  });
  cbWrap.append(cb, cbBox);
  lead.append(cbWrap);
  row.appendChild(lead);

  const artWrap = document.createElement("div");
  artWrap.className = "lib-art-wrap";
  const createPlaceholder = () => {
    const ph = document.createElement("div");
    ph.className = "lib-art-placeholder";
    ph.innerHTML = NOTE_ICON;
    return ph;
  };
  const art = createThumb(item, (img) => img.replaceWith(createPlaceholder()), startLibThumb);
  if (art) art.className = "lib-art";
  artWrap.appendChild(art ?? createPlaceholder());
  // Only the grid shows it, over the cover
  const tilePlay = document.createElement("span");
  tilePlay.className = "lib-tile-play";
  tilePlay.innerHTML = PLAY_ICON;
  artWrap.appendChild(tilePlay);
  row.appendChild(artWrap);

  const meta = document.createElement("div"); meta.className = "lib-item-meta";
  const t = document.createElement("div"); t.className = "lib-item-title"; t.textContent = item.title;
  if (isDup) {
    const tag = document.createElement("span");
    tag.className = "lib-dup-tag";
    tag.textContent = "DUP";
    t.appendChild(tag);
  }
  const sizeMb = (item.sizeBytes / (1024 * 1024)).toFixed(1);
  const sub = document.createElement("div"); sub.className = "lib-item-sub";
  const span = (className: string, text: string) => {
    const el = document.createElement("span");
    el.className = className;
    el.textContent = text;
    return el;
  };
  // Format, size and time stand in columns of their own
  sub.append(span("lib-sub-artist", item.artist || item.ext.toUpperCase()), span("lib-sub-rest", folder));
  if (note !== null) {
    sub.prepend(span("lib-mix-note", note), span("lib-sub-rest", " · "));
  }
  meta.append(t, sub);
  const cells = [
    span("lib-cell lib-cell-format", item.ext.toUpperCase()), span("lib-cell lib-cell-size", `${sizeMb} MB`),
    span("lib-cell lib-cell-time", item.durationSec > 0 ? formatSec(item.durationSec) : "—"),
  ];
  const btnHeart = document.createElement("button");
  btnHeart.type = "button";
  btnHeart.className = "lib-heart heart-btn";
  syncHeart(btnHeart, isLiked);
  btnHeart.addEventListener("click", (e) => { e.stopPropagation(); toggleFavorite(item.path); });

  const actions = document.createElement("div");
  actions.className = "lib-row-actions";

  const displayBpm = showMusical ? item.bpm : undefined;
  const displayKeyRaw = showMusical ? item.initialKey : undefined;

  const musicalTags = document.createElement("div");
  musicalTags.className = "lib-musical-tags";
  const bpmSlot = document.createElement("span");
  const keySlot = document.createElement("span");
  musicalTags.append(bpmSlot, keySlot);
  if (displayBpm) {
    const bpmPill = createBpmPill(displayBpm);
    bpmSlot.appendChild(bpmPill);
  } else bpmSlot.appendChild(noMusicalValue());
  if (displayKeyRaw) {
    const parsedKey = parseCamelotLabel(displayKeyRaw);
    const keyPill = createKeyPill(displayKeyRaw, "button") as HTMLButtonElement;
    keyPill.type = "button";
    keyPill.className = "bpm-badge";
    keyPill.addEventListener("click", (e) => {
      e.stopPropagation();
      if (parsedKey.camelot) {
        harmonicFor = harmonicFor?.path === item.path ? null : { path: item.path, key: parsedKey.camelot, bpm: item.bpm };
        renderLibraryList();
      } else {
        libSearchInput.value = displayKeyRaw;
        renderLibraryList();
      }
    });
    keySlot.appendChild(keyPill);
  } else keySlot.appendChild(noMusicalValue());

  // Seen only under the mouse or with the focus, and they are half of the elements of a row
  let hasActions = false;
  const showActions = () => {
    if (hasActions) return;
    hasActions = true;
    const btnAdd = createRowAction(ACTION_ICONS.add, "Add to Folder", () => openFolderPopover(btnAdd, [item.path]));
    const btnTags = createRowAction(ACTION_ICONS.tags, "Edit Tags", () => openTagEditor(item));
    const btnTrim = createRowAction(ACTION_ICONS.trim, "Quick Trim", () => openTrimWindow(item));
    const btnSpek = createRowAction(ACTION_ICONS.spectrum, "Spectrum", () => openSpekModal(item.title, item.path));
    const btnRev = createRowAction(ACTION_ICONS.folder, "Open Folder", () => invoke("reveal_in_explorer", { path: item.path }).catch(() => {}));
    const btnBpm = createRowAction(ACTION_ICONS.bpm, "Analyze BPM & Key", async () => {
      btnBpm.disabled = true;
      btnBpm.innerHTML = SPINNER;
      await analyzeTrack(item);
      btnBpm.innerHTML = ACTION_ICONS.bpm;
      btnBpm.disabled = false;
    });
    btnBpm.classList.toggle("hidden", !showMusical || Boolean(displayBpm && displayKeyRaw));

    const btnDel = createRowAction(ACTION_ICONS.delete, "Delete", async () => {
      if (confirmingDeletePath !== item.path) {
        const previous = confirmingDeletePath;
        confirmingDeletePath = item.path;
        if (previous) refreshLibRow(previous);
        refreshLibRow(item.path);
        // A forgotten question must not turn a later click into a deletion
        window.clearTimeout(confirmDeleteTimer);
        confirmDeleteTimer = window.setTimeout(() => {
          const asked = confirmingDeletePath;
          confirmingDeletePath = null;
          if (asked) refreshLibRow(asked);
        }, 5000);
        return;
      }
      confirmingDeletePath = null;
      await deleteLibraryFiles([item.path]);
    });
    btnDel.classList.add("danger");
    if (isConfirming) {
      btnDel.classList.add("confirming");
      btnDel.textContent = "Confirm?";
      btnDel.removeAttribute("aria-label");
      delete btnDel.dataset.tip;
    }

    actions.append(btnAdd, btnBpm, btnTags, btnTrim, btnSpek, btnRev, btnDel);
  };
  if (isConfirming) showActions();
  else for (const type of ["pointerenter", "pointermove", "focusin"]) row.addEventListener(type, showActions, { once: true });
  row.append(meta, span("lib-cell-artist", item.artist || "—"), btnHeart, musicalTags, ...cells, actions);
  return row;
}

async function openOnboardingModal() {
  obFolder.value = folderInput.value;
  obSelectedFmt = selectedFormat;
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
  btnObStart.disabled = true;
  btnObStart.textContent = "GET STARTED →";
  btnObSkip.classList.add("hidden");
  obFfStatus.textContent = "Checking engines…";
  onboardingModal.classList.remove("hidden");
  if (enginesInstalling) return showObInstalling();
  obMissing = [];
  try {
    const deps = await invoke<CoreDepsInfo>("get_core_dependencies");
    if (!deps.ffmpegVersion) obMissing.push("FFmpeg");
    if (!deps.ytdlpVersion) obMissing.push("yt-dlp");
    obFfStatus.textContent = obMissing.length > 0 ? `Missing: ${obMissing.join(" & ")}` : `FFmpeg + yt-dlp v${deps.ytdlpVersion} Ready`;
  } catch {
    obMissing = ["FFmpeg", "yt-dlp"];
    obFfStatus.textContent = "FFmpeg & yt-dlp could not be checked";
  }
  btnObStart.disabled = false;
  if (obMissing.length > 0) {
    btnObStart.textContent = "INSTALL & START";
    btnObSkip.classList.remove("hidden");
  }
}

/** Engines the wizard still has to install. */
let obMissing: string[] = [];
let enginesInstalling = false;

function showObInstalling() {
  setDetails(obFfStatus);
  btnObStart.disabled = true;
  btnObStart.textContent = "INSTALLING…";
  btnObSkip.classList.remove("hidden");
}

/** Leave the wizard and change nothing. After the first start it comes back the next time. */
const dismissOnboarding = () => hide(onboardingModal);

/** Save the choices and leave the wizard. "Ready" is said only when every engine is there. */
async function closeOnboarding(ready: boolean) {
  onboardingModal.classList.add("hidden");
  folderInput.value = obFolder.value;
  selectedFormat = obSelectedFmt;
  selectQuality.value = obSelectedQ;
  selectEncodingSpeed.value = obSelectedSpeed;
  chkAutoBpmKey.checked = obAutoBpmKey.checked;
  chkNormalize.checked = obNormalize.checked;
  chkNormalizeSettings.checked = obNormalize.checked;
  syncFormatButtonsUI();
  if (config) config.onboardingCompleted = true;
  await persistConfig();
  await showNewRoot();
  if (ready) showToast("Phazmo ready");
}

async function installAndStart() {
  enginesInstalling = true;
  showObInstalling();
  try {
    if (obMissing.includes("FFmpeg")) {
      obFfStatus.textContent = "Downloading FFmpeg… 0%";
      await installFfmpeg();
      obMissing = obMissing.filter((name) => name !== "FFmpeg");
    }
    if (obMissing.includes("yt-dlp")) {
      obFfStatus.textContent = "Downloading yt-dlp…";
      await invoke<string>("update_ytdlp_now");
    }
    obMissing = [];
    if (onboardingModal.classList.contains("hidden")) showToast("FFmpeg & yt-dlp installed", { type: "ok" });
    else await closeOnboarding(true);
  } catch (err) {
    obFfStatus.textContent = friendlyError(err).text;
    setDetails(obFfStatus, String(err));
    btnObStart.disabled = false;
    btnObStart.textContent = "TRY AGAIN";
  } finally {
    enginesInstalling = false;
  }
}

/** Used by the wizard and by the bar at the top, which shows the progress in both cases. */
async function installFfmpeg() {
  btnInstallFfmpeg.disabled = true;
  btnInstallFfmpeg.textContent = "Downloading…";
  setDetails(ffmpegBannerMsg);
  ffmpegProgressTrack.classList.remove("hidden");
  try {
    await invoke("install_ffmpeg");
    await refreshFfmpegStatus();
  } catch (err) {
    ffmpegBannerMsg.textContent = friendlyError(err).text;
    setDetails(ffmpegBannerMsg, String(err));
    btnInstallFfmpeg.disabled = false;
    btnInstallFfmpeg.textContent = "Retry";
    throw err;
  }
}

let libRefreshSeq = 0;
let libLoadError = "";

/** Files of the open playlist that are gone. */
let playlistMissing = 0;
const PLAYLIST_READS = 24;

/** The loose tracks of a folder kept by Phazmo, in its order. Those outside of the library are read one by one. */
async function tracksOfPlaylist(playlist: LocalPlaylist): Promise<LibraryTrack[]> {
  const known = new Map(allTracks.map((t) => [t.path.toLowerCase(), t]));
  const found: LibraryTrack[] = [];
  for (let i = 0; i < playlist.tracks.length; i += PLAYLIST_READS) {
    const part = await Promise.all(playlist.tracks.slice(i, i + PLAYLIST_READS).map(
      (path) => known.get(path.toLowerCase()) ?? invoke<LibraryTrack | null>("get_library_track", { path }).catch(() => null),
    ));
    found.push(...part.filter((t) => t !== null));
  }
  return found;
}

type LibraryPlace = Pick<NavPlace, "dir" | "playlistId" | "allTracks">;
const ALL_TRACKS: LibraryPlace = { dir: "", playlistId: null, allTracks: true };
const libRoot = () => folderInput.value || config?.outputDir || "";
const dirKey = (dir: string) => dir.replace(/\//g, "\\").replace(/\\+$/, "").toLowerCase();
const nameOfDir = (dir: string) => dir.split(/[\\/]/).filter(Boolean).pop() ?? "";

/** The place that is open in the Library. */
function currentPlace(): LibraryPlace {
  const list = openPlaylist();
  return { dir: isAllTracks || list ? "" : libCurrentDir, playlistId: list?.id ?? null, allTracks: isAllTracks };
}
const placeKey = () => openPlaylist()?.id ?? (isAllTracks ? "" : dirKey(libCurrentDir));
const placeName = () => openPlaylist()?.name ?? (isAllTracks ? "All Tracks" : nameOfDir(libCurrentDir));

const byDiskOrder = (tracks: LibraryTrack[]) =>
  visibleTracks(tracks, { ext: "all", sort: sortBeforePlaylist ?? libSortBy, text: "", mix: null, tempoRange: 0 }, new Map());

/** All songs in and below a folder of the disk, as its list shows them. */
async function tracksInFolder(dir: string): Promise<LibraryTrack[]> {
  const start = `${dirKey(dir)}\\`;
  const tracks = isInsideRoot(dir, libRoot())
    ? allTracks.filter((t) => t.path.replace(/\//g, "\\").toLowerCase().startsWith(start))
    : (await invoke<LibraryBrowseResult>("list_library", { dir, recursive: true }).catch(() => null))?.tracks ?? [];
  return byDiskOrder(tracks);
}

let countedTracks: LibraryTrack[] = [];
let countedKeys: string[] = [];
/** How many songs a folder kept by Phazmo holds together with its collections, each song once. */
function countOfList(list: LocalPlaylist): number {
  if (countedTracks !== allTracks) {
    countedTracks = allTracks;
    countedKeys = allTracks.map((t) => dirKey(t.path));
  }
  const starts = list.collections.map((dir) => `${dirKey(dir)}\\`);
  const inside = starts.length > 0 ? countedKeys.filter((key) => starts.some((start) => key.startsWith(start))) : [];
  return new Set([...list.tracks.map(dirKey), ...inside]).size;
}

/** Every song that belongs to a place, once. */
async function tracksOfPlace(place: LibraryPlace): Promise<LibraryTrack[]> {
  if (place.allTracks) return byDiskOrder(allTracks);
  if (!place.playlistId) return tracksInFolder(place.dir);
  const list = folderById(place.playlistId);
  if (!list) return [];
  const parts = await Promise.all([tracksOfPlaylist(list), ...list.collections.map(tracksInFolder)]);
  return uniqueTracks(parts.flat());
}

function rememberFolders(folders: LibraryFolder[]) {
  folders.forEach((f) => knownFolders.set(dirKey(f.path), f));
  return folders;
}

/** Requests that are on their way, by parent: many folders of one parent need it at the same time. */
const folderLists = new Map<string, Promise<LibraryFolder[]>>();
function listFolders(dir: string): Promise<LibraryFolder[]> {
  const key = dirKey(dir);
  let list = folderLists.get(key);
  if (!list) {
    list = invoke<LibraryFolder[] | null>("list_library_folders", { dir }).then((folders) => folders ?? []);
    folderLists.set(key, list);
    const forget = () => { if (folderLists.get(key) === list) folderLists.delete(key); };
    list.then(forget, forget);
  }
  return list;
}

/** Kind, covers and size of a folder. The engine tells them for the folders inside of its parent. A folder that is gone has a negative time. */
async function describeFolder(path: string): Promise<LibraryFolder> {
  const find = () => knownFolders.get(dirKey(path));
  if (!find()) {
    const dir = path.replace(/[\\/]+[^\\/]+[\\/]*$/, "");
    rememberFolders(await listFolders(dir).catch(() => []));
  }
  return find() ?? { path, name: nameOfDir(path), trackCount: 0, modifiedMs: -1, kind: "folder", coverPaths: [] };
}

async function refreshLibrary() {
  const seq = ++libRefreshSeq;
  const root = libRoot();
  const wanted = currentPlace();
  const isDisk = !wanted.allTracks && !wanted.playlistId;
  const list = (dir: string, recursive: boolean) => invoke<LibraryBrowseResult>("list_library", { dir, recursive });
  folderLists.clear(); // an answer from before this refresh may be old
  // The scan of the library folder has the songs of the folders in it too
  const isInScan = isDisk && isInsideRoot(wanted.dir, root);
  const readPlace = async (): Promise<Pick<LibraryBrowseResult, "tracks" | "folders">> => {
    if (!isInScan) return list(wanted.dir, libSubfolders);
    const [{ tracks: every }, folders] = await Promise.all([scan, listFolders(wanted.dir)]);
    const start = `${dirKey(wanted.dir)}\\`;
    const tracks = every.filter((t) => {
      const key = t.path.toLowerCase();
      return key.startsWith(start) && (libSubfolders || !key.includes("\\", start.length));
    });
    // The scan does not follow links to other folders, so such a folder is read by itself
    return tracks.length > 0 ? { tracks, folders } : list(wanted.dir, libSubfolders);
  };
  const scan = list(root, true);
  const [all, sideFolders, here] = await Promise.allSettled([scan, listFolders(root), isDisk ? readPlace() : null, loadPlaylists()]);
  if (seq !== libRefreshSeq) return; // a newer refresh, maybe of another folder, is on its way
  allTracks = all.status === "fulfilled" ? all.value.tracks : [];
  knownFolders.clear();
  libCollections = rememberFolders(sideFolders.status === "fulfilled" ? sideFolders.value : []);

  const playlist = openPlaylist();
  if (wanted.playlistId && !playlist) isAllTracks = true; // the folder was deleted
  if (!isDisk) libCurrentDir = root;
  const failed = isDisk ? here : isAllTracks ? all : null;
  libLoadError = failed?.status === "rejected" ? String(failed.reason) : "";
  let tracks = allTracks;
  let containers: LibraryFolder[] = [];
  if (playlist) {
    [tracks, containers] = await Promise.all([tracksOfPlaylist(playlist), Promise.all(playlist.collections.map(describeFolder))]);
  } else if (isDisk) {
    const found = here.status === "fulfilled" ? here.value : null;
    tracks = found?.tracks ?? [];
    containers = rememberFolders(libSubfolders ? [] : found?.folders ?? []);
  }
  const [openFolder, ...inside] = await Promise.all([
    isDisk && !libLoadError ? describeFolder(wanted.dir) : null, ...containers.map((f) => (f.modifiedMs < 0 ? [] : tracksInFolder(f.path))),
  ]);
  if (seq !== libRefreshSeq) return;
  // A folder of many folders counts only its own songs, so the cards show how much is really inside
  libContainers = containers.map((f, i) => ({ ...f, trackCount: inside[i].length }));
  libContainerTracks = uniqueTracks(inside.flat());
  libOpenFolder = openFolder;
  playlistMissing = playlist ? playlist.tracks.length - tracks.length : 0;
  libraryTracks = tracks;
  tracksByPath = new Map([...libContainerTracks, ...allTracks, ...libraryTracks].map((t) => [t.path, t]));
  syncPlayingLibraryTrack();
  cachedLibDupGroups = null;
  lastLibRefreshMs = performance.now();
  watchLibraryFolder();
  syncPlaylistSort();
  // All Tracks above already shows the count, and without it the line always fits
  renderSidebar({ trackCount: allTracks.length, collections: libCollections, root, stats: totalsOf(allTracks, "") });
  syncMiniHeart();
  renderLibraryList();
}

const recordPlace = () => navHistory.record({ tab: currentTab, ...(currentTab === "library" ? currentPlace() : { dir: "", playlistId: null, allTracks: false }) });

/** Shows a place of the Library. `isNew`: false for Back and Forward, which move in the history themselves. */
async function openLibraryPlace(place: LibraryPlace, isNew = true) {
  const isRoot = !place.playlistId && (place.allTracks || !place.dir || dirKey(place.dir) === dirKey(libRoot()));
  setOpenPlaylist(place.playlistId);
  isAllTracks = isRoot;
  libCurrentDir = isRoot || place.playlistId ? libRoot() : place.dir;
  libSearchInput.value = "";
  selectedLibPaths.clear();
  lastClickedLibIdx = null;
  libScroll.scrollTop = 0;
  renderSidebar();
  if (currentTab !== "library") return switchTab("library", isNew);
  if (isNew) recordPlace();
  await refreshLibrary();
}
const openLibFolder = (dir: string) => openLibraryPlace({ dir, playlistId: null, allTracks: false });

/** The library folder is another one now: old places have no meaning. */
async function showNewRoot() {
  navHistory.reset();
  setOpenPlaylist(null);
  isAllTracks = true;
  recordPlace();
  await refreshLibrary();
}

const placeOf = (target: SideTarget): LibraryPlace =>
  target.kind === "all" ? ALL_TRACKS : { dir: target.kind === "disk" ? target.folder.path : "", playlistId: target.kind === "list" ? target.list.id : null, allTracks: false };
const nameOf = (target: SideTarget) => (target.kind === "all" ? "All Tracks" : target.kind === "list" ? target.list.name : target.folder.name);
const isOpenPlace = (place: LibraryPlace) =>
  currentTab === "library" && place.allTracks === isAllTracks && place.playlistId === (openPlaylist()?.id ?? null) && dirKey(place.dir) === dirKey(currentPlace().dir);

/** Play and Shuffle of a whole place. */
async function playPlace(target: SideTarget, isShuffled: boolean) {
  const place = placeOf(target);
  const tracks = isOpenPlace(place) ? tracksToPlay() : await tracksOfPlace(place);
  if (tracks.length === 0) {
    showToast(`There is nothing to play in "${nameOf(target)}"`, { type: "info" });
    return;
  }
  libMoveSeq++;
  setShuffle(isShuffled);
  const first = isShuffled ? tracks[Math.floor(Math.random() * tracks.length)] : tracks[0];
  playQueue.start(first, tracks);
  playQueue.setContextLabel(nameOf(target));
  playedFrom = place;
  await startFromQueue(first);
}

/** The open place as the sidebar would give it. */
function openTarget(): SideTarget {
  const list = openPlaylist();
  if (list) return { kind: "list", list };
  if (isAllTracks) return { kind: "all" };
  return { kind: "disk", folder: libOpenFolder ?? { path: libCurrentDir, name: nameOfDir(libCurrentDir), trackCount: 0, modifiedMs: 0, kind: "folder", coverPaths: [] } };
}

/** Menu of a place. `insideId`: the folder kept by Phazmo whose card was clicked. */
function openPlaceMenu(e: MouseEvent, target: SideTarget, insideId?: string) {
  e.preventDefault();
  e.stopPropagation();
  const disk = target.kind === "disk" ? target.folder : null;
  const list = target.kind === "list" ? target.list : null;
  const own = list && list.id !== FAVORITES_ID ? list : null;
  const isGone = disk !== null && disk.modifiedMs < 0;
  const addAll = async () => {
    const tracks = await tracksOfPlace(placeOf(target));
    if (tracks.length > 0) addUpNext(tracks, false);
    else showToast(`There is nothing to play in "${nameOf(target)}"`, { type: "info" });
  };
  openMenu(e, [
    ...(isGone ? [] : [
      { label: "Play", run: () => { playPlace(target, false); } },
      { label: "Shuffle", run: () => { playPlace(target, true); } },
      { label: "Add to Up Next", run: addAll },
    ]),
    ...(disk && !isGone ? [{ label: "Add to Folder…", run: () => askForPlaylist([], [disk.path]) }] : []),
    ...(list ? [{ label: "Add to Folder…", disabled: list.tracks.length + list.collections.length === 0, run: () => askForPlaylist(list.tracks, list.collections) }] : []),
    ...(disk && insideId ? [{ label: "Remove from Folder", run: () => { removeCollection(insideId, disk.path); } }] : []),
    ...(own || (disk && !isGone) ? [
      { sep: true as const },
      { label: "Change Picture…", run: () => { changePicture(target); } },
      ...(own?.picture || disk?.picture?.isChosen ? [{ label: "Remove Picture", run: () => { setPicture(target, null); } }] : []),
      ...(own ? [{ label: "Folder Color", colors: FOLDER_COLORS, current: folderColor(own.id), pick: (color: string) => setFolderColor(own.id, color) }] : []),
    ] : []),
    ...(own ? [{ sep: true as const }, { label: "Rename", run: () => askForNewName(own) }, { label: "Delete", danger: true, run: () => { deleteFolder(own); } }] : []),
    ...(list || isGone ? [] : [{ sep: true as const }, { label: "Reveal in Explorer", run: () => revealFolder(disk?.path ?? null) }]),
  ]);
}

function setFolderColor(id: string, color: string) {
  saveFolderColor(id, color);
  renderSidebar();
  if (id === openPlaylist()?.id) renderPlaceHeader();
}

async function changePicture(target: SideTarget) {
  const image = await open({ multiple: false, filters: [{ name: "Picture", extensions: ["jpg", "jpeg", "png", "webp"] }] });
  if (typeof image === "string" && image) await setPicture(target, image);
}

/** Without `image` the picture chosen before is taken off. */
async function setPicture(target: SideTarget, image: string | null) {
  try {
    if (target.kind === "list") await setFolderPicture(target.list, image);
    else if (target.kind === "disk") {
      await invoke("set_folder_picture", { dir: target.folder.path, image });
      await refreshLibrary();
    }
  } catch (err) {
    showToast(`The picture was not changed: ${friendlyError(err).text}`, { type: "error" });
  }
}

/** A folder is shown marked in its parent; the library folder itself is opened. */
function revealFolder(dir: string | null) {
  const opened = dir ? invoke("reveal_in_explorer", { path: dir }) : invoke("open_folder", { path: libRoot() });
  opened.catch((err) => showToast(`Could not open the folder: ${friendlyError(err).text}`, { type: "error" }));
}

/** Right click beside the tracks. */
function openLibraryMenu(e: MouseEvent) {
  if (textBoxOf(e.target)) return;
  e.preventDefault();
  e.stopPropagation();
  const at = { clientX: e.clientX, clientY: e.clientY };
  const sorts = (): MenuEntry[] => [...libSortSelect.options].map((o) => ({
    label: o.text, isOn: o.value === libSortBy, run: () => setLibrarySort(o.value as LibrarySort),
  }));
  openMenu(at, [
    { label: "New Folder", run: askForNewFolder },
    { label: "Select All", disabled: libTracksInView.length === 0, run: selectAllTracks },
    { label: "Sort…", run: () => openMenu(at, sorts()) },
    { label: "Refresh", run: () => { refreshLibrary(); } },
    { sep: true },
    { label: "Open in Explorer", run: () => revealFolder(isAllTracks || openPlaylist() ? null : libCurrentDir) },
  ]);
}

/** Playlists that are gone and folders outside of the library are skipped. */
const isPlaceValid = (place: NavPlace) =>
  place.playlistId ? folderById(place.playlistId) !== null : place.tab !== "library" || place.allTracks || isInsideRoot(place.dir, libRoot());

async function goThroughHistory(delta: -1 | 1, isOnlyLibrary = false) {
  const place = navHistory.step(delta, (p) => isPlaceValid(p) && (!isOnlyLibrary || p.tab === "library"));
  if (place) return place.tab === "library" ? openLibraryPlace(place, false) : switchTab(place.tab, false);
  if (delta > 0 || currentTab !== "library" || isAllTracks) return;
  // Opened straight from the Downloader: one folder up, and never out of the library
  const parent = openPlaylist() ? null : parentInsideRoot(libCurrentDir, libRoot());
  await openLibraryPlace(parent ? { dir: parent, playlistId: null, allTracks: false } : ALL_TRACKS);
}

let lastLibRefreshMs = -Infinity;

/** Windows reports changes only for the folder that is on screen. */
function watchLibraryFolder() {
  invoke("watch_library", { dir: currentTab === "library" ? libCurrentDir || libRoot() : null, recursive: isAllTracks || openPlaylist() !== null || libSubfolders }).catch(() => {});
}

/** Name for a playlist file made from the open place. */
const libFolderName = () => sanitizeFilenameClient(isAllTracks ? nameOfDir(libRoot()) : placeName()) || "Phazmo";

/** The folders from the Library folder down to `dir`, or from the drive when it lies elsewhere. */
function crumbsOf(dir: string, root: string): { name: string; path: string }[] {
  const clean = (p: string) => p.replace(/\//g, "\\").replace(/\\+$/, "");
  const [here, top] = [clean(dir), clean(root)];
  const isInside = top !== "" && `${here}\\`.toLowerCase().startsWith(`${top}\\`.toLowerCase());
  const base = isInside ? here.slice(0, top.length) : /^(?:\\\\[^\\]+\\[^\\]+|[a-z]:)/i.exec(here)?.[0] ?? "";
  const crumbs = base ? [{ name: isInside ? base.split("\\").pop() || base : base, path: /^[a-z]:$/i.test(base) ? `${base}\\` : base }] : [];
  let path = base;
  for (const name of here.slice(base.length).split("\\").filter(Boolean)) {
    path = path ? `${path}\\${name}` : name;
    crumbs.push({ name, path });
  }
  return crumbs;
}

// ============================================================
// SET ARCHITECT (DJ Tools)
// ============================================================
/** The transition that plays now. */
let audition: { key: string; stop: () => void; setVolume: (gain: number) => void } | null = null;
let auditionSeq = 0;
const AUDITION_FADE_SEC = 4;
const AUDITION_TOTAL_SEC = 8;

const once = (el: HTMLAudioElement, event: string) => new Promise<void>((resolve, reject) => {
  const timer = window.setTimeout(() => reject(new Error("The audio did not load in time")), 15_000);
  el.addEventListener(event, () => { clearTimeout(timer); resolve(); }, { once: true });
  el.addEventListener("error", () => { clearTimeout(timer); reject(new Error("The audio cannot be played")); }, { once: true });
});

/** The end of `a` alone for 4 s, then 4 s of crossfade into the start of `b`. Silence at the edges is left out. */
async function playAudition(a: LibraryTrack, b: LibraryTrack, onChange: () => void) {
  const key = `${a.path}|${b.path}`;
  const isStop = audition?.key === key;
  audition?.stop();
  if (isStop) return;
  pauseAllOtherPlayers("audition");
  const seq = ++auditionSeq;
  const timers: number[] = [];
  const cleanUps: (() => void)[] = [];
  let isStopped = false;
  const players: HTMLAudioElement[] = [];
  const mine = {
    key,
    stop: () => {
      if (isStopped) return;
      isStopped = true;
      timers.forEach((t) => clearTimeout(t));
      cleanUps.forEach((run) => run());
      if (audition === mine) audition = null;
      restAudioGraph();
      onChange();
    },
    setVolume: (gain: number) => players.forEach((el) => { el.volume = gain; }),
  };
  audition = mine;
  onChange();
  try {
    const { ctx, analyser } = openAudioGraph();
    const open = async (item: LibraryTrack, fromEnd: boolean) => {
      const loud = invoke<number[]>("compute_waveform_peaks", { path: item.path, trackId: null }).catch(() => [] as number[]);
      const el = createStreamedAudio(item);
      el.volume = Math.pow(globalVolume, 2.2);
      const src = ctx.createMediaElementSource(el);
      const gain = ctx.createGain();
      src.connect(gain).connect(analyser);
      players.push(el);
      cleanUps.push(() => { el.pause(); src.disconnect(); gain.disconnect(); el.removeAttribute("src"); el.load(); });
      await once(el, "loadedmetadata");
      const total = Number.isFinite(el.duration) ? el.duration : item.durationSec;
      const part = withoutSilence(await loud, total) ?? { start: 0, end: total };
      const from = fromEnd ? Math.max(0, part.end - AUDITION_TOTAL_SEC) : part.start;
      const ready = once(el, "canplay");
      el.currentTime = from;
      if (el.seeking || el.readyState < 3) await ready;
      else ready.catch(() => {});
      return { el, gain: gain.gain, length: (fromEnd ? part.end : total) - from };
    };
    const [out, into] = await Promise.all([open(a, true), open(b, false)]);
    if (isStopped || seq !== auditionSeq) return;
    const fade = Math.max(0.2, Math.min(AUDITION_FADE_SEC, out.length / 2, into.length));
    const solo = Math.max(0, out.length - fade);
    into.gain.value = 0;
    await out.el.play();
    if (isStopped) return;
    const start = ctx.currentTime + solo;
    // Equal power, so the middle of the transition is not quieter
    const curve = (f: (x: number) => number) => Float32Array.from({ length: 65 }, (_, i) => f((i / 64) * (Math.PI / 2)));
    out.gain.setValueCurveAtTime(curve(Math.cos), start, fade);
    into.gain.setValueCurveAtTime(curve(Math.sin), start, fade);
    into.gain.setTargetAtTime(0, start + fade + 0.02, 0.06);
    timers.push(window.setTimeout(() => { into.el.play().catch(() => mine.stop()); }, solo * 1000));
    timers.push(window.setTimeout(mine.stop, (solo + fade + 0.3) * 1000));
  } catch (err) {
    if (!isStopped) showToast(`Audition failed: ${friendlyError(err).text}`, { type: "error", key: "audition" });
    mine.stop();
  }
}

const setModal = $<HTMLDivElement>("set-modal");
const setSub = $<HTMLDivElement>("set-sub");
const setProfilesEl = $<HTMLDivElement>("set-profiles");
const setListEl = $<HTMLDivElement>("set-list");
const MAX_SET_TRACKS = 1000;
const SET_PROFILE_KEY = "phazmo_set_profile";
let setProfile: SetProfile = SET_PROFILES.find((p) => p.id === localStorage.getItem(SET_PROFILE_KEY))?.id ?? "warmup";
let setSource: LibraryTrack[] = [];
let setOrder: LibraryTrack[] = [];

function closeSetArchitect() {
  audition?.stop();
  hide(setModal);
}

function openSetArchitect() {
  setSource = getBatchTargetTracks();
  if (setSource.length < 2 || setSource.length > MAX_SET_TRACKS) {
    showToast(setSource.length < 2 ? "Auto-Flow needs at least two tracks" : `Auto-Flow takes up to ${MAX_SET_TRACKS} tracks. Select some of them first`, { type: "warn", key: "auto-flow" });
    return;
  }
  arrangeSet();
  setModal.classList.remove("hidden");
}

function arrangeSet() {
  audition?.stop();
  setOrder = buildSet(setSource, setProfile);
  const { harmonic, known, maxTempoPercent } = summarizeSet(setOrder);
  const unknown = setOrder.filter((t) => !t.bpm && !camelotOf(t)).length;
  setSub.textContent = [
    `${setOrder.length} tracks`,
    ...(known > 0 ? [`${harmonic} of ${known} transitions in key`] : []),
    ...(maxTempoPercent !== null ? [`biggest tempo change ${maxTempoPercent.toFixed(1)}%`] : []),
    ...(unknown > 0 ? [`${unknown} without BPM & key at the end`] : []),
  ].join(" · ");
  setProfilesEl.querySelectorAll<HTMLButtonElement>("button").forEach((b) => {
    b.classList.toggle("active", b.dataset.profile === setProfile);
    b.setAttribute("aria-pressed", String(b.dataset.profile === setProfile));
  });
  setListEl.replaceChildren(...setOrder.flatMap((t, i) => (i === 0 ? [buildSetTrack(t, i)] : [buildSetStep(setOrder[i - 1], t), buildSetTrack(t, i)])));
  setListEl.scrollTop = 0;
}

function buildSetTrack(t: LibraryTrack, i: number): HTMLElement {
  const row = document.createElement("div");
  row.className = "set-track";
  const cell = (className: string, text: string) => {
    const el = document.createElement("span");
    el.className = className;
    el.textContent = text;
    return el;
  };
  const meta = cell("lib-item-meta", "");
  meta.append(cell("lib-item-title", t.title), cell("lib-item-sub", t.artist));
  row.append(cell("set-track-num", String(i + 1)), meta, t.bpm ? createBpmPill(t.bpm) : cell("set-track-none", "—"), t.initialKey ? createKeyPill(t.initialKey) : cell("set-track-none", "—"));
  return row;
}

function buildSetStep(a: LibraryTrack, b: LibraryTrack): HTMLElement {
  const row = document.createElement("div");
  row.className = "set-step";
  const tempo = a.bpm && b.bpm ? matchTempo(a.bpm, b.bpm) : null;
  const steps = keySteps(a.initialKey, b.initialKey);
  const isClash = steps !== null && steps > 1;
  row.classList.toggle("is-rough", tempo !== null && Math.abs(tempo.percent) > 6);
  row.classList.toggle("is-clash", isClash);
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "text-btn";
  const key = `${a.path}|${b.path}`;
  const sync = () => {
    const isActive = audition?.key === key;
    btn.textContent = isActive ? "■ Stop" : "⇄ Audition";
    btn.classList.toggle("active", isActive);
  };
  btn.addEventListener("click", () => playAudition(a, b, sync));
  sync();
  const note = document.createElement("span");
  note.textContent = mixNote(tempo, keyRelation(camelotOf(a), camelotOf(b)));
  row.append(btn, note);
  if (isClash) {
    const clash = document.createElement("span");
    clash.className = "set-clash";
    clash.textContent = "keys clash";
    setDetails(clash, `${camelotOf(a)} and ${camelotOf(b)} are ${steps} steps apart on the Camelot wheel`);
    row.append(clash);
  }
  return row;
}

/** Saves a playlist of these tracks in this order. With DJ Tools, Rekordbox also gets the beat grid and hot cues. */
async function exportPlaylist(chosen: LibraryTrack[], name: string) {
  const dest = await save({
    defaultPath: `${name}.m3u8`,
    filters: [
      { name: "M3U8 Playlist (Serato, Traktor, Players)", extensions: ["m3u8"] },
      { name: "Rekordbox XML", extensions: ["xml"] },
    ],
  });
  if (!dest) return;
  try {
    const fmt = dest.toLowerCase().endsWith(".xml") ? "rekordbox" : "m3u8";
    const isDj = chkDjTools.checked && fmt === "rekordbox";
    const byPath = <T,>(known: Map<string, T>) =>
      isDj ? Object.fromEntries(chosen.flatMap((t) => { const v = known.get(cuePathKey(t.path)); return v === undefined ? [] : [[t.path, v]]; })) : null;
    const cues = byPath(hotCues);
    const n = await invoke<number>("export_library_playlist", {
      destPath: dest, format: fmt, tracks: chosen, includeBeatgrid: isDj, cues, firstBeats: byPath(firstBeats),
    });
    const withCues = Object.keys(cues ?? {}).length;
    showToast(`Exported ${n} ${n === 1 ? "track" : "tracks"} (${fmt === "rekordbox" ? "Rekordbox XML" : "M3U8"})${withCues > 0 ? ` · hot cues of ${withCues}` : ""}`, { type: "ok" });
  } catch (err) {
    showToast(`Export failed: ${friendlyError(err).text}`, { type: "error" });
  }
}

function bindSetArchitect() {
  for (const { id, label } of SET_PROFILES) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "filter-pill";
    b.dataset.profile = id;
    b.textContent = label;
    b.addEventListener("click", () => {
      setProfile = id;
      localStorage.setItem(SET_PROFILE_KEY, id);
      arrangeSet();
    });
    setProfilesEl.appendChild(b);
  }
  btnBulkFlow.addEventListener("click", openSetArchitect);
  $<HTMLButtonElement>("btn-auto-flow").addEventListener("click", openSetArchitect);
  $<HTMLButtonElement>("btn-set-close").addEventListener("click", closeSetArchitect);
  setModal.addEventListener("click", (e) => { if (e.target === setModal) closeSetArchitect(); });
  $<HTMLButtonElement>("btn-set-usb").addEventListener("click", () => { audition?.stop(); openUsbCopy(setOrder); });
  $<HTMLButtonElement>("btn-set-export").addEventListener("click", () => {
    audition?.stop();
    exportPlaylist(setOrder, `${libFolderName()} - ${SET_PROFILES.find((p) => p.id === setProfile)!.label}`);
  });
}

type LibLayout = "comfortable" | "compact" | "table" | "grid";
const LIB_LAYOUTS: LibLayout[] = ["comfortable", "compact", "table", "grid"];
let libLayout: LibLayout = "comfortable";

/** How the Library list looks: the height of the rows, a table or a grid of covers. */
function bindLibDensity() {
  const DENSITY_KEY = "phazmo_lib_density";
  const buttons = [...document.querySelectorAll<HTMLButtonElement>("#lib-density button")];
  const apply = (density: LibLayout) => {
    libLayout = density;
    LIB_LAYOUTS.forEach((name) => libListEl.classList.toggle(`is-${name}`, name === density));
    tileSizeWrap.classList.toggle("hidden", density !== "grid");
    buttons.forEach((b) => {
      b.classList.toggle("active", b.dataset.density === density);
      b.setAttribute("aria-pressed", String(b.dataset.density === density));
    });
  };
  const TILE_KEY = "phazmo_grid_tile";
  const tileSizeWrap = $<HTMLLabelElement>("lib-tile-size-wrap");
  const tileSize = $<HTMLInputElement>("lib-tile-size");
  const applyTileSize = () => {
    const [min, max, now] = [tileSize.min, tileSize.max, tileSize.value].map(Number);
    libListEl.style.setProperty("--grid-tile-size", `${now}px`);
    if (libLayout === "grid") relayLibWindow();
    tileSize.style.setProperty("--vol-pct", `${((now - min) / (max - min)) * 100}%`);
    tileSize.setAttribute("aria-valuetext", `${now} px`);
  };
  tileSize.value = localStorage.getItem(TILE_KEY) ?? tileSize.value; // the slider keeps it between its ends
  applyTileSize();
  tileSize.addEventListener("input", () => {
    localStorage.setItem(TILE_KEY, tileSize.value);
    applyTileSize();
  });
  apply(LIB_LAYOUTS.find((name) => name === localStorage.getItem(DENSITY_KEY)) ?? "comfortable");
  buttons.forEach((b) => b.addEventListener("click", () => {
    localStorage.setItem(DENSITY_KEY, b.dataset.density!);
    apply(b.dataset.density as LibLayout);
    renderLibraryList();
  }));

  // Each of these changes the layout again, so they wait for the next frame
  const onResize = (el: HTMLElement, run: () => void) => new ResizeObserver(() => requestAnimationFrame(run)).observe(el);
  let listWidth = 0;
  onResize(libListEl, () => {
    if (libListEl.clientWidth === listWidth) return; // Only the number of tracks has changed
    listWidth = libListEl.clientWidth;
    syncFolderColumns();
    if (listWidth > 0) relayLibWindow();
  });
  onResize(libScroll, queueLibWindow);
  // The duplicates bar stands right under the controls, which may take two lines
  const controls = $<HTMLDivElement>("lib-controls-bar");
  onResize(controls, () => document.body.style.setProperty("--lib-controls-h", `${controls.offsetHeight}px`));
  // The lyrics panel keeps clear of the bulk bar, which may take two lines
  onResize(libBulkBar, () => document.body.style.setProperty("--lib-bulk-h", `${libBulkBar.offsetHeight}px`));
}

async function refreshCoreDeps() {
  try {
    const info = await invoke<CoreDepsInfo>("get_core_dependencies");
    depYtdlpVer.textContent = info.ytdlpVersion ? `v${info.ytdlpVersion}` : "not installed";
    depFfmpegVer.textContent = info.ffmpegVersion ? `v${info.ffmpegVersion}` : "missing";
    depFfmpegState.textContent = info.ffmpegVersion ? "Ready" : "Missing";
  } catch {}
}

/** `isNew`: false for Back and Forward, which move in the history themselves. */
async function switchTab(tab: "home" | "library" | "settings", isNew = true) {
  closeListening();
  toggleFilterMenu(false);
  currentTab = tab;
  if (isNew) recordPlace();
  setAsciiStage(tab === "home");
  viewHome.classList.toggle("hidden", tab !== "home");
  viewLibrary.classList.toggle("hidden", tab !== "library");
  viewSettings.classList.toggle("hidden", tab !== "settings");
  navHome.classList.toggle("active", tab === "home");
  navLibrary.classList.toggle("active", tab === "library");
  navSettings.classList.toggle("active", tab === "settings");
  placeToasts();
  if (tab === "library") await refreshLibrary();
  else {
    watchLibraryFolder();
    document.body.classList.remove("has-lib-bulk");
  }
  if (tab === "settings") {
    syncTemplateExample();
    refreshCoreDeps();
  }
}

async function refreshFfmpegStatus() {
  const st = await invoke<FfmpegStatus>("check_ffmpeg");
  ffmpegAvailable = st.available;
  ffmpegBanner.classList.toggle("hidden", st.available);
  updateDownloadButton();
}

/** What the queue module calls back into the app for. */
const queueHost: QueueHost = {
  concurrency: () => Number(rangeConcurrency.value || config?.concurrency || 4),
  writesPlaylistFile: () => chkPlaylistFile.checked,
  fileNameFor: applyFilenameTemplate,
  onStart: () => {
    setTaskbarProgress(ProgressBarStatus.Normal, 0);
    syncAnalyzeWithQueue();
  },
  onProgress: scheduleProgress,
  onBatchEnd: () => {
    showProgress();
    scheduleProgress(); // the rows and the drawer
  },
  onFailed: () => { taskbarFailed = true; },
  onSaved: (paths) => {
    keepCuesOfSaved(paths);
    analyzeDownloaded(paths);
    refreshLibrary(); // also on other tabs, for the number next to "Library"
  },
  onIdle: () => {
    syncAnalyzeWithQueue();
    isDownloading = false;
    updateDownloadButton();
    finishTaskbarProgress();
  },
  onFinished: (error, onlyCanceled) => {
    syncAnalyzeWithQueue();
    // An open playlist track shows only its own result
    const isElsewhere = isPlaylistTrackOpen() && !isDownloading;
    isDownloading = false;
    finishTaskbarProgress();
    if (isElsewhere) {
      updateDownloadButton();
    } else if (error) {
      triggerExportErrorState(error);
    } else if (onlyCanceled) {
      exportButtonState = "idle";
      updateDownloadButton();
    } else {
      triggerExportSuccessPop();
    }
  },
  showToast, playLibraryTrack, canPickSource, matchSpecOf, matchLengthOf, pickedMatch, useSourceForTrack, replaceFileAudio, openSourcePicker,
};

const isTextField = (el: Element | null) =>
  el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement ||
  (el instanceof HTMLInputElement && !["checkbox", "range", "button"].includes(el.type));

const isShown = (el: Element) => !el.classList.contains("hidden");
const hide = (el: Element) => el.classList.add("hidden");
const isDialogOpen = () => document.querySelector(".spek-modal:not(.hidden)") !== null;
const isModalOpen = () => isDialogOpen() || isListeningOpen();

/** Short text with one button that leads out of an empty list. */
function createEmptyState(text: string, button: string, run: () => void): HTMLDivElement {
  const el = document.createElement("div");
  el.className = "lib-empty";
  const btn = document.createElement("button");
  btn.type = "button"; btn.className = "btn-sec btn-xs"; btn.textContent = button;
  btn.addEventListener("click", run);
  el.append(text, btn);
  return el;
}

function pickFormat(format: AudioFormat, quality: AudioQuality) {
  selectedFormat = format;
  selectQuality.value = quality;
  syncFormatButtonsUI();
  return persistConfig();
}

/** Fills the settings and the export panel from the saved configuration. */
function showSettings() {
  folderInput.value = config.outputDir;
  selectedFormat = config.format;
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
  chkAnalyzeAfter.checked = config.analyzeAfterDownload === true;
  const bpmRange = config.bpmRange || "88-176";
  if (![...selectBpmRange.options].some((o) => o.value === bpmRange)) selectBpmRange.add(new Option(bpmRange.replace("-", " to "), bpmRange));
  selectBpmRange.value = bpmRange;
  selectKeyTag.value = config.keyTag || "Am";
  chkSponsorblock.checked = config.sponsorblockEnabled === true;
  chkWavMarkers.checked = config.embedWavMarkers === true;
  chkDjTools.checked = config.djTools === true;
  document.body.classList.toggle("dj-tools", chkDjTools.checked);
  syncWatched();
  btnWinClose.setAttribute("aria-label", chkMinimizeTray.checked ? "Hide to system tray" : "Close");
  chkSkipDups.checked = config.skipDuplicates;
  chkSubfolder.checked = config.createPlaylistSubfolder;
  chkPlaylistFile.checked = config.playlistFile !== false;
  chkSyncOnStart.checked = config.syncOnStart === true;
  chkRememberMatches.checked = config.rememberMatches !== false;
  chkPasteTracklist.checked = config.pasteTracklist === true;
  rangeConcurrency.value = String(config.concurrency);
  concurrencyVal.textContent = String(config.concurrency);
  selectEncodingSpeed.value = config.encodingSpeed || "balanced";
}

/** A browser that is not in the list is added: the setting is saved from this list. */
function showCookiesBrowser(id: string) {
  if (id && ![...selectYtCookies.options].some((o) => o.value === id)) selectYtCookies.add(new Option(id, id));
  selectYtCookies.value = id;
}

/** Browsers found on this computer, for the YouTube cookies setting. The fixed list stays when none is found. */
async function listBrowsers() {
  try {
    const browsers = await invoke<{ id: string; label: string }[]>("detect_installed_browsers");
    if (Array.isArray(browsers) && browsers.length > 0) {
      const chosen = selectYtCookies.value;
      selectYtCookies.innerHTML = "";
      const offOpt = document.createElement("option");
      offOpt.value = "";
      offOpt.textContent = "Off (Default)";
      selectYtCookies.appendChild(offOpt);
      for (const b of browsers) {
        const opt = document.createElement("option");
        opt.value = b.id;
        // Newer Chrome, Edge and Brave encrypt cookies so that yt-dlp usually cannot read them
        const note = b.id.startsWith("firefox") ? " · Recommended" : ["chrome", "edge", "brave"].includes(b.id) ? " · May not work" : "";
        opt.textContent = b.label + note;
        selectYtCookies.appendChild(opt);
      }
      showCookiesBrowser(chosen);
      syncCustomSelects();
    }
  } catch {
    // Keep static fallback list if browser detection fails
  }
}

/** Own title bar: minimize, maximize, close and double click. */
async function bindWindowFrame(appWindow: ReturnType<typeof getCurrentWindow>) {
  const syncMaximizeUI = async () => {
    try {
      const isMax = await appWindow.isMaximized();
      document.body.classList.toggle("win-maximized", isMax);
      winIconMax.classList.toggle("hidden", isMax);
      winIconRestore.classList.toggle("hidden", !isMax);
      btnWinMax.setAttribute("aria-label", isMax ? "Restore" : "Maximize");
    } catch {}
  };
  btnWinMin.addEventListener("click", () => appWindow.minimize());
  btnWinMax.addEventListener("click", async () => {
    await appWindow.toggleMaximize();
    await syncMaximizeUI();
  });
  // Tauri's own script for drag regions listens on `document`. It maximizes on the second press, and on the first one
  // hands the mouse to Windows, which may keep the second press for itself. So the presses are handled before it.
  const DRAG_START_PX = 4;
  document.body.addEventListener("mousedown", (e) => {
    const target = e.target as HTMLElement;
    const isDragRegion = target.hasAttribute("data-tauri-drag-region");
    if (e.button !== 0 || !(isDragRegion || (target.closest(".studio-header") && !target.closest("button, input, nav")))) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.detail % 2 === 0) {
      appWindow.toggleMaximize().then(syncMaximizeUI).catch(() => {});
      return;
    }
    if (!isDragRegion) return;
    const press = new AbortController();
    window.addEventListener("mouseup", () => press.abort(), { capture: true, signal: press.signal });
    window.addEventListener("mousemove", (move) => {
      const isHeld = (move.buttons & 1) === 1;
      if (isHeld && Math.hypot(move.screenX - e.screenX, move.screenY - e.screenY) < DRAG_START_PX) return;
      press.abort();
      if (isHeld) appWindow.startDragging().catch(() => {});
    }, { capture: true, signal: press.signal });
  });
  let resizeDebounceTimer: number | undefined;
  await optional("window size", appWindow.onResized(() => {
    window.clearTimeout(resizeDebounceTimer);
    resizeDebounceTimer = window.setTimeout(() => {
      syncMaximizeUI();
      if (waveformBars.length > 0) drawWaveform();
    }, 90);
  }));
  if (typeof ResizeObserver !== "undefined") {
    const waveRo = new ResizeObserver(() => {
      if (waveformBars.length > 0) drawWaveform();
    });
    waveRo.observe(waveformWrap);
  }
  await optional("window state", listen<boolean>("window-shown", (e) => {
    isWindowShown = e.payload;
    setWindowShown(isWindowShown);
    if (isWindowShown && isDeckPlaying()) startPlayheadLoop();
  }));
  await syncMaximizeUI();
  btnWinClose.addEventListener("click", () => appWindow.close());
}

/** Commands of the palette; `words` is what the user typed, without accents. */
function paletteCommands(words: string[]): PaletteCommand[] {
  const activeTrack = getActiveDeckTrack();
  const actions: PaletteCommand[] = [];
  if (activeTrack) {
    actions.push(
      { group: "Deck", label: `${isLocalDeck() ? "Export" : "Download"} "${activeTrack.title}"`, kbd: "Ctrl Enter", run: () => btnDownload.click() },
      { group: "Deck", label: "Toggle Loop Selection", kbd: "L", run: () => btnTrimLoop.click() },
      { group: "Deck", label: "Trim Silence", run: () => btnAutoTrim.click() },
    );
    if (chkDjTools.checked) actions.push({ group: "Deck", label: "Prepare WAV Slice", run: prepareSlice });
    if (canHaveChapters(activeTrack)) actions.push({ group: "Deck", label: "Chapters & Split Set", run: openChapters });
    if (!btnSwitchSource.classList.contains("hidden")) {
      actions.push({ group: "Deck", label: "Switch YouTube Audio Source", run: () => btnSwitchSource.click() });
    }
  }
  actions.push(
    { group: "Navigation", label: "Go to Downloader", run: () => switchTab("home") },
    { group: "Navigation", label: "Go to Library", run: () => switchTab("library") },
    { group: "Navigation", label: "Go to Settings", run: () => switchTab("settings") },
    { group: "Navigation", label: "Go to All Tracks", run: () => openLibraryPlace(ALL_TRACKS) },
    ...[folderById(FAVORITES_ID)!, ...userFolders()].map((p) => ({
      group: "Navigation", label: `Go to ${p.name}`, run: () => openLibraryPlace({ dir: "", playlistId: p.id, allTracks: false }),
    })),
    { group: "Library", label: "New Folder", run: askForNewFolder },
    { group: "Help", label: "Keyboard Shortcuts", kbd: "?", run: openShortcuts },
    { group: "Format", label: "Switch Format → M4A (Recommended)", run: () => pickFormat("m4a", "best") },
    { group: "Format", label: "Switch Format → MP3 320k", run: () => pickFormat("mp3", "320") },
    { group: "Format", label: "Switch Format → FLAC Lossless", run: () => pickFormat("flac", "best") },
    { group: "Format", label: "Switch Format → OPUS Original", run: () => pickFormat("opus", "best") },
    { group: "Format", label: "Switch Format → WAV 24-bit (DAW)", run: () => pickFormat("wav", "best") },
    { group: "Audio", label: "Toggle Same Volume for All Songs (-14 LUFS)", run: () => { chkNormalize.checked = !chkNormalize.checked; chkNormalizeSettings.checked = chkNormalize.checked; updateEstimatedFileSize(); persistConfig(); showToast(`Same volume for all songs: ${chkNormalize.checked ? "ON" : "OFF"}`, { key: "normalize" }); } },
    { group: "Library", label: "Phazmo Beam: Send to Phone (Wi-Fi)", run: () => { switchTab("library"); btnBeamLib.click(); } },
    { group: "Library", label: "Export Library Playlist (.m3u8 / Rekordbox XML)", run: () => { switchTab("library"); btnExportPlaylist.click(); } },
    ...(chkDjTools.checked ? [{ group: "Library", label: "Auto-Flow: Build a DJ Set", run: async () => { await switchTab("library"); openSetArchitect(); } }] : []),
    ...(playingLibPath ? [{ group: "Player", label: "Listening Mode", kbd: "F", run: () => openListening() }] : []),
    ...(playingLibPath ? [{ group: "Player", label: "Listening Mode: Full Screen", run: toggleListeningFullscreen }] : []),
    ...(playingLibPath ? [{ group: "Player", label: "Up Next", run: toggleUpNext }] : []),
    ...(playingLibPath ? [{ group: "Player", label: "Lyrics Beside the List", kbd: "L", run: toggleLyrics }] : []),
    { group: "Sync", label: "Run Ghost Sync Now", run: () => { btnGhostSyncNow.click(); } },
    { group: "Library", label: "Open Batch Tag Tools", run: () => { switchTab("library"); openBatchTags(); } },
    { group: "Downloads", label: "Open Downloads", run: () => openQueueDrawer() },
  );
  for (const source of recentSources()) {
    actions.push({ group: "Recent", label: source.title, sub: source.sub, run: () => openPasted(source.url) });
  }
  const isMatch = (t: LibraryTrack) => {
    const text = foldText(`${t.title} — ${t.artist}`);
    return words.every((w) => text.includes(w));
  };
  for (const tr of allTracks.filter(isMatch).slice(0, 14)) {
    actions.push({
      group: "Tracks",
      label: tr.artist ? `${tr.title} — ${tr.artist}` : tr.title,
      sub: tr.ext.toUpperCase(),
      run: () => { switchTab("library"); playLibraryTrack(tr); },
    });
  }
  return actions;
}

/** A part that Phazmo can go on without: when it fails, the rest of the window still gets its buttons. */
async function optional(name: string, part: Promise<unknown>) {
  try {
    await part;
  } catch (err) {
    console.error(`Start: ${name}`, err);
    showToast(`A part of Phazmo did not start (${name}): ${friendlyError(err).text}`, { type: "error", key: `start:${name}`, durationMs: 15_000 });
  }
}

async function init() {
  config = await invoke<AppConfig>("get_config");
  showSettings();
  showCookiesBrowser(config.ytCookiesBrowser || "");
  listBrowsers(); // looks through the disk, and the window must not wait for it
  oauthInput.value = config.oauthToken;
  acoustidKeyInput.value = config.acoustidUserKey || "";
  syncFormatButtonsUI();
  enhanceCustomSelects();
  window.addEventListener("resize", placeToasts);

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
  await optional("window frame", bindWindowFrame(appWindow));

  btnBrowseLocal.addEventListener("click", async () => {
    const picked = await open({
      multiple: true,
      filters: [{ name: "Audio / Video", extensions: ["mp4", "mkv", "webm", "wav", "flac", "mp3", "m4a", "ogg", "opus"] }],
    });
    if (Array.isArray(picked) && picked.length > 0) {
      await loadLocalFilesToDeck(picked);
    }
  });

  document.querySelectorAll<HTMLElement>(".top-tabs, .bt-tabs").forEach(bindTabIndicator);
  bindLibDensity();
  bindSetArchitect();

  // Library filters, Tools & Sort
  const setFormatFilter = (ext: string) => {
    libFilterExt = ext;
    renderLibraryList();
  };
  libFilterPills().forEach((pill) => pill.addEventListener("click", () => setFormatFilter(pill.dataset.ext || "all")));
  chipExt.addEventListener("click", () => setFormatFilter("all"));
  btnLibFilter.addEventListener("click", () => toggleFilterMenu());
  document.addEventListener("pointerdown", (e) => {
    const target = e.target as Node;
    if (!libFilterPop.contains(target) && !btnLibFilter.contains(target)) toggleFilterMenu(false);
  });
  window.addEventListener("resize", () => toggleFilterMenu(false));
  const toggleSubfolders = () => {
    libSubfolders = !libSubfolders;
    localStorage.setItem("phazmo_lib_subfolders", libSubfolders ? "1" : "0");
    refreshLibrary();
  };
  btnLibSubfolders.addEventListener("click", toggleSubfolders);
  chipSubfolders.addEventListener("click", toggleSubfolders);
  const btnLibTools = $<HTMLButtonElement>("btn-lib-tools");
  const showTools = (isOpen: boolean) => {
    $("lib-tools").classList.toggle("hidden", !isOpen);
    btnLibTools.classList.toggle("is-open", isOpen);
    btnLibTools.setAttribute("aria-expanded", String(isOpen));
  };
  showTools(loadToolsOpen());
  btnLibTools.addEventListener("click", () => {
    const isOpen = !btnLibTools.classList.contains("is-open");
    saveToolsOpen(isOpen);
    showTools(isOpen);
  });
  libSortSelect.addEventListener("change", () => {
    libSortBy = libSortSelect.value as LibrarySort;
    renderLibraryList();
  });
  bindPlaylists({
    showToast,
    confirmDialog,
    onChange: (id) => {
      renderSidebar();
      syncMiniHeart();
      if (id === openPlaylist()?.id) refreshLibrary();
      else if (id === FAVORITES_ID) renderLibraryList();
    },
    onDelete: (wasOpen) => {
      if (wasOpen) openLibraryPlace(ALL_TRACKS);
      else renderSidebar();
    },
  });
  bindSidebar({
    open: (target) => { openLibraryPlace(placeOf(target)); },
    menu: openPlaceMenu,
    isActive: (target) => {
      const place = placeOf(target);
      if (target.kind === "disk") return !isAllTracks && !openPlaylist() && isInsideRoot(libCurrentDir, place.dir);
      return place.playlistId === (openPlaylist()?.id ?? null) && place.allTracks === isAllTracks;
    },
    countOf: countOfList,
    moveTracks,
    loadCover: coverOfPath,
    changeRoot: async () => {
      const dir = await open({ directory: true, defaultPath: libRoot() });
      if (typeof dir !== "string" || dir.length === 0) return;
      folderInput.value = dir;
      await persistConfig();
      await showNewRoot();
      showToast(`Library folder: ${dir}`);
    },
  });
  bindHeader({
    play: (isShuffled) => { playPlace(openTarget(), isShuffled); },
    menu: (e) => openPlaceMenu(e, openTarget()),
    back: () => { goThroughHistory(-1, true); },
    openDir: openLibFolder,
    loadCover: coverOfPath,
  });
  bindUpNext({
    queue: playQueue,
    isPlaying: () => libAudio !== null && !libAudio.paused,
    jump: jumpInQueue,
    onChange: renderUpNext,
  });
  $("lib-stage").addEventListener("contextmenu", (e) => openLibraryMenu(e as MouseEvent));
  bindContextMenus(() => showToast("Windows did not allow reading the clipboard. Press Ctrl+V", { type: "warn", key: "paste" }));
  btnMiniHeart.addEventListener("click", (e) => {
    e.stopPropagation(); // the names beside it lead to the track in the list
    if (playingLibPath) toggleFavorite(playingLibPath);
  });
  btnBulkPlaylist.addEventListener("click", () => askForPlaylist(tracksOnScreen(true).map((t) => t.path)));
  btnBulkUnlist.addEventListener("click", () => removeFromOpenPlaylist(tracksOnScreen(true).map((t) => t.path)));

  const COLORFUL_DECK_KEY = "phazmo_colorful_deck";
  const chkColorfulDeck = $<HTMLInputElement>("chk-colorful-deck");
  chkColorfulDeck.checked = localStorage.getItem(COLORFUL_DECK_KEY) === "1";
  const syncColorfulDeck = () => document.body.classList.toggle("colorful-deck", chkColorfulDeck.checked);
  syncColorfulDeck();
  chkColorfulDeck.addEventListener("change", () => {
    localStorage.setItem(COLORFUL_DECK_KEY, chkColorfulDeck.checked ? "1" : "0");
    syncColorfulDeck();
  });

  const COVER_ACCENTS_KEY = "phazmo_cover_accents";
  const chkCoverAccents = $<HTMLInputElement>("chk-cover-accents");
  chkCoverAccents.checked = localStorage.getItem(COVER_ACCENTS_KEY) !== "0";
  const syncCoverAccents = () => document.body.classList.toggle("plain-covers", !chkCoverAccents.checked);
  syncCoverAccents();
  chkCoverAccents.addEventListener("change", () => {
    localStorage.setItem(COVER_ACCENTS_KEY, chkCoverAccents.checked ? "1" : "0");
    syncCoverAccents();
  });

  // Template presets & live sync
  document.querySelectorAll<HTMLButtonElement>(".tpl-preset").forEach((btn) => {
    btn.addEventListener("click", async () => {
      templateInput.value = btn.dataset.tpl || "{title}";
      await persistConfig();
      if (resolved?.kind === "track" && resolved.tracks[0] && !filenameManuallyEdited) {
        filenameInput.value = applyFilenameTemplate(resolved.tracks[0]);
      }
      syncTemplateExample();
      showToast(`Template set: ${templateInput.value}`);
    });
  });
  templateInput.addEventListener("input", syncTemplateExample);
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
    updateEstimatedFileSize();
    await persistConfig();
  });
  chkNormalizeSettings.addEventListener("change", async () => {
    chkNormalize.checked = chkNormalizeSettings.checked;
    updateEstimatedFileSize();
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
  btnDeckSpek.addEventListener("click", openDeckSpek);
  // The second half of a double click must not reach the next file
  btnDeckDelete.addEventListener("click", (e) => { if (e.detail <= 1) deleteDeckFile(); });
  btnOpenInLibrary.addEventListener("click", async () => {
    if (!lastSavedOutputPath) return;
    const saved = lastSavedOutputPath;
    const lastSep = Math.max(saved.lastIndexOf("\\"), saved.lastIndexOf("/"));
    const dir = lastSep > 0 ? saved.slice(0, lastSep) : "";
    clearLibraryFilters();
    await openLibraryPlace({ dir, playlistId: null, allTracks: false });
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
      showAudioUndoToast("Normalized to -14 LUFS (tags preserved)", [targetPath]);
      await refreshLibrary();
      if (spekCurrentPath === targetPath && !spekModal.classList.contains("hidden")) {
        await openSpekModal(spekCurrentTitle, targetPath);
      }
    } catch (err) {
      showToast(`Normalize failed: ${friendlyError(err).text}`, { type: "error" });
      btnSpekNormalize.disabled = false;
      btnSpekNormalize.textContent = "Normalize -14 LUFS";
    }
  });

  bindTagEditor({
    listFor: (item) => {
      const list = selectedLibPaths.has(item.path) && selectedLibPaths.size > 1 ? tracksOnScreen(true) : tracksOnScreen(false);
      return list.some((t) => t.path === item.path) ? list : [item];
    },
    confirmDialog,
    showToast,
    beginFileEdit: beginLibFileEdit,
    onSaved: (oldPath, newPath, title, artist) => {
      if (playingLibPath === oldPath) {
        playingLibPath = newPath;
        if (playingLibTrack) playingLibTrack = { ...playingLibTrack, path: newPath, title, artist };
        miniTitleEl.textContent = title || miniTitleEl.textContent;
        miniArtistEl.textContent = artist || miniArtistEl.textContent;
      }
      if (newPath !== oldPath) followRenamedFiles([{ path: oldPath, newPath }]);
      syncLyricsTrack();
      refreshLibrary();
    },
  });

  bindTrimWindow({
    showToast, showUndoToast: showAudioUndoToast,
    volume: () => Math.pow(globalVolume, 2.2),
    pauseOtherPlayers: () => pauseAllOtherPlayers("trim"),
    isDj: () => chkDjTools.checked,
    releaseFile: (path) => { if (playingLibPath === path) stopLibraryAudio(); },
    onSaved: (path, newStartSec, lengthSec) => {
      const key = cuePathKey(path);
      const cues = hotCues.get(key);
      if (cues && newStartSec !== null) {
        cuesBeforeTrim.set(key, cues);
        setCues(key, cuesInClip(cues, newStartSec, lengthSec));
      }
      return refreshLibrary();
    },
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
  btnObStart.addEventListener("click", () => (obMissing.length > 0 ? installAndStart() : closeOnboarding(true)));
  btnObSkip.addEventListener("click", () => closeOnboarding(false));
  for (const id of ["btn-ob-close", "btn-ob-cancel"]) $<HTMLButtonElement>(id).addEventListener("click", dismissOnboarding);
  onboardingModal.addEventListener("click", (e) => { if (e.target === onboardingModal) dismissOnboarding(); });

  bindUpdateWindow(showToast);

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
  await optional("library changes", listen("library-changed", () => {
    if (currentTab !== "library") return;
    // During downloads and bulk jobs files change all the time: refresh every few seconds at most
    const busy = isDownloading || isEngineBusy() || libBulkJob !== null;
    if (libChangedTimer !== null) {
      if (busy) return;
      clearTimeout(libChangedTimer);
    }
    const wait = busy ? Math.max(350, lastLibRefreshMs + LIB_BUSY_REFRESH_MS - performance.now()) : 350;
    libChangedTimer = window.setTimeout(() => {
      libChangedTimer = null;
      if (currentTab === "library") refreshLibrary();
    }, wait);
  }));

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

/** What the library tools will touch, e.g. "5 visible files". */
function batchScopeLabel(count: number): string {
  const files = count === 1 ? "file" : "files";
  if (selectedLibPaths.size > 0) {
    const hidden = countHiddenSelected();
    return `${count} selected ${files}${hidden > 0 ? ` (${hidden} hidden by the current filter)` : ""}`;
  }
  return count < libraryTracks.length ? `${count} visible ${files}` : `all ${count} ${files} ${isAllTracks ? "of the Library" : "in this folder"}`;
}

  bindBatchTags({
    targets: getBatchTargetTracks,
    scopeLabel: batchScopeLabel,
    defaultTemplate: () => (templateInput.value || config?.filenameTemplate || "").trim() || "{artist} - {title}",
    confirmDialog,
    showToast,
    releaseFiles: (paths) => { if (playingLibPath && (!paths || paths.includes(playingLibPath))) stopLibraryAudio(); },
    beginFileEdit: beginLibFileEdit,
    onChanged: (report) => {
      followRenamedFiles(report.files);
      return refreshLibrary();
    },
  });
  await optional("USB copy", bindUsbCopy({
    targets: getBatchTargetTracks,
    scopeLabel: batchScopeLabel,
    folderName: libFolderName,
    showToast,
  }));
  await optional("analysis", bindAnalyze({
    isEnabled: () => chkAnalyzeAfter.checked,
    isQueueBusy: () => isEngineBusy() || queue.items.some((it) => it.status === "queued" || it.status === "running"),
    onFile: (file) => {
      setTrackMusical(file.path, file.bpm, file.camelot && file.key ? `${file.camelot} (${file.key})` : null);
      // Sorting has to wait: rows must not jump while a long list is measured
      refreshLibRow(file.path);
    },
    onListDone: () => { if (currentTab === "library") renderLibraryList(); },
    showToast,
  }));
  bindShortcuts();
  TEMPO_RANGES.forEach((range) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "filter-pill";
    b.dataset.range = String(range);
    b.textContent = `±${range}%`;
    b.addEventListener("click", () => {
      harmonicRange = harmonicRange === range ? 0 : range;
      localStorage.setItem(TEMPO_RANGE_KEY, String(harmonicRange));
      renderLibraryList();
    });
    libTempoRange.appendChild(b);
  });

  // Shuffle & Loop controls in Library Docked Player
  syncShuffleLoopUI();
  btnMiniShuffle.addEventListener("click", () => {
    setShuffle(!shuffleEnabled);
  });
  btnMiniLoop.addEventListener("click", () => {
    loopMode = loopMode === "off" ? "all" : loopMode === "all" ? "one" : "off";
    localStorage.setItem("phazmo_loop", loopMode);
    syncShuffleLoopUI();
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
  btnMiniClose.addEventListener("click", () => {
    stopLibraryAudio(false);
    clearPlayerSession();
  });
  window.addEventListener("beforeunload", savePosition);
  await optional("saving the position", listen("app-quitting", savePosition));
  await optional("media keys", listenToMediaButtons(pressMediaButton));
  bindLyrics({
    track: playingTrack,
    positionSec: () => libAudio?.currentTime ?? 0,
    isPlaying: () => libAudio !== null && !libAudio.paused,
    seek: (sec) => { if (libAudio) libAudio.currentTime = sec; },
  });
  bindListening({
    track: playingTrack,
    positionSec: () => libAudio?.currentTime ?? 0,
    durationSec: () => (libAudio && Number.isFinite(libAudio.duration) ? libAudio.duration : playingTrack()?.durationSec ?? 0),
    seek: (sec) => { if (libAudio) libAudio.currentTime = sec; },
    isPlaying: () => libAudio !== null && !libAudio.paused,
    shuffle: () => shuffleEnabled,
    loop: () => loopMode,
    volume: () => globalVolume,
    setVolume: (volume) => applyGlobalVolume(volume),
    toggleMute: toggleGlobalMute,
    cover: getLibraryCover,
    spectrum: readSpectrum,
    buttons: { play: btnMiniPlay, prev: btnMiniPrev, next: btnMiniNext, shuffle: btnMiniShuffle, loop: btnMiniLoop },
  });

  // The listening mode covers the whole window, so nothing under it has to be painted
  const LISTENING_FADE_MS = 400;
  let coveredTimer = 0;
  window.addEventListener("phazmo:listening-mode", (e) => {
    const { open: isOpen } = (e as CustomEvent<{ open: boolean }>).detail;
    window.clearTimeout(coveredTimer);
    const cover = () => {
      viewLibrary.style.visibility = isOpen ? "hidden" : "";
      setAsciiStage(!isOpen && currentTab === "home");
    };
    // It fades in over the window, and out of the window that is back already
    if (isOpen) coveredTimer = window.setTimeout(cover, LISTENING_FADE_MS);
    else cover();
  });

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
  // Measured once per visit of the mouse, so following it needs no layout
  let miniSeekRect: DOMRect | null = null;
  const measureMiniSeek = () => (miniSeekRect = miniSeekTrack.getBoundingClientRect());
  const miniSeekRatio = (clientX: number) => {
    const { left, width } = miniSeekRect ?? measureMiniSeek();
    return Math.max(0, Math.min(1, (clientX - left) / Math.max(1, width)));
  };
  miniSeekTrack.addEventListener("pointerenter", measureMiniSeek);
  new ResizeObserver(() => { miniSeekRect = null; }).observe(miniSeekTrack);
  window.addEventListener("resize", () => { miniSeekRect = null; });
  /** While dragging, a new position is taken only when the player has reached the last one. */
  const seekLibraryTo = (clientX: number, isDragging = false) => {
    if (!libAudio || !Number.isFinite(libAudio.duration) || libAudio.duration <= 0) return;
    const ratio = miniSeekRatio(clientX);
    const sec = ratio * libAudio.duration;
    if (!isDragging || !libAudio.seeking) libAudio.currentTime = sec;
    miniProgressFill.style.width = `${ratio * 100}%`;
    miniTimeCur.textContent = formatSec(sec);
  };
  miniSeekTrack.addEventListener("pointerdown", (e) => {
    isLibScrubbing = true;
    miniSeekTrack.classList.add("is-scrubbing");
    miniSeekTrack.setPointerCapture(e.pointerId);
    seekLibraryTo(e.clientX);
    let lastX = e.clientX;
    const onMove = (ev: PointerEvent) => {
      lastX = ev.clientX;
      seekLibraryTo(lastX, true);
    };
    const onUp = () => {
      if (lastX !== e.clientX) seekLibraryTo(lastX);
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
    syncLibrarySelection();
    await loadLocalFilesToDeck(targets);
  });
  btnBulkNormalize.addEventListener("click", async () => {
    const targets = Array.from(selectedLibPaths);
    if (targets.length === 0) return;
    if (!(await confirmDialog({ title: "Normalize Selected Files?", detail: `Normalize ${targets.length} selected ${targets.length === 1 ? "file" : "files"} to -14 LUFS in-place. Tags & cover art are preserved, and you can undo this later.`, confirmLabel: "Normalize" }))) return;
    const job = beginLibBulkJob();
    const restoreLabel = borrowBulkLabel(btnBulkNormalize);
    const done: string[] = [];
    const errors: string[] = [];
    for (let i = 0; i < targets.length && !job.stop; i++) {
      const p = targets[i];
      btnBulkNormalize.textContent = `Normalizing ${i + 1}/${targets.length}…`;
      if (playingLibPath === p) stopLibraryAudio(false);
      try {
        await invoke<string>("normalize_local_file", { path: p, overwrite: true });
        selectedLibPaths.delete(p);
        done.push(p);
      } catch (err) {
        errors.push(String(err));
      }
    }
    restoreLabel();
    endLibBulkJob();
    const result = resultText("Normalized", { updated: done.length, failed: errors.length, firstError: errors[0] });
    const left = targets.length - done.length - errors.length;
    showAudioUndoToast(job.stop && left > 0 ? `Stopped · ${result} · ${left} left` : result, done, "audio-edit", errors.length > 0 ? "warn" : "ok");
    await refreshLibrary();
  });
  btnBulkClear.addEventListener("click", () => {
    if (libBulkJob) {
      libBulkJob.stop = true;
      libBulkJob.onStop?.();
      btnBulkClear.disabled = true;
      btnBulkClear.textContent = "Stopping…";
      return;
    }
    selectedLibPaths.clear();
    syncLibrarySelection();
  });
  btnBulkAll.addEventListener("click", selectAllTracks);
  btnBulkDelete.addEventListener("click", async () => {
    const targets = Array.from(selectedLibPaths);
    if (targets.length === 0) return;
    if (!(await confirmDialog({ title: "Delete Selected Files?", detail: `Move ${batchScopeLabel(targets.length)} to the Recycle Bin?`, confirmLabel: "Move to Recycle Bin", danger: true }))) return;
    btnBulkDelete.disabled = true;
    await deleteLibraryFiles(targets);
    btnBulkDelete.disabled = false;
  });

  // 2.5 Playlist real-time filter (debounced 100ms for smooth 200+ track filtering)
  let plFilterTimer: number | undefined;
  playlistFilter.addEventListener("input", () => {
    window.clearTimeout(plFilterTimer);
    plFilterTimer = window.setTimeout(() => renderTracklist(), 100);
  });

  bindQueue(queueHost);
  bindReport(showToast);
  bindDetails((text) => showToast(text, { type: "info", key: "details", sticky: true, isDetails: true }));

  await optional("FFmpeg progress", listen<FfmpegDownloadEvent>("ffmpeg-download", (ev) => {
    ffmpegBannerMsg.textContent = ev.payload.message;
    ffmpegProgressFill.style.width = `${ev.payload.progress}%`;
    if (enginesInstalling) obFfStatus.textContent = `Downloading FFmpeg… ${Math.round(ev.payload.progress)}%`;
  }));

  await optional("downloads", listenToQueue());

  btnInstallFfmpeg.addEventListener("click", () => { installFfmpeg().catch(() => {}); });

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
  // Ctrl+Enter is handled with the other shortcuts
  urlInput.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.ctrlKey && !e.metaKey) handleResolve(); });
  btnQuickDl.addEventListener("click", quickDownload);
  $<HTMLButtonElement>("btn-paste").addEventListener("click", async () => {
    let text = "";
    try {
      text = (await navigator.clipboard.readText()).trim();
    } catch {
      showToast("Windows did not allow reading the clipboard. Click the field and press Ctrl+V", { type: "warn", key: "paste" });
      return;
    }
    if (!text) {
      showToast("There is no text in the clipboard", { key: "paste" });
    } else if (!takePaste(text)) {
      // Maybe a song name: the user looks at it first and presses Enter
      urlInput.value = text.replace(/\s+/g, " ").slice(0, 200);
      urlInput.dispatchEvent(new Event("input"));
      urlInput.focus();
    }
  });
  bindRecentSources(openPasted);
  urlInput.addEventListener("paste", (e) => {
    if (takePaste(e.clipboardData?.getData("text") ?? "")) e.preventDefault();
  });

  // Drag & Drop of Spotify playlists / albums / tracks & web links directly from Spotify Desktop or any browser!
  const normalizeDraggedUrl = (raw: string): string | null => {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    const spUri = trimmed.match(/spotify:(track|playlist|album):[A-Za-z0-9]+/i);
    if (spUri) return toLink(spUri[0]);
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
    if (!e.dataTransfer || e.defaultPrevented) return;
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
    if (!e.dataTransfer || e.defaultPrevented) return; // a folder of the sidebar or Up Next took it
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
      // One after another: each copy is in memory as a whole
      const MAX_STAGED_BYTES = 300 * 1024 * 1024; // the engine takes no more
      const resolvedPaths: string[] = [];
      for (const f of files) {
        try {
          // Prefer the REAL original file path in Library/outputDir before staging a temp copy!
          const inMem = allTracks.find(
            (tr) => tr.filename.toLowerCase() === f.name.toLowerCase() && (tr.sizeBytes === f.size || f.size === 0)
          );
          const onDisk = inMem?.path ?? (await invoke<string | null>("find_local_file_in_library", {
            filename: f.name,
            sizeBytes: f.size,
          }).catch(() => null));
          if (onDisk) {
            resolvedPaths.push(onDisk);
            continue;
          }
          if (f.size > MAX_STAGED_BYTES) {
            showToast(`"${f.name}" is over 300 MB. Open it with Browse Local File`, { type: "warn" });
            continue;
          }
          resolvedPaths.push(await invoke<string>("stage_dropped_local_file", await f.arrayBuffer(), {
            headers: { "x-filename": encodeURIComponent(f.name) },
          }));
        } catch (err) {
          showToast(`Drop failed: ${f.name}: ${err}`, { type: "error" });
        }
      }
      if (resolvedPaths.length > 0) await loadLocalFilesToDeck(resolvedPaths);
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
  bindSourcePicker({ volume: () => Math.pow(globalVolume, 2.2), pauseOtherPlayers: () => pauseAllOtherPlayers("source"), showToast });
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
        applySourceTags(active, cand);
        if (inspectingPlaylistIdx !== null) playlistTrackEdits.delete(inspectingPlaylistIdx);
        if (getActiveDeckTrack() === active) renderPreview();
        showToast(`Source switched: ${cand.channel}`);
      },
    });
  });

  // Format row
  document.querySelectorAll<HTMLButtonElement>(".fmt-btn[data-fmt]:not(.ob-fmt)").forEach((btn) => {
    btn.addEventListener("click", async () => {
      clearRevealState();
      selectedFormat = (btn.dataset.fmt as AudioFormat) || "m4a";
      selectQuality.value = btn.dataset.q || "best";
      syncFormatButtonsUI();
      await persistConfig();
    });
  });
  selectQuality.addEventListener("change", async () => {
    clearRevealState();
    updateEstimatedFileSize();
    syncFormatLine();
    await persistConfig();
  });
  selectFadeIn.addEventListener("change", () => { clearRevealState(); drawWaveform(); syncStreamCopyPill(); });
  selectFadeOut.addEventListener("change", () => { clearRevealState(); drawWaveform(); syncStreamCopyPill(); });
  chkWavMarkers.addEventListener("change", persistConfig);

  // Pro Trimmer: Loop Selection (L), WAV slice to DAW, Experimental Chapters
  const toggleTrimLoop = () => {
    trimLoopEnabled = !trimLoopEnabled;
    btnTrimLoop.classList.toggle("active", trimLoopEnabled);
    btnTrimLoop.setAttribute("aria-pressed", String(trimLoopEnabled));
    showToast(trimLoopEnabled ? "Loop Selection ON" : "Loop Selection OFF");
  };
  btnTrimLoop.addEventListener("click", toggleTrimLoop);

  btnDragSlice.addEventListener("click", prepareSlice);
  btnDragSlice.addEventListener("dragstart", (e) => {
    if (slice) startFileDrag(e, slice.path);
  });

  bindChapters({ deckTrack: getActiveDeckTrack, durationSec: () => trackDurationSec, pick: pickChapter, exportAll: exportChapters });

  bindBeam({ getTargets: getBatchTargetTracks, scopeLabel: batchScopeLabel, showToast });
  // Reverse Beam: a link sent from the phone. Only an address may come in, never plain text
  await optional("links from the phone", listen<{ url?: string } | string>("beam-incoming-url", (ev) => {
    const raw = typeof ev.payload === "string" ? ev.payload : ev.payload?.url;
    const url = typeof raw === "string" ? raw.trim() : "";
    if (!/^https?:\/\/\S+$/i.test(url)) return;
    showToast("Received link from phone", { type: "ok", key: "beam-in" });
    openPasted(url).catch((err) => showToast(`The link from the phone was not opened: ${friendlyError(err).text}`, { type: "error" }));
  }));

  // Ghost Sync (Watched Playlists)
  btnWatchPlaylist.addEventListener("click", async () => {
    if (!resolved || resolved.kind === "track" || !config) return;
    const url = watchUrlOf(resolved);
    if (!url) return;
    const list = config.watchedPlaylists || [];
    const idx = list.findIndex((w) => w.url === url);
    if (idx >= 0) {
      list.splice(idx, 1);
      showToast(`Removed "${resolved.title}" from Ghost Sync`);
    } else {
      list.push({
        url,
        title: resolved.title,
        format: selectedFormat,
        quality: selectQuality.value as AudioQuality,
        lastSyncedMs: Date.now(),
      });
      showToast(`Watching "${resolved.title}"`, { type: "ok", actionLabel: "Sync Now", onAction: () => btnGhostSyncNow.click() });
    }
    config.watchedPlaylists = list;
    syncWatched();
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
      // A copy: a playlist can be removed from the list meanwhile
      for (const wp of [...list]) {
        let res: ResolveResult;
        try {
          res = await invoke<ResolveResult>("resolve_url", { url: wp.url });
        } catch (err) {
          failed++;
          console.warn(`Ghost Sync: ${wp.title}`, err);
          continue;
        }
        keepPlaylistCover(res);
        const pendingIds = new Set(
          [...queue.unresumed, ...queue.items].filter((it) => it.status === "queued" || it.status === "running").map((it) => it.track.id)
        );
        const order = chkSubfolder.checked && res.kind !== "track" ? playlistOrder(res.tracks) : undefined;
        const fresh = res.tracks.filter((tr) => tr.duplicateStatus === "none" && !pendingIds.has(tr.id));
        if (fresh.length === 0) {
          if (order) await writePlaylistFile(folderInput.value, res.title, order);
        } else {
          const batch = createQueueBatch(res.title, folderInput.value, order);
          const playlistTitle = chkSubfolder.checked ? res.title : null;
          queue.items.push(...fresh.map((tr) => ({
            ...newQueueItem(tr, applyFilenameTemplate(tr), {}, playlistTitle, ownCoverOf(res)), batchId: batch.id, format: wp.format, quality: wp.quality,
          })));
          added += fresh.length;
        }
        wp.lastSyncedMs = Date.now();
      }
      await persistConfig();
      if (added > 0) {
        renderQueueDrawer();
        if (!isEngineBusy() && !queue.paused) pumpBackgroundQueue();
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

  bindCommandPalette(paletteCommands);

  btnSelectFolder.addEventListener("click", async () => {
    const dir = await open({ directory: true, defaultPath: folderInput.value });
    if (typeof dir === "string" && dir.length > 0) {
      folderInput.value = dir; await persistConfig(); await showNewRoot();
    }
  });
  btnOpenSlices.classList.toggle("hidden", localStorage.getItem("phazmo_has_slices") !== "1");
  btnOpenSlices.addEventListener("click", openSlicesFolder);
  btnOpenFolder.addEventListener("click", () => invoke("open_folder", { path: folderInput.value }).catch(() => {}));

  // Metadata bindings (works for both single tracks AND playlist track inspector!)
  btnBackPlaylist.addEventListener("click", () => openPlaylistTrack(null));
  const stepPlaylistTrack = (delta: number) => {
    const next = visiblePlIndices[visiblePlIndices.indexOf(inspectingPlaylistIdx ?? -1) + delta];
    if (next !== undefined) openPlaylistTrack(next, true); // Clicking through the list must not wait for the transition
  };
  btnPrevTrack.addEventListener("click", () => stepPlaylistTrack(-1));
  btnNextTrack.addEventListener("click", () => stepPlaylistTrack(1));
  metaTitleInput.addEventListener("input", () => {
    const t = getActiveDeckTrack();
    if (!t) return;
    const old = t.title;
    t.title = metaTitleInput.value;
    markEdited(t, "title");
    if (!t.album || t.album === old) { t.album = t.title; metaAlbumInput.value = t.title; }
    syncDeckFilename(t);
    syncSingleTrackHeader();
  });
  metaArtistInput.addEventListener("input", () => {
    const t = getActiveDeckTrack();
    if (!t) return;
    t.artist = metaArtistInput.value;
    markEdited(t, "artist");
    syncDeckFilename(t);
    syncSingleTrackHeader();
  });
  metaAlbumInput.addEventListener("input", () => {
    const t = getActiveDeckTrack();
    if (!t) return;
    t.album = metaAlbumInput.value.trim() || undefined;
    markEdited(t, "album");
    syncDeckFilename(t);
  });
  metaYearInput.addEventListener("input", () => {
    const t = getActiveDeckTrack();
    if (!t) return;
    const d = metaYearInput.value.replace(/\D/g, "").slice(0, 4);
    metaYearInput.value = d;
    // An unfinished year keeps the old one
    if (d && Number(d) < 1000) return;
    t.year = d ? Number(d) : undefined;
    syncDeckFilename(t);
  });
  metaYearInput.addEventListener("change", () => {
    const t = getActiveDeckTrack();
    if (t) metaYearInput.value = t.year ? String(t.year) : "";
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

  btnSwapMeta.addEventListener("click", () => {
    const t = getActiveDeckTrack();
    if (!t) return;
    const prev = t.title; t.title = t.artist; t.artist = prev;
    markEdited(t, "title", "artist");
    metaTitleInput.value = t.title; metaArtistInput.value = t.artist;
    syncDeckFilename(t);
    syncSingleTrackHeader();
  });
  btnUseUploader.addEventListener("click", () => {
    const t = getActiveDeckTrack();
    if (!t) return;
    t.artist = t.uploader;
    markEdited(t, "artist");
    metaArtistInput.value = t.uploader;
    syncDeckFilename(t);
    syncSingleTrackHeader();
  });
  filenameInput.addEventListener("input", () => {
    filenameManuallyEdited = true;
    if (resolved && resolved.kind !== "track" && inspectingPlaylistIdx === null) playlistFolders.set(resolved, filenameInput.value);
  });

  // Waveform & Zoom bindings (works for both single tracks AND playlist track inspector!)
  btnPlayPreview.addEventListener("click", async () => {
    const t = getActiveDeckTrack();
    if (!t) return;
    if (previewAudio && previewTrackId === t.id) {
      if (previewAudio.paused) {
        pauseLibraryIfPlaying();
        if (previewAudio.currentTime < trimStartSec || previewAudio.currentTime >= trimEndSec - PLAY_AGAIN_SEC) previewAudio.currentTime = trimStartSec;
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
      showToast(`Trimmed silence (${formatMs(trimStartSec)} → ${formatMs(trimEndSec)})`, {
        type: "ok",
        actionLabel: "Undo",
        onAction: () => { if (getActiveDeckTrack() === t) setTrim(prevStart, prevEnd); },
      });
    }
  });
  btnResetTrim.addEventListener("click", () => {
    const t = getActiveDeckTrack();
    if (t && chapterPicks.has(t)) {
      dropChapterPick(t);
      showDeckTags(t);
      if (!t.bpm && previewTrackId === t.id) autoAnalyzeSingleTrackMusical(t, localPathOf(t));
    }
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
        ev.stopPropagation(); // the hover label of the waveform under it
        moveTrimHandle(which, snapSec(sec));
        const activeSec = which === "start" ? trimStartSec : trimEndSec;
        const pct = Math.max(6, Math.min(94, ((activeSec - viewStart) / Math.max(0.01, viewEnd - viewStart)) * 100));
        waveformHud.textContent = `${formatMs(activeSec)} · Clip ${formatMs(Math.max(0, trimEndSec - trimStartSec))}`;
        waveformHud.style.left = `${pct}%`;
        waveformHud.classList.remove("hidden");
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

  const bindFadeHandle = (handle: HTMLDivElement, select: HTMLSelectElement, side: 1 | -1) => {
    handle.addEventListener("dblclick", (e) => e.stopPropagation());
    handle.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      e.stopPropagation();
      handle.setPointerCapture(e.pointerId);
      handle.classList.add("is-dragging");
      const drag = new AbortController();
      handle.addEventListener("pointermove", (ev) => {
        ev.stopPropagation();
        const rect = waveformWrap.getBoundingClientRect();
        const { viewStart, viewEnd } = getViewWindow();
        const sec = viewStart + ((ev.clientX - side * FADE_HANDLE_OFFSET_PX - rect.left) / Math.max(1, rect.width)) * (viewEnd - viewStart);
        const longest = Math.floor(Math.max(0, trimEndSec - trimStartSec) * 5) / 10;
        const length = Math.max(0, Math.min(longest, side === 1 ? sec - trimStartSec : trimEndSec - sec));
        setFadeValue(select, length);
        syncCustomSelects();
        clearRevealState();
        waveformHud.textContent = `Fade ${side === 1 ? "In" : "Out"} ${Number(select.value).toFixed(1)}s`;
        waveformHud.style.left = `${Math.max(8, Math.min(92, ((ev.clientX - rect.left) / Math.max(1, rect.width)) * 100))}%`;
        waveformHud.classList.remove("hidden");
        drawWaveform();
        syncStreamCopyPill();
      }, drag);
      const finish = () => {
        drag.abort();
        handle.classList.remove("is-dragging");
        waveformHud.classList.add("hidden");
      };
      handle.addEventListener("pointerup", finish, drag);
      handle.addEventListener("pointercancel", finish, drag);
    });
  };
  bindFadeHandle(fadeHandleIn, selectFadeIn, 1);
  bindFadeHandle(fadeHandleOut, selectFadeOut, -1);

  // Scroll bar of the zoomed waveform
  waveZoomTrack.addEventListener("dblclick", (e) => e.stopPropagation());
  waveZoomTrack.addEventListener("pointermove", (e) => e.stopPropagation());
  waveZoomTrack.addEventListener("pointerdown", (e) => {
    if (e.button !== 0 || trackDurationSec <= 0) return;
    e.stopPropagation();
    waveZoomTrack.setPointerCapture(e.pointerId);
    waveZoomTrack.classList.add("is-panning");
    waveHoverSec = null;
    waveformHud.classList.add("hidden");
    if (zoomAnimId !== null) { cancelAnimationFrame(zoomAnimId); zoomAnimId = null; zoomLevel = targetZoom; }
    const secAt = (clientX: number) => {
      const rect = waveZoomTrack.getBoundingClientRect();
      return ((clientX - rect.left) / Math.max(1, rect.width)) * trackDurationSec;
    };
    const { viewStart, viewEnd } = getViewWindow();
    const half = (viewEnd - viewStart) / 2;
    const center = (viewStart + viewEnd) / 2;
    const grabbed = secAt(e.clientX);
    // A click next to the thumb brings it there; on the thumb it stays under the pointer
    const offset = Math.abs(grabbed - center) <= half ? grabbed - center : 0;
    const pan = (clientX: number) => {
      zoomCenterSec = targetZoomCenterSec = Math.max(half, Math.min(trackDurationSec - half, secAt(clientX) - offset));
      drawWaveform();
    };
    pan(e.clientX);
    const drag = new AbortController();
    waveZoomTrack.addEventListener("pointermove", (ev) => pan(ev.clientX), drag);
    const finish = () => { drag.abort(); waveZoomTrack.classList.remove("is-panning"); };
    waveZoomTrack.addEventListener("pointerup", finish, drag);
    waveZoomTrack.addEventListener("pointercancel", finish, drag);
  });

  btnSnap.addEventListener("click", toggleSnap);
  btnAutoCues.addEventListener("click", fillAutoCues);
  document.querySelectorAll<HTMLButtonElement>("[data-bars]").forEach((b) => b.addEventListener("click", () => setClipBars(Number(b.dataset.bars))));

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
    const nextZoom = Math.max(1, Math.min(MAX_ZOOM, e.deltaY < 0 ? targetZoom * 1.45 : targetZoom / 1.45));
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
    waveformHud.textContent = formatMs(waveHoverSec);
    waveformHud.style.left = `${Math.max(4, Math.min(96, ratio * 100))}%`;
    waveformHud.classList.remove("hidden");
    drawWaveFrame();
  });
  waveformWrap.addEventListener("pointerleave", () => {
    if (isWaveScrubbing) return;
    waveHoverSec = null;
    waveformHud.classList.add("hidden");
    drawWaveFrame();
  });
  waveformWrap.addEventListener("dblclick", () => animateZoomTo(1, trackDurationSec / 2));
  waveformWrap.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    const t = getActiveDeckTrack();
    if (!t || trackDurationSec <= 0) return;

    if (chkDjTools.checked) {
      const rect = waveformWrap.getBoundingClientRect();
      const { viewStart, viewEnd } = getViewWindow();
      const view = { start: viewStart, end: viewEnd, total: trackDurationSec };
      const cue = hotCueAt(rect, cuesOf(t), view, e.clientX - rect.left, e.clientY - rect.top);
      if (cue) {
        pressHotCue(cue.num);
        if (previewAudio) return; // Without the audio the click loads it and plays from there
      }
    }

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
      waveformHud.textContent = formatMs(sec);
      waveformHud.style.left = `${pct}%`;
      waveformHud.classList.remove("hidden");
      if (previewAudio && previewTrackId === t.id) {
        previewAudio.currentTime = sec;
      }
      drawWaveFrame();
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
  [chkArtwork, chkMetadata, chkSmartSplit, chkPreloadPreview, chkMinimizeTray, chkDownloadLyrics, chkAutoBpmKey, chkSponsorblock, chkSkipDups, chkSubfolder, chkPlaylistFile, chkSyncOnStart, chkRememberMatches, chkPasteTracklist, chkDjTools].forEach((el) => {
    el.addEventListener("change", async () => {
      if (el === chkDjTools) {
        document.body.classList.toggle("dj-tools", chkDjTools.checked);
        loadDeckStructure();
        syncDjRow();
        drawWaveform();
      }
      if (el === chkPreloadPreview || el === chkSponsorblock) syncStreamCopyPill();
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
    $<HTMLButtonElement>("btn-settings-clear").addEventListener("click", () => {
      settingsSearchInput.value = "";
      settingsSearchInput.dispatchEvent(new Event("input"));
      settingsSearchInput.focus();
    });
  }
  rangeConcurrency.addEventListener("input", () => { concurrencyVal.textContent = rangeConcurrency.value; });
  rangeConcurrency.addEventListener("change", persistConfig);
  selectEncodingSpeed.addEventListener("change", persistConfig);
  selectBpmRange.addEventListener("change", persistConfig);
  selectKeyTag.addEventListener("change", persistConfig);
  chkAnalyzeAfter.addEventListener("change", () => {
    persistConfig();
    syncAnalyzeWithQueue();
  });
  selectYtCookies.addEventListener("change", persistConfig);
  oauthInput.addEventListener("change", persistConfig);
  acoustidKeyInput.addEventListener("change", persistConfig);
  btnGetAcoustidKey.addEventListener("click", () => {
    invoke("open_external_url", { url: "https://acoustid.org/api-key" }).catch((err) => {
      showToast(`Could not open browser: ${friendlyError(err).text}`, { type: "error" });
    });
  });
  // Manual time editing on START / END labels
  const bindDeckTime = (el: HTMLElement, which: "start" | "end") => bindTimeEdit(el, {
    get: () => (trackDurationSec > 0 ? (which === "start" ? trimStartSec : trimEndSec) : null),
    set: (sec) => moveTrimHandle(which, sec),
    redraw: drawWaveform,
  });
  bindDeckTime(trimStartLabel, "start");
  bindDeckTime(trimEndLabel, "end");

  // Is the focus moved with Tab or with the mouse? Decides about the focus ring and the Space key
  window.addEventListener("keydown", (e) => { if (e.key === "Tab") document.body.classList.add("keyboard-nav"); }, true);
  window.addEventListener("pointerdown", () => document.body.classList.remove("keyboard-nav"), true);

  // Ctrl+V anywhere outside a text field. The clipboard is read only by this paste event
  document.addEventListener("paste", (e) => {
    if (isTextField(document.activeElement) || isModalOpen() || !queueDrawer.classList.contains("hidden")) return;
    e.preventDefault();
    if (!takePaste(e.clipboardData?.getData("text") ?? "")) showToast("No link in clipboard", { type: "info" });
  });

  /** In the listening mode the keys always mean the Library player, also when a deck is open under it. */
  const handleListeningKey = (e: KeyboardEvent) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const skip = (e.shiftKey ? 10 : 2) * (e.key === "ArrowLeft" ? -1 : 1);
    if (e.code === "Space") btnMiniPlay.click();
    else if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
      if (!libAudio || !Number.isFinite(libAudio.duration)) return;
      libAudio.currentTime = Math.max(0, Math.min(libAudio.duration, libAudio.currentTime + skip));
      syncListeningTime(libAudio.currentTime);
    } else if (e.key === "ArrowUp" || e.key === "ArrowDown") applyGlobalVolume(globalVolume + (e.key === "ArrowUp" ? 0.05 : -0.05));
    else if (e.key.toLowerCase() === "m") toggleGlobalMute();
    else if (e.key.toLowerCase() === "f") closeListening();
    else return;
    e.preventDefault();
  };

  /** Ways to close what is open, the top one first. */
  const openLayers = (): (() => void)[] => {
    // A question on top of an editor stays the only thing that can be closed
    if (isShown(confirmModal)) return [() => btnConfirmCancel.click()];
    const layers: [isOpen: boolean, close: () => void][] = [
      [isMenuOpen(), closeMenu],
      [isSelectOpen(), closeActiveDmMenu],
      [isFolderPopoverOpen(), closeFolderPopover],
      [isShown(libFilterPop), () => toggleFilterMenu(false)],
      [isTrimWindowOpen(), closeTrimWindow],
      [isTagEditorOpen(), requestCloseTagEditor],
      [isShown(spekModal), () => { spekCurrentPath = null; hide(spekModal); }],
      [isBatchTagsOpen(), closeBatchTags],
      [isUsbCopyOpen(), closeUsbCopy],
      [isShown(setModal), closeSetArchitect],
      [isShortcutsOpen(), closeShortcuts],
      [isShown(onboardingModal), dismissOnboarding],
      [isUpdateWindowOpen(), closeUpdateWindow],
      [isSourcePickerOpen(), closeSourcePicker],
      [isBeamOpen(), closeBeam],
      [isCommandPaletteOpen(), closeCommandPalette],
      [isPlaylistWindowOpen(), closePlaylistWindow],
      ...[chaptersModal, $("report-modal"), $("ghost-sync-modal")].map((el): [boolean, () => void] => [isShown(el), () => hide(el)]),
      [isShown(queueDrawer), closeQueueDrawer],
      [isUpNextOpen(), closeUpNext],
      [isListeningOpen(), closeListening],
    ];
    return layers.filter(([isOpen]) => isOpen).map(([, close]) => close);
  };

  /** Back first closes what is on top; Forward does nothing while something is open. */
  const navigate = (delta: -1 | 1) => {
    const [closeTop] = openLayers();
    if (!closeTop) goThroughHistory(delta);
    else if (delta < 0) closeTop();
  };

  /** Alt+arrow stays the 10 ms step of the trim handles where there are some. */
  const navDirection = (e: KeyboardEvent, isTyping: boolean): -1 | 1 | null => {
    if (e.key === "BrowserBack") return -1;
    if (e.key === "BrowserForward") return 1;
    if (isTyping || e.repeat) return null;
    if (e.key === "Backspace" && !e.ctrlKey && !e.metaKey && !e.altKey) return -1;
    if (nudgeSeconds(e) === null || e.shiftKey) return null;
    const isTrimming = isTrimWindowOpen() || (currentTab === "home" && getActiveDeckTrack() !== null && openLayers().length === 0);
    return isTrimming ? null : e.key === "ArrowLeft" ? -1 : 1;
  };

  // The side buttons of the mouse. Before everything else, so no control and no page history takes them
  for (const type of ["mousedown", "mouseup", "auxclick"] as const) {
    window.addEventListener(type, (e) => {
      if (e.button !== 3 && e.button !== 4) return;
      e.preventDefault();
      e.stopPropagation();
      if (type === "mouseup") navigate(e.button === 3 ? -1 : 1);
    }, true);
  }

  // Global & Deck Keyboard Shortcuts (Escape, Space, I, O)
  window.addEventListener("keydown", async (e) => {
    // Escape closes the window on top, also while typing in it
    if (e.key === "Escape") {
      // A question handles its own Escape
      const closeTop = isShown(confirmModal) ? () => {} : openLayers()[0] ?? (isLyricsOpen() ? closeLyrics : null);
      if (closeTop) {
        e.preventDefault();
        closeTop();
        return;
      }
    }

    const active = document.activeElement;
    const typing = isTextField(active);
    const anyModalOpen = isModalOpen();

    if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && currentTab === "home" && !anyModalOpen && !e.repeat) {
      e.preventDefault();
      if (active === urlInput) quickDownload();
      else btnDownload.click();
      return;
    }

    const direction = navDirection(e, typing);
    if (direction) {
      e.preventDefault();
      navigate(direction);
      return;
    }

    // A control reached with Tab handles its own keys; after a mouse click Space still plays music
    if ((e.key === " " || e.key === "Enter") && !typing && active !== document.body && document.body.classList.contains("keyboard-nav")) return;
    if (e.key.startsWith("Arrow") && active instanceof HTMLInputElement && active.type === "range") return;

    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
      e.preventDefault();
      toggleCommandPalette();
      return;
    }

    if (!typing && !anyModalOpen && currentTab === "home" && e.key.toLowerCase() === "l" && !e.ctrlKey && !e.metaKey && !e.altKey) {
      if (resolved && !trimPanel.classList.contains("hidden")) {
        e.preventDefault();
        toggleTrimLoop();
        return;
      }
    }

    if (typing) return;

    if (isTrimWindowOpen()) {
      handleTrimWindowKey(e);
      return;
    }
    if (isListeningOpen() && !isDialogOpen()) {
      handleListeningKey(e);
      return;
    }
    if (anyModalOpen) return;

    if (e.key.toLowerCase() === "f" && !e.ctrlKey && !e.metaKey && !e.altKey && playingLibPath) {
      e.preventDefault();
      openListening();
      return;
    }

    if (e.key === "?") {
      e.preventDefault();
      openShortcuts();
      return;
    }

    // Library shortcuts: Ctrl+F (focus search), Ctrl+A (select all visible), Delete (bulk delete), L (lyrics panel)
    if (currentTab === "library") {
      if (e.key.toLowerCase() === "l" && !e.ctrlKey && !e.metaKey && !e.altKey && playingLibPath) {
        e.preventDefault();
        toggleLyrics();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "f") {
        e.preventDefault();
        libSearchInput.focus();
        libSearchInput.select();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "a") {
        e.preventDefault();
        selectAllTracks();
        return;
      }
      if (e.key === "Delete" && selectedLibPaths.size > 0) {
        e.preventDefault();
        btnBulkDelete.click();
        return;
      }
    }

    const nudge = nudgeSeconds(e);
    if (nudge !== null && currentTab === "home" && getActiveDeckTrack() !== null) {
      e.preventDefault();
      moveTrimHandle(lastTrimHandle, (lastTrimHandle === "start" ? trimStartSec : trimEndSec) + nudge);
      return;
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
        const pos = snapSec(deckPositionSec());
        moveTrimHandle("start", pos);
        showToast(`START set to ${formatMs(trimStartSec)}`);
      } else if (k === "o") {
        e.preventDefault();
        const pos = snapSec(previewAudio ? previewAudio.currentTime : trimEndSec);
        moveTrimHandle("end", pos);
        showToast(`END set to ${formatMs(trimEndSec)}`);
      } else if (chkDjTools.checked && !e.ctrlKey && !e.metaKey && !e.altKey && !e.repeat) {
        const cue = /^(?:Digit|Numpad)([1-4])$/.exec(e.code);
        if (k === "s") {
          e.preventDefault();
          toggleSnap();
        } else if (cue) {
          e.preventDefault();
          if (e.shiftKey) clearHotCue(Number(cue[1]) - 1);
          else pressHotCue(Number(cue[1]) - 1);
        }
      }
    }
  });

  btnClearArchive.addEventListener("click", async () => {
    if (!(await confirmDialog({ title: "Clear Download History?", detail: "Clear the entire duplicate download history archive?", confirmLabel: "Clear History", danger: true }))) return;
    try {
      await invoke("clear_duplicate_archive");
      showToast("Duplicate history cleared");
    } catch (err) {
      showToast(`Could not clear history: ${err}`, { type: "error" });
    }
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
    resolved.tracks.forEach((t, i) => { if (t.duplicateStatus === "none" && !t.skipReason && !isHiddenLong(t)) selectedTrackIndices.add(i); });
    renderTracklist(); updateDownloadButton(); updateEstimatedFileSize();
  });
  $<HTMLButtonElement>("btn-select-all").addEventListener("click", () => {
    if (!resolved) return;
    const isFiltered = Boolean(playlistFilter.value.trim() || plHideLong);
    if (!isFiltered) selectedTrackIndices.clear();
    const targetIndices = isFiltered ? visiblePlIndices : resolved.tracks.map((_, i) => i);
    targetIndices.forEach((i) => { if (!resolved!.tracks[i].skipReason) selectedTrackIndices.add(i); });
    renderTracklist(); updateDownloadButton(); updateEstimatedFileSize();
  });
  const btnPlHideLong = $<HTMLButtonElement>("btn-pl-hide-long");
  btnPlHideLong.addEventListener("click", () => {
    plHideLong = !plHideLong;
    btnPlHideLong.classList.toggle("active", plHideLong);
    const list = resolved;
    // A filter must not leave hours of mixes selected where nobody sees them
    const dropped = [...selectedTrackIndices].filter((i) => list?.tracks[i] && isHiddenLong(list.tracks[i]));
    dropped.forEach((i) => selectedTrackIndices.delete(i));
    const show = () => { renderTracklist(); updateDownloadButton(); updateEstimatedFileSize(); };
    show();
    if (dropped.length > 0) {
      showToast(`${dropped.length} hidden ${dropped.length === 1 ? "track is" : "tracks are"} no longer selected`, {
        key: "hide-long",
        durationMs: 8000,
        actionLabel: "Undo",
        onAction: () => {
          if (resolved !== list) return;
          dropped.forEach((i) => selectedTrackIndices.add(i));
          show();
        },
      });
    }
  });
  $<HTMLButtonElement>("btn-select-none").addEventListener("click", () => {
    selectedTrackIndices.clear(); renderTracklist(); updateDownloadButton(); updateEstimatedFileSize();
  });

  btnCancel.addEventListener("click", async () => {
    if (isDownloading && isPlaylistTrackOpen()) {
      // Only the track on the screen; the rest of the list keeps downloading
      const shownId = getActiveDeckTrack()!.id;
      for (const it of queue.activeById.values()) {
        if (it.track.id !== shownId || (it.status !== "queued" && it.status !== "running")) continue;
        it.status = "canceled";
        invoke("cancel_track", { jobId: it.id }).catch(() => {});
      }
      isDownloading = false;
      exportButtonState = "idle";
      updateDownloadButton();
      renderQueueDrawer();
    } else if (isDownloading) {
      for (const it of queue.activeById.values()) if (it.status === "queued" || it.status === "running") it.status = "canceled";
      await invoke("cancel_downloads");
      renderQueueDrawer();
    } else {
      clearDeck();
    }
  });

  // Saving the settings and asking for the free space take a moment; a double click must not export twice
  let isExportStarting = false;
  btnDownload.addEventListener("click", async () => {
    if (isExportStarting) return;
    isExportStarting = true;
    try {
      await exportDeck();
    } finally {
      isExportStarting = false;
    }
  });

  async function exportDeck() {
    const list = resolved;
    const isSingle = list?.kind === "track";
    // The open track of a playlist is exported alone, whatever is selected in the list
    const shownIdx = isSingle ? 0 : inspectingPlaylistIdx;
    if (!list || (shownIdx === null ? selectedTrackIndices.size === 0 : !list.tracks[shownIdx]?.bestStream)) return;
    saveActivePlaylistEdits();
    const indices = shownIdx !== null ? [shownIdx] : Array.from(selectedTrackIndices).sort((a, b) => a - b);
    const singleName = filenameInput.value.trim();
    const edits = indices.map((idx) => (isSingle ? deckEdits() : playlistTrackEdits.get(idx) ?? {}));
    await persistConfig();
    const playlistTitle = isSingle ? null : playlistFolderName(list);
    const newItems = indices.map((idx, i) => {
      const tr = list.tracks[idx];
      return newQueueItem(tr, (isSingle && singleName) || applyFilenameTemplate(tr), edits[i], playlistTitle, ownCoverOf(list));
    });
    const isLocal = list.tracks.every((t) => localPathOf(t) !== null);
    const order = playlistTitle && chkSubfolder.checked && !isLocal ? playlistOrder(list.tracks) : undefined;
    if ((await queueExport(newItems, playlistTitle, order)) && editedTracks().every((idx) => indices.includes(idx))) {
      exportedEdits = playlistEditsState();
    }
  }

  // --- v0.6.0 Wiring: Harmonic Filter, Bulk BPM, Export Playlist, Auto-ID, Docked Player, Ghost Sync Manager & Queue Persistence ---
  pillHarmonic.addEventListener("click", () => {
    harmonicFor = null;
    renderLibraryList();
  });

  btnBulkBpm.addEventListener("click", async () => {
    const isDone = new Set(libraryTracks.filter((t) => t.bpm && t.initialKey).map((t) => t.path));
    const targets = [...selectedLibPaths].filter((p) => !isDone.has(p));
    if (targets.length === 0) {
      showToast("All selected tracks already have BPM & Key tags", { type: "ok" });
      return;
    }
    const job = beginLibBulkJob();
    const restoreLabel = borrowBulkLabel(btnBulkBpm);
    const showProgress = (done: number, total: number) => { btnBulkBpm.textContent = `BPM ${done}/${total}…`; };
    showProgress(0, targets.length);
    try {
      const report = await analyzeList(targets, job, (done, total, path, error) => {
        if (!error) selectedLibPaths.delete(path);
        showProgress(done, total);
      });
      const result = resultText("Analyzed", { updated: report.analyzed + report.skipped, failed: report.failed, firstError: report.firstError });
      const left = targets.length - report.analyzed - report.skipped - report.failed;
      showToast(report.cancelled ? `Stopped · ${result} · ${left} left` : result, { type: report.failed > 0 ? "warn" : "ok" });
    } catch (err) {
      showToast(`BPM & Key: ${friendlyError(err).text}`, { type: "error" });
    } finally {
      restoreLabel();
      endLibBulkJob();
      renderLibraryList();
    }
  });

  btnExportPlaylist.addEventListener("click", async () => {
    const chosen = getBatchTargetTracks();
    if (chosen.length === 0) {
      showToast("No tracks to export", { type: "warn" });
      return;
    }
    await exportPlaylist(chosen, libFolderName());
  });

  // C3: Docked Player micro-interactions (hover timecode, click-to-locate)
  const dockLeftLocate = $<HTMLDivElement>("dock-left-locate");
  const miniSeekThumb = $<HTMLDivElement>("mini-seek-thumb");
  const miniSeekTip = $<HTMLSpanElement>("mini-seek-tip");
  dockLeftLocate.addEventListener("click", async () => {
    if (!playingLibPath) return;
    if (currentTab !== "library") await switchTab("library");
    if (!playingLibPath || locateLibraryRow(playingLibPath)) return;
    // Not in the open list: go to where it was played from
    clearLibraryFilters();
    await openLibraryPlace(isPlaceValid({ tab: "library", ...playedFrom }) ? playedFrom : ALL_TRACKS);
    if (playingLibPath && !locateLibraryRow(playingLibPath) && allTracks.some((t) => t.path === playingLibPath)) {
      await openLibraryPlace(ALL_TRACKS);
      locateLibraryRow(playingLibPath);
    }
  });
  miniSeekTrack.addEventListener("pointermove", (e) => {
    if (!libAudio || !Number.isFinite(libAudio.duration) || libAudio.duration <= 0) return;
    const ratio = miniSeekRatio(e.clientX);
    const left = `${ratio * 100}%`;
    miniSeekThumb.style.left = left;
    miniSeekTip.style.left = left;
    setText(miniSeekTip, formatSec(ratio * libAudio.duration));
    miniSeekTip.classList.remove("hidden");
  });
  miniSeekTrack.addEventListener("pointerleave", () => {
    miniSeekTip.classList.add("hidden");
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
      const dStr = wp.lastSyncedMs ? new Date(wp.lastSyncedMs).toLocaleString("en-GB") : "Never";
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
        syncWatched();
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

  await optional("saved queue", restoreQueue());

  if (chkSyncOnStart.checked) {
    const SYNC_START_DELAY_MS = 8000;
    const SYNC_MIN_AGE_MS = 60 * 60 * 1000;
    window.setTimeout(() => {
      const due = (config.watchedPlaylists || []).filter((w) => Date.now() - (w.lastSyncedMs || 0) > SYNC_MIN_AGE_MS);
      if (due.length > 0) syncWatchedPlaylists(due, true);
    }, SYNC_START_DELAY_MS);
  }

  // Damaged or locked settings and history: long enough to read, and nothing was overwritten
  for (const notice of await invoke<string[]>("get_storage_notices").catch(() => [])) {
    showToast(notice, { type: "warn", durationMs: 30_000 });
  }

  startAsciiArt({
    isPlaying: isPlayerRunning,
    // Asked for every picture of the strip, so its silhouette follows the deck here too
    isDownloading: () => {
      syncEqSilhouette();
      return isDownloading;
    },
    spectrum: readSpectrum,
  });
  recordPlace();
  await Promise.all([optional("FFmpeg", refreshFfmpegStatus()), optional("Library", refreshLibrary())]); // the first one starts a program, the list must not wait for it
  restoreLastPlayed().catch((err) => console.warn("Last song", err));
  if (!config.onboardingCompleted) {
    await openOnboardingModal();
  }
}

init().catch((err) => {
  console.error("Start", err);
  showToast(`Phazmo did not start completely: ${friendlyError(err).text}. Restart it`, { type: "error", sticky: true, durationMs: 60_000 });
});
