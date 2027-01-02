export type AudioFormat = "m4a" | "mp3" | "flac" | "opus" | "wav";
export type AudioQuality = "best" | "320" | "256" | "192" | "128";
export type EncodingSpeed = "eco" | "balanced" | "turbo";
export type DuplicateStatus = "none" | "in_playlist" | "in_folder" | "in_archive";

export interface StreamCandidate {
  kind: string;
  protocol: string;
  codec: string;
  bitrateKbps: number;
  url: string;
  badge: string;
  isOriginalDownload: boolean;
}

export interface TrackInfo {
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
  /** Why a line of a pasted tracklist is not selected. */
  skipReason?: string;
}

/** Recording used for a track that had to be matched, and what looks wrong about it. */
export interface SourceMatch {
  url: string;
  title: string;
  channel: string;
  durationSec?: number | null;
  wantedSec?: number | null;
  reasons: string[];
  weak: boolean;
  confirmed: boolean;
}

export interface SourceCandidate {
  id: string;
  title: string;
  channel: string;
  durationSec: number;
  thumbnail: string;
  url: string;
  /** Official song of YouTube Music, not a video */
  isYtm?: boolean;
}

export interface ResolveResult {
  kind: string;
  title: string;
  artist: string;
  artworkUrl?: string;
  permalinkUrl: string;
  tracks: TrackInfo[];
  duplicateCount: number;
  missingCount?: number;
}

export interface WatchedPlaylist {
  url: string;
  title: string;
  format: AudioFormat;
  quality: AudioQuality;
  lastSyncedMs: number;
  /** Folder for new songs when it is not named after the playlist */
  folderName?: string | null;
}

export interface AppConfig {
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
  acoustidUserKey?: string;
  djTools?: boolean;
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
  /** How the key is written to files. */
  keyTag?: "Am" | "8A";
  /** "min-max" */
  bpmRange?: string;
  analyzeAfterDownload?: boolean;
  watchedPlaylists?: WatchedPlaylist[];
  syncOnStart?: boolean;
  /** Keep an .m3u8 in the source order inside each playlist folder. */
  writePlaylistM3u8: boolean;
  rememberMatches?: boolean;
  pasteTracklist?: boolean;
}

export interface FfmpegStatus {
  available: boolean;
  path?: string;
  version?: string;
}

export interface FfmpegDownloadEvent {
  stage: string;
  progress: number;
  message: string;
}

export interface DownloadProgressEvent {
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

export interface LibraryTrack {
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
  /** Its comment has a page link, so the sound comes from a (nearly always lossy) stream. */
  fromStream?: boolean;
}

/** A playlist kept by Phazmo, only as a list; `tracks` are paths in playing order. */
export interface LocalPlaylist {
  id: string;
  name: string;
  tracks: string[];
  /** Whole folders of the disk, by full path. Only older playlists have them; the Library shows their tracks with the others. */
  collections: string[];
  /** Chosen by the user: a file of the engine */
  picture?: string;
  updatedMs: number;
}

export interface LibraryFolder {
  path: string;
  name: string;
  trackCount: number;
  modifiedMs: number;
  kind: "album" | "playlist" | "folder";
  /** Up to 4 songs with a cover, for the picture of the folder */
  coverPaths: string[];
  /** Shown instead of the picture made from the songs. `isChosen`: by the user, otherwise the cover from the source. */
  picture?: { file: string; isChosen: boolean } | null;
}

export interface LibraryBrowseResult {
  currentDir: string;
  parentDir?: string;
  folders: LibraryFolder[];
  tracks: LibraryTrack[];
}

export interface AudioQualityReport {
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

/** Answer of `compute_spectral_waveform` and `compute_waveform_slice`: levels from 0 to 1, one per bin. */
export interface SpectralWave {
  low: number[];
  mid: number[];
  high: number[];
  rms: number[];
  peak: number[];
  /** Where the first bin stands in the file: 0, or the start of a slice. */
  startSec: number;
  durationSec: number;
  /** What counts as 1; a slice has to be measured with the values of the whole recording. */
  loudest: number[];
}

/** A hot cue as Rekordbox reads it; `num` 0-3 is cue A-D. */
export interface HotCue {
  name: string;
  startSec: number;
  num: number;
}

/** Answer of `analyze_track_structure` */
export interface TrackStructure {
  bpm?: number | null;
  initialKey?: string | null;
  firstBeatSec?: number | null;
  beatTimesSec: number[];
  autoCues: HotCue[];
}

/** Answer of `quick_audio_metrics` */
export interface AudioMetrics {
  cutoffKhz: number;
  integratedLufs?: number | null;
  truePeakDb?: number | null;
  tier: string;
  badge: string;
}

export interface CoreDepsInfo {
  ffmpegVersion?: string;
  ytdlpVersion?: string;
}

export interface UpdateCheckResult {
  currentVersion: string;
  latestVersion: string;
  updateAvailable: boolean;
  releaseUrl: string;
  installerUrl?: string;
  releaseNotes?: string;
}

export interface UpdateProgress {
  stage: "downloading" | "verifying" | "installing";
  downloaded: number;
  /** 0 when the server does not tell the size. */
  total: number;
}

export interface EditableFileTags {
  title: string;
  artist: string;
  album: string;
  year?: number;
  genre: string;
  /** The user's own part of the comment tag */
  comment: string;
  /** Page the file came from. It shares the comment tag and always stays. */
  sourceLink?: string;
  bpm?: number;
  /** Shown form, for example "8A (Am)" */
  initialKey?: string;
  artworkDataUrl?: string;
}

// State

export interface PlaylistEntry {
  title: string;
  artist: string;
  permalinkUrl: string;
  fileName: string;
  durationMs: number;
  path?: string;
}

/** One playlist export. */
export interface QueueBatch {
  id: string;
  title: string;
  outputDir: string;
  /** Whole source playlist in order; only when the export has its own folder. */
  order?: PlaylistEntry[];
}

export interface BgQueueItem {
  id: string;
  batchId?: string;
  track: TrackInfo;
  customFilename: string;
  trimStartSec: number | null;
  trimEndSec: number | null;
  fadeInSec: number | null;
  fadeOutSec: number | null;
  playlistTitle: string | null;
  /** Address of the playlist's own cover */
  playlistCover?: string | null;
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
  /** Set on the deck, in the time of the untrimmed recording; saved for the file when it is done. */
  hotCues?: HotCue[];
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

/** Why the engine waits on its own; it goes on by itself when the reason is gone. */
export type QueueHold = { kind: "offline" } | { kind: "diskFull"; path: string; freeBytes: number; neededBytes: number };

/** Phazmo itself or one kind of program it started. */
export interface UsagePart {
  name: string;
  count: number;
  /** Percent of the whole computer; null in the first measurement. */
  cpu: number | null;
  memory: number;
}
