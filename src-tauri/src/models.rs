use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum EncodingSpeed {
    Eco,
    #[default]
    Balanced,
    Turbo,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum AudioFormat {
    #[default]
    M4a,
    Mp3,
    Flac,
    Opus,
    Wav,
}

impl AudioFormat {
    pub fn extension(&self) -> &'static str {
        match self {
            Self::M4a => "m4a",
            Self::Mp3 => "mp3",
            Self::Flac => "flac",
            Self::Opus => "opus",
            Self::Wav => "wav",
        }
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum AudioQuality {
    #[default]
    Best,
    #[serde(rename = "320")]
    Kbps320,
    #[serde(rename = "256")]
    Kbps256,
    #[serde(rename = "192")]
    Kbps192,
    #[serde(rename = "128")]
    Kbps128,
}

impl AudioQuality {
    pub fn bitrate_kbps(&self) -> Option<u32> {
        match self {
            Self::Best => None,
            Self::Kbps320 => Some(320),
            Self::Kbps256 => Some(256),
            Self::Kbps192 => Some(192),
            Self::Kbps128 => Some(128),
        }
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum DuplicateStatus {
    #[default]
    None,
    InPlaylist,
    InFolder,
    InArchive,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StreamCandidate {
    pub kind: StreamKind,
    pub protocol: StreamProtocol,
    pub codec: StreamCodec,
    pub bitrate_kbps: u32,
    pub url: String,
    pub badge: String,
    pub is_original_download: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum StreamKind {
    Original,
    Transcoding,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum StreamProtocol {
    Progressive,
    Hls,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum StreamCodec {
    Original,
    Aac,
    Mp3,
    Opus,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TrackInfo {
    pub id: u64,
    pub title: String,
    pub raw_title: String,
    pub artist: String,
    pub uploader: String,
    pub album: Option<String>,
    pub genre: Option<String>,
    pub year: Option<u32>,
    pub duration_ms: u64,
    pub playback_count: Option<u64>,
    pub permalink_url: String,
    pub artwork_url: Option<String>,
    pub artwork_url_hi_res: Option<String>,
    pub waveform_url: Option<String>,
    pub track_number: Option<u32>,
    pub track_total: Option<u32>,
    pub best_stream: Option<StreamCandidate>,
    pub streams: Vec<StreamCandidate>,
    pub duplicate_status: DuplicateStatus,
    pub suggested_filename: String,
    #[serde(default)]
    pub bpm: Option<f64>,
    #[serde(default)]
    pub initial_key: Option<String>,
    /// Page the audio really came from, when it is not `permalink_url` (Spotify -> YouTube).
    #[serde(default)]
    pub source_url: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResolveResult {
    pub kind: String, // "track" | "playlist" | "user_tracks" | "user_likes"
    pub title: String,
    pub artist: String,
    pub artwork_url: Option<String>,
    pub permalink_url: String,
    pub tracks: Vec<TrackInfo>,
    pub duplicate_count: usize,
    /// Playlist tracks that could not be loaded because of network/API errors.
    #[serde(default)]
    pub missing_count: usize,
}

fn default_filename_template() -> String {
    "{title}".to_string()
}

fn default_flac_compression() -> u8 {
    5
}

fn default_bpm_range() -> String {
    "88-176".to_string()
}

/// Text written to the key tag.
#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, PartialEq, Eq)]
pub enum KeyTag {
    #[default]
    #[serde(rename = "Am")]
    Name,
    #[serde(rename = "8A")]
    Camelot,
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WatchedPlaylist {
    pub url: String,
    pub title: String,
    pub format: AudioFormat,
    pub quality: AudioQuality,
    pub last_synced_ms: u64,
    /// Folder for new songs when it is not named after the playlist.
    #[serde(default)]
    pub folder_name: Option<String>,
}

impl WatchedPlaylist {
    /// Name of its folder in the library folder.
    pub fn folder(&self) -> String {
        let chosen = self.folder_name.as_deref().map(str::trim).filter(|name| !name.is_empty());
        crate::soundcloud::api::sanitize_filename(chosen.unwrap_or(self.title.trim()))
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppConfig {
    pub output_dir: String,
    pub format: AudioFormat,
    pub quality: AudioQuality,
    pub embed_artwork: bool,
    pub embed_metadata: bool,
    pub smart_artist_split: bool,
    pub skip_duplicates: bool,
    pub create_playlist_subfolder: bool,
    pub concurrency: usize,
    pub oauth_token: String,
    pub cached_client_id: Option<String>,
    #[serde(default)]
    pub normalize_audio: bool,
    #[serde(default = "default_filename_template")]
    pub filename_template: String,
    #[serde(default = "default_flac_compression")]
    pub flac_compression: u8,
    #[serde(default = "default_true")]
    pub preload_preview: bool,
    #[serde(default)]
    pub onboarding_completed: bool,
    #[serde(default = "default_true")]
    pub minimize_to_tray: bool,
    /// Off by default: a see-through window costs the GPU much more at 144 Hz.
    #[serde(default)]
    pub window_glass: bool,
    #[serde(default)]
    pub download_lyrics: bool,
    #[serde(default)]
    pub encoding_speed: EncodingSpeed,
    #[serde(default)]
    pub yt_cookies_browser: String,
    #[serde(default)]
    pub sponsorblock_enabled: bool,
    #[serde(default)]
    pub embed_wav_markers: bool,
    #[serde(default = "default_true")]
    pub auto_bpm_key: bool,
    #[serde(default)]
    pub watched_playlists: Vec<WatchedPlaylist>,
    /// Look for new tracks in watched playlists when the app starts.
    #[serde(default)]
    pub sync_on_start: bool,
    /// Keep an .m3u8 in the source order inside each playlist folder. Off by default: it is clutter between the songs.
    /// The older `playlistFile` was on for everybody, so it says nothing about what the user wants.
    #[serde(default)]
    pub write_playlist_m3u8: bool,
    /// Keep confident and manual song matches on disk.
    #[serde(default = "default_true")]
    pub remember_matches: bool,
    /// Turn a pasted list of songs into a playlist.
    #[serde(default)]
    pub paste_tracklist: bool,
    #[serde(default)]
    pub key_tag: KeyTag,
    /// Tempo range `min-max`; a beat found outside it is doubled or halved.
    #[serde(default = "default_bpm_range")]
    pub bpm_range: String,
    /// Measure BPM and key of new files when the queue is done.
    #[serde(default)]
    pub analyze_after_download: bool,
    /// Optional personal AcoustID user key (required for AcoustID audio lookups from 2027-01-01).
    #[serde(default)]
    pub acoustid_user_key: String,
    /// Show the tools for DJs in the interface.
    #[serde(default)]
    pub dj_tools: bool,
}

impl Default for AppConfig {
    fn default() -> Self {
        let music_dir = dirs::audio_dir()
            .or_else(dirs::download_dir)
            .unwrap_or_else(|| std::path::PathBuf::from("."))
            .join("Phazmo");
        Self {
            output_dir: music_dir.to_string_lossy().to_string(),
            format: AudioFormat::M4a,
            quality: AudioQuality::Best,
            embed_artwork: true,
            embed_metadata: true,
            smart_artist_split: true,
            skip_duplicates: true,
            create_playlist_subfolder: true,
            concurrency: 3,
            oauth_token: String::new(),
            cached_client_id: None,
            normalize_audio: false,
            filename_template: default_filename_template(),
            flac_compression: default_flac_compression(),
            preload_preview: true,
            onboarding_completed: false,
            minimize_to_tray: true,
            window_glass: false,
            download_lyrics: false,
            encoding_speed: EncodingSpeed::Balanced,
            yt_cookies_browser: String::new(),
            sponsorblock_enabled: false,
            embed_wav_markers: false,
            auto_bpm_key: true,
            watched_playlists: Vec::new(),
            sync_on_start: false,
            write_playlist_m3u8: false,
            remember_matches: true,
            paste_tracklist: false,
            key_tag: KeyTag::default(),
            bpm_range: default_bpm_range(),
            analyze_after_download: false,
            acoustid_user_key: String::new(),
            dj_tools: false,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadTrackRequest {
    /// Queue item id chosen by the UI; echoed in progress events and accepted by `cancel_track`.
    #[serde(default)]
    pub job_id: Option<String>,
    pub track: TrackInfo,
    pub custom_filename: Option<String>,
    pub trim_start_sec: Option<f64>,
    pub trim_end_sec: Option<f64>,
    #[serde(default)]
    pub fade_in_sec: Option<f64>,
    #[serde(default)]
    pub fade_out_sec: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadBatchRequest {
    pub playlist_title: Option<String>,
    /// Address of the cover that the playlist itself has at its source
    #[serde(default)]
    pub playlist_cover: Option<String>,
    pub tracks: Vec<DownloadTrackRequest>,
    pub output_dir: String,
    pub format: AudioFormat,
    pub quality: AudioQuality,
    pub embed_artwork: bool,
    pub embed_metadata: bool,
    pub create_playlist_subfolder: bool,
    pub concurrency: usize,
    #[serde(default)]
    pub normalize_audio: bool,
    #[serde(default)]
    pub flac_compression: Option<u8>,
    #[serde(default)]
    pub download_lyrics: bool,
    #[serde(default)]
    pub encoding_speed: EncodingSpeed,
    #[serde(default)]
    pub yt_cookies_browser: String,
    #[serde(default)]
    pub sponsorblock_enabled: bool,
    #[serde(default)]
    pub embed_wav_markers: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadProgressEvent {
    pub job_id: String,
    pub track_id: u64,
    pub title: String,
    pub artist: String,
    pub stage: String, // "queued" | "downloading" | "converting" | "tagging" | "done" | "error" | "cancelled"
    pub progress: f32, // 0.0..=100.0
    pub speed_mbps: f32,
    pub output_path: Option<String>,
    pub error: Option<String>,
    /// Which recording was used, for finished tracks that had to be matched.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source: Option<crate::universal::matches::SourceMatch>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FfmpegStatus {
    pub available: bool,
    pub path: Option<String>,
    pub version: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FfmpegDownloadEvent {
    pub stage: String, // "downloading" | "extracting" | "ready" | "error"
    pub progress: f32,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LibraryTrack {
    pub path: String,
    pub filename: String,
    pub title: String,
    pub artist: String,
    pub duration_sec: u64,
    pub ext: String,
    pub size_bytes: u64,
    pub modified_ms: u64,
    pub album: Option<String>,
    pub year: Option<u32>,
    pub track_number: Option<u32>,
    #[serde(default)]
    pub bpm: Option<f64>,
    #[serde(default)]
    pub initial_key: Option<String>,
    /// The comment tag has a page link, so the sound comes from a (nearly always lossy) stream.
    #[serde(default)]
    pub from_stream: bool,
    /// Known after the first look for a cover, only inside the app.
    #[serde(skip)]
    pub has_cover: std::sync::OnceLock<bool>,
}
