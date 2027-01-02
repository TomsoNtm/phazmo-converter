import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow, ProgressBarStatus } from "@tauri-apps/api/window";
import { join, tempDir } from "@tauri-apps/api/path";
import { open, save } from "@tauri-apps/plugin-dialog";
import { createBpmPill, createKeyPill, getHarmonicCompatibleKeys, parseCamelotLabel } from "./camelot";
import { setAsciiStage, setWindowShown, startAsciiArt, syncAsciiAccent } from "./asciiArt";
import { initAsciiCoverMorph } from "./asciiCoverMorph";
import { initDeckTransition } from "./deckTransition";
import { bindAccentPicker } from "./accentPicker";
import { activeAccent, applyAccentColor, loadAccentColor } from "./accentTheme";
import { bindBeam, closeBeam, isBeamOpen } from "./beam";
import { analyzeDownloaded, analyzeList, bindAnalyze, syncAnalyzeWithQueue } from "./analyze";
import { bindBatchTags, closeBatchTags, isBatchTagsOpen, openBatchTags, UNDO_TOAST_MS, type BatchReport } from "./batchTags";
import { bindChapters, canHaveChapters, openChapters, pageUrlOf, type Chapter } from "./chapters";
import { fitCanvas, type SharpCanvas } from "./canvas";
import { bindCommandPalette, closeCommandPalette, isCommandPaletteOpen, toggleCommandPalette } from "./commandPalette";
import { createArt } from "./containerArt";
import { cardLeft, cardsNeeded, CoverGate, GRID_GAP_Y, GRID_SPARE_ROWS, gridSize, layLines, type ListLine } from "./coverGrid";
import { CardPool, type CoverCard } from "./coverCards";
import { bindContextMenus, closeMenu, isMenuOpen, openMenu, placeInWindow, requestMenu, textBoxOf, type MenuBranch, type MenuEntry } from "./contextMenu";
import { closeActiveDmMenu, enhanceCustomSelects, isSelectOpen, syncCustomSelects } from "./customSelect";
import { bindDetails, setDetails } from "./details";
import { $, setText, setTip } from "./dom";
import { EQ_BANDS, type Spectrum } from "./spectrum";
import {
  bindQueue, closeQueueDrawer, createQueueBatch, isEngineBusy, listenToQueue, openQueueDrawer, playlistOrder, pumpBackgroundQueue, queue, queueDrawer,
  renameQueueFolder, renderQueueDrawer, renderQueueProgress, restoreNeedsCheckForFiles, restoreQueue, syncQueuePlayingState, writePlaylistFile,
  type QueueHost,
} from "./queue";
import { friendlyError, friendlyFolderError, NOT_A_LINK, resultText } from "./errors";
import { GoKeys } from "./goKeys";
import { ACTION_ICONS, CLOSE_ICON, DOWN_ICON, EDIT_ICON, HEART_FILLED_ICON, HEART_ICON, NOTE_ICON, PAUSE_ICON, PLAY_ICON, SPEAKER_ICON, SPINNER, UP_ICON } from "./icons";
import { FOLDER_COLORS, FOLDER_ICONS, folderColor, folderIconSvg, getFolderIcon, saveFolderColor, setFolderIcon } from "./folderColors";
import { beginLibraryDrag, endLibraryDrag, libraryDrag, makeCollectionDraggable, type LibraryDrag } from "./libraryDrag";
import { bindHeader, previewHeaderColor, renderHeader } from "./libraryHeader";
import { bindSidebar, previewPlaylistColor, renderSidebar, type SideTarget } from "./librarySidebar";
import { orderCollections, pruneCollectionOrder, renameCollectionPlace, saveCollectionOrder } from "./sideOrder";
import {
  camelotOf, duplicateGroups, folderColumns, lowerQualityDuplicates, mixNoteFor, matchesQuery, sortsByTempo, visibleTracks,
  hasSameItems, isAscending, keepSameTracks, nextSort, trackCollectionName, tracksWithText,
  type HarmonicMix, type LibrarySort, type LibraryView,
} from "./libraryView";
import {
  connectThumbServer, createAudioBlobUrl, createStreamedAudio, createThumb, decodePeaks, localStreamUrl, previewBlobUrl, readThumb, releaseAudio, STREAM_MIN_BYTES, thumbUrl, type DiskAudio,
} from "./localAudio";
import { bindListening, closeListening, isListeningOpen, openListening, syncListening, syncListeningTime, toggleListeningFullscreen } from "./listeningMode";
import { bindLyrics, closeLyrics, isLyricsOpen, syncLyricsTime, syncLyricsTrack, toggleLyrics } from "./lyrics";
import { clearMediaPanel, listenToMediaButtons, showMediaSong, syncMediaPlayback, type MediaButton, type MediaSong } from "./mediaControls";
import { bindTabIndicator, crossfade, flashRow, flip } from "./motion";
import { folderBelow, isInsideRoot, movedPath, NavHistory, parentInsideRoot, type NavPlace } from "./navigation";
import {
  addToFolder, askForCollectionName, askForNewFolder, askForNewName, askForPlaylist, bindPlaylists, closeFolderPopover, closePlaylistWindow, deleteFolder, FAVORITES_ID, folderById,
  isFavorite, isFolderPopoverOpen, isPlaylistWindowOpen, keepInPlaylists, loadPlaylists, moveInOpenPlaylist, openFolderPopover, openPlaylist, removeFromOpenPlaylist,
  renameInPlaylists, setFavorites, setFolderPicture, setOpenPlaylist, toggleFavorite, userFolders,
} from "./playlists";
import { isDownloaded, ownCoverOf } from "./playlistCover";
import type { PaletteCommand } from "./paletteGroups";
import { PlayQueue, type LoopMode } from "./playQueue";
import { bindRecentSources, recentSources, rememberSource } from "./recentSources";
import { bindReport } from "./report";
import { clearPlayerSession, loadPlayerSession, loadToolsOpen, savePlayerSession, saveToolsOpen, type PlayerSession } from "./sessionState";
import { bindShortcuts, closeShortcuts, isShortcutsOpen, openShortcuts } from "./shortcuts";
import { bindSourcePicker, closeSourcePicker, isSourcePickerOpen, openSourcePicker, pauseSourcePreview } from "./sourcePicker";
import { bindTagEditor, closeTagEditor, isEditingTagsOf, isTagEditorOpen, openTagEditor, requestCloseTagEditor, type CoverSource } from "./tagEditor";
import { buildSet, keySteps, SET_PROFILES, summarizeSet, type SetProfile } from "./setBuilder";
import { formatBpm, keyRelation, matchTempo, mixNote, TEMPO_RANGES } from "./tempo";
import {
  cleanMusicTitleClient, dirKey, dupLabel, foldText, formatBytes, formatDuration, formatMs, formatSec, formatTrimTime, isSupportedStreamingUrl,
  linksInText, sanitizeFilenameClient, toLink, withoutTracking,
} from "./text";
import { resolveTracklist, songTextOf, takeTracklist } from "./tracklist";
import {
  MIN_CLIP_SEC, applyTrimEdge, bindTimeEdit, clampEnd, clampStart, createEndWatch, cursorAt, fadeGain, fadeHandlePlaces, fadeLengths, isTrimmed, longestFade,
  nudgeSeconds, playFrom, setFadeValue, stepCursor, trimPoints, type TrimEdits,
} from "./trim";
import { bindTrimWindow, closeTrimWindow, handleTrimWindowKey, isTrimmingFile, isTrimWindowOpen, openTrimWindow, pauseTrimWindow, requestCloseTrimWindow, setTrimWindowVolume } from "./trimWindow";
import { bindUpNext, closeUpNext, isUpNextOpen, renderUpNext, toggleUpNext } from "./upNext";
import { bindUpdateWindow, closeUpdateWindow, isUpdateWindowOpen } from "./updateWindow";
import { startUsage, stopUsage } from "./usage";
import { bindUsbCopy, closeUsbCopy, isUsbCopyOpen, openUsbCopy } from "./usbCopy";
import { sliderToGain } from "./volumeCurve";
import { createWaveDetail, createWaveZoom, WHOLE_WAVE_BINS, ZOOM_TRACK_PX } from "./waveZoom";
import type {
  AudioFormat, AudioQuality, EncodingSpeed, StreamCandidate, TrackInfo, SourceMatch, SourceCandidate, ResolveResult,
  WatchedPlaylist, AppConfig, FfmpegStatus, FfmpegDownloadEvent, LibraryTrack, LibraryFolder, LibraryBrowseResult, LocalPlaylist,
  AudioQualityReport, CoreDepsInfo, BgQueueItem, PlaylistEntry, AudioMetrics, HotCue, SpectralWave, TrackStructure,
} from "./types";
import {
  beatGrid, checkSpectral, clipText, CUE_COLORS, drawBeatGrid, drawSnapFlash, hotCueAt, drawFade, drawHotCues, drawPlayhead, drawSilhouette, drawTimeAxis, drawWave, endAfterBars, playedEdge, silhouette, snapReachSec, snapToBeat, withoutSilence,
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
/** Tags a track came to the deck with, for the revert buttons. */
type DeckTags = Pick<TrackInfo, "title" | "artist" | "album" | "year">;
const originalTags = new WeakMap<TrackInfo, DeckTags>();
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
/** The other way round, after a second click on the same column. */
let libSortReversed = false;
/** Include subfolders, in a collection. */
let libSubfolders = localStorage.getItem("phazmo_lib_subfolders") === "1";
const ALL_SUBFOLDERS_KEY = "phazmo_lib_all_subfolders";
/** The same in All Tracks. Off: only the files that lie loose in the library folder. */
let libAllSubfolders = localStorage.getItem(ALL_SUBFOLDERS_KEY) !== "0";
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
/** The playhead of the deck until its audio is loaded. */
let deckCursorSec: number | null = null;
const deckEndWatch = createEndWatch();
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
  return { db: vizDataArray, sampleRate: vizAnalyser.context.sampleRate, gain: sliderToGain(globalVolume) };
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


// Waveform staggered spring reveal animation
let waveRevealT = 1;
let waveRevealAnimId: number | null = null;

let plFilterTimer: number | null = null;
function cancelPlaylistFilter(): boolean {
  if (plFilterTimer === null) return false;
  window.clearTimeout(plFilterTimer);
  plFilterTimer = null;
  return true;
}

// Export button morphing state
let exportSuccessTimer: number | null = null;
let exportButtonState: "idle" | "loading" | "success" | "error" = "idle";

// Global Volume State (Anti-Ear-Rape: default 60% UNMUTED, the curve is in volumeCurve.ts, persisted in localStorage)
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
/** The songs of the open place; folders inside of it are not opened here. */
let libraryTracks: LibraryTrack[] = [];
/** All songs known to the Library, by path. */
let tracksByPath = new Map<string, LibraryTrack>();
/** Folders inside of the open folder of the disk, and the songs in them. A playlist has none. */
let libContainers: LibraryFolder[] = [];
/** The folders of the disk in the sidebar. */
let libCollections: LibraryFolder[] = [];
let libContainerTracks: LibraryTrack[] = [];
/** The open place: All Tracks, a playlist (`openPlaylist()`), or else this folder of the disk. */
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
playQueue.setLoop(loopMode);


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
const selectFadeIn = $<HTMLSelectElement>("select-fade-in");
const selectFadeOut = $<HTMLSelectElement>("select-fade-out");
const btnAutoTrim = $<HTMLButtonElement>("btn-auto-trim");
const btnResetTrim = $<HTMLButtonElement>("btn-reset-trim");
const waveformWrap = $<HTMLDivElement>("waveform-wrap");
const waveformCanvas = $<HTMLCanvasElement>("waveform-canvas");
const waveformSkeleton = $<HTMLDivElement>("waveform-skeleton");
const waveSkelLabel = $<HTMLSpanElement>("wave-skel-label");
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
const btnPaste = $<HTMLButtonElement>("btn-paste");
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
  const parts: Node[] = [];
  const durEl = document.createElement("span");
  const pick = chapterPicks.get(t);
  durEl.textContent = trackLength(pick ? (pick.endSec - pick.startSec) * 1000 : t.durationMs);
  parts.push(durEl);

  if (t.duplicateStatus !== "none") {
    const dupEl = document.createElement("span");
    dupEl.className = "badge-dup";
    dupEl.textContent = dupLabel(t.duplicateStatus);
    parts.push(dupEl);
  }

  const cached = deckMusicalCache.get(musicalKeyOf(t));
  const bpmVal = t.bpm ?? cached?.bpm;
  const keyRaw = t.initialKey ?? (cached ? `${cached.camelot} (${cached.key})` : undefined);

  if (config?.autoBpmKey !== false && bpmVal) {
    parts.push(createBpmPill(bpmVal));
  }
  if (config?.autoBpmKey !== false && keyRaw) {
    const keyEl = createKeyPill(keyRaw);
    keyEl.textContent = keyEl.textContent!.replace(" · ", " ");
    parts.push(keyEl);
  }
  previewStats.replaceChildren(...parts.flatMap((part, i) => {
    if (i === 0) return [part];
    const dot = document.createElement("span");
    dot.className = "stats-dot";
    dot.textContent = "·";
    return [dot, part];
  }));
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
const chkPlaylistM3u8 = $<HTMLInputElement>("chk-playlist-m3u8");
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
const spekDetails = $<HTMLElement>("spek-details");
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
const btnBulkMove = $<HTMLButtonElement>("btn-bulk-move");
const btnBulkAll = $<HTMLButtonElement>("btn-bulk-all");
const btnBulkClear = $<HTMLButtonElement>("btn-bulk-clear");
const depYtdlpVer = $<HTMLSpanElement>("dep-ytdlp-ver");
const depFfmpegVer = $<HTMLSpanElement>("dep-ffmpeg-ver");
const depFfmpegState = $<HTMLSpanElement>("dep-ffmpeg-state");
const btnUpdateYtdlp = $<HTMLButtonElement>("btn-update-ytdlp");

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
let obSelectedFmt: AudioFormat = "m4a";
let obSelectedQ: AudioQuality = "best";
let draggingLibraryPath: string | null = null;

function applyGlobalVolume(rawVal: number) {
  const clamped = Math.max(0, Math.min(1, rawVal));
  globalVolume = clamped;
  if (clamped > 0.02) lastNonZeroVolume = clamped;
  localStorage.setItem("sounddrop_volume_v2", String(clamped));

  // Logarithmic/quadratic curve for smooth human-ear loudness control
  const gain = sliderToGain(clamped);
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
}

function toggleGlobalMute() {
  if (globalVolume > 0.005) {
    lastNonZeroVolume = globalVolume;
    applyGlobalVolume(0);
  } else {
    applyGlobalVolume(lastNonZeroVolume);
  }
}

/** Files from this computer, one or a whole batch. */
function isLocalDeck(): boolean {
  return Boolean(resolved?.tracks.length) && resolved!.tracks.every((t) => t.bestStream?.url.startsWith("local::"));
}

/** Neither a link, nor a path, nor a pasted tracklist: the button looks for a song with this name. */
const isSongName = (text: string) =>
  text !== "" && linksInText(text).length === 0 && !/^[a-z]:\\/i.test(text) && !/^\S+[/\\]\S*$/.test(text) &&
  !(chkPasteTracklist.checked && songTextOf(text));

function syncAnalyzeButtonState() {
  const inputVal = urlInput.value.trim();
  const matchesLoaded =
    Boolean(resolved) &&
    (inputVal === resolved!.permalinkUrl || (lastResolvedRawInput !== "" && inputVal === lastResolvedRawInput));
  const loadedLocal = matchesLoaded && isLocalDeck();
  btnQuickDl.classList.toggle("hidden", matchesLoaded || linksInText(inputVal).length === 0);
  btnResolve.classList.toggle("is-loaded", Boolean(loadedLocal));
  btnResolve.classList.toggle("is-secondary", matchesLoaded);
  resolveArrow.textContent = loadedLocal ? "LOADED" : !matchesLoaded && isSongName(inputVal) ? "SEARCH" : "ANALYZE";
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
  metaYearInput.value = t.year ? String(t.year) : "";
  syncMetaReverts();
  syncDeckFilename(t);
  syncSingleTrackHeader();
  renderSingleTrackStats(t);
}

const META_INPUTS: Record<keyof DeckTags, HTMLInputElement> = {
  title: metaTitleInput, artist: metaArtistInput, album: metaAlbumInput, year: metaYearInput,
};
const META_FIELDS = Object.keys(META_INPUTS) as (keyof DeckTags)[];
const metaRevertButton = (field: keyof DeckTags) =>
  metaEditor.querySelector<HTMLButtonElement>(`.meta-revert-btn[data-revert-for="${META_INPUTS[field].id}"]`);

/** A tag that differs from the one the track came with has a button to bring it back. */
function syncMetaReverts() {
  const t = getActiveDeckTrack();
  const original = t && originalTags.get(t);
  for (const field of META_FIELDS) {
    metaRevertButton(field)?.classList.toggle("hidden", !original || META_INPUTS[field].value === String(original[field] ?? ""));
  }
}

function revertDeckTag(field: keyof DeckTags) {
  const t = getActiveDeckTrack();
  const original = t && originalTags.get(t);
  if (!t || !original) return;
  const edited = handEdited.get(t);
  // An album that only followed the typed title goes back with it
  const isAlbumToo = field === "title" && t.album === t.title && !edited?.has("album");
  Object.assign(t, { [field]: original[field] });
  if (isAlbumToo) t.album = original.album;
  if (field !== "year") edited?.delete(field);
  showDeckTags(t);
  META_INPUTS[field].focus(); // the button is hidden now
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
  placeDeckCursor(startSec);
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

/** Adds items to the queue and starts it; those of a playlist become a batch, which writes its playlist file. */
async function queueExport(newItems: BgQueueItem[], batchTitle: string | null, order?: PlaylistEntry[]): Promise<boolean> {
  if (!(await confirmDiskSpace(newItems))) return false;
  if (batchTitle && (newItems.length > 1 || order)) {
    const batch = createQueueBatch(batchTitle, folderInput.value, order);
    newItems.forEach((it) => { it.batchId = batch.id; });
  }
  queue.items.push(...newItems);
  exportErrorEl.classList.add("hidden");
  renderQueueDrawer();

  if (isEngineBusy() || queue.paused) {
    showToast(
      queue.paused
        ? `Added ${newItems.length} ${newItems.length === 1 ? "track" : "tracks"} to paused Downloads`
        : `Added ${newItems.length} ${newItems.length === 1 ? "track" : "tracks"} to Downloads`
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

function confirmDialog(opts: { title: string; detail: string; confirmLabel?: string; cancelLabel?: string; danger?: boolean }): Promise<boolean> {
  return new Promise((resolve) => {
    confirmTitleEl.textContent = opts.title;
    confirmDetailEl.textContent = opts.detail;
    btnConfirmOk.textContent = opts.confirmLabel || "Confirm";
    btnConfirmCancel.textContent = opts.cancelLabel || "Cancel";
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
  const ttl = opts?.durationMs ?? (opts?.actionLabel ? 4800 : inferredType === "error" || inferredType === "warn" ? 4500 : 2800);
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

/** The file that the next click on Delete removes. */
let deckDeleteAsked: string | null = null;
let deckDeleteTimer = 0;
function askDeckDelete(path: string | null) {
  window.clearTimeout(deckDeleteTimer);
  deckDeleteTimer = 0;
  deckDeleteAsked = path;
  btnDeckDelete.classList.toggle("confirming", path !== null);
  const label = path === null ? "Delete File" : "Click Again to Delete";
  btnDeckDelete.dataset.tip = label;
  btnDeckDelete.setAttribute("aria-label", label);
  // A forgotten question must not turn a later click into a deletion
  if (path !== null) deckDeleteTimer = window.setTimeout(() => askDeckDelete(null), 5000);
}

function syncDeckFileButtons() {
  btnDeckSpek.classList.toggle("hidden", !getActiveDeckTrack()?.bestStream);
  const path = deckDeletablePath();
  btnDeckDelete.classList.toggle("hidden", path === null);
  if (deckDeleteAsked !== null && deckDeleteAsked !== path) askDeckDelete(null);
}

/** Spectrogram of the saved file, the opened file, or the preview of a track that is not downloaded yet. */
async function openDeckSpek() {
  const t = getActiveDeckTrack();
  if (!t) return;
  const saved = deckSavedPath();
  if (saved) return openSpekModal(t.title, saved);
  const local = localPathOf(t);
  if (local) return openSpekModal(t.title, local, { canNormalize: false });
  const ready = ensurePreviewAudioLoaded(t).then(Boolean, () => false);
  await openSpekModal(t.title, `preview:${t.id}`, { trackId: t.id, canNormalize: false, ready });
}

/** The spectrogram with what the export does to the sound of the deck. */
function openQualityDetails() {
  openDeckSpek();
  spekDetails.classList.remove("hidden");
  renderSoundFacts();
}

function renderSoundFacts() {
  const facts = deckSoundFacts();
  spekDetails.replaceChildren(...facts.map(({ name, value, isWarn }) => {
    const pair = document.createElement("div");
    const dt = document.createElement("dt");
    dt.textContent = name;
    const dd = document.createElement("dd");
    dd.textContent = value;
    dd.classList.toggle("is-warn", isWarn === true);
    pair.append(dt, dd);
    return pair;
  }));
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
  stopDeckTimers();
  cancelPlaylistFilter();
  exportButtonState = "idle";
  queue.jobs.clear();
  queue.trackJobs.clear();
  renderPreview();
}

/** A saved file has moved, or is gone without `newPath`. */
function followSavedFile(path: string, newPath?: string) {
  for (const job of [...queue.jobs.values(), ...queue.trackJobs.values()]) if (job.outputPath === path) job.outputPath = newPath;
  if (newPath) for (const it of queue.items) if (it.outputPath === path) it.outputPath = newPath;
  if (lastSavedOutputPath !== path) return;
  if (newPath) lastSavedOutputPath = newPath;
  else clearRevealState();
}

/** Only for a real trap: a lossless format cannot give back what a lossy source has lost. The signal path tells the rest. */
function updateUpscaleWarning() {
  const t = getActiveDeckTrack() ?? resolved?.tracks[0];
  const codec = t && sourceCodec(t);
  const fmt = selectedFormat;
  const isTrap = codec !== undefined && !isLosslessCodec(codec) && (fmt === "flac" || fmt === "wav");
  upscaleWarnEl.classList.toggle("hidden", !isTrap);
  if (!isTrap) return;
  const native = { aac: "M4A", opus: "OPUS", mp3: "MP3" }[codec] ?? "M4A / OPUS";
  upscaleWarnEl.textContent = `Lossy source — ${fmt.toUpperCase()} adds file size without extra detail. ${native} recommended.`;
}

let spekSeq = 0;
/** The running Spek scan. It keeps its file open, also after the window is closed. */
let spekScan: { path: string; done: Promise<unknown> } | null = null;

/** `trackId`: the preview of this deck track is read once it is `ready`, and `path` only names it. */
async function openSpekModal(title: string, path: string, { trackId, canNormalize = true, ready }: { trackId?: number; canNormalize?: boolean; ready?: Promise<boolean> } = {}) {
  const seq = ++spekSeq;
  spekCurrentPath = path;
  spekCurrentTitle = title;
  spekTitle.textContent = title;
  spekMeta.textContent = "\u00a0"; // keeps the height of its line
  spekDot.className = "spek-dot hidden";
  spekDot.dataset.tip = "";
  btnSpekNormalize.classList.add("hidden");
  btnSpekNormalize.disabled = false;
  btnSpekNormalize.textContent = "Normalize -14 LUFS";
  spekChart.classList.add("hidden");
  spekDetails.classList.add("hidden");
  spekLoading.classList.remove("hidden");
  spekModal.classList.remove("hidden");

  if (ready) {
    const isReady = await ready;
    if (seq !== spekSeq || !isShown(spekModal)) return;
    if (!isReady) {
      spekLoading.classList.add("hidden");
      spekMeta.textContent = "The preview could not be loaded";
      return;
    }
  }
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
    const verdict = document.createElement("span");
    verdict.className = `spek-verdict ${rep.tier}`;
    verdict.textContent = rep.badge;
    spekMeta.textContent = ` · ~${rep.cutoffKhz.toFixed(0)} kHz ceiling · ${rep.bitrateKbps > 0 ? `${rep.bitrateKbps} kbps` : "VBR"} · ${(rep.sampleRateHz / 1000).toFixed(1)} kHz${lufsPart}`;
    spekMeta.prepend(verdict);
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
  const host = /^(?:ytdlp::)?https?:\/\/([^/:]+)/i.exec(url.startsWith("ytdlp::") ? url : t.permalinkUrl || url)?.[1].toLowerCase() ?? "";
  if (/(^|\.)(soundcloud\.com|sndcdn\.com|snd\.sc)$/.test(host)) return "SoundCloud";
  const name = host.split(".").slice(-2)[0];
  return name ? name[0].toUpperCase() + name.slice(1) : "Source";
}

const signalRow = $<HTMLDivElement>("signal-row");
const btnQuality = $<HTMLButtonElement>("btn-quality");
const qualityText = $<HTMLSpanElement>("quality-text");
const lufsText = (lufs: number) => `${lufs.toFixed(1)} LUFS`;

/** "AAC 256 · -9.4 LUFS": the file that comes out and how loud its sound is. The rest stands in the spectrogram window. */
function syncQualityPill() {
  const t = getActiveDeckTrack();
  signalRow.classList.toggle("hidden", !t);
  if (!t) return;
  const { target } = exportPlan(t, isTrimActive() || hasFades());
  const lufs = deckMetrics?.integratedLufs;
  setText(qualityText, [target, ...(typeof lufs === "number" ? [lufsText(lufs)] : [])].join(" · "));
  btnQuality.setAttribute("aria-label", `Sound quality: ${qualityText.textContent}. Open the spectrogram`);
}

/** From the source to the file. A warning only for a lossless format made from a lossy sound, which is a waste of space. */
function deckSoundFacts(): { name: string; value: string; isWarn?: boolean }[] {
  const t = getActiveDeckTrack();
  if (!t) return [];
  const { codec, how, target } = exportPlan(t, isTrimActive() || hasFades());
  const isLossless = isLosslessCodec(codec);
  const result = {
    copy: "exact copy",
    encode: isLossless ? "1 encode" : codec ? "1 re-encode" : "encoded",
    unpack: codec === undefined ? "uncompressed or lossless" : isLossless ? "no lossy step" : "lossy source",
    unknown: "copied when the source has the same codec",
  }[how];
  const { cutoffKhz = 0, integratedLufs, truePeakDb } = deckMetrics ?? {};
  const gain = liveGain();
  return [
    { name: "Source", value: `${sourceSite(t)} · ${codec ? CODEC_NAMES[codec] ?? codec.toUpperCase() : "Audio"}` },
    { name: "Saved as", value: target },
    { name: "Conversion", value: result, isWarn: how === "unpack" && codec !== undefined && !isLossless },
    ...(cutoffKhz > 0 ? [{ name: "Ceiling", value: `${cutoffKhz.toFixed(1)} kHz` }] : []),
    ...(typeof integratedLufs === "number" ? [{ name: "Loudness", value: `${lufsText(integratedLufs)}${typeof truePeakDb === "number" ? ` · peak ${truePeakDb.toFixed(1)} dB` : ""}` }] : []),
    ...(gain ? [{ name: "Preview", value: `${gain.db < 0 ? "−" : "+"}${Math.abs(gain.db).toFixed(1)} dB, as loud as the export${gain.isCapped ? " can be here; the file will be louder" : ""}` }] : []),
  ];
}

/** Everything that tells what the export will do with the sound. */
function syncStreamCopyPill() {
  syncQualityPill();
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
/** Finer bins for a deep zoom. */
const deckDetail = createWaveDetail(() => drawWaveform());

const fakeLosslessPill = $<HTMLSpanElement>("fake-lossless");
const FAKE_LOSSLESS_KHZ = 16.5;
const TARGET_LUFS = -14;
/** The export keeps true peaks under this level. */
const TARGET_PEAK_DB = -1.5;

/** What was measured in a file, kept for a deck that gets it again. */
interface DeckResults { bars?: number[]; spectral?: SpectralWave; metrics?: AudioMetrics; structure?: TrackStructure }
const DECK_RESULTS_KEPT = 8;
/** By file with its time and size, the one used last at the end. */
const deckResults = new Map<string, DeckResults>();
let deckResult: DeckResults = {};

function resultsOf(file: DiskAudio | null): DeckResults {
  if (!file) return {}; // converted for this preview only
  const key = `${file.path.toLowerCase()}|${file.modifiedMs}|${file.sizeBytes}`;
  const results = deckResults.get(key) ?? {};
  deckResults.delete(key);
  deckResults.set(key, results);
  if (deckResults.size > DECK_RESULTS_KEPT) deckResults.delete(deckResults.keys().next().value!);
  return results;
}

function resetDeckAnalysis() {
  deckResult = {};
  deckSpectral = null;
  deckMetrics = null;
  deckStructure = null;
  deckBeats = [];
  deckAudioPath = null;
  deckDetail.clear();
  syncMetrics();
  syncDjRow();
}

function syncMetrics() {
  const m = deckMetrics;
  const t = getActiveDeckTrack();
  const isFake = Boolean(m && t && localPathOf(t) && isLosslessCodec(sourceCodec(t)) && m.cutoffKhz > 0 && m.cutoffKhz <= FAKE_LOSSLESS_KHZ);
  fakeLosslessPill.classList.toggle("hidden", !isFake);
  syncQualityPill();
  syncLiveGain();
  // The measuring may end while they are read
  if (isShown(spekDetails)) renderSoundFacts();
}

/** The preview plays as loud as the export will be while Normalize is on; null while it is off or nothing was measured. */
function liveGain(): { db: number; isCapped: boolean } | null {
  const lufs = deckMetrics?.integratedLufs;
  if (!chkNormalize.checked || typeof lufs !== "number" || !Number.isFinite(lufs)) return null;
  const db = TARGET_LUFS - lufs;
  // A quiet file with loud peaks would distort here; the export has a limiter for them
  const room = typeof deckMetrics?.truePeakDb === "number" ? TARGET_PEAK_DB - deckMetrics.truePeakDb : 0;
  return db > 0 && db > room ? { db: Math.max(0, room), isCapped: true } : { db, isCapped: false };
}

function syncLiveGain() {
  const db = liveGain()?.db ?? 0;
  if (vizAudioCtx && previewGainNode) previewGainNode.gain.setTargetAtTime(10 ** (db / 20), vizAudioCtx.currentTime, 0.015);
}

/** Measures the audio of the deck. Every part is optional: without it the deck works as before.
 * Each part runs its own program, so the picture comes first: the bars, then their colors, and the numbers when both are on the screen. */
async function analyzeDeckAudio(track: TrackInfo, localPath: string | null, opened: DiskAudio | null, mySeq: number) {
  const isCurrent = () => mySeq === previewLoadSeq && getActiveDeckTrack() === track;
  const file = opened ?? (await invoke<DiskAudio | null>("prepare_audio_preview", { track, minBytes: 0 }).catch(() => null));
  if (!isCurrent()) return;
  const results = resultsOf(file);
  if (waveformBars.length === 0) {
    if (results.bars) showWaveBars(results.bars);
    else results.bars = (await loadWaveform(track, localPath)) ?? undefined;
    if (!isCurrent()) return;
  }
  const path = localPath ?? file?.path;
  if (path) {
    deckResult = results;
    deckAudioPath = path;
    try {
      results.spectral ??= checkSpectral(await invoke<SpectralWave>("compute_spectral_waveform", { path, bins: WHOLE_WAVE_BINS })) ?? undefined;
    } catch {}
    if (!isCurrent()) return;
    if (results.spectral) {
      deckSpectral = results.spectral;
      drawWaveform();
    }
    loadDeckStructure();
    loadDeckMetrics(path, results, isCurrent);
  }
  autoAnalyzeSingleTrackMusical(track, localPath);
}

async function loadDeckMetrics(path: string, results: DeckResults, isCurrent: () => boolean) {
  results.metrics ??= await invoke<AudioMetrics>("quick_audio_metrics", { path }).catch(() => undefined);
  if (!results.metrics || !isCurrent()) return;
  deckMetrics = results.metrics;
  syncMetrics();
}

/** Beats and cue points, only for Beat Tools. */
async function loadDeckStructure() {
  const path = deckAudioPath;
  if (!path || !chkDjTools.checked || deckStructure) return;
  const results = deckResult;
  results.structure ??= await invoke<TrackStructure>("analyze_track_structure", { path }).catch(() => undefined);
  const { structure } = results;
  if (!structure || deckAudioPath !== path) return;
  deckStructure = structure;
  deckBeats = beatGrid(structure.beatTimesSec ?? [], structure.bpm, structure.firstBeatSec, trackDurationSec);
  if (typeof structure.firstBeatSec === "number") firstBeats.set(cuePathKey(path), structure.firstBeatSec);
  syncDjRow();
  drawWaveform();
}

// Hot cues (Beat Tools). Those of files are kept by path, so an export from the Library finds them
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
const NO_CUES: HotCue[] = [];
/** The same array until the cues change. */
const cuesOf = (t: TrackInfo): HotCue[] => hotCues.get(cueKeyOf(t)) ?? NO_CUES;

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
/** `reachSec`: how near a beat has to be. Without it the nearest one counts, like for a key pressed to the music. */
function snapSec(sec: number, reachSec?: number): number {
  if (!chkDjTools.checked || !isSnapOn) return sec;
  const beat = Math.min(snapToBeat(deckBeats, sec, reachSec), trackDurationSec);
  if (beat !== sec && beat !== snapFlash.sec) {
    snapFlash = { sec: beat, atMs: performance.now() };
    playWaveAccents();
  }
  return beat;
}
/** Under the pointer only a beat close to it counts. */
function snapPointed(sec: number): number {
  const { viewStart, viewEnd } = getViewWindow();
  return snapSec(sec, snapReachSec(viewEnd - viewStart, waveformWrap.clientWidth));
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

/** Ends everything on the deck that waits or moves by itself. What was half done is drawn in its final state. */
function stopDeckTimers() {
  // Stopping only the timer would leave the button armed for good
  if (deckDeleteAsked !== null) askDeckDelete(null);
  if (waveRevealAnimId === null && waveAccentFrame === null) return;
  if (waveRevealAnimId !== null) cancelAnimationFrame(waveRevealAnimId);
  if (waveAccentFrame !== null) cancelAnimationFrame(waveAccentFrame);
  waveRevealAnimId = waveAccentFrame = null;
  waveRevealT = 1;
  snapFlash.atMs = -Infinity;
  cuePressedMs.fill(-Infinity);
  drawWaveform();
}

/** The preview may also belong to a row of the playlist. */
const deckAudio = () => (previewAudio !== null && previewTrackId === getActiveDeckTrack()?.id ? previewAudio : null);
const deckPositionSec = () => deckAudio()?.currentTime ?? deckCursorSec ?? trimStartSec;

function placeDeckCursor(sec: number) {
  const audio = deckAudio();
  if (audio) audio.currentTime = sec;
  deckCursorSec = audio ? null : sec;
}

/** Hands the playhead that was placed before the audio was there to the loaded audio. */
function takeDeckCursor(audio: HTMLAudioElement) {
  const sec = deckCursorSec ?? trimStartSec;
  deckCursorSec = null;
  if (sec > 0) audio.currentTime = cursorAt(sec, trackDurationSec);
}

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

/** Sets an empty cue at the playhead, or plays from one that is set. */
function pressHotCue(num: number) {
  const t = getActiveDeckTrack();
  if (!t || !isLengthKnown(t)) return;
  const cues = cuesOf(t);
  const cue = cues.find((c) => c.num === num);
  if (!cue) {
    const startSec = Math.round(snapSec(deckPositionSec()) * 1000) / 1000;
    changeCues(t, [...cues, { name: `Cue ${num + 1}`, startSec, num }]);
  } else {
    placeDeckCursor(cue.startSec);
    if (!isDeckPlaying()) btnPlayPreview.click();
  }
  cuePressedMs[num] = performance.now();
  cueButtons[num].animate({ filter: ["brightness(1.25)", "none"] }, { duration: CUE_ACCENT_MS, easing: "ease-out" });
  playWaveAccents();
}

function clearHotCue(num: number) {
  const t = getActiveDeckTrack();
  const cue = t && cuesOf(t).find((c) => c.num === num);
  if (!cue) return;
  const others = () => cuesOf(t).filter((c) => c.num !== num);
  changeCues(t, others());
  showToast(`Hot cue ${num + 1} cleared`, { key: "hot-cue", actionLabel: "Undo", onAction: () => changeCues(t, [...others(), cue]) });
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

function toggleSnap(isOnDeck = true) {
  isSnapOn = !isSnapOn;
  localStorage.setItem("phazmo_snap", isSnapOn ? "1" : "0");
  syncDjRow();
  if (isOnDeck && isSnapOn && deckBeats.length === 0) showToast("Snap to Beat is on. It works as soon as the beats of a track are known", { key: "snap" });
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
const deckZoom = createWaveZoom({
  wrap: waveformWrap,
  badge: $<HTMLSpanElement>("zoom-badge"),
  track: $<HTMLDivElement>("wave-zoom-track"),
  thumb: $<HTMLDivElement>("wave-zoom-thumb"),
}, {
  total: () => trackDurationSec,
  redraw: () => drawWaveform(),
  onPanStart() {
    waveHoverSec = null;
    waveformHud.classList.add("hidden");
  },
});

function getViewWindow() {
  const { start, end } = deckZoom.view();
  return { viewStart: start, viewEnd: end };
}

function resetZoomInstant() {
  deckZoom.reset();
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
    placeDeckCursor(start);
    setTrim(start, trimEndSec);
  } else {
    const end = clampEnd(sec, trimStartSec, trackDurationSec);
    if (deckPositionSec() > end) placeDeckCursor(Math.max(trimStartSec, end - 1));
    setTrim(trimStartSec, end);
  }
}

/** Sets START or END exactly at `sec`; `refusal` says why when no clip would be left. */
function placeTrimEdge(which: "start" | "end", sec: number, refusal: string): boolean {
  const t = getActiveDeckTrack();
  if (!t) return false;
  if (!isLengthKnown(t)) {
    showToast("The length of this track is not known until its audio is loaded", { type: "warn", key: "trim-edge" });
    return false;
  }
  const next = applyTrimEdge({ start: trimStartSec, end: trimEndSec }, which, sec, trackDurationSec, deckPositionSec());
  if (!next) {
    showToast(refusal, { type: "info", key: "trim-edge" });
    return false;
  }
  lastTrimHandle = which;
  if (next.cursor !== null) placeDeckCursor(next.cursor);
  clearRevealState();
  setTrim(next.start, next.end);
  deckEndWatch.reset();
  return true;
}

/** Sets START or END at the playhead, or at the place the menu was opened for. */
const setTrimEdge = (which: "start" | "end", at = snapSec(deckPositionSec())) =>
  placeTrimEdge(which, at, `Click the waveform where the clip should ${which} first`);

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
      type: "ok", actionLabel: "Open in Explorer", onAction: openSlicesFolder,
    });
  } catch (err) {
    showToast(`WAV slice: ${friendlyError(err).text}`, { type: "error" });
  } finally {
    isSlicing = false;
    syncSliceButton();
  }
}

function openSlicesFolder() {
  invoke("open_folder", { path: `${folderInput.value.replace(/[\\/]+$/, "")}\\Slices` })
    .catch((err) => showToast(`Could not open the folder: ${friendlyError(err).text}`, { type: "error" }));
}

/** Hand a file to the system, so it can be dropped into another program. `drag` is what a playlist of the sidebar takes instead. */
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
        if (!libraryDrag()) endReorder(); // not that of a newer drag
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
  stopDeckTimers();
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

/** Shown until the bars of a track are known. */
const FLAT_BARS = Array<number>(140).fill(35);
const deckFades = () => fadeLengths(trimStartSec, trimEndSec, Number(selectFadeIn.value), Number(selectFadeOut.value));
const deckShownSec = () => (isWaveScrubbing && scrubPreviewSec !== null ? scrubPreviewSec : deckPositionSec());

/**
 * The waveform without anything that moves, once as not played and once as played. The parts of both that lie before
 * and after the playhead make the picture, so playing draws no bars.
 */
const waveLayers = [-Infinity, Infinity].map((now) => ({ now, ctx: document.createElement("canvas").getContext("2d")!, drawnFrom: null as unknown[] | null }));
let waveLayersOf: unknown[] = [];

/** `isPlayed`: something was played already, so that layer is on the picture too. */
function syncWaveLayers({ w, h, dpr }: SharpCanvas, isPlayed: boolean) {
  const { viewStart, viewEnd } = getViewWindow();
  const isDj = chkDjTools.checked;
  const zoomed = deckZoom.isZoomed();
  const view = { start: viewStart, end: viewEnd, total: trackDurationSec };
  const detail = deckDetail.pick(deckAudioPath, deckSpectral, view, w / dpr);
  const drawnFrom = [
    w, h, dpr, viewStart, viewEnd, trackDurationSec, trimStartSec, trimEndSec, selectFadeIn.value, selectFadeOut.value,
    isDj, zoomed, waveformBars, deckSpectral, detail, deckBeats, waveRevealT, activeAccent().primary,
  ];
  if (!hasSameItems(drawnFrom, waveLayersOf)) waveLayersOf = drawnFrom;
  const outdated = waveLayers.filter((layer, i) => layer.drawnFrom !== waveLayersOf && (i === 0 || isPlayed));
  if (outdated.length === 0) return;

  const bars = waveformBars.length > 0 ? waveformBars : FLAT_BARS;
  const xOf = (sec: number) => ((sec - viewStart) / Math.max(0.01, viewEnd - viewStart)) * w;
  const fades = deckFades();
  // The bars rise from left to right and slow down at their height
  const reveal = (i: number, count: number) => {
    const local = Math.max(0, Math.min(1, (waveRevealT - (i / count) * 0.35) / 0.65));
    return 1 - Math.pow(1 - local, 3);
  };
  for (const waveLayer of outdated) {
    const { now, ctx } = waveLayer;
    waveLayer.drawnFrom = waveLayersOf;
    if (ctx.canvas.width !== w || ctx.canvas.height !== h) Object.assign(ctx.canvas, { width: w, height: h }); // This clears it too
    else {
      ctx.globalAlpha = 1;
      ctx.clearRect(0, 0, w, h);
    }
    const layer: SharpCanvas = { ctx, w, h, dpr };
    drawWave(layer, { bars, spectral: deckSpectral, detail }, view, { start: trimStartSec, end: trimEndSec, now }, waveRevealT < 1 ? reveal : undefined);
    if (isDj) drawBeatGrid(layer, deckBeats, view);
    if (trackDurationSec > 1) drawTimeAxis(layer, view, zoomed ? ZOOM_TRACK_PX : 0);
    if (fades.fadeIn) drawFade(layer, xOf(trimStartSec), xOf(trimStartSec + fades.fadeIn), true);
    if (fades.fadeOut) drawFade(layer, xOf(trimEndSec - fades.fadeOut), xOf(trimEndSec), false);
  }
}

/** What the canvas shows now. While a track plays, most frames of the screen are equal to the one before. */
let waveFrameOf: unknown[] = [];

/** The picture of this moment: the ready waveform, and over it only what moves. Touches no element besides the canvas and the time. */
function drawWaveFrame() {
  const canvas = fitCanvas(waveformCanvas, waveformWrap);
  if (!canvas) return;
  const { ctx, w, h, dpr } = canvas;
  const { viewStart, viewEnd } = getViewWindow();
  const view = { start: viewStart, end: viewEnd, total: trackDurationSec };
  const xOf = (sec: number) => ((sec - viewStart) / Math.max(0.01, viewEnd - viewStart)) * w;
  const currentSec = deckShownSec();
  setText(trimPlayheadEl, formatTrimTime(currentSec, deckZoom.isZoomed() || isTrimActive()));
  const playedW = playedEdge(canvas, deckSpectral !== null, currentSec, view);
  syncWaveLayers(canvas, playedW > 0);

  const isInView = (sec: number) => sec >= viewStart && sec <= viewEnd;
  const deckTrack = getActiveDeckTrack();
  const isDj = chkDjTools.checked && deckTrack !== null;
  const cues = isDj ? cuesOf(deckTrack) : NO_CUES;
  const flash = isDj ? accentLeft(snapFlash.atMs, SNAP_FLASH_MS) : 0;
  const cueAccent = (num: number) => (isDj ? accentLeft(cuePressedMs[num], CUE_ACCENT_MS) : 0);
  const hoverX = !isWaveScrubbing && waveHoverSec !== null && isInView(waveHoverSec) ? Math.round(xOf(waveHoverSec)) : null;
  const playheadX = isInView(currentSec) ? Math.round(xOf(currentSec)) : null;
  // The size is among the parts of the layers, so a new one is always drawn
  const frameOf = [waveLayersOf, playedW, playheadX, hoverX, cues, flash, flash > 0 ? snapFlash.sec : null, ...cuePressedMs.map((_, num) => cueAccent(num))];
  if (hasSameItems(frameOf, waveFrameOf)) return;
  waveFrameOf = frameOf;

  const [rest, played] = waveLayers;
  ctx.clearRect(0, 0, w, h);
  ctx.drawImage(rest.ctx.canvas, 0, 0);
  if (playedW > 0) {
    ctx.clearRect(0, 0, playedW, h);
    ctx.drawImage(played.ctx.canvas, 0, 0, playedW, h, 0, 0, playedW, h);
  }

  if (isDj) {
    drawSnapFlash(canvas, snapFlash.sec, view, flash);
    drawHotCues(canvas, cues, view, cueAccent);
  }
  // Draw subtle hover crosshair hairline when hovering over waveform
  if (hoverX !== null) {
    ctx.fillStyle = "rgba(244, 244, 246, 0.28)";
    ctx.fillRect(hoverX, 0, Math.max(1, dpr), h);
  }
  if (playheadX !== null) drawPlayhead(canvas, playheadX);
}

/** After any change of the view, the selection or the track: the picture, the handles and the times. */
function drawWaveform() {
  drawWaveFrame();
  const cssW = waveformWrap.getBoundingClientRect().width;
  if (cssW <= 0) return;
  const { viewStart, viewEnd } = getViewWindow();
  const viewSpan = Math.max(0.01, viewEnd - viewStart);
  const zoomed = deckZoom.isZoomed();
  deckZoom.syncParts();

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

  const xOf = (sec: number) => ((sec - viewStart) / viewSpan) * cssW;
  const [xIn, xOut] = [xOf(trimStartSec + fades.fadeIn), xOf(trimEndSec - fades.fadeOut)];
  const [leftIn, leftOut] = fadeHandlePlaces(xIn, xOut, cssW);
  for (const [el, x, len, left] of [
    [fadeHandleIn, xIn, fades.fadeIn, leftIn],
    [fadeHandleOut, xOut, fades.fadeOut, leftOut],
  ] as const) {
    el.classList.toggle("hidden", !deckTrack || !isLengthKnown(deckTrack) || x < -1 || x > cssW + 1);
    el.classList.toggle("is-set", len > 0);
    el.style.left = `${left}px`;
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

  btnResetTrim.classList.toggle("is-off", !trimmed && !zoomed && !hasFades());
  syncSliceButton();
}

/** As many as the equalizer has, so its bars grow out of these. */
const SILHOUETTE_BARS = EQ_BANDS;
let silhouetteOf: { bars: number[]; spectral: SpectralWave | null; w: number; h: number; accent: string } | null = null;

/** While nothing plays, the equalizer strip shows the shape of the track on the deck. */
function syncEqSilhouette() {
  const isOnDeck = getActiveDeckTrack() !== null;
  const hasShape = isOnDeck && (deckSpectral !== null || waveformBars.length > 0);
  const isLive = isDownloading || isPlayerRunning();
  // A list has no shape to show, so its strip is there only for a sound
  const isHidden = !resolved || (!isOnDeck && !isLive);
  miniCdStrip.classList.toggle("hidden", isHidden);
  if (isHidden) return;
  miniCdStrip.classList.toggle("has-shape", hasShape);
  miniCdStrip.classList.toggle("is-live", isLive);
  if (!hasShape || isLive) return;
  const canvas = fitCanvas(eqSilhouette);
  if (!canvas) return;
  const { w, h } = canvas;
  const was = silhouetteOf;
  const accent = activeAccent().primary;
  if (was && was.bars === waveformBars && was.spectral === deckSpectral && was.w === w && was.h === h && was.accent === accent) return;
  silhouetteOf = { bars: waveformBars, spectral: deckSpectral, w, h, accent };
  drawSilhouette(canvas, silhouette({ bars: waveformBars, spectral: deckSpectral }, SILHOUETTE_BARS));
}

/** The preview belongs to the deck, not to a row of the playlist, which plays without selection and fades. */
const isDeckPlaying = () => previewAudio !== null && !previewAudio.paused && previewTrackId === getActiveDeckTrack()?.id;

/** Keeps the playing deck inside of the selection, with its loop and fades. False when it has come to the end. */
function followSelection(audio: HTMLAudioElement): boolean {
  // The new place is known only with the `seeking` event
  if (audio.seeking) return true;
  if (deckEndWatch.isReached(audio.currentTime, trimEndSec)) {
    if (!trimLoopEnabled) {
      audio.pause();
      audio.currentTime = trimStartSec;
      audio.volume = sliderToGain(globalVolume);
      syncPlayButtonUI();
      drawWaveFrame();
      return false;
    }
    audio.currentTime = trimStartSec;
  }
  // Real-time audible Fade In / Fade Out auditioning!
  const gain = fadeGain(audio.currentTime, trimStartSec, trimEndSec, Number(selectFadeIn.value), Number(selectFadeOut.value));
  audio.volume = sliderToGain(globalVolume) * gain;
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
    if (currentTab === "home") { // On the other tabs only the selection is followed
      if (!isWaveScrubbing) deckZoom.follow(previewAudio.currentTime);
      drawWaveFrame();
    }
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
  audio.volume = sliderToGain(globalVolume);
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

function showWaveBars(bars: number[]) {
  waveformBars = bars;
  syncWaveformSkeleton(false);
  triggerWaveformReveal();
}

/** Bars from the Rust side (~100 ms); decoding here is only the way out when that fails. Null when there are none or the deck has moved on. */
async function loadWaveform(track: TrackInfo, localPath: string | null): Promise<number[] | null> {
  const isOnDeck = () => getActiveDeckTrack()?.id === track.id;
  syncWaveformSkeleton(true, "Generating waveform…");
  try {
    let peaks = await invoke<number[]>("compute_waveform_peaks", { path: localPath, trackId: localPath ? null : track.id }).catch(() => []);
    if (!isOnDeck()) return null;
    if (peaks.length === 0) peaks = await decodePeaks(await invoke<ArrayBuffer>("load_audio_preview", { track }), 200);
    if (!isOnDeck()) return null;
    showWaveBars(peaks);
    return peaks;
  } catch {
    if (isOnDeck()) syncWaveformSkeleton(false);
    return null;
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
    audio.addEventListener("seeking", () => { if (previewAudio === audio) deckEndWatch.place(audio.currentTime, trimEndSec); });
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
      releaseAudio(audio);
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
      if (!allowPlaylistInline) takeDeckCursor(audio);
      adopt(opened);

      const localPath = track.bestStream?.url.startsWith("local::")
        ? track.bestStream.url.slice("local::".length)
        : null;
      if (!allowPlaylistInline) analyzeDeckAudio(track, localPath, file, mySeq);

      return audio;
    } catch (err) {
      if (mySeq !== previewLoadSeq) return null;
      if (!allowPlaylistInline) {
        syncWaveformSkeleton(false);
        // A file that does not play may still be measured
        const path = localPathOf(track);
        if (path) autoAnalyzeSingleTrackMusical(track, path);
      }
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
  placeDeckCursor(newStart);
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
    flac: "FLAC — Large files",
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

/** The MP3 bitrate comes back after a look at another format. */
const MP3_QUALITY_KEY = "phazmo_mp3_quality";
function rememberMp3Quality() {
  if (selectedFormat === "mp3") localStorage.setItem(MP3_QUALITY_KEY, selectQuality.value);
}
function mp3Quality(): string {
  const saved = localStorage.getItem(MP3_QUALITY_KEY);
  return [...selectQuality.options].some((o) => o.value === saved) ? saved! : "320";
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
    writePlaylistM3u8: chkPlaylistM3u8.checked,
    rememberMatches: chkRememberMatches.checked,
    pasteTracklist: chkPasteTracklist.checked,
    djTools: chkDjTools.checked,
  };
  setTip(btnWinClose, chkMinimizeTray.checked ? "Hide to system tray" : "Close");
  await invoke("update_config", { config });
}

/** What was just added to the running downloads. Its button says so for a moment, and a second click cannot add it twice. */
let justAdded: ResolveResult | TrackInfo | null = null;
let justAddedTimer = 0;
const ADDED_MS = 2200;

function confirmAdded() {
  justAdded = getActiveDeckTrack() ?? resolved;
  updateDownloadButton();
  window.clearTimeout(justAddedTimer);
  justAddedTimer = window.setTimeout(() => {
    justAdded = null;
    updateDownloadButton();
  }, ADDED_MS);
}

function updateDownloadButton(pct?: number) {
  syncDeckFileButtons();
  btnCancel.disabled = !resolved && !isDownloading;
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
  if (justAdded !== null && justAdded === (getActiveDeckTrack() ?? resolved)) {
    btnDownload.disabled = true;
    dlLabel.textContent = "ADDED ✓";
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
  rowYtCookies.scrollIntoView({ behavior: "smooth", block: "center" });
  flashRow(rowYtCookies);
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

/** The deck and the player at the bottom each have the color of their own cover. */
const artGlowSeq = { "--art-glow": 0, "--player-art-glow": 0 };
function applyAdaptiveArtGlow(imgUrl?: string | null, target: keyof typeof artGlowSeq = "--art-glow") {
  const seq = ++artGlowSeq[target];
  if (!imgUrl || document.body.classList.contains("solid-mode")) {
    document.documentElement.style.setProperty(target, "transparent");
    return;
  }
  const img = new Image();
  img.crossOrigin = "anonymous";
  img.onload = () => {
    if (seq !== artGlowSeq[target]) return; // a slower cover of an earlier song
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
        document.documentElement.style.setProperty(target, `rgba(${r}, ${gr}, ${b}, 0.18)`);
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
  btnUseUploader.classList.toggle("hidden", !t.uploader || t.uploader.toLowerCase() === t.artist.toLowerCase());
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
    tracklistEl.appendChild(createEmptyState("No matching tracks.", { label: "Clear Filter", run: () => {
      playlistFilter.value = "";
      if (plHideLong) $<HTMLButtonElement>("btn-pl-hide-long").click();
      else renderTracklist();
    } }));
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

/** The address of the playlist itself. The URL field may hold something else by now. */
const watchUrlOf = (list: ResolveResult) => withoutTracking(list.permalinkUrl || lastResolvedRawInput);
const watchedByUrl = (url: string) => config?.watchedPlaylists?.find((w) => withoutTracking(w.url) === withoutTracking(url));

/** New songs of a watched playlist go to the folder typed for it on the deck. */
async function keepWatchedFolder(list: ResolveResult) {
  const watched = list.kind === "track" ? undefined : watchedByUrl(watchUrlOf(list));
  if (!watched || !chkSubfolder.checked) return;
  const typed = playlistFolders.get(list)?.trim() || null;
  const folderName = typed === watched.title ? null : typed;
  if (folderName === (watched.folderName?.trim() || null)) return;
  try {
    config = await invoke<AppConfig>("set_watched_playlist_folder", { url: watched.url, folderName });
  } catch (err) {
    showToast(`The folder of "${watched.title}" was not saved: ${friendlyError(err).text}`, { type: "error", key: "watched-folder" });
  }
}

/** The number of watched playlists, and whether the open one is among them. */
function syncWatched() {
  const watched = config?.watchedPlaylists || [];
  ghostSyncCount.textContent = `(${watched.length} watched)`;
  if (resolved) {
    btnWatchPlaylist.textContent = watchedByUrl(watchUrlOf(resolved)) ? "Watching ✓" : "Watch";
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
    deckRangeReadout.textContent = "";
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
  syncEqSilhouette();

  const activeSingle = getActiveDeckTrack();
  if (activeSingle) {
    const t = activeSingle;
    const isFromPlaylist = resolved.kind !== "track";
    deckRangeReadout.textContent = "";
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
    // The measuring itself waits until the waveform is there, see `analyzeDeckAudio`
    if (streamUrl.startsWith("local::") && !t.bpm && deckMusicalCache.has(musicalKeyOf(t))) {
      autoAnalyzeSingleTrackMusical(t, streamUrl.slice("local::".length));
    }
    btnSwitchSource.classList.toggle("hidden", !canPickSource(t));
    btnChapters.classList.toggle("hidden", !canHaveChapters(t));
    applyAdaptiveArtGlow(t.artworkUrlHiRes || t.artworkUrl || resolved.artworkUrl);

    const savedEdits = isFromPlaylist && inspectingPlaylistIdx !== null ? playlistTrackEdits.get(inspectingPlaylistIdx) : undefined;
    trackDurationSec = Math.max(1, t.durationMs / 1000);
    lastTrimHandle = "start";
    deckCursorSec = null;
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
    if (!originalTags.has(t)) originalTags.set(t, { title: t.title, artist: t.artist, album: t.album, year: t.year });
    syncMetaReverts();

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
  if (details !== text && friendlyError(details).isAgeGate) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "text-btn";
    btn.textContent = "Cookies →";
    btn.addEventListener("click", jumpToCookiesSetting);
    urlError.append(" ", btn);
  }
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

/** Tracks whose recording comes from YouTube or was picked by hand, so another one can be picked. */
function canPickSource(t: TrackInfo): boolean {
  if (t.matchSpec) return true;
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
  const tags = { title: split?.[2] ?? title, artist: split?.[1] ?? channel, album: undefined };
  applyTags(t, tags);
  originalTags.set(t, { ...tags, year: originalTags.get(t)?.year });
  t.uploader = channel;
}

/** A recording this close in length is most likely the same one, so the trim still fits. */
const SAME_LENGTH_SEC = 2;

/** Puts trim and fades back on the deck. */
function showDeckEdits(edits: TrimEdits) {
  setFadeValue(selectFadeIn, edits.fadeInSec ?? 0);
  setFadeValue(selectFadeOut, edits.fadeOutSec ?? 0);
  syncCustomSelects();
  const end = Math.min(edits.trimEndSec ?? trackDurationSec, trackDurationSec);
  setTrim(clampStart(edits.trimStartSec ?? 0, end), end);
}

/** Switch Source on the deck, with an Undo of everything it changes there. */
async function switchDeckSource(t: TrackInfo, cand: SourceCandidate) {
  const list = resolved;
  const idx = inspectingPlaylistIdx;
  const before = {
    track: { ...t }, edits: deckEdits(), cues: cuesOf(t), original: originalTags.get(t), chapter: chapterPicks.get(t), url: t.bestStream?.url,
  };
  const isSameLength = cand.durationSec > 0 && isLengthKnown(t) && Math.abs(cand.durationSec - trackSeconds(t)) <= SAME_LENGTH_SEC;
  /** The new state of the track, on the deck and in its playlist. */
  const show = (edits: TrimEdits | null) => {
    if (resolved !== list) return;
    if (idx !== null) {
      if (edits) playlistTrackEdits.set(idx, edits);
      else playlistTrackEdits.delete(idx);
    }
    if (getActiveDeckTrack() !== t) {
      if (idx !== null && inspectingPlaylistIdx === null) renderTracklist(true);
      return;
    }
    renderPreview();
    if (edits) showDeckEdits(edits);
  };
  stopAndResetPreviewAudio();
  try {
    await useSourceForTrack(t, cand);
  } catch (err) {
    showToast(`Switch source failed: ${friendlyError(err).text}`, { type: "error" });
    return;
  }
  applySourceTags(t, cand);
  if (isSameLength && before.cues.length > 0) setCues(cueKeyOf(t), before.cues);
  show(isSameLength && !before.chapter ? before.edits : null);
  showToast(`Source switched: ${cand.channel}`, {
    type: "ok",
    key: "switch-source",
    durationMs: UNDO_TOAST_MS,
    actionLabel: "Undo",
    onAction: async () => {
      if (resolved !== list) return;
      if (getActiveDeckTrack() === t) stopAndResetPreviewAudio();
      await invoke("discard_preview_cache", { trackId: t.id }).catch(() => {});
      // Later downloads use the recording from before again, when it is known
      const old = before.url?.startsWith("ytdlp::") ? before.url.slice("ytdlp::".length) : null;
      if (old) {
        const source: SourceMatch = { url: old, title: before.track.title, channel: before.track.uploader, durationSec: before.track.durationMs / 1000, reasons: [], weak: false, confirmed: true };
        await invoke("confirm_match", { spec: matchSpecOf(t), source, replaced: cand.url }).catch(() => {});
      }
      if (resolved !== list) return;
      for (const field of Object.keys(t)) if (!(field in before.track)) delete t[field as keyof TrackInfo];
      Object.assign(t, before.track);
      if (before.original) originalTags.set(t, before.original);
      if (before.chapter) chapterPicks.set(t, before.chapter);
      if (before.cues.length > 0) setCues(cueKeyOf(t), before.cues);
      show(before.edits);
    },
  });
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
    if (report.failed === 0) restoreNeedsCheckForFiles(paths);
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
/** Tracks with news since their rows in the playlist were drawn. */
const changedTrackIds = new Set<number>();
let areAllRowsOutdated = false;
/** The engine reports many times a second; the screen follows a few times a second. */
function scheduleProgress() {
  progressTimer ??= window.setTimeout(() => {
    showProgress();
    if (resolved && resolved.kind !== "track" && inspectingPlaylistIdx === null && !viewHome.classList.contains("hidden")) {
      trackRowRefs.forEach((r) => { if (areAllRowsOutdated || changedTrackIds.has(r.track.id)) syncTrackRowJob(r); });
      areAllRowsOutdated = false;
      changedTrackIds.clear();
    }
    renderQueueProgress(false, true);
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
      if (queue.trackJobs.get(j.trackId)?.jobId === j.jobId) {
        queue.trackJobs.delete(j.trackId);
        changedTrackIds.add(j.trackId);
      }
      return;
    }
    counted++;
    sum += j.progress;
    // Every event is a new object
    if (queue.trackJobs.get(j.trackId) !== j) {
      queue.trackJobs.set(j.trackId, j);
      changedTrackIds.add(j.trackId);
    }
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

const exportedChanges = new WeakMap<TrackInfo, string>();
/** Trim, fades and typed tags of a track of the open link; empty when nothing was changed. */
function changesOf(idx: number): string {
  const t = resolved!.tracks[idx];
  const edits = resolved!.kind === "track" ? deckEdits() : playlistTrackEdits.get(idx);
  const original = originalTags.get(t);
  const tags = META_FIELDS.filter((f) => original && String(t[f] ?? "") !== String(original[f] ?? "")).map((f) => [f, t[f]]);
  const isCut = edits !== undefined && Object.values(edits).some((v) => v !== undefined);
  return tags.length > 0 || isCut ? JSON.stringify([edits, tags]) : "";
}

/** Changes on the deck that no export has taken yet. */
function hasUnsavedChanges(): boolean {
  saveActivePlaylistEdits();
  return resolved !== null && resolved.tracks.some((t, idx) => !["", exportedChanges.get(t)].includes(changesOf(idx)));
}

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
  /** The folder of a watched playlist, which the deck then shows too. */
  const watchedFolder = multiUrls.length === 1 ? watchedByUrl(multiUrls[0])?.folderName?.trim() || null : null;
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
        title: `Batch (${multiUrls.length} links)`,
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
        playlistFolder: watchedFolder,
      });
      if (mySeq !== resolveSeq) return false;
      if (watchedFolder && res.kind !== "track") playlistFolders.set(res, watchedFolder);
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
    if (mediaOwner !== "library") return;
    if (button === "next") playAdjacentLibraryTrack(1);
    else playPrevious();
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
    tellPlaying();
  }
}

let toldTray = "";
/** The cards of Downloads and the tray icon show what the player does. */
function tellPlaying() {
  const isPaused = libAudio === null || libAudio.paused;
  syncQueuePlayingState(playingLibPath, isPaused);
  const song = playingTrack();
  const tooltip = song ? `${isPaused ? "Paused: " : ""}${song.title}${song.artist ? ` — ${song.artist}` : ""}` : "";
  if (tooltip === toldTray) return;
  toldTray = tooltip;
  invoke("set_tray_tooltip", { tooltip }).catch(() => {});
}

function syncMiniPlayerUI() {
  const playing = libAudio !== null && !libAudio.paused;
  miniIconPlay.classList.toggle("hidden", playing);
  miniIconPause.classList.toggle("hidden", !playing);
  const row = playingLibPath ? libNodes.get(playingLibPath)?.el : undefined;
  if (row) showRowPlaying(row, true);
  renderUpNext();
  syncListening();
  tellPlaying();
}

function syncShuffleLoopUI() {
  btnMiniShuffle.classList.toggle("active", shuffleEnabled);
  btnMiniShuffle.setAttribute("aria-pressed", String(shuffleEnabled));
  btnMiniLoop.classList.toggle("active", loopMode !== "off");
  btnMiniLoop.setAttribute("aria-pressed", String(loopMode !== "off"));
  miniLoopOne.classList.toggle("hidden", loopMode !== "one");
  setTip(btnMiniLoop, loopMode === "one" ? "Loop: Single Track" : loopMode === "all" ? "Loop: All Tracks" : "Loop: Off");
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

/** Later in a song the first click goes back to its start, like in other players. */
const RESTART_AFTER_SEC = 3;
function playPrevious() {
  if (!libAudio || libAudio.currentTime <= RESTART_AFTER_SEC) {
    playAdjacentLibraryTrack(-1);
    return;
  }
  libAudio.currentTime = 0;
  // The player tells its new time only a moment later
  syncListeningTime(0);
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
  savePosition();
  const what = tracks.length === 1 ? `"${now.title}"` : `${tracks.length} tracks`;
  showToast(first ? `Plays next: ${what}` : `Added to Up Next: ${what}`, { type: "ok", key: "up-next" });
}

/** The tracks of these files that are still there. */
const readTracks = async (paths: string[]) => (await Promise.all(paths.map(readTrack))).filter((t) => t !== null);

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
    upNextPaths: playQueue.exportUpNext(),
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
  const [list, upNext] = await Promise.all([tracksOfPlace(place), readTracks(session?.upNextPaths ?? [])]);
  if (playingLibPath) return;
  playQueue.start(item, list);
  playQueue.restoreUpNext(upNext);
  playQueue.setContextLabel(session?.contextLabel ?? "All Tracks");
  playedFrom = place;
  const isAtEnd = item.durationSec > 0 && last.positionSec > item.durationSec - 3;
  isRestoredSongWaiting = true;
  await playLibraryTrack(item, { fromQueue: true, startSec: isAtEnd ? 0 : last.positionSec, autoplay: false });
}

/** The × of the player, which can be taken back: the song, its place and the list are still there. */
function closePlayer() {
  const item = playingTrack();
  const startSec = libAudio?.currentTime ?? 0;
  const autoplay = libAudio !== null && !libAudio.paused;
  stopLibraryAudio(false);
  clearPlayerSession();
  if (!item) return;
  showToast("Player closed", {
    key: "player-closed",
    actionLabel: "Undo",
    onAction: async () => {
      if (playingLibPath) return;
      await playLibraryTrack(item, { fromQueue: true, startSec, autoplay });
      savePosition();
    },
  });
}

let libPlaySeq = 0;

// The lists show small covers straight from the engine (`thumbUrl`), and so do the pictures of collections. Only the glow
// and the listening mode ask for the whole cover as text
const MAX_COVERS = 32;
const libCoverCache = new Map<string, Promise<string | null>>();
const readCover = (path: string) => invoke<string | null>("get_library_cover", { path }).catch(() => null);
/** Small cover of a file that may be known only by its path. */
const coverOfPath = (path: string): Promise<string | null> => {
  const item = tracksByPath.get(path);
  return item ? readThumb(item).catch(() => getLibraryCover(item)) : readCover(path);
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
    applyAdaptiveArtGlow(cover, "--player-art-glow");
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
    const here = [...libraryTracks, ...libContainerTracks];
    const isHere = here.some((t) => t.path === item.path);
    const lists = [tracksToPlay(), isHere ? here : allTracks];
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
    el.volume = sliderToGain(globalVolume);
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
    showToast(`Playback error: ${friendlyError(err).text}`, { type: "error" });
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

/** After tags were edited: a refresh that was replaced by a newer one does not get as far as the queue. */
function refreshQueueTags() {
  playQueue.refresh(allTracks);
  renderUpNext();
}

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

/** Windows does not move an open file, so the player lets go of its song but stays on the screen. Call the answer with what
 * happened to the file: it goes on with the next song, or with the same one from the same second. */
function releasePlayingFile(): (isGone: boolean) => Promise<void> {
  const path = playingLibPath;
  const item = playingTrack();
  if (!path || !item) return async () => {};
  const startSec = libAudio?.currentTime ?? 0;
  const autoplay = libAudio !== null && !libAudio.paused;
  const seq = ++libPlaySeq;
  stopLibraryAudio(true);
  return async (isGone) => {
    if (seq !== libPlaySeq || playingLibPath !== path) return; // the user has started another song
    if (isGone) await playAfterDeleted(autoplay);
    else await startLibraryAudio(item, seq, true, startSec, autoplay);
  };
}

/** The playing song is gone from the disk and from the queue: the next one takes over, playing or paused like it was. */
async function playAfterDeleted(autoplay: boolean) {
  const seq = ++libMoveSeq;
  const playSeq = libPlaySeq;
  const loop = loopMode === "one" ? "off" : loopMode;
  for (let next = playQueue.move(1, loop, true); next; next = playQueue.move(1, loop, true)) {
    const item = await readTrack(next.path);
    if (seq !== libMoveSeq || playSeq !== libPlaySeq) return;
    if (item) return playLibraryTrack(item, { fromQueue: true, autoplay });
    playQueue.remove(next.path);
  }
  stopLibraryAudio();
  clearPlayerSession();
}

/** Move files to the Recycle Bin; asks before a permanent delete when the drive has no bin. Returns how many are gone. */
async function deleteLibraryFiles(paths: string[]): Promise<number> {
  let deleted = 0;
  const failed: string[] = [];
  const noBin: string[] = [];
  const gone = new Set<string>();
  let released: { key: string; finish: (isGone: boolean) => Promise<void> } | null = null;
  const remove = async (path: string, permanent: boolean) => {
    if (!released && playingLibPath !== null && dirKey(playingLibPath) === dirKey(path)) released = { key: dirKey(path), finish: releasePlayingFile() };
    closeModalsForDeletedPath(path);
    try {
      await invoke("delete_library_file", { path, permanent });
      deleted++;
      gone.add(dirKey(path));
      selectedLibPaths.delete(path);
      playQueue.remove(path);
      followSavedFile(path);
    } catch (err) {
      if (err === "NO_RECYCLE_BIN") noBin.push(path);
      else failed.push(String(err));
    }
  };
  // Started only after all of them are gone, so the next song is never one that is about to be deleted
  const goOn = async () => {
    const { key, finish } = released ?? {};
    released = null;
    if (key && finish) await finish(gone.has(key));
  };
  for (const p of paths) await remove(p, false);
  await goOn();
  const recycled = deleted;
  if (noBin.length > 0 && (await confirmDialog({
    title: "Delete Permanently?",
    detail: `This drive has no Recycle Bin. Permanently delete ${noBin.length} ${noBin.length === 1 ? "file" : "files"}? This cannot be undone.`,
    confirmLabel: "Delete Permanently",
    danger: true,
  }))) {
    for (const p of noBin.splice(0)) await remove(p, true);
    await goOn();
  }
  const files = (n: number) => `${n} ${n === 1 ? "file" : "files"}`;
  if (failed.length > 0) showToast(resultText("Deleted", { updated: deleted, failed: failed.length, firstError: failed[0] }), { type: "error" });
  else if (deleted > 0) showToast(deleted === recycled ? `Moved ${files(deleted)} to Recycle Bin` : `Deleted ${files(deleted)}`);
  renderUpNext();
  await refreshLibrary();
  return deleted;
}

/** The song in the player stays the same under its new path. False when it is not one of these files. */
function followPlayingFile(moved: { path: string; newPath: string }[]): boolean {
  const playing = moved.find((f) => f.path === playingLibPath);
  if (!playing) return false;
  playingLibPath = playing.newPath;
  if (playingLibTrack) playingLibTrack = { ...playingLibTrack, path: playing.newPath };
  savePosition();
  return true;
}

/** Move files on the disk into a collection; an empty `dir` is the library folder itself. */
async function moveTracks(paths: string[], dir: string) {
  const target = dir || libRoot();
  const editDone = beginLibFileEdit();
  try {
    await keepInPlaylists(paths, target);
    const report = await invoke<BatchReport>("move_library_files", { paths, dir: target });
    const moved = report.files.filter((f) => f.path !== f.newPath);
    const isPlayingMoved = followPlayingFile(moved);
    await followRenamedFiles(moved);
    // They may have left the list on the screen, and hidden files must not stay selected
    moved.forEach((f) => selectedLibPaths.delete(f.newPath));
    if (isPlayingMoved) syncLyricsTrack();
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

const tracksInDir = (dir: string) => allTracks.filter((t) => isInsideRoot(t.path, dir));

async function renameCollection(folder: LibraryFolder, newName: string) {
  if (newName === folder.name) return;
  const editDone = beginLibFileEdit();
  try {
    const newDir = await invoke<string>("rename_library_folder", { folderPath: folder.path, newName });
    // Watched playlists go on with the new name; the old settings here would undo that with the next save
    config = await invoke<AppConfig>("get_config");
    syncWatched();
    const moved = tracksInDir(folder.path).map((t) => ({ path: t.path, newPath: movedPath(t.path, folder.path, newDir) }));
    libCurrentDir = movedPath(libCurrentDir, folder.path, newDir);
    playedFrom = { ...playedFrom, dir: movedPath(playedFrom.dir, folder.path, newDir) };
    playQueue.setContextLabel(playedFrom.playlistId || playedFrom.allTracks ? playQueue.contextLabel() : nameOfDir(playedFrom.dir));
    navHistory.renameDir(folder.path, newDir);
    renameCollectionPlace(folder.path, newDir);
    renameQueueFolder(folder.path, newDir);
    const isPlayingMoved = followPlayingFile(moved);
    await followRenamedFiles(moved);
    if (isPlayingMoved) syncLyricsTrack();
    showToast(`Renamed to "${nameOfDir(newDir)}"`, { type: "ok" });
  } finally {
    editDone();
    await refreshLibrary();
  }
}

/** Collections deleted here, which Back and Forward skip. */
const deletedDirs = new Set<string>();

async function deleteCollection(folder: LibraryFolder) {
  const paths = tracksInDir(folder.path).map((t) => t.path);
  const songs = paths.length === 0 ? "" : ` with ${paths.length} ${paths.length === 1 ? "track" : "tracks"}`;
  if (!(await confirmDialog({
    title: "Delete Folder?",
    detail: `Moves the folder to the Recycle Bin: "${folder.name}"${songs} and everything else in it.`,
    confirmLabel: "Move to Recycle Bin",
    danger: true,
  }))) return;
  // Windows does not move a folder with an open file in it
  const goOn = playingLibPath && isInsideRoot(playingLibPath, folder.path) ? releasePlayingFile() : null;
  paths.forEach(closeModalsForDeletedPath);
  try {
    await invoke("delete_library_folder", { folderPath: folder.path });
  } catch (err) {
    showToast(err === "NO_RECYCLE_BIN"
      ? `"${folder.name}" was not deleted: this drive has no Recycle Bin. Delete the folder in Explorer`
      : `The folder was not deleted: ${friendlyError(err).text}`, { type: "error" });
    await goOn?.(false);
    return;
  }
  for (const path of paths) {
    selectedLibPaths.delete(path);
    playQueue.remove(path);
    followSavedFile(path);
  }
  await goOn?.(true);
  renderUpNext();
  deletedDirs.add(folder.path);
  showToast(`Moved "${folder.name}" to Recycle Bin`);
  const isOpen = !isAllTracks && !openPlaylist() && isInsideRoot(libCurrentDir, folder.path);
  if (!isOpen) return refreshLibrary();
  const parent = parentInsideRoot(folder.path, libRoot());
  await openLibraryPlace(parent ? { dir: parent, playlistId: null, allTracks: false } : ALL_TRACKS);
}

/** The folders to which these tracks can be moved. */
function moveEntries(paths: string[]): MenuBranch["submenu"] {
  const dirs = new Set(paths.map((p) => dirKey(p.slice(0, p.lastIndexOf("\\")))));
  const place = (label: string, dir: string) => ({
    label, disabled: dirs.size === 1 && dirs.has(dirKey(dir || libRoot())), run: () => { moveTracks(paths, dir); },
  });
  return [
    place(`${nameOfDir(libRoot())} (library folder)`, ""),
    ...(libCollections.length > 0 ? [{ sep: true as const }] : []),
    ...libCollections.map((f) => place(f.name, f.path)),
  ];
}

/** The deck, the queue and Harmonic Mix point to files too. */
function followOpenFiles(files: { path: string; newPath: string }[]) {
  const newPaths = new Map(files.filter((f) => f.path !== f.newPath).map((f) => [dirKey(f.path), f.newPath]));
  if (newPaths.size === 0) return;
  const follow = (t: TrackInfo) => {
    for (const stream of new Set([t.bestStream, ...t.streams])) {
      const newPath = stream?.url.startsWith("local::") ? newPaths.get(dirKey(stream.url.slice("local::".length))) : undefined;
      if (stream && newPath) stream.url = `local::${newPath}`;
    }
  };
  const tracks = new Set([...(resolved?.tracks ?? []), ...[...queue.items, ...queue.unresumed].map((it) => it.track)]);
  tracks.forEach(follow);
  const typed = newPaths.get(dirKey(urlInput.value.trim()));
  if (typed) urlInput.value = typed;
  const opened = resolved && newPaths.get(dirKey(resolved.permalinkUrl));
  if (opened) resolved!.permalinkUrl = opened;
  const mixed = harmonicFor && newPaths.get(dirKey(harmonicFor.path));
  if (mixed) harmonicFor = { ...harmonicFor!, path: mixed };
}

/** Selected and queued files stay so under their new names. The result is ready when the playlists have been read again:
 * a refresh of the list that starts sooner could take their old paths, and then the songs are missing. */
function followRenamedFiles(files: { path: string; newPath: string }[]): Promise<void> {
  playQueue.rename(files);
  for (const f of files) {
    if (f.path !== f.newPath) followSavedFile(f.path, f.newPath);
    const cues = f.path !== f.newPath ? hotCues.get(cuePathKey(f.path)) : undefined;
    if (!cues) continue;
    setCues(cuePathKey(f.path), []);
    setCues(cuePathKey(f.newPath), cues);
  }
  followOpenFiles(files);
  const renamed = files.filter((f) => f.path !== f.newPath && selectedLibPaths.has(f.path));
  renamed.forEach((f) => selectedLibPaths.delete(f.path));
  renamed.forEach((f) => selectedLibPaths.add(f.newPath));
  return renameInPlaylists(files);
}

/** Tracks for tools and exports, in the order of the list on screen; selected ones hidden by a filter go last. */
function tracksOnScreen(selectedOnly: boolean): LibraryTrack[] {
  if (!selectedOnly) return libTracksInView;
  const byPath = new Map([...libContainerTracks, ...libraryTracks].map((t) => [t.path, t]));
  const paths = [...renderedLibPaths.filter((p) => selectedLibPaths.has(p)), ...selectedLibPaths];
  return [...new Set(paths)].flatMap((p) => byPath.get(p) ?? []);
}

/** Selected files, or the visible ones when nothing is selected. */
function getBatchTargetTracks(): LibraryTrack[] {
  const selected = tracksOnScreen(true);
  return selected.length > 0 ? selected : tracksOnScreen(false);
}

/** Grows with every BPM or key written into a track that is in the list already: its order may be another one now. */
let musicalEdits = 0;

/** New BPM and key of a file that is already in the list. */
function setTrackMusical(path: string, bpm?: number | null, key?: string | null) {
  const track = tracksByPath.get(path);
  if (!track) return;
  if (bpm) track.bpm = bpm;
  if (key) track.initialKey = key;
  if (bpm || key) musicalEdits++;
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
/** Shows the tracks that go with this one, or all of them again. */
function toggleHarmonicMix(item: LibraryTrack, key: string) {
  harmonicFor = harmonicFor?.path === item.path ? null : { path: item.path, key, bpm: item.bpm };
  renderLibraryList();
}
const TEMPO_RANGE_KEY = "phazmo_mix_range";
/** Shows only tracks within this many percent of the tempo; 0 shows all. */
let harmonicRange = Number(localStorage.getItem(TEMPO_RANGE_KEY)) || 0;
const libTempoRange = $<HTMLDivElement>("lib-tempo-range");
const pillHarmonic = $<HTMLButtonElement>("pill-harmonic");
const btnBulkBpm = $<HTMLButtonElement>("btn-bulk-bpm");
const btnExportPlaylist = $<HTMLButtonElement>("btn-export-playlist");

/** What orders the list while the sort menu has no meaning. */
const fixedSortOption = new Option("", "fixed");
const btnSortDir = $<HTMLButtonElement>("btn-sort-dir");

/** The sort menu has no meaning while the closest tempo is on top, so the tempo switch takes its place. */
function syncTempoRange(byTempo: boolean) {
  const isFixed = isLibSortFixed();
  const label = byTempo ? "By tempo" : "By quality";
  if (isFixed !== fixedSortOption.isConnected || (isFixed && fixedSortOption.text !== label)) {
    fixedSortOption.text = label;
    if (isFixed) libSortSelect.prepend(fixedSortOption);
    else fixedSortOption.remove();
    libSortSelect.value = isFixed ? "fixed" : libSortBy;
    libSortSelect.disabled = isFixed;
    syncCustomSelects();
  }
  const hasDirection = !isFixed && libSortBy !== "manual";
  btnSortDir.classList.toggle("hidden", !hasDirection);
  if (hasDirection) {
    const isUp = isAscending(libSortBy, libSortReversed);
    btnSortDir.innerHTML = `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${isUp ? "M12 20V4M5 11l7-7 7 7" : "M12 4v16M5 13l7 7 7-7"}"></path></svg>`;
    btnSortDir.dataset.tip = isUp ? "Ascending" : "Descending";
    btnSortDir.setAttribute("aria-label", `Sort direction: ${isUp ? "ascending" : "descending"}`);
  }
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

/** `fromPlayer`: for the song of the player, whatever is selected in the list. */
async function openLibCtxMenu(e: MouseEvent, item: LibraryTrack, fromPlayer = false) {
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
  const scaled = !fromPlayer && selectedLibPaths.has(item.path) && selectedLibPaths.size > 1 ? tracksOnScreen(true) : [item];
  const scaledLabel = scaled.length > 1 ? ` (${scaled.length} files)` : "";
  const paths = scaled.map((t) => t.path);
  const isMany = paths.length > 1;
  const areLiked = paths.every(isFavorite);
  const copy = (text: string, what: string) => {
    navigator.clipboard.writeText(text)
      .then(() => showToast(`${what} copied`, { type: "ok", key: "copy" }))
      .catch(() => showToast("Windows did not allow writing to the clipboard", { type: "error", key: "copy" }));
  };
  const mixKey = config?.autoBpmKey !== false ? camelotOf(item) : null;
  const toolEntries = [
    { label: "Spectrogram", run: () => openSpekModal(item.title, item.path) },
    { label: "Analyze BPM & Key", run: () => analyzeTrack(item) },
    ...(mixKey && !fromPlayer ? [{ label: "Harmonic Mix", isOn: harmonicFor?.path === item.path, run: () => toggleHarmonicMix(item, mixKey) }] : []),
    ...(scaled.length > 1 && scaled.some((t) => t.bpm)
      ? [
          { label: `BPM ×2${scaledLabel}`, run: () => scaleBpm(scaled, 2) },
          { label: `BPM ÷2${scaledLabel}`, run: () => scaleBpm(scaled, 0.5) },
        ]
      : []),
    ...(isCurrent ? [{ label: isLyricsOpen() ? "Close Lyrics Panel" : "Lyrics Beside the List", run: toggleLyrics }] : []),
  ];
  const fileEntries = [
    { label: "Reveal in Explorer", run: () => { invoke("reveal_in_explorer", { path: item.path }).catch(() => {}); } },
  ];
  const sourceEntries = [
    ...(source
      ? [
          { label: "Open Original", run: () => { invoke("open_external_url", { url: source }).catch((err) => showToast(friendlyError(err).text, { type: "error" })); } },
          { label: "Get Again…", run: () => {
            switchTab("home");
            urlInput.value = source;
            btnUrlClear.classList.remove("hidden");
            handleResolve();
          } },
        ]
      : []),
    ...(["mp3", "m4a", "flac", "opus", "ogg", "wav"].includes(item.ext)
      ? [{ label: "Replace Audio…", run: () => { openReplaceAudio(item); } }]
      : []),
    ...(lastEdit
      ? [{ label: `Undo ${{ trim: "Trim", normalize: "Normalize" }[lastEdit] ?? "Replace Audio"}`, run: () => { undoAudioEdits([item.path]); } }]
      : []),
  ];
  openMenu(e, [
    { label: isPlaying ? "Pause" : "Play", run: () => playLibraryTrack(item) },
    ...(fromPlayer
      ? [
          { label: "Show in Library", run: () => { showPlayingInLibrary(); } },
          ...(isListeningOpen() ? [] : [{ label: "Open Listening Mode", run: () => openListening() }]),
        ]
      : [
          { label: `Play Next${scaledLabel}`, run: () => addUpNext(scaled, true) },
          { label: `Add to Up Next${scaledLabel}`, run: () => addUpNext(scaled, false) },
        ]),
    { sep: true },
    ...(!fromPlayer && openPlaylist() && openPlaylist()!.id !== FAVORITES_ID
      ? [{ label: `Remove from Playlist${scaledLabel}`, warn: true, run: () => { removeFromOpenPlaylist(paths); } }, { sep: true as const }]
      : []),
    {
      label: `${areLiked ? "Remove from Favorites" : "Add to Favorites"}${scaledLabel}`,
      run: () => { if (isMany) setFavorites(paths, !areLiked); else toggleFavorite(item.path); },
    },
    { label: `Add to Playlist…${scaledLabel}`, run: () => askForPlaylist(paths) },
    ...(libCollections.length > 0 && !fromPlayer ? [{ label: `Move to Collection${scaledLabel}`, submenu: moveEntries(paths) }] : []),
    isMany ? { label: `Batch Tags…${scaledLabel}`, run: openBatchTags } : { label: "Edit Tags", run: () => openTagEditor(item) },
    { label: "Quick Trim", run: () => openTrimWindow(item) },
    { sep: true },
    { label: "Tools & Source", submenu: [
      ...toolEntries,
      ...(sourceEntries.length > 0 ? [{ sep: true as const }, ...sourceEntries] : []),
      { sep: true },
      ...fileEntries,
    ] },
    { sep: true },
    ...(fromPlayer
      ? [
          { label: "Copy Track Name", run: () => copy(item.artist ? `${item.artist} - ${item.title}` : item.title, "Track name") },
          ...(source ? [{ label: "Copy Link", run: () => copy(source, "Link") }] : []),
        ]
      : [{
          label: isMany ? `Delete ${paths.length} Files from Disk` : "Delete File from Disk", danger: true,
          hint: `Moves the ${isMany ? "files" : "file"} to the Recycle Bin`,
          run: async () => {
            const [title, what] = isMany ? [`Delete ${paths.length} Files from Disk?`, `${paths.length} files`] : ["Delete File from Disk?", `"${item.filename}"`];
            if (await confirmDialog({ title, detail: `Move ${what} to the Recycle Bin?`, confirmLabel: "Move to Recycle Bin", danger: true })) await deleteLibraryFiles(paths);
          },
        }]),
  ], asked);
}

const bulkDeleteCount = document.createTextNode("");
btnBulkDelete.append(bulkDeleteCount);

/** Selected files that the current search or filter does not show. */
function countHiddenSelected(): number {
  if (selectedLibPaths.size === 0) return 0;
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
  [btnKeepBest, btnBulkBpm, btnBulkConvert, btnBulkNormalize, btnBulkFlow, btnBulkUsb, btnBulkPlaylist, btnBulkMove, btnBulkUnlist, btnBulkDelete, btnBulkAll].forEach((b) => { b.disabled = job !== null; });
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
  if (selectedLibPaths.size > 0) {
    const existing = new Set([...libraryTracks, ...libContainerTracks].map((t) => t.path));
    for (const p of Array.from(selectedLibPaths)) {
      if (!existing.has(p)) selectedLibPaths.delete(p);
    }
  }
  const selCount = selectedLibPaths.size;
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
  btnKeepBest.classList.toggle("hidden", !inDups);
  [btnBulkBpm, btnBulkConvert, btnBulkNormalize, btnBulkFlow, btnBulkUsb, btnBulkPlaylist, btnBulkDelete].forEach((b) => b.classList.toggle("hidden", selCount === 0));
  btnBulkMove.classList.toggle("hidden", selCount === 0 || libCollections.length === 0);
  btnBulkUnlist.classList.toggle("hidden", selCount === 0 || !openPlaylist());
  setText(btnBulkUnlist.querySelector<HTMLElement>(".bulk-long")!, openPlaylist()?.id === FAVORITES_ID ? " from Favorites" : " from Playlist");
  bulkDeleteCount.data = ` (${selCount})`;
  btnBulkAll.textContent = `Select All (${renderedLibPaths.length})`;
  btnBulkAll.classList.toggle("hidden", selCount === 0 || selCount - hiddenCount === renderedLibPaths.length);
  btnBulkClear.classList.toggle("hidden", selCount === 0 && libBulkJob === null);
}

function selectLowerQualityDuplicates() {
  const worse = lowerQualityDuplicates(libTracksInView, getLibraryDuplicatesCached());
  selectedLibPaths.clear();
  worse.forEach((p) => selectedLibPaths.add(p));
  syncLibrarySelection();
  showToast(worse.length > 0 ? `Selected ${worse.length} lower-quality duplicate${worse.length === 1 ? "" : "s"}` : "No duplicates found");
}

let cachedLibDupGroups: Map<string, string> | null = null;

const getLibraryDuplicatesCached = () => (cachedLibDupGroups ??= duplicateGroups(libraryTracks));

/** Among the duplicates every song is one, and the format is what tells its copies apart. */
const dupFormatOf = (item: LibraryTrack) => (libFilterExt === "dups" ? `${item.ext.toUpperCase()}${item.fromStream ? " · STREAM" : ""}` : null);

/** The tracks of the current view; only those near the screen have a row (`syncLibWindow`). */
let libTracksInView: LibraryTrack[] = [];
/** Rows, folders and group headings on the screen. An element stays as long as its signature, which covers everything it shows. */
const libNodes = new Map<string, { el: HTMLElement; signature: unknown }>();

/** `signature`: a text, or a list of values that are compared one by one. */
function libNode(key: string, signature: string | unknown[], build: () => HTMLElement): HTMLElement {
  let node = libNodes.get(key);
  const isSame = Array.isArray(signature) && Array.isArray(node?.signature) ? hasSameItems(signature, node.signature) : node?.signature === signature;
  if (!isSame) libNodes.set(key, (node = { el: build(), signature }));
  return node!.el;
}

/** Fills the card of a track in the grid. */
function showLibCard(card: CoverCard, item: LibraryTrack) {
  const format = dupFormatOf(item);
  card.show(item, {
    isDup: format === null && getLibraryDuplicatesCached().has(item.path),
    format,
    collection: openPlaylist() ? trackCollectionName(item.path, libRoot()) : null,
    note: harmonicFor && item.path !== harmonicFor.path ? mixNoteFor(harmonicFor, item) : null,
    isLiked: isFavorite(item.path),
    isSmall: coverPool.isSmall,
  });
  showRowPlaying(card.el, playingLibPath === item.path);
  card.showSelected(selectedLibPaths.has(item.path));
}

function libRowFor(item: LibraryTrack): HTMLElement {
  const isPlaying = playingLibPath === item.path;
  const format = dupFormatOf(item);
  const isDup = format === null && getLibraryDuplicatesCached().has(item.path);
  const showMusical = config?.autoBpmKey !== false;
  const note = harmonicFor && item.path !== harmonicFor.path ? mixNoteFor(harmonicFor, item) : null;
  // In a playlist only the collection counts, and it has a tag of its own
  const collection = openPlaylist() ? trackCollectionName(item.path, libRoot()) : null;
  const folder = collection ? "" : subfolderLabel(item);
  const isLiked = isFavorite(item.path);
  // A changed track comes as a new object; only BPM and key are written into the old one (`setTrackMusical`)
  const signature = [item, item.bpm, item.initialKey, isDup, format, showMusical, note, folder, collection, isLiked];
  const row = libNode(item.path, signature, () => buildLibRow(item, { isDup, format, showMusical, note, folder, collection, isLiked }));
  showRowPlaying(row, isPlaying);
  showRowSelected(row, selectedLibPaths.has(item.path));
  return row;
}

/** Marks the row of the playing song. The row itself stays, so its cover does not blink. */
function showRowPlaying(row: HTMLElement, isPlaying: boolean) {
  const isRunning = isPlaying && libAudio !== null && !libAudio.paused;
  const card = coverPool.cardOf(row);
  if (card) return card.showPlaying(isPlaying, isRunning);
  if (row.classList.contains("playing") !== isPlaying) {
    row.classList.toggle("playing", isPlaying);
    if (isPlaying) {
      const eq = document.createElement("div");
      eq.className = "lib-eq-overlay";
      eq.innerHTML = "<span></span><span></span><span></span>";
      row.querySelector(".lib-art-wrap")!.append(eq);
    } else {
      row.querySelector(".lib-eq-overlay")?.remove();
    }
  }
  row.querySelector(".lib-eq-overlay")?.classList.toggle("is-paused", !isRunning);
}

// --- The window of the list: rows exist only near the screen, two empty blocks stand for the others ---

let libLines: ListLine[] = [];
/** Where each line starts, in px from the first one; the last entry is the end of the list. */
let libLineTops: number[] = [0];
/** Lines that have elements now, without `last`. */
let libShown = { first: 0, last: 0 };
/** Folders and names of the columns, which stand over the lines. */
let libTopEls: HTMLElement[] = [];
/** `row` and `head` are the heights of lines together with the gap under them. */
let libSizes = { columns: 1, row: 52, head: 44 };
/** The cover grid sets the places of its cards itself. Its sizes follow from the width, the slider and the height of the names. */
let gridTilePx = 144;
let gridMetaPx = 46;
let gridWidth = 0;
let grid = gridSize(gridWidth, gridTilePx, gridMetaPx);
const coverGate = new CoverGate();
const coverPool = new CardPool({
  gate: coverGate,
  play: (item) => { playLibraryTrack(item); },
  menu: (e, item) => { openLibCtxMenu(e, item); },
  drag: dragLibTrack,
  select: clickLibCheckbox,
  modifiedClick: clickLibCheckbox,
  like: (item) => { toggleFavorite(item.path); },
}, buildLibGroupHead);
coverPool.el.addEventListener("click", (e) => {
  const tag = (e.target as Element).closest(".track-col-tag");
  if (!tag || e.ctrlKey || e.metaKey || e.shiftKey) return;
  e.stopPropagation(); // the card itself plays
  openLibFolder(collectionDir(tag.textContent!));
}, true);
/** The folder behind the collection tag of a track. */
const collectionDir = (name: string) => `${libRoot().replace(/[\\/]+$/, "")}\\${name}`;
const isLibGrid = () => libLayout === "grid";
let isLibMeasured = false;
let libMeasuredFor = "";

/** Elements are made this far from the screen, and made again when less than the second value is left. */
const LIB_AHEAD_PX = 700;
const LIB_SPARE_PX = 250;
/** Margin of a duplicate heading that is not the first element of a list; the grid has a gap instead. */
const GROUP_HEAD_MARGIN_PX = 10;

const libSpaceAbove = document.createElement("div");
const libSpaceBelow = document.createElement("div");

function layLibLines() {
  if (isLibGrid()) {
    gridWidth = libListEl.clientWidth;
    grid = gridSize(gridWidth, gridTilePx, gridMetaPx);
    libSizes = { ...libSizes, columns: grid.columns, row: grid.step };
  } else libSizes.columns = 1;
  const { columns, row, head } = libSizes;
  const groups = libFilterExt === "dups" ? getLibraryDuplicatesCached() : null;
  const { lines, tops } = layLines(
    libTracksInView.length,
    { columns, row, head, firstHead: isLibGrid() ? head : head - GROUP_HEAD_MARGIN_PX },
    groups ? (i) => groups.get(libTracksInView[i].path) : undefined,
  );
  libLines = lines;
  libLineTops = tops;
  if (isLibGrid()) {
    const count = Math.min(libTracksInView.length, cardsNeeded(libScroll.clientHeight || window.innerHeight, grid));
    coverPool.setSize(count, grid, Math.max(0, libLineTops[libLines.length] - GRID_GAP_Y));
  }
}

const libLineEl = (line: ListLine) => libNodes.get(line.group ? `group|${line.group}` : libTracksInView[line.from].path)?.el;

/** Reads the real sizes from the lines on the screen. True when they are not the ones that were used. */
function measureLibSizes(): boolean {
  if (isLibMeasured || libListEl.clientWidth === 0) return false;
  if (isLibGrid()) {
    const [meta, head] = [coverPool.metaHeight(), coverPool.headHeight()];
    if (meta === 0) return false; // no card is on the screen yet
    isLibMeasured = true;
    const headStep = head > 0 ? head + GRID_GAP_Y : libSizes.head;
    const isNew = Math.abs(meta - gridMetaPx) > 0.5 || headStep !== libSizes.head;
    gridMetaPx = meta;
    libSizes.head = headStep;
    return isNew;
  }
  const sizes = { ...libSizes };
  const boxOf = (i: number) => libLineEl(libLines[i])?.getBoundingClientRect();
  let isRowKnown = false;
  let isHeadKnown = false;
  for (let i = libShown.first; i < libShown.last && !(isRowKnown && isHeadKnown); i++) {
    const isHead = Boolean(libLines[i].group);
    if (isHead ? isHeadKnown : isRowKnown) continue;
    const box = boxOf(i);
    if (!box || box.height === 0) continue;
    if (isHead) {
      sizes.head = box.height + GROUP_HEAD_MARGIN_PX;
      isHeadKnown = true;
    } else {
      sizes.row = box.height;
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

/** Where the first line stands in the scrolled content, and the height of the view. A scroll changes neither, and measuring in every frame would force a layout. */
let libPlace: { top: number; height: number } | null = null;
const forgetLibPlace = () => { libPlace = null; };

function measureLibPlace(): { top: number; height: number } {
  const view = libScroll.getBoundingClientRect();
  const firstEl = libShown.first === 0 && libLines.length > 0 ? libLineEl(libLines[0]) : undefined;
  const anchor = isLibGrid() && coverPool.el.isConnected ? coverPool.el : [libSpaceAbove, firstEl, libListEl].find((el) => el?.isConnected)!;
  const place = { top: anchor.getBoundingClientRect().top - view.top + libScroll.scrollTop, height: view.height };
  // A hidden tab has no sizes to remember
  if (place.height > 0) libPlace = place;
  return place;
}

/** The part of the list that is on the screen, in px from its first line. */
function libViewport(): { top: number; bottom: number } {
  const place = libPlace ?? measureLibPlace();
  const top = Math.max(0, libScroll.scrollTop - place.top);
  return { top, bottom: top + (place.height || window.innerHeight) };
}

const groupTitle = ({ title, artist }: LibraryTrack) => `${title}${artist ? ` — ${artist}` : ""}`;

/** The grid: its few cards move to the lines near the screen. During a scroll a card that keeps its track is only moved. */
function drawLibCards(first: number, last: number, isChanged: boolean) {
  const mustPlace = isChanged || !coverPool.el.isConnected;
  if (mustPlace) placeInLibList([...libTopEls, coverPool.el]);
  const lines = libLines.slice(first, last);
  const cards = coverPool.assign(lines.flatMap(({ from, to }) => renderedLibPaths.slice(from, to)));
  libNodes.forEach(({ el }, key) => { if (coverPool.cardOf(el) !== undefined && !cards.has(key)) libNodes.delete(key); });
  const drawLine = (i: number) => {
    const { from, to } = libLines[i];
    const y = libLineTops[i];
    for (let at = from; at < to; at++) {
      const item = libTracksInView[at];
      const card = cards.get(item.path)!;
      if (mustPlace || card.item !== item) {
        libNodes.set(item.path, { el: card.el, signature: "card" });
        showLibCard(card, item);
      }
      card.moveTo(cardLeft(at - from, gridWidth, grid), y);
    }
  };
  // The browser asks for covers in this order, so those on the screen come before the spare ones around it
  const { top, bottom } = libViewport();
  const isOnScreen = (i: number) => libLineTops[i + 1] > top && libLineTops[i] < bottom;
  const order = lines.map((_, i) => first + i);
  [...order.filter(isOnScreen), ...order.filter((i) => !isOnScreen(i))].forEach(drawLine);
  coverPool.showHeads(lines.flatMap(({ from, group }, i) => (group ? [{ text: groupTitle(libTracksInView[from]), y: libLineTops[first + i] }] : [])));
}

function drawLibWindow(first: number, last: number, isChanged: boolean) {
  drawLibLines(first, last, isChanged);
  if (reordering) syncReorderMarks(); // the list may scroll during the drag
}

function drawLibLines(first: number, last: number, isChanged: boolean) {
  libShown = { first, last };
  if (isLibGrid()) return drawLibCards(first, last, isChanged);
  const rowsEnd = libLineTops[libLines.length];
  const space = (el: HTMLElement, height: number) => {
    el.style.height = `${Math.max(0, height)}px`;
    return el;
  };
  const els = libLines.slice(first, last).flatMap(({ from, to, group }) => {
    if (!group) return libTracksInView.slice(from, to).map(libRowFor);
    const text = groupTitle(libTracksInView[from]);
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
    if (isLibGrid()) {
      const from = Math.max(0, Math.min(libLineAt(top), libLines.length - 1) - GRID_SPARE_ROWS);
      const to = Math.min(libLines.length, libLineAt(bottom) + 1 + GRID_SPARE_ROWS);
      if (from === first && to === last && !mustDraw) return;
      drawLibWindow(from, to, mustDraw);
      mustDraw = measureLibSizes();
      if (!mustDraw) return;
      layLibLines();
      continue;
    }
    const isCovered = (first === 0 || libLineTops[first] <= top - LIB_SPARE_PX) && (last >= libLines.length || libLineTops[last] >= bottom + LIB_SPARE_PX);
    if (isCovered && !mustDraw) return;
    const from = Math.min(libLineAt(top - LIB_AHEAD_PX), libLines.length - 1);
    const to = Math.min(libLines.length, libLineAt(bottom + LIB_AHEAD_PX) + 1);
    drawLibWindow(from, to, mustDraw);
    if (isLibMeasured) return;
    mustDraw = measureLibSizes();
    if (mustDraw) layLibLines();
  }
}

/** The width, the layout or the size of the tiles has changed. */
function relayLibWindow() {
  isLibMeasured = false;
  forgetLibPlace();
  if (libLines.length === 0) return;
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
    coverGate.moved(libScroll.scrollTop, performance.now());
    syncLibWindow();
  });
};
libScroll.addEventListener("scroll", queueLibWindow, { passive: true });

/** Names of the columns, in the order of the parts of a row; a click sorts by one, and a second click turns it around. */
function buildLibTableHead(): HTMLElement {
  const head = document.createElement("div");
  head.className = "lib-table-head";
  const cell = (label: string, className = "", sort?: LibrarySort) => {
    const el = document.createElement(sort ? "button" : "span");
    el.className = className;
    el.textContent = label;
    if (sort && el instanceof HTMLButtonElement) {
      el.type = "button";
      el.disabled = isLibSortFixed();
      const isActive = libSortBy === sort && !isLibSortFixed();
      el.classList.toggle("active", isActive);
      if (sort === "manual") {
        el.setAttribute("aria-label", "Playlist order");
        el.addEventListener("click", () => setLibrarySort("manual"));
        return el;
      }
      const isUp = isAscending(sort, libSortReversed);
      if (isActive) {
        const arrow = document.createElement("span");
        arrow.className = "lib-head-arrow";
        arrow.innerHTML = isUp ? UP_ICON : DOWN_ICON;
        el.append(arrow);
      }
      el.setAttribute("aria-label", `Sort by ${label}${isActive ? `, now ${isUp ? "ascending" : "descending"}` : ""}`);
      el.addEventListener("click", () => {
        const next = nextSort({ sort: libSortBy, isReversed: libSortReversed }, sort);
        setLibrarySort(next.sort, next.isReversed);
      });
    }
    return el;
  };
  const musical = document.createElement("div");
  musical.className = "lib-musical-tags";
  musical.append(cell("BPM", "", "bpm"), cell("Key", "", "key"));
  // Without its own column the artist stands under the title, and so does its name here
  const names = document.createElement("div");
  names.className = "lib-head-names";
  names.append(cell("Title", "", "name"), cell("Artist", "", "artist"));
  head.append(
    cell("#", "lib-head-num", openPlaylist() ? "manual" : undefined), cell(""), names, cell("Artist", "lib-cell-artist", "artist"), cell(""), musical,
    cell("Size", "lib-cell lib-cell-size", "size"), cell("Time", "lib-cell lib-cell-time", "time"),
  );
  return head;
}

/** Duplicates and Harmonic Mix have an order of their own. */
const isLibSortFixed = () => libFilterExt === "dups" || Boolean(harmonicFor?.bpm);

function setLibrarySort(sort: LibrarySort, isReversed = false) {
  libSortBy = sort;
  libSortReversed = isReversed;
  if (!isLibSortFixed()) libSortSelect.value = sort;
  syncCustomSelects();
  renderLibraryList();
}

/** A playlist opens in its own order; the sorting of the disk comes back after it. */
const manualSortOption = new Option("Playlist order", "manual");
let sortBeforePlaylist: LibrarySort | null = null;
let sortedPlaylistId: string | null = null;
function syncPlaylistSort() {
  const id = openPlaylist()?.id ?? null;
  if (id === sortedPlaylistId) return;
  sortedPlaylistId = id;
  libSortReversed = false;
  if (id) {
    sortBeforePlaylist ??= libSortBy;
    libSortSelect.prepend(manualSortOption);
    libSortBy = "manual";
  } else {
    manualSortOption.remove();
    libSortBy = sortBeforePlaylist ?? "newest";
    sortBeforePlaylist = null;
  }
  libSortSelect.value = fixedSortOption.isConnected ? "fixed" : libSortBy;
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
  // The cards of the grid stand in its box
  libNodes.forEach(({ el }, key) => { if (!wanted.has(el) && !(el.parentElement && wanted.has(el.parentElement))) libNodes.delete(key); });
  let next = libListEl.firstElementChild;
  for (const el of els) {
    if (el === next) next = next.nextElementSibling;
    else libListEl.insertBefore(el, next);
  }
  forgetLibPlace();
}

/** Show one visible row again after its state changed; the rest of the list stays as it is. */
function refreshLibRow(path: string) {
  const old = libNodes.get(path)?.el;
  const item = old && tracksByPath.get(path);
  if (!item) return;
  const card = coverPool.cardOf(old);
  if (card) return showLibCard(card, item);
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
  const card = coverPool.cardOf(row);
  if (card) return card.showSelected(selected);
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

const btnLibSearchClear = $<HTMLButtonElement>("btn-lib-search-clear");
/** The × in the search field. */
const syncLibSearch = () => btnLibSearchClear.classList.toggle("hidden", libSearchInput.value === "");

function clearLibSearch() {
  libSearchInput.value = "";
  renderLibraryList();
}

/** " · Collection" for tracks from a subfolder of the open one, or of the library folder in All Tracks and playlists. */
function subfolderLabel(item: LibraryTrack): string {
  const folder = folderBelow(item.path.slice(0, -item.filename.length - 1), libCurrentDir);
  return folder ? ` · ${folder}` : "";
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

/** What Play starts here: the list on the screen, then the songs of the folders shown over it. */
const tracksToPlay = () => (isFiltered() ? libTracksInView : uniqueTracks([...libTracksInView, ...libContainerTracks]));

/** Every song of the open place with its totals, counted again only for another list. */
let placeTotals: { tracks: LibraryTrack[]; inside: LibraryTrack[]; count: number; text: string } | null = null;
function totalsOfPlace() {
  if (placeTotals?.tracks !== libraryTracks || placeTotals.inside !== libContainerTracks) {
    const everything = uniqueTracks([...libraryTracks, ...libContainerTracks]);
    placeTotals = { tracks: libraryTracks, inside: libContainerTracks, count: everything.length, text: totalsOf(everything) };
  }
  return placeTotals;
}

/** PLAYLIST is only for the playlists made in Phazmo; folders are the collections of the sidebar. */
const KIND_LABELS = { album: "ALBUM", playlist: "COLLECTION", folder: "COLLECTION" };
function renderPlaceHeader() {
  const list = openPlaylist();
  const everything = totalsOfPlace();
  const shownCount = isFiltered() ? libTracksInView.length : everything.count;
  const counted = isFiltered() ? totalsOf(libTracksInView, `${shownCount} of ${everything.count} tracks`) : everything.text;
  const missing = playlistMissing > 0 ? ` · ${playlistMissing} not found on the disk` : "";
  const art = list
    ? list.id === FAVORITES_ID
      ? { kind: "favorites" as const, label: "FAVORITES", paths: [] }
      : { kind: "folder" as const, label: "PLAYLIST", paths: [], file: list.picture, color: folderColor(list.id), icon: getFolderIcon(list.id) }
    : isAllTracks
      ? null
      : { kind: libOpenFolder?.kind ?? "folder", label: KIND_LABELS[libOpenFolder?.kind ?? "folder"], paths: libOpenFolder?.coverPaths ?? [], file: libOpenFolder?.picture?.file };
  renderHeader({
    key: placeKey(),
    name: placeName(),
    art,
    // Only what lies between the library folder and a nested one; the sidebar leads to the rest
    crumbs: list || isAllTracks ? [] : crumbsOf(libCurrentDir, libRoot()).slice(1, -1),
    stats: isLibReading || libLoadError ? "" : counted + missing,
    canPlay: shownCount > 0,
    // Without a history Back leads one folder up, so only All Tracks can be the end of the way
    canBack: !isAllTracks || navHistory.canBack(isLibraryPlaceValid),
  });
}

/** Whether the open folder shows the tracks of the folders inside of it. */
const withSubfolders = () => (isAllTracks ? libAllSubfolders : libSubfolders);

function toggleAllSubfolders() {
  libAllSubfolders = !libAllSubfolders;
  localStorage.setItem(ALL_SUBFOLDERS_KEY, libAllSubfolders ? "1" : "0");
}

function toggleSubfolders() {
  if (isAllTracks) toggleAllSubfolders();
  else localStorage.setItem("phazmo_lib_subfolders", (libSubfolders = !libSubfolders) ? "1" : "0");
  refreshLibrary();
}

/** The filters in use stand beside the Filter button, each with an × to take it off. */
function syncFilterChips() {
  const chip = (el: HTMLButtonElement, isOn: boolean, text: string) => {
    el.classList.toggle("hidden", !isOn);
    if (!isOn) return;
    el.innerHTML = `<span></span>${CLOSE_ICON}`;
    el.firstElementChild!.textContent = text;
  };
  const isPlaylist = openPlaylist() !== null; // it has no folders
  const isDeep = !isPlaylist && withSubfolders();
  chip(chipExt, libFilterExt !== "all", libFilterExt.toUpperCase());
  chip(chipSubfolders, !isPlaylist && isDeep !== isAllTracks, isDeep ? "Subfolders" : "No subfolders");
  btnLibSubfolders.classList.toggle("active", isDeep);
  btnLibSubfolders.setAttribute("aria-pressed", String(isDeep));
  btnLibSubfolders.disabled = isPlaylist;
  libFilterPills().forEach((p) => p.classList.toggle("active", p.dataset.ext === libFilterExt));
}

function toggleFilterMenu(isOpen = libFilterPop.classList.contains("hidden")) {
  libFilterPop.classList.toggle("hidden", !isOpen);
  btnLibFilter.classList.toggle("is-open", isOpen);
  btnLibFilter.setAttribute("aria-expanded", String(isOpen));
  const { left, bottom } = btnLibFilter.getBoundingClientRect();
  if (isOpen) placeInWindow(libFilterPop, left, bottom + 5);
}

/** The open place in its order without the search text, so typing only filters it. A search also looks into the folders shown over the list. */
let sortedLib: { madeOf: unknown[]; tracks: LibraryTrack[] } = { madeOf: [], tracks: [] };
function sortedLibTracks(view: LibraryView, dupGroups: Map<string, string>): LibraryTrack[] {
  const { ext, sort, isReversed, mix, tempoRange } = view;
  const inside = view.text && ext !== "dups" ? libContainerTracks : null;
  const madeOf = [libraryTracks, inside, dupGroups, musicalEdits, ext, sort, isReversed, mix?.path, mix?.key, mix?.bpm, tempoRange];
  if (!hasSameItems(sortedLib.madeOf, madeOf)) {
    const tracks = inside?.length ? uniqueTracks([...libraryTracks, ...inside]) : libraryTracks;
    sortedLib = { madeOf, tracks: visibleTracks(tracks, { ...view, text: "" }, dupGroups) };
  }
  return sortedLib.tracks;
}

function syncLibCount() {
  setText(libCountEl, String(allTracks.length));
  libCountEl.classList.toggle("hidden", allTracks.length === 0);
}

/** Everything besides the tracks that the list is drawn from. */
const libViewSignature = () => JSON.stringify([
  placeKey(), libCurrentDir, withSubfolders(), libLayout, libListEl.clientWidth, libFilterExt, libSortBy, libSortReversed, foldText(libSearchInput.value),
  harmonicFor, harmonicRange, config?.autoBpmKey !== false, musicalEdits,
]);
let renderedLibView = "";

function renderLibraryList() {
  const dupGroups = getLibraryDuplicatesCached();
  syncLibCount();
  libDupCount.textContent = String(dupGroups.size);
  pillDups.classList.toggle("hidden", dupGroups.size === 0);
  if (libFilterExt === "dups" && dupGroups.size === 0) libFilterExt = "all";

  if (harmonicFor) {
    // Its BPM or key may have been corrected since the click
    const now = tracksByPath.get(harmonicFor.path);
    if (now) harmonicFor = { path: now.path, key: camelotOf(now) || harmonicFor.key, bpm: now.bpm };
    pillHarmonic.innerHTML = `<span></span>${CLOSE_ICON}`;
    pillHarmonic.firstElementChild!.textContent = `Harmonic ${harmonicFor.key} (${Array.from(getHarmonicCompatibleKeys(harmonicFor.key)).join("·")})`;
  }
  pillHarmonic.classList.toggle("hidden", !harmonicFor);

  syncLibSearch();
  const q = foldText(libSearchInput.value);
  const view: LibraryView = { ext: libFilterExt, sort: libSortBy, isReversed: libSortReversed, text: q, mix: harmonicFor, tempoRange: harmonicRange };
  syncTempoRange(sortsByTempo(view));
  libTracksInView = tracksWithText(sortedLibTracks(view, dupGroups), q);
  renderedLibPaths = libTracksInView.map((t) => t.path);
  syncFilterChips();
  renderPlaceHeader();
  const folders = libFilterExt === "all" && !harmonicFor ? libContainers.filter((f) => matchesQuery(q, f.name)) : [];
  // BPM and Key get their own columns as soon as one track of the list has them
  libListEl.classList.toggle(
    "has-musical",
    config?.autoBpmKey !== false && libTracksInView.some((t) => t.bpm || t.initialKey)
  );
  libListEl.classList.toggle("is-dups", libFilterExt === "dups");
  syncLibraryBulkBar(dupGroups.size);

  const focused = document.activeElement?.closest(".lib-select-cb input") ?? null;
  const focusedPath = focused && libTracksInView.find((t) => libNodes.get(t.path)?.el.contains(focused))?.path;
  // Folders inside of a folder stand over its own tracks
  libTopEls = [
    ...(folders.length === 0 ? [] : [libNode("folders", JSON.stringify([placeKey(), folders]), () => buildLibFolders(folders))]),
    ...(!isLibGrid() && libTracksInView.length > 0 ? [libNode("table-head", [libSortBy, libSortReversed, isLibSortFixed(), openPlaylist() !== null], buildLibTableHead)] : []),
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
  renderedLibView = libViewSignature();
}

/** Reads the settings again too: after an update they may have been locked, and the library folder comes from them. */
async function retryLibrary() {
  showLibReading();
  const saved = await invoke<AppConfig>("get_config").catch(() => null);
  if (saved && JSON.stringify(saved) !== JSON.stringify(config)) {
    config = saved;
    showConfig();
  }
  await refreshLibrary();
}

function showLibReading() {
  isLibReading = true;
  libLoadError = "";
  renderLibraryList();
}

function buildLibEmptyState(q: string): HTMLElement {
  if (isLibReading) {
    const reading = document.createElement("div");
    reading.className = "lib-empty is-busy";
    reading.innerHTML = SPINNER;
    reading.append("Reading your library…");
    return reading;
  }
  if (libLoadError) {
    const { text } = friendlyFolderError(libLoadError);
    // A long reason of the engine tells what happened to the music, so it is not cut here
    return createEmptyState(text.endsWith("…") ? libLoadError : text, { label: "Retry", run: retryLibrary }, { label: "Change Folder…", run: changeLibraryFolder });
  }
  if (q) {
    const clear = { label: "Clear Search", run: () => { libSearchInput.value = ""; renderLibraryList(); } };
    const elsewhere = isAllTracks ? 0 : tracksWithText(allTracks, q).length;
    const text = libContainers.length > 0 ? "No matching tracks or collections." : "No matching tracks.";
    if (elsewhere === 0) return createEmptyState(text, clear);
    return createEmptyState(text, { label: `Search All Tracks (${elsewhere})`, run: () => {
      const typed = libSearchInput.value;
      openLibraryPlace(ALL_TRACKS);
      libSearchInput.value = typed;
      renderLibraryList();
    } }, clear);
  }
  if (libFilterExt !== "all" || harmonicFor) {
    return createEmptyState("No matching tracks.", { label: "Show All", run: () => {
      clearLibraryFilters();
      renderLibraryList();
    } });
  }
  if (isAllTracks && !libAllSubfolders && allTracks.length > 0) {
    return createEmptyState("Every track is in a collection.", { label: "Include Subfolders", run: toggleSubfolders });
  }
  if (isAllTracks) {
    return createEmptyState("No music here yet. Downloads show up on their own.",
      { label: "Change Folder…", run: changeLibraryFolder }, { label: "Open Downloader", run: () => { switchTab("home"); } });
  }
  const list = openPlaylist();
  if (!list) return createEmptyState("This folder is empty.");
  return createEmptyState(list.id === FAVORITES_ID
    ? "No favorites yet. Click the heart of a track."
    : "This playlist is empty. Drag tracks and collections onto it in the sidebar, or click + on a track.",
  { label: "Browse All Tracks", run: () => { openLibraryPlace(ALL_TRACKS); } });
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
  const card = document.createElement("button");
  card.type = "button";
  card.className = "lib-folder-item";
  card.addEventListener("click", () => openLibFolder(folder.path));
  makeCollectionDraggable(card, folder.path);
  card.addEventListener("contextmenu", (e) => openPlaceMenu(e, { kind: "disk", folder }));
  const meta = document.createElement("span");
  meta.className = "lib-item-meta";
  const title = document.createElement("span");
  title.className = "lib-item-title";
  title.textContent = folder.name;
  const sub = document.createElement("span");
  sub.className = "lib-item-sub";
  sub.textContent = `${folder.trackCount} ${folder.trackCount === 1 ? "track" : "tracks"}`;
  meta.append(title, sub);
  card.append(createArt(folder.kind, folder.coverPaths, coverOfPath, folder.picture?.file), meta);
  return card;
}

interface LibRowState {
  isDup: boolean;
  /** In the list of duplicates, in place of the DUP tag */
  format: string | null;
  showMusical: boolean;
  /** How the track fits in Harmonic Mix */
  note: string | null;
  folder: string;
  /** Shown as a tag in a playlist */
  collection: string | null;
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
const btnLsHeart = $<HTMLButtonElement>("btn-ls-heart");
/** In the player and in the listening mode. */
const syncMiniHeart = () => [btnMiniHeart, btnLsHeart].forEach((btn) => {
  syncHeart(btn, playingLibPath !== null && isFavorite(playingLibPath));
  btn.dataset.tip = btn.getAttribute("aria-label")!;
});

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

function dragLibTrack(e: DragEvent, item: LibraryTrack) {
  const isSelected = selectedLibPaths.has(item.path);
  const paths = isSelected ? tracksOnScreen(true).map((t) => t.path) : [item.path];
  if (canReorderLib()) {
    reordering = new Set(paths);
    markReorder(null);
  }
  startFileDrag(e, item.path, { paths, dirs: [] });
}

/** A playlist in its own order, and all of it: between the results of a search there is no place for a track. */
const canReorderLib = () => openPlaylist() !== null && libSortBy === "manual" && !isFiltered();
/** Tracks on their way to another place of the open playlist. */
let reordering: Set<string> | null = null;
/** The track at the line where they would land. */
let reorderAt: { path: string; isAfter: boolean } | null = null;

function markReorder(at: typeof reorderAt) {
  reorderAt = at;
  syncReorderMarks();
}

function syncReorderMarks() {
  libNodes.forEach(({ el }, path) => {
    if (!el.classList.contains("lib-item")) return;
    el.classList.toggle("is-reordering", reordering?.has(path) ?? false);
    el.classList.toggle("is-reorder-above", reorderAt?.path === path && !reorderAt.isAfter);
    el.classList.toggle("is-reorder-below", reorderAt?.path === path && reorderAt.isAfter);
  });
}

function endReorder() {
  if (!reordering) return;
  reordering = null;
  markReorder(null);
}

/** The first track after the line that stays where it is; null for the end of the list. */
function trackAfterLine({ path, isAfter }: NonNullable<typeof reorderAt>): string | null {
  const from = renderedLibPaths.indexOf(path) + (isAfter ? 1 : 0);
  return renderedLibPaths.slice(from).find((p) => !reordering!.has(p)) ?? null;
}

function bindLibReorder() {
  const isOurs = () => reordering !== null && libraryDrag() !== null && canReorderLib();
  /** A track of a playlist that is shown in another order, where there is no line to drop it at. */
  const isSorted = () => openPlaylist() !== null && !canReorderLib() && draggingLibraryPath !== null;
  libListEl.addEventListener("dragover", (e) => {
    if (!isOurs() && !isSorted()) return;
    e.preventDefault();
    e.stopPropagation();
    // Windows drags a track as a copy only, and the browser refuses a drop with an effect that is not allowed
    e.dataTransfer!.dropEffect = /move|all|uninitialized/i.test(e.dataTransfer!.effectAllowed) ? "move" : "copy";
    if (!isOurs()) return;
    const el = (e.target as Element).closest(".lib-item");
    const path = el && [...libNodes].find(([, node]) => node.el === el)?.[0];
    if (!path) return; // between two cards the line stays
    const { left, top, width, height } = el.getBoundingClientRect();
    const isAfter = isLibGrid() ? e.clientX > left + width / 2 : e.clientY > top + height / 2;
    if (reorderAt?.path !== path || reorderAt.isAfter !== isAfter) markReorder({ path, isAfter });
  });
  libListEl.addEventListener("dragleave", (e) => {
    if (reorderAt && !libListEl.contains(e.relatedTarget as Node | null)) markReorder(null);
  });
  libListEl.addEventListener("drop", (e) => {
    if (isSorted()) {
      e.preventDefault();
      endLibraryDrag();
      const showOrder = () => { clearLibraryFilters(); setLibrarySort("manual"); };
      showToast("Switch to Playlist order to reorder tracks", { type: "info", key: "reorder", actionLabel: "Switch", onAction: showOrder });
      return;
    }
    if (!isOurs()) return;
    e.preventDefault(); // tells the handler of the window that this drop is done
    const [paths, at] = [renderedLibPaths.filter((p) => reordering!.has(p)), reorderAt];
    const before = at && trackAfterLine(at);
    endReorder();
    endLibraryDrag();
    if (!at) return;
    const rest = renderedLibPaths.filter((p) => !paths.includes(p));
    rest.splice(before === null ? rest.length : rest.indexOf(before), 0, ...paths);
    if (!hasSameItems(rest, renderedLibPaths)) moveInOpenPlaylist(paths, before);
  });
}

/** The checkbox of a track, or a click with Ctrl or Shift anywhere on it; Shift+Click selects a range. */
function clickLibCheckbox(e: MouseEvent, item: LibraryTrack, cb: HTMLInputElement) {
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
}

/** A row of the lists; the grid has cards instead (coverCards.ts). */
function buildLibRow(item: LibraryTrack, { isDup, format, showMusical, note, folder, collection, isLiked }: LibRowState): HTMLElement {
  const row = document.createElement("div");
  row.className = "lib-item";
  row.draggable = true;
  row.addEventListener("dragstart", (e) => dragLibTrack(e, item));
  row.addEventListener("click", (e) => {
    if (e.ctrlKey || e.metaKey || e.shiftKey) clickLibCheckbox(e, item, cb);
    else playLibraryTrack(item);
  });
  row.addEventListener("contextmenu", (e) => openLibCtxMenu(e, item));

  // The number of the row (a CSS counter) and the checkbox share one place
  const lead = document.createElement("div");
  lead.className = "lib-lead";
  const cbWrap = document.createElement("label");
  cbWrap.className = "check-row lib-select-cb";
  const cb = document.createElement("input");
  cb.type = "checkbox";
  const cbBox = document.createElement("span");
  cbBox.className = "check-box";
  cbWrap.addEventListener("click", (e) => clickLibCheckbox(e, item, cb));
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
  const art = createThumb(item, (img) => img.replaceWith(createPlaceholder()), (img, url) => coverGate.load(img, url));
  if (art) art.className = "lib-art";
  artWrap.appendChild(art ?? createPlaceholder());
  row.appendChild(artWrap);

  const meta = document.createElement("div"); meta.className = "lib-item-meta";
  const t = document.createElement("div"); t.className = "lib-item-title"; t.textContent = item.title;
  if (isDup || format) {
    const tag = document.createElement("span");
    tag.className = format ? "lib-dup-tag lib-format-tag" : "lib-dup-tag";
    tag.textContent = format ?? "DUP";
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
  // Size and time stand in columns of their own
  sub.append(span("lib-sub-artist", item.artist || "Unknown artist"), span("lib-sub-rest", folder));
  if (collection) {
    const tag = document.createElement("button");
    tag.type = "button";
    tag.className = "track-col-tag";
    tag.textContent = collection;
    tag.setAttribute("aria-label", `Open ${collection}`);
    tag.addEventListener("click", (e) => { e.stopPropagation(); openLibFolder(collectionDir(collection)); });
    sub.append(tag);
  }
  if (note !== null) {
    sub.prepend(span("lib-mix-note", note), span("lib-sub-rest", " · "));
  }
  meta.append(t, sub);
  const cells = [
    span("lib-cell lib-cell-size", `${sizeMb} MB`),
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
        toggleHarmonicMix(item, parsedKey.camelot);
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
    const btnAdd = createRowAction(ACTION_ICONS.add, "Add to Playlist", () => openFolderPopover(btnAdd, [item.path]));
    const btnTags = createRowAction(ACTION_ICONS.tags, "Edit Tags", () => openTagEditor(item));
    const btnTrim = createRowAction(ACTION_ICONS.trim, "Quick Trim", () => openTrimWindow(item));
    const btnRev = createRowAction(ACTION_ICONS.folder, "Reveal in Explorer", () => invoke("reveal_in_explorer", { path: item.path }).catch(() => {}));
    actions.append(btnAdd, btnTags, btnTrim, btnRev); // the rest is in the menu
  };
  for (const type of ["pointerenter", "pointermove", "focusin"]) row.addEventListener(type, showActions, { once: true });
  row.append(meta, span("lib-cell-artist", item.artist || "—"), btnHeart, musicalTags, ...cells, actions);
  return row;
}

async function openOnboardingModal() {
  obFolder.value = folderInput.value;
  obSelectedFmt = selectedFormat;
  obSelectedQ = (selectQuality.value as AudioQuality) || "best";
  document.querySelectorAll<HTMLButtonElement>(".ob-fmt").forEach((b) => {
    b.classList.toggle("active", b.dataset.fmt === obSelectedFmt);
  });
  btnObStart.disabled = true;
  btnObStart.textContent = "GET STARTED →";
  btnObSkip.classList.add("hidden");
  obFfStatus.textContent = "Checking…";
  onboardingModal.classList.remove("hidden");
  syncFfmpegBanner();
  if (enginesInstalling) return showObInstalling();
  obMissing = [];
  try {
    const deps = await invoke<CoreDepsInfo>("get_core_dependencies");
    if (!deps.ffmpegVersion) obMissing.push("FFmpeg");
    if (!deps.ytdlpVersion) obMissing.push("yt-dlp");
    obFfStatus.textContent = obMissing.length > 0 ? "Not installed yet" : "Ready";
  } catch {
    obMissing = ["FFmpeg", "yt-dlp"];
    obFfStatus.textContent = "Could not be checked";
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
  obFfStatus.textContent = "Installing audio tools…";
  btnObStart.disabled = true;
  btnObStart.textContent = "INSTALLING…";
  btnObSkip.classList.remove("hidden");
}

/** Leave the wizard and change nothing. After the first start it comes back the next time. */
const dismissOnboarding = () => {
  hide(onboardingModal);
  syncFfmpegBanner();
};

/** Save the choices and leave the wizard. "Ready" is said only when every engine is there. */
async function closeOnboarding(ready: boolean) {
  dismissOnboarding();
  await saveOnboarding();
  await showNewRoot();
  if (ready) showToast("Phazmo ready");
}

/** Saved already, by Skip or at the end. */
let isObSaved = false;
async function saveOnboarding() {
  isObSaved = true;
  folderInput.value = obFolder.value;
  selectedFormat = obSelectedFmt;
  selectQuality.value = obSelectedQ;
  rememberMp3Quality();
  syncFormatButtonsUI();
  if (config) config.onboardingCompleted = true;
  await persistConfig();
}

async function installAndStart() {
  enginesInstalling = true;
  isObSaved = false;
  showObInstalling();
  try {
    if (obMissing.includes("FFmpeg")) {
      await installFfmpeg();
      obMissing = obMissing.filter((name) => name !== "FFmpeg");
    }
    if (obMissing.includes("yt-dlp")) {
      obFfStatus.textContent = "Installing audio tools…";
      await invoke<string>("update_ytdlp_now");
    }
    obMissing = [];
    if (!onboardingModal.classList.contains("hidden")) {
      await closeOnboarding(true);
      return;
    }
    // The wizard was closed meanwhile, after its choices had been confirmed
    if (!isObSaved) {
      const before = folderInput.value;
      await saveOnboarding();
      if (folderInput.value !== before) await showNewRoot();
    }
    showToast("Audio tools installed", { type: "ok" });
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
    ffmpegProgressTrack.classList.add("hidden");
    btnInstallFfmpeg.disabled = false;
    btnInstallFfmpeg.textContent = "Retry";
    throw err;
  }
}

let libRefreshSeq = 0;
let libLoadError = "";
/** True until the library folder was read for the first time. An empty list would look like lost music. */
let isLibReading = true;

/** Files of the open playlist that are gone. */
let playlistMissing = 0;
const PLAYLIST_READS = 24;
/** Songs of playlists that lie outside of the library, by path in lower case; null for a file that was not found. */
const outsideTracks = new Map<string, LibraryTrack | null>();
async function readOutsideTrack(path: string): Promise<LibraryTrack | null> {
  const read = await invoke<LibraryTrack | null>("get_library_track", { path }).catch(() => null);
  const track = read && keepSameTracks([read], tracksByPath)[0];
  outsideTracks.set(path.toLowerCase(), track);
  return track;
}

/** The tracks on the list of a playlist, in its order. Those outside of the library are read one by one. */
async function tracksOfPlaylist(playlist: LocalPlaylist): Promise<LibraryTrack[]> {
  const known = new Map(allTracks.map((t) => [t.path.toLowerCase(), t]));
  const found: LibraryTrack[] = [];
  for (let i = 0; i < playlist.tracks.length; i += PLAYLIST_READS) {
    const part = await Promise.all(playlist.tracks.slice(i, i + PLAYLIST_READS).map(
      (path) => known.get(path.toLowerCase()) ?? readOutsideTrack(path),
    ));
    found.push(...part.filter((t) => t !== null));
  }
  return found;
}

/** Every song of a playlist, once. Folders that an older version kept in it are only their tracks here, after the others. */
async function everyTrackOf(list: LocalPlaylist): Promise<LibraryTrack[]> {
  const parts = await Promise.all([tracksOfPlaylist(list), ...list.collections.map(tracksInFolder)]);
  return uniqueTracks(parts.flat());
}

type LibraryPlace = Pick<NavPlace, "dir" | "playlistId" | "allTracks">;
const ALL_TRACKS: LibraryPlace = { dir: "", playlistId: null, allTracks: true };
const libRoot = () => folderInput.value || config?.outputDir || "";
const nameOfDir = (dir: string) => dir.split(/[\\/]/).filter(Boolean).pop() ?? "";

/** The place that is open in the Library. */
function currentPlace(): LibraryPlace {
  const list = openPlaylist();
  return { dir: isAllTracks || list ? "" : libCurrentDir, playlistId: list?.id ?? null, allTracks: isAllTracks };
}
const placeKey = () => openPlaylist()?.id ?? (isAllTracks ? "" : dirKey(libCurrentDir));
const placeName = () => openPlaylist()?.name ?? (isAllTracks ? "All Tracks" : nameOfDir(libCurrentDir));

const byDiskOrder = (tracks: LibraryTrack[]) =>
  visibleTracks(tracks, { ext: "all", sort: sortBeforePlaylist ?? libSortBy, isReversed: sortBeforePlaylist === null && libSortReversed, text: "", mix: null, tempoRange: 0 }, new Map());

/** The same for a folder of the library, from the last scan. */
function tracksBelow(dir: string): LibraryTrack[] {
  const start = `${dirKey(dir)}\\`;
  return byDiskOrder(allTracks.filter((t) => t.path.replace(/\//g, "\\").toLowerCase().startsWith(start)));
}

/** All songs in and below a folder of the disk, as its list shows them. */
const tracksInFolder = async (dir: string): Promise<LibraryTrack[]> =>
  isInsideRoot(dir, libRoot()) ? tracksBelow(dir) : byDiskOrder(await readFolder(dir));

const readFolder = async (dir: string): Promise<LibraryTrack[]> =>
  (await invoke<LibraryBrowseResult>("list_library", { dir, recursive: true }).catch(() => null))?.tracks ?? [];

/** What goes on a playlist for a whole folder: read now, as the last scan may not have its newest songs. */
const pathsInDir = async (dir: string) => byDiskOrder(await readFolder(dir)).map((t) => t.path);

/** Tracks and whole folders for a playlist; `add` gets only paths of tracks. */
async function withTracksOf({ paths, dirs }: { paths: string[]; dirs: string[] }, add: (paths: string[]) => void) {
  const inDirs = await Promise.all(dirs.map(pathsInDir));
  const all = [...new Map([...paths, ...inDirs.flat()].map((path) => [path.toLowerCase(), path])).values()];
  if (all.length > 0) add(all);
  else showToast("There are no tracks to add", { type: "info", key: "playlist" });
}

let countedTracks: LibraryTrack[] = [];
let countedKeys: string[] = [];
let countedSet = new Set<string>();
/** How many songs a playlist holds, each song once, with those of folders that an older version kept in it. Files that are gone do not count. */
function countOfList(list: LocalPlaylist): number {
  if (countedTracks !== allTracks) {
    countedTracks = allTracks;
    countedKeys = allTracks.map((t) => dirKey(t.path));
    countedSet = new Set(countedKeys);
  }
  const starts = list.collections.map((dir) => `${dirKey(dir)}\\`);
  const inside = starts.length > 0 ? countedKeys.filter((key) => starts.some((start) => key.startsWith(start))) : [];
  // Nothing is known to be gone before the first scan, and of files outside of the library before they were looked for
  const isThere = (path: string) =>
    scannedRoot !== dirKey(libRoot()) || countedSet.has(dirKey(path)) || (!isInsideRoot(path, libRoot()) && outsideTracks.get(path.toLowerCase()) !== null);
  return new Set([...list.tracks.filter(isThere).map(dirKey), ...inside]).size;
}

/** Every song that belongs to a place, once. */
async function tracksOfPlace(place: LibraryPlace): Promise<LibraryTrack[]> {
  if (place.allTracks) return byDiskOrder(shownOfAll());
  if (!place.playlistId) return tracksInFolder(place.dir);
  const list = folderById(place.playlistId);
  return list ? everyTrackOf(list) : [];
}

function rememberFolders(folders: LibraryFolder[]) {
  folders.forEach((f) => knownFolders.set(dirKey(f.path), f));
  return folders;
}

/** Requests that are on their way, by parent: many folders of one parent need it at the same time. */
const folderLists = new Map<string, Promise<LibraryFolder[]>>();
/** The last answers, by parent, for a place that is shown before it is read again. */
const foldersInMemory = new Map<string, LibraryFolder[]>();
function listFolders(dir: string): Promise<LibraryFolder[]> {
  const key = dirKey(dir);
  let list = folderLists.get(key);
  if (!list) {
    list = invoke<LibraryFolder[] | null>("list_library_folders", { dir }).then((folders) => {
      foldersInMemory.set(key, folders ?? []);
      return folders ?? [];
    });
    folderLists.set(key, list);
    const forget = () => { if (folderLists.get(key) === list) folderLists.delete(key); };
    list.then(forget, forget);
  }
  return list;
}

/** Kind, covers and size of a folder. The engine tells them for the folders inside of its parent. */
async function describeFolder(path: string): Promise<LibraryFolder> {
  const find = () => knownFolders.get(dirKey(path));
  if (!find()) {
    const dir = path.replace(/[\\/]+[^\\/]+[\\/]*$/, "");
    rememberFolders(await listFolders(dir).catch(() => []));
  }
  return find() ?? { path, name: nameOfDir(path), trackCount: 0, modifiedMs: 0, kind: "folder", coverPaths: [] };
}

/** What the list of a place is made of. */
interface PlaceContent {
  tracks: LibraryTrack[];
  containers: LibraryFolder[];
  containerTracks: LibraryTrack[];
  openFolder: LibraryFolder | null;
  missing: number;
  error: string;
}

/** The library folder that `allTracks` were read from; null before the first scan and after a failed one. */
let scannedRoot: string | null = null;
let shownPlace = "";
let shownExtras = "";
const placeSignature = (root: string) => JSON.stringify([isAllTracks, placeKey(), withSubfolders(), dirKey(root)]);

const countMissing = (list: LocalPlaylist, tracks: LibraryTrack[]) => {
  const found = new Set(tracks.map((t) => t.path.toLowerCase()));
  return list.tracks.filter((path) => !found.has(path.toLowerCase())).length;
};

/** Songs of a scan that are in a folder; `isDeep` takes those of the folders inside of it too. */
function tracksOfDir(tracks: LibraryTrack[], dir: string, isDeep: boolean): LibraryTrack[] {
  const start = `${dirKey(dir)}\\`;
  return tracks.filter((t) => {
    const key = dirKey(t.path);
    return key.startsWith(start) && (isDeep || !key.includes("\\", start.length));
  });
}

/** What All Tracks shows of the last scan. */
const shownOfAll = (root = libRoot()) => (libAllSubfolders ? allTracks : tracksOfDir(allTracks, root, false));

/** The place as the last scan knew it. Null when a part of it is not known: a list with a hole would jump a moment later. */
function placeFromMemory(place: LibraryPlace, root: string): PlaceContent | null {
  if (scannedRoot === null || scannedRoot !== dirKey(root)) return null;
  const content: PlaceContent = { tracks: allTracks, containers: [], containerTracks: [], openFolder: null, missing: 0, error: "" };
  if (place.allTracks) return { ...content, tracks: shownOfAll(root) };
  if (place.playlistId) {
    const list = openPlaylist();
    if (!list || list.collections.some((dir) => !isInsideRoot(dir, root))) return null;
    const known = new Map(allTracks.map((t) => [t.path.toLowerCase(), t]));
    const own = list.tracks.map((path) => known.get(path.toLowerCase()) ?? outsideTracks.get(path.toLowerCase()));
    if (own.includes(undefined)) return null;
    const tracks = uniqueTracks([...own.filter((t) => t != null), ...list.collections.flatMap(tracksBelow)]);
    return { ...content, tracks, missing: countMissing(list, tracks) };
  }
  if (!isInsideRoot(place.dir, root)) return null;
  const parent = place.dir.replace(/[\\/]+[^\\/]+[\\/]*$/, "");
  const openFolder = knownFolders.get(dirKey(place.dir)) ?? foldersInMemory.get(dirKey(parent))?.find((f) => dirKey(f.path) === dirKey(place.dir));
  const folders = foldersInMemory.get(dirKey(place.dir));
  const tracks = tracksOfDir(allTracks, place.dir, libSubfolders);
  if (!openFolder || (!libSubfolders && !folders && tracksOfDir(allTracks, place.dir, true).length > tracks.length)) return null;
  const inside = libSubfolders ? [] : (folders ?? []).map((folder) => ({ folder, tracks: tracksBelow(folder.path) }));
  if (tracks.length + inside.length === 0) return null;
  return {
    ...content, tracks, openFolder,
    // A folder of many folders counts only its own songs, so the cards show how much is really inside
    containers: inside.map(({ folder, tracks: { length } }) => ({ ...folder, trackCount: length })),
    containerTracks: uniqueTracks(inside.flatMap((f) => f.tracks)),
  };
}

/** Makes this the open list. When it is what the screen shows already, the rows stay as they are. */
function showPlaceContent({ tracks, containers, containerTracks, openFolder, missing, error }: PlaceContent, root: string) {
  const extras = JSON.stringify([containers, openFolder, missing, error]);
  const [hasSameTracks, hasSameInside] = [hasSameItems(libraryTracks, tracks), hasSameItems(libContainerTracks, containerTracks)];
  // The old arrays stay when they hold the same: what was sorted and counted from them is still true
  if (!hasSameTracks) {
    libraryTracks = tracks;
    cachedLibDupGroups = null;
  }
  if (!hasSameInside) libContainerTracks = containerTracks;
  const isSame = hasSameTracks && hasSameInside && extras === shownExtras && !isLibReading;
  isLibReading = false;
  shownExtras = extras;
  shownPlace = placeSignature(root);
  libContainers = containers;
  libOpenFolder = openFolder;
  playlistMissing = missing;
  libLoadError = error;
  tracksByPath = new Map([...libContainerTracks, ...allTracks, ...libraryTracks].map((t) => [t.path, t]));
  syncPlaylistSort();
  if (!isSame || libViewSignature() !== renderedLibView) return renderLibraryList();
  // The way back and the name of a playlist are not in the list itself, and another tab took the bulk bar away
  syncLibCount();
  renderPlaceHeader();
  syncLibrarySelection();
}

/** The scan that `init` asked for before the window was ready; only the first refresh takes it. */
let startScan: { root: string; result: Promise<LibraryBrowseResult> } | null = null;
function scanLibrary(root: string): Promise<LibraryBrowseResult> {
  const early = startScan;
  startScan = null;
  return early?.root === root ? early.result : invoke<LibraryBrowseResult>("list_library", { dir: root, recursive: true });
}

async function refreshLibrary() {
  const seq = ++libRefreshSeq;
  const root = libRoot();
  const wanted = currentPlace();
  const isDisk = !wanted.allTracks && !wanted.playlistId;
  const withSameTracks = (found: LibraryBrowseResult) => ({ ...found, tracks: keepSameTracks(found.tracks, tracksByPath) });
  const list = async (dir: string, recursive: boolean) => withSameTracks(await invoke<LibraryBrowseResult>("list_library", { dir, recursive }));
  folderLists.clear(); // an answer from before this refresh may be old
  // Another place is shown at once from the last scan; the disk only confirms it
  if (shownPlace !== placeSignature(root)) {
    const content = placeFromMemory(wanted, root);
    if (content) {
      if (!isDisk) libCurrentDir = root;
      showPlaceContent(content, root);
    }
  }
  if (scannedRoot !== dirKey(root) && libraryTracks.length === 0) showLibReading();
  // The scan of the library folder has the songs of the folders in it too
  const isInScan = isDisk && isInsideRoot(wanted.dir, root);
  const readPlace = async (): Promise<Pick<LibraryBrowseResult, "tracks" | "folders">> => {
    if (!isInScan) return list(wanted.dir, libSubfolders);
    const [{ tracks: every }, folders] = await Promise.all([scan, listFolders(wanted.dir)]);
    const tracks = tracksOfDir(every, wanted.dir, libSubfolders);
    // The scan does not follow links to other folders, so such a folder is read by itself
    return tracks.length > 0 ? { tracks, folders } : list(wanted.dir, libSubfolders);
  };
  const scan = scanLibrary(root).then(withSameTracks);
  const [all, sideFolders, here] = await Promise.allSettled([scan, listFolders(root), isDisk ? readPlace() : null, loadPlaylists()]);
  if (seq !== libRefreshSeq) return; // a newer refresh, maybe of another folder, is on its way
  const every = all.status === "fulfilled" ? all.value.tracks : [];
  if (!hasSameItems(allTracks, every)) allTracks = every;
  scannedRoot = all.status === "fulfilled" ? dirKey(root) : null;
  knownFolders.clear();
  const collections = rememberFolders(sideFolders.status === "fulfilled" ? sideFolders.value : []);
  deletedDirs.forEach((dir) => { if (knownFolders.has(dirKey(dir))) deletedDirs.delete(dir); }); // it was downloaded again
  pruneCollectionOrder(root, collections.map((f) => f.path));
  libCollections = orderCollections(collections);

  const playlist = openPlaylist();
  if (wanted.playlistId && !playlist) isAllTracks = true; // the playlist was deleted
  if (!isDisk) libCurrentDir = root;
  const failed = isDisk ? here : isAllTracks ? all : null;
  const error = failed?.status === "rejected" ? String(failed.reason) : "";
  let tracks = shownOfAll(root);
  let containers: LibraryFolder[] = [];
  if (playlist) {
    tracks = await everyTrackOf(playlist);
  } else if (isDisk) {
    const found = here.status === "fulfilled" ? here.value : null;
    tracks = found?.tracks ?? [];
    containers = rememberFolders(libSubfolders ? [] : found?.folders ?? []);
  }
  const [openFolder, ...inside] = await Promise.all([
    isDisk && !error ? describeFolder(wanted.dir) : null, ...containers.map((f) => tracksInFolder(f.path)),
  ]);
  if (seq !== libRefreshSeq) return;
  // A folder of many folders counts only its own songs, so the cards show how much is really inside
  showPlaceContent({
    tracks, openFolder, error,
    containers: containers.map((f, i) => ({ ...f, trackCount: inside[i].length })),
    containerTracks: uniqueTracks(inside.flat()),
    missing: playlist ? countMissing(playlist, tracks) : 0,
  }, root);
  syncPlayingLibraryTrack();
  lastLibRefreshMs = performance.now();
  watchLibraryFolder();
  // All Tracks above already shows the count, and without it the line always fits
  renderSidebar({ trackCount: scannedRoot === null ? null : allTracks.length, collections: libCollections, root, stats: totalsOf(allTracks, "") });
  syncMiniHeart();
}

const recordPlace = () => navHistory.record({ tab: currentTab, ...(currentTab === "library" ? currentPlace() : { dir: "", playlistId: null, allTracks: false }) });

/** Call before another place is shown, so Back returns to the same songs. */
const saveLibScroll = () => { if (currentTab === "library") navHistory.saveScroll(libScroll.scrollTop); };

/** Goes to the song of the player in the list it plays from. */
async function showPlayingInLibrary() {
  if (!playingLibPath) return;
  closeListening();
  if (currentTab !== "library") await switchTab("library");
  if (!playingLibPath || locateLibraryRow(playingLibPath)) return;
  await openLibraryPlace(isPlaceValid({ tab: "library", ...playedFrom }) ? playedFrom : ALL_TRACKS);
  if (playingLibPath && !locateLibraryRow(playingLibPath)) await showInAllTracks(playingLibPath);
}

/** Goes to any song of the library. */
async function showInAllTracks(path: string) {
  if (!allTracks.some((t) => t.path === path)) return;
  // It may lie in a folder that All Tracks leaves out now
  if (!libAllSubfolders) toggleAllSubfolders();
  await openLibraryPlace(ALL_TRACKS);
  locateLibraryRow(path);
}

/** Shows a place of the Library. `isNew`: false for Back and Forward, which move in the history themselves and come back to where the list was. */
async function openLibraryPlace(place: LibraryPlace, isNew = true) {
  if (isNew) saveLibScroll();
  libRefreshSeq++; // a refresh that still runs belongs to the place before and must not write over this one
  const isRoot = !place.playlistId && (place.allTracks || !place.dir || dirKey(place.dir) === dirKey(libRoot()));
  setOpenPlaylist(place.playlistId);
  isAllTracks = isRoot;
  libCurrentDir = isRoot || place.playlistId ? libRoot() : place.dir;
  clearLibraryFilters();
  syncLibSearch();
  selectedLibPaths.clear();
  lastClickedLibIdx = null;
  libScroll.scrollTop = 0;
  renderSidebar();
  const oldTop = isNew ? 0 : navHistory.scrollTop();
  const toOldPlace = () => { if (oldTop > 0 && libScroll.scrollTop === 0) { libScroll.scrollTop = oldTop; syncLibWindow(); } };
  const isOther = currentTab !== "library";
  if (!isOther && isNew) recordPlace();
  // The list may be there at once, from the last scan
  const shown = isOther ? switchTab("library", isNew) : refreshLibrary();
  toOldPlace();
  await shown;
  toOldPlace();
}
const openLibFolder = (dir: string) => openLibraryPlace({ dir, playlistId: null, allTracks: false });

/** The labels of the open playlist tell what is in the folder the downloads go to. The selection stays as the user left it. */
async function refreshDuplicates() {
  const list = resolved;
  if (!list || isLocalDeck()) return;
  try {
    const statuses = await invoke<TrackInfo["duplicateStatus"][]>("check_duplicates", {
      tracks: list.tracks,
      outputDir: folderInput.value,
      playlistFolder: list.kind !== "track" && chkSubfolder.checked ? playlistFolderName(list) : null,
    });
    if (resolved !== list) return;
    list.tracks.forEach((t, i) => { t.duplicateStatus = statuses[i]; });
    list.duplicateCount = statuses.filter((s) => s !== "none").length;
    const t = getActiveDeckTrack();
    if (t) renderSingleTrackStats(t);
    if (list.kind !== "track") renderTracklist(true);
  } catch (err) {
    console.warn("Duplicates were not checked again", err);
  }
}

/** The library folder is another one now: old places have no meaning. */
async function showNewRoot() {
  refreshDuplicates();
  navHistory.reset();
  setOpenPlaylist(null);
  isAllTracks = true;
  clearLibraryFilters();
  syncLibSearch();
  recordPlace();
  await refreshLibrary();
}

const placeOf = (target: SideTarget): LibraryPlace =>
  target.kind === "all" ? ALL_TRACKS : { dir: target.kind === "disk" ? target.folder.path : "", playlistId: target.kind === "list" ? target.list.id : null, allTracks: false };
const nameOf = (target: SideTarget) => (target.kind === "all" ? "All Tracks" : target.kind === "list" ? target.list.name : target.folder.name);
const isOpenPlace = (place: LibraryPlace) =>
  currentTab === "library" && place.allTracks === isAllTracks && place.playlistId === (openPlaylist()?.id ?? null) && dirKey(place.dir) === dirKey(currentPlace().dir);

/** Play and Shuffle of a whole place. `isOnScreen`: the list already shows it, so its order and filters count. */
async function playPlace(target: SideTarget, isShuffled: boolean, isOnScreen = isOpenPlace(placeOf(target))) {
  const place = placeOf(target);
  const tracks = isOnScreen ? tracksToPlay() : await tracksOfPlace(place);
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

function isPlaceEmpty(target: SideTarget): boolean {
  if (target.kind === "list") return countOfList(target.list) === 0;
  const start = target.kind === "disk" ? `${dirKey(target.folder.path)}\\` : "";
  return !allTracks.some((t) => dirKey(t.path).startsWith(start));
}

/** The first entries of the menu of every place, in the sidebar and under … of the header. */
function playEntries(target: SideTarget): MenuEntry[] {
  const disabled = isPlaceEmpty(target);
  const addAll = async () => {
    const tracks = await tracksOfPlace(placeOf(target));
    if (tracks.length > 0) addUpNext(tracks, false);
    else showToast(`There is nothing to play in "${nameOf(target)}"`, { type: "info" });
  };
  return [
    { label: "Play", disabled, run: () => { playPlace(target, false); } },
    { label: "Shuffle", disabled, run: () => { playPlace(target, true); } },
    { label: "Add to Up Next", disabled, run: addAll },
  ];
}

/** Menu of a place. */
function openPlaceMenu(e: MouseEvent, target: SideTarget) {
  e.preventDefault();
  e.stopPropagation();
  const disk = target.kind === "disk" ? target.folder : null;
  const list = target.kind === "list" ? target.list : null;
  const own = list && list.id !== FAVORITES_ID ? list : null;
  openMenu(e, [
    ...playEntries(target),
    ...(disk ? [{ label: "Add to Playlist…", run: () => { withTracksOf({ paths: [], dirs: [disk.path] }, askForPlaylist); } }] : []),
    ...(list ? [{
      label: "Add to Playlist…", disabled: list.tracks.length + list.collections.length === 0,
      run: () => { withTracksOf({ paths: list.tracks, dirs: list.collections }, askForPlaylist); },
    }] : []),
    ...(own || disk ? [
      { sep: true as const },
      { label: "Change Picture…", run: () => { changePicture(target); } },
      ...(own?.picture || disk?.picture?.isChosen ? [{ label: "Remove Picture", run: () => { setPicture(target, null); } }] : []),
      // A picture covers both the color and the icon
      ...(own && !own.picture ? [
        {
          label: "Color", colors: FOLDER_COLORS, current: folderColor(own.id),
          preview: (color: string) => {
            previewPlaylistColor(own.id, color);
            if (openPlaylist()?.id === own.id) previewHeaderColor(color);
          },
          pick: (color: string) => setFolderLook(() => saveFolderColor(own.id, color)),
        },
        { label: "Icon", icons: FOLDER_ICON_CHOICES, current: getFolderIcon(own.id), pick: (icon: string) => setFolderLook(() => setFolderIcon(own.id, icon)) },
      ] : []),
    ] : []),
    ...(own ? [{ sep: true as const }, { label: "Rename…", run: () => askForNewName(own) }, { label: "Delete Playlist", warn: true, hint: "Files stay on the disk", run: () => { deleteFolder(own); } }] : []),
    ...(list ? [] : [{ sep: true as const }, { label: "Open in Explorer", run: () => revealFolder(disk?.path ?? null) }]),
    ...(disk ? [
      { label: "Rename…", run: () => askForCollectionName(disk, (name) => renameCollection(disk, name)) },
      { sep: true as const },
      { label: "Delete Folder…", danger: true, hint: "Moves the folder to the Recycle Bin", run: () => { deleteCollection(disk); } },
    ] : []),
  ]);
}

const FOLDER_ICON_CHOICES = Object.keys(FOLDER_ICONS).map((name) => ({ name, svg: folderIconSvg(name) }));

function setFolderLook(save: () => void) {
  save();
  renderSidebar();
  if (openPlaylist()) renderPlaceHeader();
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

const NEW_PLAYLIST_ENTRY: MenuEntry = { label: "New Playlist…", run: askForNewFolder };
const REFRESH_LIBRARY_ENTRY: MenuEntry = { label: "Refresh Library", run: () => { refreshLibrary(); } };

/** Menu of an item of the sidebar. All Tracks and Favorites have a short one, playlists and collections that of their place. */
function openSideItemMenu(e: MouseEvent, target: SideTarget) {
  if (target.kind === "disk" || (target.kind === "list" && target.list.id !== FAVORITES_ID)) return openPlaceMenu(e, target);
  e.preventDefault();
  e.stopPropagation();
  openMenu(e, [
    ...playEntries(target),
    { sep: true },
    NEW_PLAYLIST_ENTRY,
    ...(target.kind === "all" ? [REFRESH_LIBRARY_ENTRY] : []),
  ]);
}

/** Right click in the sidebar beside its items. */
function openSidebarMenu(e: MouseEvent) {
  e.preventDefault();
  e.stopPropagation();
  openMenu(e, [
    NEW_PLAYLIST_ENTRY,
    { sep: true },
    REFRESH_LIBRARY_ENTRY,
    { label: "Open Library Folder", run: () => revealFolder(null) },
    { label: "Change Library Folder…", run: () => { changeLibraryFolder(); } },
  ]);
}

/** Behind every button that chooses the library folder. Nothing changes on the screen until the settings are saved. */
async function changeLibraryFolder() {
  const dir = await open({ directory: true, defaultPath: libRoot() });
  if (typeof dir !== "string" || dir.length === 0) return;
  const before = { input: folderInput.value, saved: config.outputDir };
  folderInput.value = dir;
  try {
    await persistConfig();
  } catch (err) {
    folderInput.value = before.input;
    config.outputDir = before.saved;
    showToast(`The library folder was not changed: ${friendlyError(err).text}`, { type: "error", key: "library-folder" });
    return;
  }
  syncFolderRow();
  await showNewRoot();
  showToast(`Library folder: ${dir}`, { key: "library-folder" });
}

/** Right click beside the tracks. */
function openLibraryMenu(e: MouseEvent) {
  if (textBoxOf(e.target)) return;
  e.preventDefault();
  e.stopPropagation();
  const sorts = [...libSortSelect.options].filter((o) => o !== fixedSortOption).map((o) => ({
    label: o.text, isOn: o.value === libSortBy, run: () => setLibrarySort(o.value as LibrarySort),
  }));
  openMenu(e, [
    { label: "New Playlist…", run: askForNewFolder },
    { label: "Select All", disabled: libTracksInView.length === 0, run: selectAllTracks },
    { label: "Sort", submenu: sorts, disabled: isLibSortFixed() },
    { label: "Refresh", run: () => { refreshLibrary(); } },
    { sep: true },
    { label: "Open in Explorer", run: () => revealFolder(isAllTracks || openPlaylist() ? null : libCurrentDir) },
  ]);
}

/** Playlists that are gone and folders outside of the library are skipped. */
const isPlaceValid = (place: NavPlace) =>
  place.playlistId ? folderById(place.playlistId) !== null
    : place.tab !== "library" || place.allTracks || (isInsideRoot(place.dir, libRoot()) && ![...deletedDirs].some((dir) => isInsideRoot(place.dir, dir)));

const isLibraryPlaceValid = (place: NavPlace) => place.tab === "library" && isPlaceValid(place);

async function goThroughHistory(delta: -1 | 1, isOnlyLibrary = false) {
  saveLibScroll();
  const place = navHistory.step(delta, isOnlyLibrary ? isLibraryPlaceValid : isPlaceValid);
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
// SET ARCHITECT (Beat Tools)
// ============================================================
/** The transition that plays now. */
let audition: { key: string; stop: () => void; setVolume: (gain: number) => void } | null = null;
let auditionSeq = 0;
const AUDITION_FADE_SEC = 4;
const AUDITION_TOTAL_SEC = 8;
/** What the pitch fader of most players allows. */
const AUDITION_PITCH_PERCENT = 6;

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
      el.volume = sliderToGain(globalVolume);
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
    // Close tempos are matched, like a DJ would do with the pitch fader
    const tempo = a.bpm && b.bpm ? matchTempo(a.bpm, b.bpm) : null;
    if (tempo && Math.abs(tempo.percent) <= AUDITION_PITCH_PERCENT) into.el.playbackRate = 1 / (1 + tempo.percent / 100);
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
    showToast(setSource.length < 2 ? "Set Architect needs at least two tracks" : `Set Architect takes up to ${MAX_SET_TRACKS} tracks. Select some of them first`, { type: "warn", key: "auto-flow" });
    return;
  }
  arrangeSet();
  setModal.classList.remove("hidden");
}

function arrangeSet() {
  setOrder = buildSet(setSource, setProfile);
  renderSet();
  setListEl.scrollTop = 0;
}

function renderSet() {
  audition?.stop();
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
}

const SET_DRAG_TYPE = "application/x-phazmo-set-track";
/** Rows of the set change their place by dragging; the transitions around them are worked out again. */
function bindSetReorder() {
  const clear = () => setListEl.querySelectorAll(".drop-before, .drop-after").forEach((el) => el.classList.remove("drop-before", "drop-after"));
  const placeAt = (e: DragEvent) => {
    if (!e.dataTransfer?.types.includes(SET_DRAG_TYPE)) return null;
    const over = (e.target as Element).closest<HTMLElement>(".set-track, .set-step");
    // A transition belongs to the track under it
    const row = over?.matches(".set-step") ? over.nextElementSibling as HTMLElement : over;
    if (!row) return null;
    const { top, height } = row.getBoundingClientRect();
    return { row, isAfter: e.clientY > top + height / 2 };
  };
  setListEl.addEventListener("dragstart", (e) => {
    const row = (e.target as Element).closest<HTMLElement>(".set-track");
    if (!row) return;
    e.dataTransfer!.setData(SET_DRAG_TYPE, row.dataset.index!);
    e.dataTransfer!.effectAllowed = "move";
    row.classList.add("is-dragged");
  });
  setListEl.addEventListener("dragend", () => {
    clear();
    setListEl.querySelector(".is-dragged")?.classList.remove("is-dragged");
  });
  setListEl.addEventListener("dragover", (e) => {
    const place = placeAt(e);
    clear();
    if (!place) return;
    e.preventDefault();
    e.dataTransfer!.dropEffect = "move";
    place.row.classList.add(place.isAfter ? "drop-after" : "drop-before");
  });
  setListEl.addEventListener("dragleave", (e) => { if (!setListEl.contains(e.relatedTarget as Node | null)) clear(); });
  setListEl.addEventListener("drop", (e) => {
    const place = placeAt(e);
    clear();
    if (!place) return;
    e.preventDefault();
    const from = Number(e.dataTransfer!.getData(SET_DRAG_TYPE));
    const gap = Number(place.row.dataset.index) + (place.isAfter ? 1 : 0);
    const to = gap > from ? gap - 1 : gap;
    if (to === from) return;
    setOrder.splice(to, 0, ...setOrder.splice(from, 1));
    renderSet();
  });
}

function buildSetTrack(t: LibraryTrack, i: number): HTMLElement {
  const row = document.createElement("div");
  row.className = "set-track";
  row.draggable = true;
  row.dataset.index = String(i);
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
  btn.className = "set-audition";
  btn.setAttribute("aria-label", `Audition the transition from ${a.title}`);
  const key = `${a.path}|${b.path}`;
  const sync = () => {
    const isActive = audition?.key === key;
    btn.innerHTML = isActive ? PAUSE_ICON : SPEAKER_ICON;
    btn.setAttribute("aria-pressed", String(isActive));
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

const btnSetExport = $<HTMLButtonElement>("btn-set-export");
const EXPORT_TOAST = "rekordbox-export";
let isMeasuringBeats = false;

/** While the beat grids are measured, both buttons tell how far it is, and a message stays with Stop. */
async function withBeatProgress<T>(run: () => Promise<T>): Promise<T> {
  isMeasuringBeats = true;
  const buttons = [btnSetExport, btnExportPlaylist].map((btn) => ({ btn, label: btn.textContent }));
  buttons.forEach(({ btn }) => { btn.disabled = true; });
  showToast("Measuring beats…", { key: EXPORT_TOAST, busy: true, sticky: true, actionLabel: "Stop", onAction: () => { invoke("cancel_rekordbox_export").catch(() => {}); } });
  const unlisten = await listen<{ done: number; total: number }>("rekordbox-export-progress", ({ payload: { done, total } }) => {
    const text = `Measuring beats ${done}/${total}`;
    buttons.forEach(({ btn }) => setText(btn, text));
    const shown = toastStackEl.querySelector<HTMLElement>(`[data-key="${EXPORT_TOAST}"] > span`);
    if (shown) setText(shown, text);
  }).catch(() => () => {});
  try {
    return await run();
  } finally {
    unlisten();
    buttons.forEach(({ btn, label }) => { btn.disabled = false; btn.textContent = label; });
    toastStackEl.querySelector(`[data-key="${EXPORT_TOAST}"]`)?.remove();
    isMeasuringBeats = false;
  }
}

/** Saves a playlist of these tracks in this order. With Beat Tools, Rekordbox also gets the beat grid and hot cues. */
async function exportPlaylist(chosen: LibraryTrack[], name: string) {
  if (isMeasuringBeats) return;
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
    const write = () => invoke<number>("export_library_playlist", {
      destPath: dest, format: fmt, tracks: chosen, includeBeatgrid: isDj, cues, firstBeats: byPath(firstBeats),
    });
    const n = await (isDj ? withBeatProgress(write) : write());
    const withCues = Object.keys(cues ?? {}).length;
    showToast(`Exported ${n} ${n === 1 ? "track" : "tracks"} (${fmt === "rekordbox" ? "Rekordbox XML" : "M3U8"})${withCues > 0 ? ` · hot cues of ${withCues}` : ""}`, { type: "ok" });
  } catch (err) {
    if (String(err) === "Cancelled") showToast("Export stopped. No file was written");
    else showToast(`Export failed: ${friendlyError(err).text}`, { type: "error" });
  }
}

function bindSetArchitect() {
  bindSetReorder();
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
  btnSetExport.addEventListener("click", () => {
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
    gridTilePx = now;
    if (isLibGrid()) relayLibWindow();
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

  // The list moves when anything over it gets another height
  const placeObserver = new ResizeObserver(forgetLibPlace);
  [libScroll, ...libScroll.children].forEach((el) => placeObserver.observe(el, { box: "border-box" }));

  // Each of these changes the layout again, so they wait for the next frame
  const onResize = (el: HTMLElement, run: () => void) => new ResizeObserver(() => requestAnimationFrame(run)).observe(el);
  let listWidth = 0;
  onResize(libListEl, () => {
    if (libListEl.clientWidth === listWidth) return; // Only the number of tracks has changed
    listWidth = libListEl.clientWidth;
    syncFolderColumns();
    if (listWidth > 0) relayLibWindow();
  });
  onResize(libScroll, () => (isLibGrid() ? relayLibWindow() : queueLibWindow())); // the grid may need more cards
  // The duplicates bar stands right under the controls, which may take two lines
  const controls = $<HTMLDivElement>("lib-controls-bar");
  onResize(controls, () => document.body.style.setProperty("--lib-controls-h", `${controls.offsetHeight}px`));
  // The lyrics panel keeps clear of the bulk bar, which may take two lines
  onResize(libBulkBar, () => document.body.style.setProperty("--lib-bulk-h", `${libBulkBar.offsetHeight}px`));
}

const btnDepFfmpeg = $<HTMLButtonElement>("btn-dep-ffmpeg");
async function refreshCoreDeps() {
  try {
    const info = await invoke<CoreDepsInfo>("get_core_dependencies");
    depYtdlpVer.textContent = info.ytdlpVersion ? `v${info.ytdlpVersion}` : "not installed";
    depFfmpegVer.textContent = info.ffmpegVersion ? `v${info.ffmpegVersion}` : "missing";
    depFfmpegState.textContent = info.ffmpegVersion ? "Ready" : "Missing";
    depFfmpegState.classList.toggle("is-missing", !info.ffmpegVersion);
    btnDepFfmpeg.classList.toggle("hidden", Boolean(info.ffmpegVersion));
  } catch {}
}

/** `isNew`: false for Back and Forward, which move in the history themselves. */
async function switchTab(tab: "home" | "library" | "settings", isNew = true) {
  closeListening();
  toggleFilterMenu(false);
  if (isNew) saveLibScroll();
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
  if (tab === "home") {
    // Both draw their parts again only when these have changed, like for another accent
    drawWaveform();
    syncEqSilhouette();
  }
  if (tab === "library") await refreshLibrary();
  else {
    watchLibraryFolder();
    document.body.classList.remove("has-lib-bulk");
  }
  if (tab === "settings") {
    syncTemplateExample();
    syncFolderRow();
    refreshCoreDeps();
  }
  syncUsage();
}

const settingsAdvanced = $<HTMLDetailsElement>("settings-advanced");
/** Measuring costs a little, so it runs only while the numbers can be seen. */
function syncUsage() {
  if (currentTab === "settings" && settingsAdvanced.open && isWindowShown) startUsage();
  else stopUsage();
}

const syncFolderRow = () => setText($<HTMLSpanElement>("pref-folder"), folderInput.value);

async function refreshFfmpegStatus() {
  const st = await invoke<FfmpegStatus>("check_ffmpeg");
  ffmpegAvailable = st.available;
  syncFfmpegBanner();
  updateDownloadButton();
}

/** The first-run setup installs FFmpeg itself, so the bar behind it would only ask twice. */
const syncFfmpegBanner = () => ffmpegBanner.classList.toggle("hidden", ffmpegAvailable || isShown(onboardingModal));

/** What the queue module calls back into the app for. */
const queueHost: QueueHost = {
  concurrency: () => Number(rangeConcurrency.value || config?.concurrency || 4),
  writesPlaylistFile: () => chkPlaylistM3u8.checked,
  fileNameFor: applyFilenameTemplate,
  onStart: () => {
    areAllRowsOutdated = true;
    setTaskbarProgress(ProgressBarStatus.Normal, 0);
    syncAnalyzeWithQueue();
  },
  onProgress: scheduleProgress,
  onBatchEnd: () => {
    areAllRowsOutdated = true;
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
  onDeleteItem: async ({ outputPath }) => {
    if (!outputPath) return false;
    const isIt = (t: LibraryTrack) => dirKey(t.path) === dirKey(outputPath);
    const path = allTracks.find(isIt)?.path ?? outputPath;
    if ((await deleteLibraryFiles([path])) > 0) return true;
    // Nothing was deleted, but the file may have been gone before. A drive that does not answer is no proof
    return scannedRoot === dirKey(libRoot()) && isInsideRoot(path, libRoot()) && !allTracks.some(isIt) && (await readTrack(path)) === null;
  },
  getPlayingPath: () => (libAudio !== null && !libAudio.paused ? playingLibPath : null),
  showInLibrary: (path) => {
    closeQueueDrawer();
    showSavedFile(path);
  },
  showToast, playLibraryTrack, canPickSource, matchSpecOf, matchLengthOf, pickedMatch, useSourceForTrack, replaceFileAudio, openSourcePicker,
};

/** Opens the folder of a saved file in the Library and points at it. */
async function showSavedFile(path: string) {
  const lastSep = Math.max(path.lastIndexOf("\\"), path.lastIndexOf("/"));
  closeListening();
  clearLibraryFilters();
  await openLibraryPlace({ dir: lastSep > 0 ? path.slice(0, lastSep) : "", playlistId: null, allTracks: false });
  locateLibraryRow(path);
}

const isTextField = (el: Element | null) =>
  el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement ||
  (el instanceof HTMLInputElement && !["checkbox", "range", "button"].includes(el.type));

const isShown = (el: Element) => !el.classList.contains("hidden");
const hide = (el: Element) => el.classList.add("hidden");
const isDialogOpen = () => document.querySelector(".spek-modal:not(.hidden)") !== null;
const isModalOpen = () => isDialogOpen() || isListeningOpen();

/** Short text with the buttons that lead out of an empty list. */
function createEmptyState(text: string, ...buttons: { label: string; run: () => void }[]): HTMLDivElement {
  const el = document.createElement("div");
  el.className = "lib-empty";
  el.append(text);
  if (buttons.length === 0) return el;
  const row = document.createElement("div");
  row.className = "lib-empty-actions";
  for (const { label, run } of buttons) {
    const btn = document.createElement("button");
    btn.type = "button"; btn.className = "btn-sec btn-xs"; btn.textContent = label;
    btn.addEventListener("click", run);
    row.append(btn);
  }
  el.append(row);
  return el;
}

function pickFormat(format: AudioFormat, quality: AudioQuality) {
  selectedFormat = format;
  selectQuality.value = quality;
  rememberMp3Quality();
  syncFormatButtonsUI();
  return persistConfig();
}

const m3u8Note = $<HTMLElement>("playlist-m3u8-note");
const M3U8_NOTE = m3u8Note.textContent!;
/** Settings that do nothing without another one are off together with it. */
function syncDependentSettings() {
  const setUsable = (input: HTMLInputElement | HTMLSelectElement, isUsable: boolean) => {
    input.disabled = !isUsable;
    input.closest(".pref-row")!.classList.toggle("is-disabled", !isUsable);
  };
  setUsable(chkPlaylistM3u8, chkSubfolder.checked);
  setText(m3u8Note, chkSubfolder.checked ? M3U8_NOTE : "Requires a folder for every playlist");
  for (const input of [chkAnalyzeAfter, selectBpmRange, selectKeyTag]) setUsable(input, chkAutoBpmKey.checked);
  syncCustomSelects();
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
  setTip(btnWinClose, chkMinimizeTray.checked ? "Hide to system tray" : "Close");
  chkSkipDups.checked = config.skipDuplicates;
  chkSubfolder.checked = config.createPlaylistSubfolder;
  chkPlaylistM3u8.checked = config.writePlaylistM3u8 === true;
  chkSyncOnStart.checked = config.syncOnStart === true;
  chkRememberMatches.checked = config.rememberMatches !== false;
  chkPasteTracklist.checked = config.pasteTracklist === true;
  rangeConcurrency.value = String(config.concurrency);
  concurrencyVal.textContent = String(config.concurrency);
  selectEncodingSpeed.value = config.encodingSpeed || "balanced";
  rememberMp3Quality();
  syncDependentSettings();
}

/** All of the saved configuration, when it was read from the disk. */
function showConfig() {
  showSettings();
  showCookiesBrowser(config.ytCookiesBrowser || "");
  oauthInput.value = config.oauthToken;
  acoustidKeyInput.value = config.acoustidUserKey || "";
  syncFormatButtonsUI();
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
      setTip(btnWinMax, isMax ? "Restore" : "Maximize");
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
    syncUsage();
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
      { group: "Actions", label: `${isLocalDeck() ? "Export" : "Download"} "${activeTrack.title}"`, kbd: "Ctrl+Enter", run: () => btnDownload.click() },
      { group: "Actions", label: "Loop Selection", kbd: "L", run: () => btnTrimLoop.click() },
      { group: "Actions", label: "Trim Silence", run: () => btnAutoTrim.click() },
    );
    if (chkDjTools.checked) actions.push({ group: "Actions", label: "Make WAV Slice", run: prepareSlice });
    if (canHaveChapters(activeTrack)) actions.push({ group: "Actions", label: "Chapters & Split Set", run: openChapters });
    if (!btnSwitchSource.classList.contains("hidden")) {
      actions.push({ group: "Actions", label: "Switch YouTube Audio Source", run: () => btnSwitchSource.click() });
    }
  }
  const hasSong = currentTab === "home" && activeTrack ? true : libAudio !== null;
  /** The one that is selected in the Library, or else the one in the player. */
  const song = (currentTab === "library" && selectedLibPaths.size === 1 ? tracksOnScreen(true)[0] : undefined) ?? playingTrack();
  actions.push(
    ...(hasSong ? [{ group: "Actions" as const, label: "Play or Pause", kbd: "Space", run: playOrPause }] : []),
    { group: "Actions", label: "Paste a Link", kbd: "Ctrl+V", run: async () => { await switchTab("home"); btnPaste.click(); } },
    { group: "Navigation", label: "Downloader", kbd: "G D", run: () => switchTab("home") },
    { group: "Navigation", label: "Library", kbd: "G L", run: () => switchTab("library") },
    { group: "Navigation", label: "Settings", kbd: "G S", run: () => switchTab("settings") },
    { group: "Navigation", label: "All Tracks", run: () => openLibraryPlace(ALL_TRACKS) },
    ...[folderById(FAVORITES_ID)!, ...userFolders()].map((p) => ({
      group: "Navigation" as const, label: p.name, run: () => openLibraryPlace({ dir: "", playlistId: p.id, allTracks: false }),
    })),
    { group: "Actions", label: "New Playlist", run: askForNewFolder },
    { group: "Actions", label: "Keyboard Shortcuts", kbd: "?", run: openShortcuts },
    { group: "Actions", label: "Switch Format → M4A (Recommended)", isRare: true, run: () => pickFormat("m4a", "best") },
    { group: "Actions", label: "Switch Format → MP3 320k", isRare: true, run: () => pickFormat("mp3", "320") },
    { group: "Actions", label: "Switch Format → FLAC", isRare: true, run: () => pickFormat("flac", "best") },
    { group: "Actions", label: "Switch Format → OPUS Original", isRare: true, run: () => pickFormat("opus", "best") },
    { group: "Actions", label: "Switch Format → WAV 24-bit (DAW)", isRare: true, run: () => pickFormat("wav", "best") },
    { group: "Actions", label: "Toggle Level New Downloads to -14 LUFS", isRare: true, run: () => { chkNormalize.checked = !chkNormalize.checked; chkNormalizeSettings.checked = chkNormalize.checked; updateEstimatedFileSize(); persistConfig(); showToast(`Level new downloads to -14 LUFS: ${chkNormalize.checked ? "ON" : "OFF"}`, { key: "normalize" }); } },
    { group: "Actions", label: "Toggle Beat Tools", isRare: true, run: () => { chkDjTools.click(); showToast(`Beat Tools: ${chkDjTools.checked ? "ON" : "OFF"}`, { key: "beat-tools" }); } },
    { group: "Actions", label: "Toggle Shuffle", run: () => { setShuffle(!shuffleEnabled); showToast(`Shuffle: ${shuffleEnabled ? "ON" : "OFF"}`, { key: "shuffle" }); } },
    ...(playingLibPath ? [
      { group: "Actions" as const, label: "Next Track", run: () => { playAdjacentLibraryTrack(1); } },
      { group: "Actions" as const, label: "Previous Track", run: playPrevious },
    ] : []),
    ...(song ? [
      { group: "Actions" as const, label: "Edit Tags", sub: song.title, run: () => { openTagEditor(song); } },
      { group: "Actions" as const, label: "Quick Trim", sub: song.title, run: () => { openTrimWindow(song); } },
      { group: "Actions" as const, label: "Toggle Favorite", sub: song.title, run: () => toggleFavorite(song.path) },
    ] : []),
    { group: "Actions", label: "Phazmo Beam: Send to Phone (Wi-Fi)", run: () => { switchTab("library"); btnBeamLib.click(); } },
    { group: "Actions", label: "Export Library Playlist (.m3u8 / Rekordbox XML)", isRare: true, run: () => { switchTab("library"); btnExportPlaylist.click(); } },
    ...(chkDjTools.checked ? [{ group: "Actions" as const, label: "Set Architect: Build a DJ Set", run: async () => { await switchTab("library"); openSetArchitect(); } }] : []),
    ...(playingLibPath ? [{ group: "Navigation" as const, label: "Listening Mode", kbd: "F", run: () => openListening() }] : []),
    ...(playingLibPath ? [{ group: "Actions" as const, label: "Listening Mode: Full Screen", isRare: true, run: toggleListeningFullscreen }] : []),
    ...(playingLibPath ? [{ group: "Navigation" as const, label: "Toggle Up Next", kbd: "Q", run: toggleUpNext }] : []),
    ...(playingLibPath ? [{ group: "Actions" as const, label: "Lyrics Beside the List", kbd: "L", run: toggleLyrics }] : []),
    { group: "Actions", label: "Sync Watched Playlists Now", isRare: true, run: () => { btnGhostSyncNow.click(); } },
    { group: "Actions", label: "Batch Tag Tools", isRare: true, run: () => { switchTab("library"); openBatchTags(); } },
    { group: "Navigation", label: "Open Downloads", kbd: "Ctrl+J", run: () => openQueueDrawer() },
  );
  const isMatch = (t: LibraryTrack) => {
    const text = foldText(`${t.title} — ${t.artist}`);
    return words.every((w) => text.includes(w));
  };
  const found = words.length > 0 ? allTracks.filter(isMatch).slice(0, 14) : newestTracks(6);
  for (const tr of found) {
    actions.push({
      group: "Recent tracks",
      label: tr.artist ? `${tr.title} — ${tr.artist}` : tr.title,
      sub: tr.ext.toUpperCase(),
      run: async () => {
        // A song that plays already would be paused
        if (tr.path !== playingLibPath || !isLibraryPlaying()) playLibraryTrack(tr);
        closeListening();
        if (currentTab !== "library" || !locateLibraryRow(tr.path)) await showInAllTracks(tr.path);
      },
    });
  }
  // Links opened on the deck before; their songs may not be in the Library
  for (const source of recentSources()) {
    actions.push({ group: "Recent tracks", label: source.title, sub: source.sub, run: () => openPasted(source.url) });
  }
  return actions;
}

const newestTracks = (count: number) => [...allTracks].sort((a, b) => b.modifiedMs - a.modifiedMs).slice(0, count);

const isLibraryPlaying = () => libAudio !== null && !libAudio.paused;

/** What Space does. */
function playOrPause() {
  if (currentTab === "home" && getActiveDeckTrack() !== null) {
    // The song that is heard is the one to pause
    if (!isDeckPlaying() && libAudio && !libAudio.paused) btnMiniPlay.click();
    else btnPlayPreview.click();
  } else if (libAudio) btnMiniPlay.click();
}

/** From the palette: the Downloader looks for this text, or opens it when it is a link. */
async function searchOnline(text: string) {
  await switchTab("home");
  urlInput.value = text;
  btnUrlClear.classList.remove("hidden");
  syncAnalyzeButtonState();
  handleResolve();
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
  applyAccentColor(loadAccentColor());
  // The deck is hidden behind Settings and takes the new color when it is opened again
  bindAccentPicker(syncAsciiAccent);
  const getConfig = async () => {
    const saved = await invoke<AppConfig>("get_config");
    // The scan of the disk runs while the window is being set up
    startScan = { root: saved.outputDir, result: invoke<LibraryBrowseResult>("list_library", { dir: saved.outputDir, recursive: true }) };
    startScan.result.catch(() => {}); // the first refresh tells about it
    return saved;
  };
  [config] = await Promise.all([getConfig(), connectThumbServer()]);
  /** Parts that start side by side; all of them are ready before the first thing that sends them events. */
  const starting: Promise<void>[] = [];
  showConfig();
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
  applyWindowGlass(chkWindowGlass.checked); // the backend has set it already, this only tells whether it worked
  chkWindowGlass.addEventListener("change", async () => {
    await persistConfig();
    await applyWindowGlass(chkWindowGlass.checked);
  });

  const appWindow = getCurrentWindow();
  starting.push(optional("window frame", bindWindowFrame(appWindow)));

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
  bindLibReorder();
  bindSetArchitect();

  // Library filters, Tools & Sort
  const setFormatFilter = (ext: string) => {
    toggleFilterMenu(false);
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
    setLibrarySort(libSortSelect.value as LibrarySort);
  });
  btnSortDir.addEventListener("click", () => setLibrarySort(libSortBy, !libSortReversed));
  bindPlaylists({
    showToast,
    confirmDialog,
    countOf: countOfList,
    pathsInDir,
    onChange: (id) => {
      renderSidebar();
      syncMiniHeart();
      if (id === openPlaylist()?.id) refreshLibrary();
      else if (id === FAVORITES_ID) renderLibraryList();
    },
    onReorder: () => {
      const content = placeFromMemory(currentPlace(), libRoot());
      if (content) showPlaceContent(content, libRoot());
      else refreshLibrary();
    },
    onDelete: (wasOpen) => {
      if (wasOpen) openLibraryPlace(ALL_TRACKS);
      else renderSidebar();
    },
  });
  bindSidebar({
    reorderCollections: (paths) => {
      saveCollectionOrder(libRoot(), paths);
      libCollections = orderCollections(libCollections);
      renderSidebar({ collections: libCollections });
    },
    open: (target) => { openLibraryPlace(placeOf(target)); },
    // The first click has just opened the place, and the list may still show the one before
    play: (target) => { playPlace(target, false, false); },
    menu: openSideItemMenu,
    backgroundMenu: openSidebarMenu,
    isActive: (target) => {
      const place = placeOf(target);
      if (target.kind === "disk") return !isAllTracks && !openPlaylist() && isInsideRoot(libCurrentDir, place.dir);
      return place.playlistId === (openPlaylist()?.id ?? null) && place.allTracks === isAllTracks;
    },
    countOf: countOfList,
    addToPlaylist: (id, drag) => { withTracksOf(drag, (paths) => addToFolder(id, paths)); },
    moveTracks,
    loadCover: coverOfPath,
    changeRoot: changeLibraryFolder,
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
    onChange: () => {
      renderUpNext();
      savePosition();
    },
    onRemoveNext: (path) => playQueue.skipUpcoming(path),
    onDropTrack: async (paths) => addUpNext(await readTracks(paths), false),
  });
  $("lib-stage").addEventListener("contextmenu", (e) => openLibraryMenu(e as MouseEvent));
  bindContextMenus(() => showToast("Windows did not allow reading the clipboard. Press Ctrl+V", { type: "warn", key: "paste" }));
  btnMiniHeart.addEventListener("click", (e) => {
    e.stopPropagation(); // the names beside it lead to the track in the list
    if (playingLibPath) toggleFavorite(playingLibPath);
  });
  btnBulkPlaylist.addEventListener("click", () => askForPlaylist(tracksOnScreen(true).map((t) => t.path)));
  btnBulkUnlist.addEventListener("click", () => removeFromOpenPlaylist(tracksOnScreen(true).map((t) => t.path)));
  btnBulkMove.addEventListener("click", (e) => {
    e.stopPropagation(); // a click closes menus
    openMenu(e, moveEntries(tracksOnScreen(true).map((t) => t.path)));
  });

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
  btnQuality.addEventListener("click", openQualityDetails);
  // The second half of a double click must not reach the next file
  btnDeckDelete.addEventListener("click", (e) => {
    const path = deckDeletablePath();
    if (e.detail > 1 || !path) return;
    if (deckDeleteAsked !== path) return askDeckDelete(path);
    askDeckDelete(null);
    deleteDeckFile();
  });
  btnOpenInLibrary.addEventListener("click", async () => {
    if (!lastSavedOutputPath) return;
    await showSavedFile(lastSavedOutputPath);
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

  /** The picture of Copy: an image file, which Paste gives to the editor like a picked one. */
  let copiedCover: { image: string; track: string | null } | null = null;
  const COVER_TYPES = [{ name: "JPG", extensions: ["jpg", "jpeg"] }, { name: "PNG", extensions: ["png"] }];
  const coverActions = {
    copyCover: async ({ path, customCoverPath }: CoverSource) => {
      if (customCoverPath !== null) {
        if (customCoverPath !== copiedCover?.image) copiedCover = { image: customCoverPath, track: null };
        return;
      }
      const cover = await invoke<{ mime: string } | null>("read_track_cover_base64", { path });
      if (!cover) throw new Error("This song has no cover.");
      // The same format keeps the picture exactly as it is
      const image = await join(await tempDir(), `phazmo-copied-cover.${cover.mime === "image/jpeg" ? "jpg" : "png"}`);
      await invoke("export_track_cover", { trackPath: path, destPath: image });
      copiedCover = { image, track: path };
    },
    pasteCover: async () => copiedCover?.image ?? null,
    exportCover: async ({ path, customCoverPath }: CoverSource) => {
      const source = customCoverPath === null ? path : customCoverPath === copiedCover?.image ? copiedCover.track : null;
      if (source === null) throw new Error("this picture is not in the song yet. Click Save Tags first");
      const name = path.split(/[\\/]/).pop()!.replace(/\.[^.]+$/, "");
      const destPath = await save({ defaultPath: `${name}.jpg`, filters: COVER_TYPES });
      if (!destPath) return false;
      await invoke("export_track_cover", { trackPath: source, destPath });
      return true;
    },
  };
  bindTagEditor({
    ...coverActions,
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
      const followed = newPath === oldPath ? Promise.resolve() : followRenamedFiles([{ path: oldPath, newPath }]);
      syncLyricsTrack();
      followed.then(refreshLibrary).then(refreshQueueTags);
    },
  });

  bindTrimWindow({
    confirmDialog, showToast, showUndoToast: showAudioUndoToast,
    volume: () => sliderToGain(globalVolume),
    pauseOtherPlayers: () => pauseAllOtherPlayers("trim"),
    isDj: () => chkDjTools.checked,
    isSnapOn: () => isSnapOn,
    toggleSnap: () => toggleSnap(false),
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
  btnObStart.addEventListener("click", () => (obMissing.length > 0 ? installAndStart() : closeOnboarding(true)));
  btnObSkip.addEventListener("click", () => closeOnboarding(false));
  $<HTMLButtonElement>("btn-ob-close").addEventListener("click", dismissOnboarding);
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
      showToast(`Update failed: ${friendlyError(err).text}`, { type: "error" });
    } finally {
      btnUpdateYtdlp.disabled = false;
      btnUpdateYtdlp.textContent = "Update yt-dlp";
    }
  });

  // Auto-refresh Library when files change in Windows Explorer (lazy when not on Library tab)
  const LIB_BUSY_REFRESH_MS = 4000;
  let libChangedTimer: number | null = null;
  starting.push(optional("library changes", listen("library-changed", () => {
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
  })));

  navHome.addEventListener("click", () => switchTab("home"));
  navLibrary.addEventListener("click", () => switchTab("library"));
  navSettings.addEventListener("click", () => switchTab("settings"));
  let libSearchTimer: number | null = null;
  btnLibSearchClear.addEventListener("click", () => {
    clearLibSearch();
    libSearchInput.focus();
  });
  libSearchInput.addEventListener("input", () => {
    syncLibSearch();
    if (libSearchTimer !== null) clearTimeout(libSearchTimer);
    libSearchTimer = window.setTimeout(() => {
      libSearchTimer = null;
      renderLibraryList();
    }, 50);
  });
  btnLibRefresh.addEventListener("click", refreshLibrary);

/** What the library tools will touch, e.g. "5 visible files". */
function batchScopeLabel(count: number): string {
  const files = count === 1 ? "file" : "files";
  if (selectedLibPaths.size > 0) {
    const hidden = countHiddenSelected();
    return `${count} selected ${files}${hidden > 0 ? ` (${hidden} hidden by the current filter)` : ""}`;
  }
  return count < libraryTracks.length || libSearchInput.value.trim() ? `${count} visible ${files}` : `all ${count} ${files} ${isAllTracks ? "of the Library" : openPlaylist() ? "in this playlist" : "in this folder"}`;
}

  bindBatchTags({
    targets: getBatchTargetTracks,
    scopeLabel: batchScopeLabel,
    pasteCover: coverActions.pasteCover,
    defaultTemplate: () => (templateInput.value || config?.filenameTemplate || "").trim() || "{artist} - {title}",
    confirmDialog,
    showToast,
    releaseFiles: (paths) => { if (playingLibPath && (!paths || paths.includes(playingLibPath))) stopLibraryAudio(); },
    beginFileEdit: beginLibFileEdit,
    onChanged: async (report) => {
      await followRenamedFiles(report.files);
      await refreshLibrary();
      refreshQueueTags();
    },
  });
  starting.push(optional("USB copy", bindUsbCopy({
    targets: getBatchTargetTracks,
    scopeLabel: batchScopeLabel,
    folderName: libFolderName,
    showToast,
  })));
  starting.push(optional("analysis", bindAnalyze({
    isEnabled: () => chkAutoBpmKey.checked && chkAnalyzeAfter.checked,
    isQueueBusy: () => isEngineBusy() || queue.items.some((it) => it.status === "queued" || it.status === "running"),
    onFile: (file) => {
      setTrackMusical(file.path, file.bpm, file.camelot && file.key ? `${file.camelot} (${file.key})` : null);
      // Sorting has to wait: rows must not jump while a long list is measured
      refreshLibRow(file.path);
    },
    onListDone: () => { if (currentTab === "library") renderLibraryList(); },
    showToast,
  })));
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
    playQueue.setLoop(loopMode);
    syncShuffleLoopUI();
    renderUpNext();
  });

  btnMiniPrev.addEventListener("click", playPrevious);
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
  btnMiniClose.addEventListener("click", closePlayer);
  btnLsHeart.addEventListener("click", () => { if (playingLibPath) toggleFavorite(playingLibPath); });
  window.addEventListener("beforeunload", savePosition);
  starting.push(optional("saving the position", listen("app-quitting", savePosition)));
  starting.push(optional("media keys", listenToMediaButtons(pressMediaButton)));
  starting.push(optional("tray: play", listen("tray-play-pause", () => pressMediaButton("toggle"))));
  starting.push(optional("tray: next", listen("tray-next", () => pressMediaButton("next"))));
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
  applyGlobalVolume(globalVolume);
  [trimVol, miniVol].forEach((sl) => {
    sl.addEventListener("input", () => applyGlobalVolume(Number(sl.value)));
  });
  [btnTrimMute, btnMiniMute].forEach((btn) => {
    btn.addEventListener("click", toggleGlobalMute);
  });
  [trimVolWrap, miniVolWrap].forEach((wrap) => {
    wrap.addEventListener("wheel", (e) => {
      e.preventDefault();
      const delta = e.deltaY < 0 ? 0.05 : -0.05;
      applyGlobalVolume(globalVolume + delta);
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

  // 2.2 Library bulk selection & Select Lower Quality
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
  playlistFilter.addEventListener("input", () => {
    cancelPlaylistFilter();
    plFilterTimer = window.setTimeout(() => {
      plFilterTimer = null;
      renderTracklist();
    }, 100);
  });
  window.addEventListener("blur", () => {
    stopDeckTimers();
    if (cancelPlaylistFilter()) renderTracklist(); // now instead of later, so no typed letter is lost
  });

  bindQueue(queueHost);
  bindReport(showToast);
  bindDetails((text) => showToast(text, { type: "info", key: "details", sticky: true, isDetails: true }));

  starting.push(optional("FFmpeg progress", listen<FfmpegDownloadEvent>("ffmpeg-download", (ev) => {
    ffmpegBannerMsg.textContent = ev.payload.message;
    ffmpegProgressFill.style.width = `${ev.payload.progress}%`;
    if (enginesInstalling) obFfStatus.textContent = `Installing audio tools… ${Math.round(ev.payload.progress)}%`;
  })));

  starting.push(optional("downloads", listenToQueue()));

  btnInstallFfmpeg.addEventListener("click", () => { installFfmpeg().catch(() => {}); });
  btnDepFfmpeg.addEventListener("click", async () => {
    btnDepFfmpeg.disabled = true;
    btnDepFfmpeg.textContent = "Installing…";
    try {
      await installFfmpeg();
      showToast("FFmpeg installed", { type: "ok" });
    } catch (err) {
      showToast(`FFmpeg was not installed: ${friendlyError(err).text}`, { type: "error" });
    } finally {
      btnDepFfmpeg.disabled = false;
      btnDepFfmpeg.textContent = "Install FFmpeg";
      refreshCoreDeps();
    }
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
  // Ctrl+Enter is handled with the other shortcuts
  urlInput.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.ctrlKey && !e.metaKey) handleResolve(); });
  btnQuickDl.addEventListener("click", quickDownload);
  btnPaste.addEventListener("click", async () => {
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
  /** A song let go over its own list, or over Settings, was not meant for the deck. */
  const isForDeck = (e: DragEvent) => draggingLibraryPath === null || currentTab === "home" || navHome.contains(e.target as Node);
  document.addEventListener("dragover", (e) => {
    if (!e.dataTransfer || e.defaultPrevented) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = isForDeck(e) ? "copy" : "none";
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
      if (!isForDeck(e)) return;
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
          showToast(`Drop failed: ${f.name}: ${friendlyError(err).text}`, { type: "error" });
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
  bindSourcePicker({ volume: () => sliderToGain(globalVolume), pauseOtherPlayers: () => pauseAllOtherPlayers("source"), showToast });
  btnSwitchSource.addEventListener("click", () => {
    const t = getActiveDeckTrack();
    if (!t) return;
    openSourcePicker({
      query: `${t.artist || ""} ${t.title || ""}`.trim(),
      wantedSec: matchLengthOf(t) ?? (t.durationMs ? t.durationMs / 1000 : undefined),
      currentUrl: t.bestStream?.url.startsWith("ytdlp::") ? t.bestStream.url.slice("ytdlp::".length) : undefined,
      onPick: async (cand) => {
        const active = getActiveDeckTrack();
        if (active?.id === t.id) await switchDeckSource(active, cand);
      },
    });
  });

  // Format row
  document.querySelectorAll<HTMLButtonElement>(".fmt-btn[data-fmt]:not(.ob-fmt)").forEach((btn) => {
    btn.addEventListener("click", async () => {
      clearRevealState();
      selectedFormat = (btn.dataset.fmt as AudioFormat) || "m4a";
      selectQuality.value = selectedFormat === "mp3" ? mp3Quality() : btn.dataset.q || "best";
      syncFormatButtonsUI();
      await persistConfig();
    });
  });
  selectQuality.addEventListener("change", async () => {
    clearRevealState();
    rememberMp3Quality();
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
  };
  btnTrimLoop.addEventListener("click", toggleTrimLoop);

  btnDragSlice.addEventListener("click", prepareSlice);
  btnDragSlice.addEventListener("dragstart", (e) => {
    if (slice) startFileDrag(e, slice.path);
  });

  bindChapters({ deckTrack: getActiveDeckTrack, durationSec: () => trackDurationSec, pick: pickChapter, exportAll: exportChapters });

  bindBeam({ getTargets: getBatchTargetTracks, scopeLabel: batchScopeLabel, showToast, confirmDialog });
  // Reverse Beam: a link sent from the phone. Only an address may come in, never plain text
  starting.push(optional("links from the phone", listen<{ url?: string } | string>("beam-incoming-url", (ev) => {
    const raw = typeof ev.payload === "string" ? ev.payload : ev.payload?.url;
    const url = typeof raw === "string" ? raw.trim() : "";
    if (!/^https?:\/\/\S+$/i.test(url)) return;
    showToast("Received link from phone", { type: "ok", key: "beam-in" });
    openPasted(url).catch((err) => showToast(`The link from the phone was not opened: ${friendlyError(err).text}`, { type: "error" }));
  })));

  // Watched playlists
  btnWatchPlaylist.addEventListener("click", async () => {
    if (!resolved || resolved.kind === "track" || !config) return;
    const url = watchUrlOf(resolved);
    if (!url) return;
    const list = config.watchedPlaylists || [];
    const idx = list.findIndex((w) => withoutTracking(w.url) === url);
    if (idx >= 0) {
      list.splice(idx, 1);
      showToast(`Stopped watching "${resolved.title}"`);
    } else {
      list.push({
        url,
        title: resolved.title,
        format: selectedFormat,
        quality: selectQuality.value as AudioQuality,
        lastSyncedMs: Date.now(),
        folderName: playlistFolders.get(resolved)?.trim() || null,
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
      // Each one is looked up again: it can be removed or get another folder meanwhile, and the settings come as new objects
      const inConfig = (url: string) => config.watchedPlaylists?.find((w) => w.url === url);
      for (const { url } of [...list]) {
        const wp = inConfig(url);
        if (!wp) continue;
        const folder = wp.folderName?.trim() || null;
        let res: ResolveResult;
        try {
          res = await invoke<ResolveResult>("resolve_url", { url, playlistFolder: folder });
        } catch (err) {
          failed++;
          console.warn(`Watched playlist: ${wp.title}`, err);
          continue;
        }
        keepPlaylistCover(res);
        const folderName = folder ?? res.title;
        const pendingIds = new Set(
          [...queue.unresumed, ...queue.items].filter((it) => it.status === "queued" || it.status === "running").map((it) => it.track.id)
        );
        const order = chkSubfolder.checked && res.kind !== "track" ? playlistOrder(res.tracks) : undefined;
        const fresh = res.tracks.filter((tr) => tr.duplicateStatus === "none" && !pendingIds.has(tr.id));
        if (fresh.length === 0) {
          if (order) await writePlaylistFile(folderInput.value, folderName, order);
        } else {
          const batch = createQueueBatch(folderName, folderInput.value, order);
          const playlistTitle = chkSubfolder.checked ? folderName : null;
          queue.items.push(...fresh.map((tr) => ({
            ...newQueueItem(tr, applyFilenameTemplate(tr), {}, playlistTitle, ownCoverOf(res)), batchId: batch.id, format: wp.format, quality: wp.quality,
          })));
          added += fresh.length;
        }
        const now = inConfig(url);
        if (now) now.lastSyncedMs = Date.now();
      }
      await persistConfig();
      if (added > 0) {
        renderQueueDrawer();
        if (!isEngineBusy() && !queue.paused) pumpBackgroundQueue();
        showToast(`Watched playlists: ${added} new ${added === 1 ? "track" : "tracks"} added to Downloads`);
      } else if (failed === 0 && !quiet) {
        showToast("All watched playlists are up to date");
      }
      if (failed > 0) showToast(`${failed} watched ${failed === 1 ? "playlist" : "playlists"} could not be checked`, { type: "warn" });
    } catch (err) {
      showToast(`Watched playlists: ${friendlyError(err).text}`, { type: "error" });
    } finally {
      ghostSyncRunning = false;
      btnGhostSyncNow.disabled = false;
      btnGhostSyncNow.textContent = "Sync Now";
    }
  }

  bindCommandPalette(paletteCommands, searchOnline);

  btnSelectFolder.addEventListener("click", async () => {
    await changeLibraryFolder();
  });
  btnOpenSlices.classList.toggle("hidden", localStorage.getItem("phazmo_has_slices") !== "1");
  btnOpenSlices.addEventListener("click", openSlicesFolder);
  invoke<string>("get_app_data_dir").then((dir) => {
    const el = $<HTMLSpanElement>("app-data-dir");
    el.textContent = dir;
    setDetails(el, dir);
  }).catch(() => {}); // the button works without the text
  $<HTMLButtonElement>("btn-open-app-data").addEventListener("click", () => {
    invoke("open_app_data_dir").catch((err) => showToast(`Could not open the folder: ${friendlyError(err).text}`, { type: "error" }));
  });
  btnOpenFolder.addEventListener("click", () => revealFolder(null));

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
  // After the listeners of the inputs themselves, which may correct a value
  for (const type of ["input", "change"]) metaEditor.addEventListener(type, syncMetaReverts);
  for (const field of META_FIELDS) metaRevertButton(field)?.addEventListener("click", () => revertDeckTag(field));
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
      applyAdaptiveArtGlow(dataUrl);
      clearRevealState();
      showToast("Cover art updated");
    } catch (err) {
      showToast(`The cover was not changed: ${friendlyError(err).text}`, { type: "error" });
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
    syncMetaReverts();
    syncDeckFilename(t);
    syncSingleTrackHeader();
  });
  btnUseUploader.addEventListener("click", () => {
    const t = getActiveDeckTrack();
    if (!t) return;
    t.artist = t.uploader;
    markEdited(t, "artist");
    metaArtistInput.value = t.uploader;
    syncMetaReverts();
    syncDeckFilename(t);
    syncSingleTrackHeader();
  });
  filenameInput.addEventListener("input", () => {
    filenameManuallyEdited = true;
    if (!resolved || resolved.kind === "track" || inspectingPlaylistIdx !== null) return;
    playlistFolders.set(resolved, filenameInput.value);
    refreshDuplicatesSoon();
  });
  filenameInput.addEventListener("change", () => { if (resolved && !filenameInput.readOnly) keepWatchedFolder(resolved); });
  // "In the folder already" depends on which folder it is
  const DUPLICATES_WAIT_MS = 400;
  let duplicatesTimer: number | undefined;
  const refreshDuplicatesSoon = () => {
    window.clearTimeout(duplicatesTimer);
    duplicatesTimer = window.setTimeout(refreshDuplicates, DUPLICATES_WAIT_MS);
  };

  // Waveform & Zoom bindings (works for both single tracks AND playlist track inspector!)
  const playDeck = async (audio: HTMLAudioElement) => {
    pauseLibraryIfPlaying();
    const from = playFrom(audio.currentTime, trimStartSec, trimEndSec, trackDurationSec);
    if (from !== audio.currentTime) audio.currentTime = from;
    deckEndWatch.place(from, trimEndSec);
    await audio.play();
    syncPlayButtonUI();
    deckZoom.startFollowing();
    startPlayheadLoop();
  };
  btnPlayPreview.addEventListener("click", async () => {
    const t = getActiveDeckTrack();
    if (!t) return;
    if (previewAudio && previewTrackId === t.id) {
      if (previewAudio.paused) await playDeck(previewAudio);
      else { previewAudio.pause(); syncPlayButtonUI(); drawWaveform(); }
      return;
    }
    const audio = await ensurePreviewAudioLoaded(t);
    if (!audio || deckAudio() !== audio) return;
    if (deckCursorSec !== null) takeDeckCursor(audio);
    await playDeck(audio);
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
    deckZoom.animateTo(1, trackDurationSec / 2);
    placeDeckCursor(0);
    drawWaveform();
    updateEstimatedFileSize();
  });

  const bindHandle = (handle: HTMLDivElement, which: "start" | "end") => {
    handle.addEventListener("pointerdown", (e) => {
      e.stopPropagation(); handle.setPointerCapture(e.pointerId);

      const onMove = (ev: PointerEvent) => {
        const rect = waveformWrap.getBoundingClientRect();
        const ratio = Math.max(0, Math.min(1, (ev.clientX - rect.left) / rect.width));
        const { viewStart, viewEnd } = getViewWindow();
        const sec = viewStart + ratio * (viewEnd - viewStart);
        ev.stopPropagation(); // the hover label of the waveform under it
        // Alt holds Snap to Beat off for as long as it is down
        moveTrimHandle(which, ev.altKey ? sec : snapPointed(sec));
        const activeSec = which === "start" ? trimStartSec : trimEndSec;
        const pct = Math.max(6, Math.min(94, ((activeSec - viewStart) / Math.max(0.01, viewEnd - viewStart)) * 100));
        waveformHud.textContent = `${formatMs(activeSec)} · Clip ${formatMs(Math.max(0, trimEndSec - trimStartSec))}`;
        waveformHud.style.left = `${pct}%`;
        waveformHud.classList.remove("hidden");
      };
      const onUp = () => {
        waveformHud.classList.add("hidden");
        handle.removeEventListener("pointermove", onMove);
        handle.removeEventListener("pointerup", onUp);
        handle.removeEventListener("pointercancel", onUp);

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
      const fades = deckFades();
      // The other fade keeps its length, and this one may take the rest of the clip
      const other = side === 1 ? fades.fadeOut : fades.fadeIn;
      const edgeSec = side === 1 ? trimStartSec + fades.fadeIn : trimEndSec - fades.fadeOut;
      const startX = e.clientX;
      handle.addEventListener("pointermove", (ev) => {
        ev.stopPropagation();
        const rect = waveformWrap.getBoundingClientRect();
        const { viewStart, viewEnd } = getViewWindow();
        const sec = edgeSec + ((ev.clientX - startX) / Math.max(1, rect.width)) * (viewEnd - viewStart);
        const longest = longestFade(trimStartSec, trimEndSec, other);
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

  $<HTMLButtonElement>("btn-set-start").addEventListener("click", () => setTrimEdge("start"));
  $<HTMLButtonElement>("btn-set-end").addEventListener("click", () => setTrimEdge("end"));
  waveformWrap.addEventListener("contextmenu", (e) => {
    const t = getActiveDeckTrack();
    if (!t) return;
    e.preventDefault();
    const rect = waveformWrap.getBoundingClientRect();
    const { viewStart, viewEnd } = getViewWindow();
    const sec = cursorAt(viewStart + ((e.clientX - rect.left) / Math.max(1, rect.width)) * (viewEnd - viewStart), trackDurationSec);
    const item = (label: string, which: "start" | "end") => ({
      label: `${label} · ${formatMs(sec)}`,
      run: () => { if (getActiveDeckTrack() === t) setTrimEdge(which, snapPointed(sec)); },
    });
    openMenu(e, [item("Set Start Here", "start"), item("Set End Here", "end")]);
  });

  btnSnap.addEventListener("click", () => toggleSnap());
  btnAutoCues.addEventListener("click", fillAutoCues);
  document.querySelectorAll<HTMLButtonElement>("[data-bars]").forEach((b) => b.addEventListener("click", () => setClipBars(Number(b.dataset.bars))));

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
        return;
      }
    }

    waveformWrap.setPointerCapture(e.pointerId);
    isWaveScrubbing = true;
    waveformWrap.classList.add("is-scrubbing");

    const calcSec = (clientX: number) => {
      const rect = waveformWrap.getBoundingClientRect();
      const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));
      const { viewStart, viewEnd } = getViewWindow();
      return cursorAt(viewStart + ratio * (viewEnd - viewStart), trackDurationSec);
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
      lastSec = applyScrub(ev.clientX);
    };

    const onUp = async () => {
      isWaveScrubbing = false;
      waveformWrap.classList.remove("is-scrubbing");
      waveformHud.classList.add("hidden");
      waveformWrap.removeEventListener("pointermove", onMove);
      waveformWrap.removeEventListener("pointerup", onUp);
      waveformWrap.removeEventListener("pointercancel", onUp);

      scrubPreviewSec = null;
      if (getActiveDeckTrack() !== t) return;

      // Only moves the playhead: a playing deck plays on from there, a paused one waits for Play
      if (isLengthKnown(t)) placeDeckCursor(lastSec);
      drawWaveform();
      if (deckAudio()) return;
      const audio = await ensurePreviewAudioLoaded(t);
      if (audio && deckAudio() === audio && deckCursorSec !== null) {
        takeDeckCursor(audio);
        drawWaveform();
      }
    };

    waveformWrap.addEventListener("pointermove", onMove);
    waveformWrap.addEventListener("pointerup", onUp);
    waveformWrap.addEventListener("pointercancel", onUp);
  });

  // Settings & Playlist buttons
  [chkArtwork, chkMetadata, chkSmartSplit, chkPreloadPreview, chkMinimizeTray, chkDownloadLyrics, chkAutoBpmKey, chkSponsorblock, chkSkipDups, chkSubfolder, chkPlaylistM3u8, chkSyncOnStart, chkRememberMatches, chkPasteTracklist, chkDjTools].forEach((el) => {
    el.addEventListener("change", async () => {
      if (el === chkDjTools) {
        document.body.classList.toggle("dj-tools", chkDjTools.checked);
        loadDeckStructure();
        syncDjRow();
        drawWaveform();
      }
      if (el === chkPreloadPreview || el === chkSponsorblock) syncStreamCopyPill();
      if (el === chkSubfolder || el === chkAutoBpmKey) syncDependentSettings();
      await persistConfig();
      if (el === chkAutoBpmKey) syncAnalyzeWithQueue();
      if (el === chkSubfolder && resolved && resolved.kind !== "track") {
        renderPreview();
        refreshDuplicatesSoon();
      }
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

  settingsAdvanced.addEventListener("toggle", syncUsage);
  $<HTMLButtonElement>("btn-pref-folder").addEventListener("click", changeLibraryFolder);

  // Live Settings Search filter
  const settingsSearchInput = $<HTMLInputElement>("settings-search");
  let wasAdvancedOpen: boolean | null = null; // before the search opened it
  settingsSearchInput.addEventListener("input", () => {
    const q = settingsSearchInput.value.trim().toLowerCase();
    const has = (el: Element | null) => (el?.textContent ?? "").toLowerCase().includes(q);
    let isAnyShown = false;
    for (const card of document.querySelectorAll<HTMLElement>("#view-settings .settings-card")) {
      const isWhole = has(card.querySelector(".settings-card-head"));
      let isCardShown = false;
      let isInSection = false; // under a heading with the searched words
      for (const row of card.querySelectorAll<HTMLElement>(".settings-rows > *")) {
        const isHeading = row.matches(".settings-sub");
        if (isHeading) isInSection = has(row);
        const isMatch = !q || isInSection || (!isHeading && (isWhole || has(row)));
        row.classList.toggle("hidden", !isMatch);
        isCardShown ||= isMatch;
      }
      card.classList.toggle("hidden", !isCardShown);
      isAnyShown ||= isCardShown;
    }
    if (q) {
      wasAdvancedOpen ??= settingsAdvanced.open;
      settingsAdvanced.open = true;
    } else if (wasAdvancedOpen !== null) {
      settingsAdvanced.open = wasAdvancedOpen;
      wasAdvancedOpen = null;
    }
    $<HTMLDivElement>("settings-empty").classList.toggle("hidden", isAnyShown);
  });
  $<HTMLButtonElement>("btn-settings-clear").addEventListener("click", () => {
    settingsSearchInput.value = "";
    settingsSearchInput.dispatchEvent(new Event("input"));
    settingsSearchInput.focus();
  });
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
    set: (sec) => { placeTrimEdge(which, sec, which === "start" ? "START has to be before the end of the track" : "END has to be after the start of the track"); },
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
    const isVolume = e.key === "ArrowUp" || e.key === "ArrowDown";
    if (e.altKey || ((e.ctrlKey || e.metaKey) && !isVolume)) return;
    const skip = (e.shiftKey ? 10 : 2) * (e.key === "ArrowLeft" ? -1 : 1);
    if (e.code === "Space") btnMiniPlay.click();
    else if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
      if (!libAudio || !Number.isFinite(libAudio.duration)) return;
      libAudio.currentTime = Math.max(0, Math.min(libAudio.duration, libAudio.currentTime + skip));
      syncListeningTime(libAudio.currentTime);
    } else if (isVolume) applyGlobalVolume(globalVolume + (e.key === "ArrowUp" ? 0.05 : -0.05));
    else if (e.key.toLowerCase() === "m") toggleGlobalMute();
    else if (e.key.toLowerCase() === "f") toggleListeningFullscreen();
    else if (e.key.toLowerCase() === "q") toggleUpNext();
    else return;
    e.preventDefault();
  };

  /** Lies on its playlist, but takes no keys from the deck. */
  const isListTrackOnDeck = () => currentTab === "home" && isPlaylistTrackOpen();
  const isAnythingOver = () => openLayers().length > (isListTrackOnDeck() ? 1 : 0);

  /** Ways to close what is open, the top one first. */
  const openLayers = (): (() => void)[] => {
    // A question on top of an editor stays the only thing that can be closed
    if (isShown(confirmModal)) return [() => btnConfirmCancel.click()];
    const layers: [isOpen: boolean, close: () => void][] = [
      [isCommandPaletteOpen(), closeCommandPalette],
      [isMenuOpen(), closeMenu],
      [isSelectOpen(), closeActiveDmMenu],
      [isFolderPopoverOpen(), closeFolderPopover],
      [isShown(libFilterPop), () => toggleFilterMenu(false)],
      [isTrimWindowOpen(), requestCloseTrimWindow],
      [isTagEditorOpen(), requestCloseTagEditor],
      [isShown(spekModal), () => { spekCurrentPath = null; hide(spekModal); }],
      [isBatchTagsOpen(), closeBatchTags],
      [isUsbCopyOpen(), closeUsbCopy],
      [isShown(setModal), closeSetArchitect],
      [isShortcutsOpen(), closeShortcuts],
      [isShown(onboardingModal), dismissOnboarding],
      [isUpdateWindowOpen(), closeUpdateWindow],
      [isSourcePickerOpen(), closeSourcePicker],
      // A phone may be loading songs right now, and it goes on; the × stops it
      [isBeamOpen(), closeBeam],
      [isPlaylistWindowOpen(), closePlaylistWindow],
      ...[chaptersModal, $("report-modal"), $("ghost-sync-modal")].map((el): [boolean, () => void] => [isShown(el), () => hide(el)]),
      [isShown(queueDrawer), closeQueueDrawer],
      [isUpNextOpen(), closeUpNext],
      [isListeningOpen(), closeListening],
      [isListTrackOnDeck(), () => openPlaylistTrack(null)],
    ];
    return layers.filter(([isOpen]) => isOpen).map(([, close]) => close);
  };

  /** Back first closes what is on top; Forward does nothing while something is open. */
  const navigate = (delta: -1 | 1) => {
    const [closeTop] = openLayers();
    if (!closeTop || (delta > 0 && !isAnythingOver())) goThroughHistory(delta);
    else if (delta < 0) closeTop();
  };

  /** Alt+arrow stays the 10 ms step of the trim handles where there are some. */
  const navDirection = (e: KeyboardEvent, isTyping: boolean): -1 | 1 | null => {
    if (e.key === "BrowserBack") return -1;
    if (e.key === "BrowserForward") return 1;
    if (isTyping || e.repeat) return null;
    if (e.key === "Backspace" && !e.ctrlKey && !e.metaKey && !e.altKey) return document.activeElement?.matches("input, button, select, textarea") ? null : -1;
    if (nudgeSeconds(e) === null || e.shiftKey) return null;
    const isTrimming = isTrimWindowOpen() || (currentTab === "home" && getActiveDeckTrack() !== null && !isAnythingOver());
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

  const goKeys = new GoKeys();
  goKeys.onPendingChange = (isPending) => $("go-hint").classList.toggle("hidden", !isPending);
  /** Windows that hold no work of the user make room for the palette. */
  const closeLightWindows = () => {
    closeMenu();
    closeActiveDmMenu();
    toggleFilterMenu(false);
    if (isShown(spekModal)) { spekCurrentPath = null; hide(spekModal); }
    if (isShortcutsOpen()) closeShortcuts();
    if (isSourcePickerOpen()) closeSourcePicker();
    for (const el of [chaptersModal, $("report-modal"), $("ghost-sync-modal")]) hide(el);
    closeQueueDrawer();
  };
  const searchFields: HTMLInputElement[] = [libSearchInput, settingsSearchInput];
  // Global & Deck Keyboard Shortcuts (Escape, Space, I, O)
  window.addEventListener("keydown", async (e) => {
    // Escape closes the window on top, also while typing in it
    if (e.key === "Escape") {
      const field = document.activeElement;
      const search = searchFields.find((el) => el === field);
      if (search && !isModalOpen() && !isMenuOpen() && !isSelectOpen()) {
        // The first one clears the text, the next one leaves the field
        e.preventDefault();
        if (search.value) {
          search.value = "";
          search.dispatchEvent(new Event("input"));
        } else search.blur();
        return;
      }
      if (isListTrackOnDeck() && !isAnythingOver() && isTextField(field)) {
        e.preventDefault();
        (field as HTMLElement).blur();
        return;
      }
      const clearSelection = currentTab === "library" && selectedLibPaths.size > 0 && !libBulkJob && !isTextField(field)
        ? () => { selectedLibPaths.clear(); syncLibrarySelection(); }
        : null;
      // A question handles its own Escape
      const closeTop = isShown(confirmModal) ? () => {} : openLayers()[0] ?? clearSelection ?? (isLyricsOpen() ? closeLyrics : null);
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

    // Before the single letters: the L of G L is not the L of the lyrics or the loop
    const goTo = goKeys.press(e, !typing && !anyModalOpen && !isShown(queueDrawer) && !isMenuOpen(), performance.now());
    if (goTo) {
      e.preventDefault();
      if (goTo !== "wait") switchTab(goTo);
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
      // A question has to be answered first
      if (isShown(confirmModal)) return;
      if (!isCommandPaletteOpen()) closeLightWindows();
      toggleCommandPalette();
      return;
    }

    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "j" && !e.shiftKey && !e.altKey) {
      e.preventDefault(); // the downloads of WebView2
      if (isShown(queueDrawer)) closeQueueDrawer();
      else if (!isDialogOpen()) openQueueDrawer();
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

    if (e.key.toLowerCase() === "q" && !e.ctrlKey && !e.metaKey && !e.altKey && playingLibPath) {
      e.preventDefault();
      toggleUpNext();
      return;
    }

    if (currentTab === "settings" && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "f") {
      e.preventDefault();
      settingsSearchInput.focus();
      settingsSearchInput.select();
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
        // In a playlist only its list gets shorter; with Shift the files go too
        if (openPlaylist() && !e.shiftKey) btnBulkUnlist.click();
        else btnBulkDelete.click();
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
        previewAudio.currentTime = stepCursor(previewAudio.currentTime, -step, trimStartSec, trimEndSec, trackDurationSec);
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
        previewAudio.currentTime = stepCursor(previewAudio.currentTime, step, trimStartSec, trimEndSec, trackDurationSec);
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
    // The plain arrows scroll the page
    if (e.key === "ArrowUp" && (e.ctrlKey || e.metaKey) && !e.altKey) {
      e.preventDefault();
      applyGlobalVolume(globalVolume + 0.05);
      return;
    }
    if (e.key === "ArrowDown" && (e.ctrlKey || e.metaKey) && !e.altKey) {
      e.preventDefault();
      applyGlobalVolume(globalVolume - 0.05);
      return;
    }

    if (e.code === "Space") {
      if ((currentTab === "home" && getActiveDeckTrack() !== null) || libAudio) {
        e.preventDefault();
        playOrPause();
      }
      return;
    }

    if (currentTab === "home" && getActiveDeckTrack() !== null && trackDurationSec > 0) {
      const k = e.key.toLowerCase();
      if ((k === "i" || k === "o") && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        setTrimEdge(k === "i" ? "start" : "end");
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
    if (!(await confirmDialog({ title: "Clear Download History?", detail: "Phazmo will forget which songs it has downloaded. Your downloaded music files will not be deleted.", confirmLabel: "Clear History", danger: true }))) return;
    try {
      await invoke("clear_duplicate_archive");
      showToast("Download history cleared");
    } catch (err) {
      showToast(`Could not clear history: ${friendlyError(err).text}`, { type: "error" });
    }
  });

  $<HTMLButtonElement>("btn-clear-matches").addEventListener("click", async () => {
    if (!(await confirmDialog({ title: "Clear Remembered Matches?", detail: "Phazmo will search for every song again. Your own picks are removed too. Your downloaded music files will not be deleted.", confirmLabel: "Clear Matches", danger: true }))) return;
    try {
      await invoke("clear_matches");
      showToast("Remembered matches cleared");
    } catch (err) {
      showToast(`Could not clear matches: ${friendlyError(err).text}`, { type: "error" });
    }
  });

  btnSelectNew.addEventListener("click", () => {
    if (!resolved) return;
    // Only the rows the filter shows, like Select All
    for (const i of visiblePlIndices) {
      const t = resolved.tracks[i];
      if (t.duplicateStatus === "none" && !t.skipReason) selectedTrackIndices.add(i);
      else selectedTrackIndices.delete(i);
    }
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
    visiblePlIndices.forEach((i) => selectedTrackIndices.delete(i));
    renderTracklist(); updateDownloadButton(); updateEstimatedFileSize();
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
      if (hasUnsavedChanges() && !(await confirmDialog({
        title: "Clear the Deck?", detail: "Your trim and tag edits are not exported and will be lost.", confirmLabel: "Clear",
      }))) return;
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
    const changes = indices.map(changesOf);
    const edits = indices.map((idx) => (isSingle ? deckEdits() : playlistTrackEdits.get(idx) ?? {}));
    await persistConfig();
    const playlistTitle = isSingle ? null : playlistFolderName(list);
    const newItems = indices.map((idx, i) => {
      const tr = list.tracks[idx];
      return newQueueItem(tr, (isSingle && singleName) || applyFilenameTemplate(tr), edits[i], playlistTitle, ownCoverOf(list));
    });
    const isLocal = list.tracks.every((t) => localPathOf(t) !== null);
    const order = playlistTitle && chkSubfolder.checked && !isLocal ? playlistOrder(list.tracks) : undefined;
    const isAdded = await queueExport(newItems, playlistTitle, order);
    if (!isAdded) return;
    indices.forEach((idx, i) => exportedChanges.set(list.tracks[idx], changes[i]));
    if (editedTracks().every((idx) => indices.includes(idx))) exportedEdits = playlistEditsState();
    if (!isDownloading) confirmAdded();
  }

  // --- v0.6.0 Wiring: Harmonic Filter, Bulk BPM, Export Playlist, Auto-ID, Docked Player, Watched Playlists & Queue Persistence ---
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
      const report = await analyzeList(targets, job, (done, total) => {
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
  for (const el of [miniPlayer, document.querySelector<HTMLElement>("#listening .ls-card")!]) {
    el.addEventListener("contextmenu", (e) => {
      const item = playingTrack();
      if (item && !(e.target as Element).closest("#mini-seek-track, input")) openLibCtxMenu(e, item, true);
    });
  }
  dockLeftLocate.addEventListener("click", showPlayingInLibrary);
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
  // Watched Playlists window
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
    list.forEach((wp) => {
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
      const folderRow = document.createElement("label");
      folderRow.className = "gs-folder";
      const folderInputEl = document.createElement("input");
      folderInputEl.className = "studio-in";
      folderInputEl.type = "text";
      folderInputEl.spellcheck = false;
      folderInputEl.placeholder = `${wp.title} (name of the playlist)`;
      folderInputEl.value = wp.folderName ?? "";
      folderInputEl.addEventListener("keydown", (e) => { if (e.key === "Enter") folderInputEl.blur(); });
      folderInputEl.addEventListener("change", async () => {
        try {
          config = await invoke<AppConfig>("set_watched_playlist_folder", { url: wp.url, folderName: folderInputEl.value.trim() || null });
          const folder = config.watchedPlaylists?.find((w) => w.url === wp.url)?.folderName ?? null;
          wp.folderName = folder;
          folderInputEl.value = folder ?? ""; // without letters that Windows does not allow
          showToast(`New songs of "${wp.title}" go to "${folder ?? wp.title}"`, { type: "ok", key: "watched-folder" });
        } catch (err) {
          folderInputEl.value = wp.folderName ?? "";
          showToast(`The folder was not changed: ${friendlyError(err).text}`, { type: "error", key: "watched-folder" });
        }
      });
      folderRow.append("Folder", folderInputEl);
      meta.append(tEl, sEl, folderRow);
      const acts = document.createElement("div");
      acts.className = "update-row-right";
      const btnSync = document.createElement("button");
      btnSync.type = "button";
      btnSync.className = "lib-action-btn";
      btnSync.textContent = "Sync";
      btnSync.disabled = ghostSyncRunning;
      btnSync.addEventListener("click", async () => {
        gsList.querySelectorAll<HTMLButtonElement>("button").forEach((b) => { b.disabled = true; });
        btnSync.textContent = "Syncing…";
        await syncWatchedPlaylists([wp]);
        renderGhostSyncManager();
      });
      const btnDir = document.createElement("button");
      btnDir.type = "button";
      btnDir.className = "lib-action-btn";
      btnDir.textContent = "Open Folder";
      btnDir.addEventListener("click", () => {
        const name = sanitizeFilenameClient(wp.folderName?.trim() || wp.title);
        const path = chkSubfolder.checked ? `${libRoot().replace(/[\\/]+$/, "")}\\${name}` : libRoot();
        invoke("open_folder", { path }).catch((err) => showToast(`Could not open the folder: ${friendlyFolderError(err).text}`, { type: "warn", key: "watched-folder" }));
      });
      acts.append(btnSync, btnDir);
      const btnDel = document.createElement("button");
      btnDel.type = "button";
      btnDel.className = "lib-action-btn danger";
      btnDel.textContent = "Remove";
      btnDel.addEventListener("click", async () => {
        config.watchedPlaylists = config.watchedPlaylists?.filter((w) => w.url !== wp.url);
        await persistConfig();
        renderGhostSyncManager();
        syncWatched();
        showToast(`Stopped watching "${wp.title}"`);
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

  await Promise.all(starting);

  if (chkSyncOnStart.checked) {
    const SYNC_START_DELAY_MS = 8000;
    const SYNC_MIN_AGE_MS = 60 * 60 * 1000;
    window.setTimeout(() => {
      const due = (config.watchedPlaylists || []).filter((w) => Date.now() - (w.lastSyncedMs || 0) > SYNC_MIN_AGE_MS);
      if (due.length > 0) syncWatchedPlaylists(due, true);
    }, SYNC_START_DELAY_MS);
  }

  const restoreDownloads = async () => {
    await optional("saved queue", restoreQueue());
    // Damaged or locked settings and history: long enough to read, and nothing was overwritten
    for (const notice of await invoke<string[]>("get_storage_notices").catch(() => [])) {
      showToast(notice, { type: "warn", sticky: true });
    }
  };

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
  await Promise.all([restoreDownloads(), optional("Library", refreshLibrary())]);
  // These start a program and look through the disk, so the list comes first
  listBrowsers();
  await optional("FFmpeg", refreshFfmpegStatus());
  restoreLastPlayed().catch((err) => console.warn("Last song", err));
  if (!config.onboardingCompleted) {
    await openOnboardingModal();
  }
}

init().catch((err) => {
  console.error("Start", err);
  showToast(`Phazmo did not start completely: ${friendlyError(err).text}. Restart it`, { type: "error", sticky: true, durationMs: 60_000 });
});
