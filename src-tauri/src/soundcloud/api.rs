use crate::models::{
    DuplicateStatus, ResolveResult, StreamCandidate, StreamCodec, StreamKind, StreamProtocol,
    TrackInfo,
};
use crate::soundcloud::client_id::{fetch_fresh_client_id, ClientIdError};
use futures_util::stream::{self, StreamExt};
use reqwest::header::{HeaderMap, HeaderValue, AUTHORIZATION, USER_AGENT};
use reqwest::Client;
use serde_json::Value;
use std::sync::Arc;
use thiserror::Error;
use tokio::sync::RwLock;

const BROWSER_UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

#[derive(Debug, Error)]
pub enum SoundCloudError {
    #[error("Invalid SoundCloud link: {0}")]
    InvalidUrl(String),
    #[error("Network error: {0}")]
    Http(#[from] reqwest::Error),
    #[error("Could not get a SoundCloud client_id: {0}")]
    ClientId(#[from] ClientIdError),
    #[error("SoundCloud API error ({status}): {message}")]
    Api { status: u16, message: String },
    #[error("No audio streams found for this track (it may need SoundCloud Go+ or be blocked in your region)")]
    NoStreams,
    #[error("Unsupported SoundCloud link type: {0}")]
    UnsupportedKind(String),
}

pub struct SoundCloudClient {
    pub http: Client,
    client_id: Arc<RwLock<Option<String>>>,
    oauth_token: Arc<RwLock<String>>,
}

impl SoundCloudClient {
    pub fn new(cached_client_id: Option<String>, oauth_token: String) -> Self {
        let http = Client::builder()
            .user_agent(BROWSER_UA)
            .local_address(Some(std::net::IpAddr::V4(std::net::Ipv4Addr::UNSPECIFIED)))
            .tcp_nodelay(true)
            .pool_max_idle_per_host(16)
            .tcp_keepalive(std::time::Duration::from_secs(30))
            .connect_timeout(std::time::Duration::from_secs(10))
            .read_timeout(std::time::Duration::from_secs(20))
            .build()
            .expect("Failed to build reqwest client");

        Self {
            http,
            client_id: Arc::new(RwLock::new(cached_client_id)),
            oauth_token: Arc::new(RwLock::new(oauth_token)),
        }
    }

    pub async fn set_oauth_token(&self, token: String) {
        let mut guard = self.oauth_token.write().await;
        *guard = token.trim().to_string();
    }

    pub async fn get_client_id(&self) -> Result<String, SoundCloudError> {
        if let Some(cid) = self.client_id.read().await.as_ref().filter(|cid| !cid.is_empty()) {
            return Ok(cid.clone());
        }
        self.replace_client_id("").await
    }

    /// A new client_id instead of `refused`. Requests that were refused together wait here for one new id
    /// instead of loading the SoundCloud page several times and dropping each other's result.
    async fn replace_client_id(&self, refused: &str) -> Result<String, SoundCloudError> {
        let mut current = self.client_id.write().await;
        if let Some(cid) = current.as_ref().filter(|cid| !cid.is_empty() && *cid != refused) {
            return Ok(cid.clone());
        }
        let fresh = fetch_fresh_client_id(&self.http).await?;
        *current = Some(fresh.clone());
        Ok(fresh)
    }

    async fn auth_headers(&self) -> HeaderMap {
        let mut headers = HeaderMap::new();
        headers.insert(USER_AGENT, HeaderValue::from_static(BROWSER_UA));
        let token = self.oauth_token.read().await;
        if !token.is_empty() {
            let val = if token.starts_with("OAuth ") {
                token.clone()
            } else {
                format!("OAuth {}", *token)
            };
            if let Ok(hv) = HeaderValue::from_str(&val) {
                headers.insert(AUTHORIZATION, hv);
            }
        }
        headers
    }

    /// Perform a GET request to SoundCloud API v2 with automatic 401 client_id refresh.
    async fn api_get_json(&self, base_url: &str) -> Result<Value, SoundCloudError> {
        let mut cid = self.get_client_id().await?;
        for attempt in 0..2 {
            let sep = if base_url.contains('?') { '&' } else { '?' };
            let url = format!("{}{}client_id={}", base_url, sep, cid);
            let headers = self.auth_headers().await;
            let resp = self.http.get(&url).headers(headers).send().await?;
            let status = resp.status();
            if status.as_u16() == 401 && attempt == 0 {
                cid = self.replace_client_id(&cid).await?;
                continue;
            }
            if !status.is_success() {
                let body = resp.text().await.unwrap_or_default();
                return Err(SoundCloudError::Api {
                    status: status.as_u16(),
                    message: body.chars().take(200).collect(),
                });
            }
            let json: Value = resp.json().await?;
            return Ok(json);
        }
        Err(SoundCloudError::Api {
            status: 401,
            message: "Unauthorized after refreshing client_id".into(),
        })
    }

    /// Normalize and follow short links like `on.soundcloud.com/...`
    pub async fn canonicalize_url(&self, raw_url: &str) -> Result<String, SoundCloudError> {
        let trimmed = raw_url.trim();
        if trimmed.is_empty() {
            return Err(SoundCloudError::InvalidUrl("The link is empty".into()));
        }
        let with_scheme = if trimmed.starts_with("http://") || trimmed.starts_with("https://") {
            trimmed.to_string()
        } else {
            format!("https://{}", trimmed)
        };
        let parsed = url::Url::parse(&with_scheme)
            .map_err(|_| SoundCloudError::InvalidUrl(trimmed.to_string()))?;

        let host = parsed.host_str().unwrap_or("").to_lowercase();
        if !host.contains("soundcloud.com") && !host.contains("snd.sc") {
            return Err(SoundCloudError::InvalidUrl(
                "The link must be from soundcloud.com or on.soundcloud.com".into(),
            ));
        }

        // Follow redirects for short links or mobile links
        if host.starts_with("on.") || host == "snd.sc" || host.starts_with("m.") {
            let resp = self.http.get(parsed.as_str()).send().await?;
            let final_url = resp.url().to_string();
            // Strip tracking query params except secret_token
            return Ok(strip_tracking_params(&final_url));
        }

        Ok(strip_tracking_params(parsed.as_str()))
    }

    /// Resolve a SoundCloud URL into a Track, Playlist, or User Tracks/Likes collection.
    pub async fn resolve(
        &self,
        raw_url: &str,
        smart_artist_split: bool,
    ) -> Result<ResolveResult, SoundCloudError> {
        let canonical = self.canonicalize_url(raw_url).await?;
        let encoded = url::form_urlencoded::byte_serialize(canonical.as_bytes()).collect::<String>();
        let resolve_url = format!("https://api-v2.soundcloud.com/resolve?url={}", encoded);
        let mut data = self.api_get_json(&resolve_url).await?;

        let kind = data["kind"].as_str().unwrap_or("");
        match kind {
            "track" => {
                let track = parse_track(&data, None, None, None, smart_artist_split);
                Ok(ResolveResult {
                    kind: "track".into(),
                    title: track.title.clone(),
                    artist: track.artist.clone(),
                    artwork_url: track.artwork_url_hi_res.clone().or(track.artwork_url.clone()),
                    permalink_url: track.permalink_url.clone(),
                    tracks: vec![track],
                    duplicate_count: 0,
                    missing_count: 0,
                })
            }
            "playlist" => {
                let pl_title = data["title"]
                    .as_str()
                    .unwrap_or("SoundCloud Playlist")
                    .to_string();
                let pl_artist = data["user"]["username"]
                    .as_str()
                    .unwrap_or("Various Artists")
                    .to_string();
                let pl_artwork = upgrade_artwork_url(
                    data["artwork_url"]
                        .as_str()
                        .or_else(|| data["tracks"][0]["artwork_url"].as_str())
                        .or_else(|| data["user"]["avatar_url"].as_str()),
                );
                let pl_url = data["permalink_url"]
                    .as_str()
                    .unwrap_or(&canonical)
                    .to_string();

                let (hydrated, missing_count) = self.hydrate_tracks(take_array(&mut data["tracks"])).await;
                let total = hydrated.len() as u32;
                let is_album = data["is_album"].as_bool() == Some(true)
                    || matches!(data["set_type"].as_str(), Some("album" | "ep" | "single" | "compilation"));

                let tracks: Vec<TrackInfo> = hydrated
                    .iter()
                    .enumerate()
                    .map(|(idx, val)| {
                        parse_track(
                            val,
                            Some(&pl_title),
                            is_album.then_some((idx + 1) as u32),
                            is_album.then_some(total),
                            smart_artist_split,
                        )
                    })
                    .collect();

                Ok(ResolveResult {
                    kind: "playlist".into(),
                    title: pl_title,
                    artist: pl_artist,
                    artwork_url: pl_artwork,
                    permalink_url: pl_url,
                    tracks,
                    duplicate_count: 0,
                    missing_count,
                })
            }
            "user" => {
                let user_id = data["id"].as_u64().ok_or_else(|| {
                    SoundCloudError::UnsupportedKind("user without id".into())
                })?;
                let username = data["username"].as_str().unwrap_or("Artist").to_string();
                let avatar = upgrade_artwork_url(data["avatar_url"].as_str());
                let is_likes = canonical.contains("/likes");
                let endpoint = if is_likes {
                    format!(
                        "https://api-v2.soundcloud.com/users/{}/likes?limit=200&linked_partitioning=1",
                        user_id
                    )
                } else {
                    format!(
                        "https://api-v2.soundcloud.com/users/{}/tracks?limit=200&linked_partitioning=1",
                        user_id
                    )
                };

                let mut collected: Vec<Value> = Vec::new();
                let mut next_href: Option<String> = Some(endpoint);
                // Fetch up to 5 pages (1000 tracks)
                for _ in 0..5 {
                    let Some(url) = next_href.take() else { break };
                    let mut page = self.api_get_json(&url).await?;
                    for mut item in take_array(&mut page["collection"]) {
                        if is_likes {
                            // Liked playlists have no "track"
                            collected.extend(item.get_mut("track").map(Value::take).filter(Value::is_object));
                        } else if item["kind"] == "track" {
                            collected.push(item);
                        }
                    }
                    next_href = page["next_href"].as_str().map(|s| s.to_string());
                }

                let label = if is_likes {
                    format!("{} — Likes", username)
                } else {
                    format!("{} — Tracks", username)
                };
                let tracks: Vec<TrackInfo> = collected
                    .iter()
                    .map(|val| {
                        parse_track(
                            val,
                            Some(&label),
                            None,
                            None,
                            smart_artist_split,
                        )
                    })
                    .collect();

                Ok(ResolveResult {
                    kind: if is_likes {
                        "user_likes".into()
                    } else {
                        "user_tracks".into()
                    },
                    title: label,
                    artist: username,
                    artwork_url: avatar,
                    permalink_url: canonical,
                    tracks,
                    duplicate_count: 0,
                    missing_count: 0,
                })
            }
            other => Err(SoundCloudError::UnsupportedKind(other.to_string())),
        }
    }

    /// Hydrate stub tracks in a playlist by batch-fetching /tracks?ids=... in chunks of 50.
    /// Also returns how many tracks were lost to failed requests (deleted/private ones not counted).
    async fn hydrate_tracks(&self, raw_tracks: Vec<Value>) -> (Vec<Value>, usize) {
        let mut missing_ids: Vec<u64> = Vec::new();
        for t in &raw_tracks {
            if t.get("title").is_none() || t.get("media").is_none() {
                if let Some(id) = t["id"].as_u64() {
                    missing_ids.push(id);
                }
            }
        }

        if missing_ids.is_empty() {
            return (raw_tracks, 0);
        }

        let chunks: Vec<Vec<u64>> = missing_ids.chunks(50).map(|c| c.to_vec()).collect();
        let fetched_batches: Vec<Result<Value, usize>> = stream::iter(chunks)
            .map(|chunk| async move {
                let ids_str = chunk
                    .iter()
                    .map(|id| id.to_string())
                    .collect::<Vec<_>>()
                    .join(",");
                let url = format!("https://api-v2.soundcloud.com/tracks?ids={}", ids_str);
                for delay_ms in [0, 700, 2000] {
                    tokio::time::sleep(std::time::Duration::from_millis(delay_ms)).await;
                    if let Ok(batch) = self.api_get_json(&url).await {
                        return Ok(batch);
                    }
                }
                Err(chunk.len())
            })
            .buffer_unordered(4)
            .collect()
            .await;

        let mut map = std::collections::HashMap::<u64, Value>::new();
        let mut lost = 0usize;
        for batch in fetched_batches {
            match batch {
                Ok(Value::Array(arr)) => {
                    for item in arr {
                        if let Some(id) = item["id"].as_u64() {
                            map.insert(id, item);
                        }
                    }
                }
                Ok(_) => {}
                Err(n) => lost += n,
            }
        }

        let mut hydrated = Vec::with_capacity(raw_tracks.len());
        for t in raw_tracks {
            if t.get("title").is_some() && t.get("media").is_some() {
                hydrated.push(t);
            } else if let Some(id) = t["id"].as_u64() {
                if let Some(full) = map.remove(&id) {
                    hydrated.push(full);
                }
            }
        }
        (hydrated, lost)
    }

    /// Resolve a SoundCloud transcoding URL (or download URL) into the actual signed CDN media URL.
    pub async fn resolve_media_url(&self, transcoding_url: &str) -> Result<String, SoundCloudError> {
        let json = self.api_get_json(transcoding_url).await?;
        if let Some(url) = json["url"].as_str() {
            return Ok(url.to_string());
        }
        if let Some(url) = json["redirectUri"].as_str() {
            return Ok(url.to_string());
        }
        Err(SoundCloudError::NoStreams)
    }
}

/// Moves a list out of a response; the entries of a big playlist are too large to copy.
fn take_array(list: &mut Value) -> Vec<Value> {
    match list.take() {
        Value::Array(items) => items,
        _ => vec![],
    }
}

fn strip_tracking_params(input: &str) -> String {
    if let Ok(mut parsed) = url::Url::parse(input) {
        let secret: Option<String> = parsed
            .query_pairs()
            .find(|(k, _)| k == "secret_token")
            .map(|(_, v)| v.to_string());
        parsed.set_query(None);
        if let Some(s) = secret {
            parsed.query_pairs_mut().append_pair("secret_token", &s);
        }
        parsed.set_fragment(None);
        return parsed.to_string();
    }
    input.to_string()
}

pub fn upgrade_artwork_url(url: Option<&str>) -> Option<String> {
    url.map(|u| u.replace("-large.", "-t500x500."))
}

pub fn original_artwork_url(url: Option<&str>) -> Option<String> {
    url.map(|u| u.replace("-large.", "-original.").replace("-t500x500.", "-original."))
}

/// Smartly split "Artist - Track Title" if the uploader is a label/repost channel.
pub fn parse_artist_and_title(
    raw_title: &str,
    uploader: &str,
    publisher_artist: Option<&str>,
    smart_split: bool,
) -> (String, String) {
    let cleaned_title = raw_title.trim();

    if smart_split {
        for sep in [" - ", " – ", " — "] {
            if let Some((left, right)) = cleaned_title.split_once(sep) {
                let left = left.trim();
                let right = right.trim();
                if !left.is_empty() && !right.is_empty() && left.len() <= 60 {
                    return (left.to_string(), right.to_string());
                }
            }
        }
    }

    if let Some(pub_art) = publisher_artist {
        let pa = pub_art.trim();
        if !pa.is_empty() {
            return (pa.to_string(), cleaned_title.to_string());
        }
    }

    (uploader.trim().to_string(), cleaned_title.to_string())
}

pub fn sanitize_filename(name: &str) -> String {
    let invalid = ['<', '>', ':', '"', '/', '\\', '|', '?', '*'];
    let mut s: String = name
        .chars()
        .map(|c| if invalid.contains(&c) || c.is_control() { '_' } else { c })
        .collect();
    // Collapse multiple spaces and trim trailing dots/spaces (Windows NTFS requirement)
    while s.contains("  ") {
        s = s.replace("  ", " ");
    }
    s = s.trim_start().trim_end_matches([' ', '.']).to_string();
    // Guard against Windows reserved device names (including dotted forms like CON.1, NUL.remix)
    let upper = s.to_uppercase();
    let first_segment = upper.split('.').next().unwrap_or("");
    if matches!(
        first_segment,
        "CON" | "PRN" | "AUX" | "NUL"
            | "COM1" | "COM2" | "COM3" | "COM4" | "COM5" | "COM6" | "COM7" | "COM8" | "COM9"
            | "LPT1" | "LPT2" | "LPT3" | "LPT4" | "LPT5" | "LPT6" | "LPT7" | "LPT8" | "LPT9"
    ) {
        s = format!("_{}", s);
    }
    // Cap filename stem to 180 chars on a valid UTF-8 char boundary and re-trim trailing dots/spaces
    if s.chars().count() > 180 {
        s = s
            .chars()
            .take(180)
            .collect::<String>()
            .trim_end_matches([' ', '.'])
            .trim_start()
            .to_string();
    }
    if s.is_empty() {
        "track".to_string()
    } else {
        s
    }
}

pub fn parse_track(
    data: &Value,
    playlist_title: Option<&str>,
    track_number: Option<u32>,
    track_total: Option<u32>,
    smart_artist_split: bool,
) -> TrackInfo {
    let id = data["id"].as_u64().unwrap_or(0);
    let raw_title = data["title"].as_str().unwrap_or("Untitled").to_string();
    let uploader = data["user"]["username"]
        .as_str()
        .unwrap_or("Unknown Artist")
        .to_string();
    let pub_artist = data["publisher_metadata"]["artist"].as_str();
    let (artist, title) =
        parse_artist_and_title(&raw_title, &uploader, pub_artist, smart_artist_split);

    let album = playlist_title
        .map(|s| s.to_string())
        .or_else(|| {
            data["publisher_metadata"]["album_title"]
                .as_str()
                .filter(|s| !s.trim().is_empty())
                .map(|s| s.to_string())
        })
        .or_else(|| Some(title.clone()));

    let genre = data["genre"]
        .as_str()
        .filter(|s| !s.trim().is_empty())
        .map(|s| s.to_string());

    let year = data["release_date"]
        .as_str()
        .or_else(|| data["display_date"].as_str())
        .or_else(|| data["created_at"].as_str())
        .and_then(|d| d.get(0..4))
        .and_then(|y| y.parse::<u32>().ok());

    let duration_ms = data["duration"].as_u64().unwrap_or(0);
    let playback_count = data["playback_count"].as_u64();
    let permalink_url = data["permalink_url"].as_str().unwrap_or("").to_string();

    let raw_art = data["artwork_url"]
        .as_str()
        .or_else(|| data["user"]["avatar_url"].as_str());
    let artwork_url = upgrade_artwork_url(raw_art);
    let artwork_url_hi_res = original_artwork_url(raw_art);
    let waveform_url = data["waveform_url"].as_str().map(|s| s.to_string());

    let streams = extract_and_rank_streams(data);
    let best_stream = streams.first().cloned();
    // Filename uses only the track title (without SoundCloud uploader/artist prefix)
    let suggested_filename = sanitize_filename(&title);

    TrackInfo {
        id,
        title,
        raw_title,
        artist,
        uploader,
        album,
        genre,
        year,
        duration_ms,
        playback_count,
        permalink_url,
        artwork_url,
        artwork_url_hi_res,
        waveform_url,
        track_number,
        track_total,
        best_stream,
        streams,
        duplicate_status: DuplicateStatus::None,
        suggested_filename,
        bpm: None,
        initial_key: None,
        source_url: None,
    }
}

/// Extract all available streams for a track and sort from highest quality to lowest.
pub fn extract_and_rank_streams(data: &Value) -> Vec<StreamCandidate> {
    let mut candidates: Vec<(u32, StreamCandidate)> = Vec::new();
    let id = data["id"].as_u64().unwrap_or(0);

    // 1. Original artist-provided download file (WAV/FLAC/MP3 320 etc.)
    let downloadable = data["downloadable"].as_bool().unwrap_or(false);
    let has_downloads_left = data["has_downloads_left"].as_bool().unwrap_or(false);
    if downloadable && has_downloads_left && id > 0 {
        candidates.push((
            1000,
            StreamCandidate {
                kind: StreamKind::Original,
                protocol: StreamProtocol::Progressive,
                codec: StreamCodec::Original,
                bitrate_kbps: 1411,
                url: format!("https://api-v2.soundcloud.com/tracks/{}/download", id),
                badge: "ORIGINAL".into(),
                is_original_download: true,
            },
        ));
    }

    // 2. Transcodings
    let track_auth = data["track_authorization"]
        .as_str()
        .filter(|s| !s.trim().is_empty());

    if let Some(transcodings) = data["media"]["transcodings"].as_array() {
        for tc in transcodings {
            // Skip preview-only snippets if snipped
            if tc["snipped"].as_bool().unwrap_or(false) {
                continue;
            }
            let Some(raw_url) = tc["url"].as_str() else { continue };
            let url = if let Some(auth) = track_auth {
                let sep = if raw_url.contains('?') { '&' } else { '?' };
                format!(
                    "{}{}track_authorization={}",
                    raw_url,
                    sep,
                    url::form_urlencoded::byte_serialize(auth.as_bytes()).collect::<String>()
                )
            } else {
                raw_url.to_string()
            };
            let preset = tc["preset"].as_str().unwrap_or("").to_lowercase();
            let protocol_str = tc["format"]["protocol"].as_str().unwrap_or("").to_lowercase();
            let mime = tc["format"]["mime_type"].as_str().unwrap_or("").to_lowercase();

            // Skip encrypted HLS (DRM)
            if protocol_str.contains("encrypted") {
                continue;
            }

            let protocol = if protocol_str == "progressive" {
                StreamProtocol::Progressive
            } else if protocol_str == "hls" {
                StreamProtocol::Hls
            } else {
                continue;
            };

            let (score, codec, bitrate, badge): (u32, StreamCodec, u32, String) =
                if preset.contains("aac_256") || (mime.contains("mp4") && preset.contains("256")) {
                    (
                        900 + if protocol == StreamProtocol::Progressive { 10 } else { 0 },
                        StreamCodec::Aac,
                        256,
                        "AAC 256k".into(),
                    )
                } else if preset.contains("aac_160") || (mime.contains("mp4") && preset.contains("160")) {
                    (
                        750 + if protocol == StreamProtocol::Progressive { 10 } else { 0 },
                        StreamCodec::Aac,
                        160,
                        "AAC 160k".into(),
                    )
                } else if preset.contains("aac") || mime.contains("mp4") || mime.contains("aac") {
                    let br = extract_preset_bitrate(&preset).unwrap_or(96);
                    (
                        610 + br + if protocol == StreamProtocol::Progressive { 10 } else { 0 },
                        StreamCodec::Aac,
                        br,
                        format!("AAC {}k", br),
                    )
                } else if preset.contains("mp3") || mime.contains("mpeg") {
                    (
                        600 + if protocol == StreamProtocol::Progressive { 15 } else { 0 },
                        StreamCodec::Mp3,
                        128,
                        "MP3 128k".into(),
                    )
                } else if preset.contains("opus") || mime.contains("opus") || mime.contains("ogg") {
                    (550, StreamCodec::Opus, 64, "OPUS 64k".into())
                } else {
                    continue;
                };

            candidates.push((
                score,
                StreamCandidate {
                    kind: StreamKind::Transcoding,
                    protocol,
                    codec,
                    bitrate_kbps: bitrate,
                    url,
                    badge,
                    is_original_download: false,
                },
            ));
        }
    }

    candidates.sort_by_key(|(score, _)| std::cmp::Reverse(*score));
    candidates.into_iter().map(|(_, c)| c).collect()
}

fn extract_preset_bitrate(preset: &str) -> Option<u32> {
    static BITRATE: std::sync::LazyLock<regex::Regex> = std::sync::LazyLock::new(|| regex::Regex::new(r"(\d{2,3})k").unwrap());
    BITRATE
        .captures(preset)
        .and_then(|c| c.get(1))
        .and_then(|m| m.as_str().parse::<u32>().ok())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[tokio::test]
    async fn test_requests_refused_together_share_one_new_client_id() {
        let client = SoundCloudClient::new(Some("new".into()), String::new());
        // Another request has already replaced "old", so nothing is loaded and "new" stays
        assert_eq!(client.replace_client_id("old").await.unwrap(), "new");
        assert_eq!(client.get_client_id().await.unwrap(), "new");
    }

    #[test]
    fn test_smart_artist_split() {
        let (a, t) = parse_artist_and_title("Fred again.. - Delilah (pull me out of this)", "RepostChannel", None, true);
        assert_eq!(a, "Fred again..");
        assert_eq!(t, "Delilah (pull me out of this)");

        let (a2, t2) = parse_artist_and_title("Delilah", "Fred again..", Some("Fred again.."), true);
        assert_eq!(a2, "Fred again..");
        assert_eq!(t2, "Delilah");
    }

    #[test]
    fn test_sanitize_filename() {
        assert_eq!(sanitize_filename("Artist: Track? <2026> / Remix..."), "Artist_ Track_ _2026_ _ Remix");
        assert_eq!(sanitize_filename("Track. ."), "Track");
        assert_eq!(sanitize_filename("CON.1"), "_CON.1");
        assert_eq!(sanitize_filename("nul.remix"), "_nul.remix");
        assert_eq!(sanitize_filename("   ...  "), "track");
        // 220-char name with dots right at the 180-char boundary
        let long_name = format!("{}....{}", "a".repeat(178), "b".repeat(40));
        let sanitized_long = sanitize_filename(&long_name);
        assert!(sanitized_long.chars().count() <= 180);
        assert!(!sanitized_long.ends_with('.'));
        assert!(!sanitized_long.ends_with(' '));
        // Polish diacritics & emoji preserved cleanly on UTF-8 char boundary
        assert_eq!(sanitize_filename("Żółć — Łódź 🎵"), "Żółć — Łódź 🎵");
    }

    #[test]
    fn test_stream_ranking_prefers_original_then_aac256_then_mp3_progressive() {
        let data = json!({
            "id": 12345,
            "downloadable": true,
            "has_downloads_left": true,
            "media": {
                "transcodings": [
                    {
                        "url": "https://api-v2.soundcloud.com/media/opus",
                        "preset": "opus_0_0",
                        "format": { "protocol": "hls", "mime_type": "audio/ogg; codecs=\"opus\"" }
                    },
                    {
                        "url": "https://api-v2.soundcloud.com/media/mp3_prog",
                        "preset": "mp3_1_0",
                        "format": { "protocol": "progressive", "mime_type": "audio/mpeg" }
                    },
                    {
                        "url": "https://api-v2.soundcloud.com/media/aac256",
                        "preset": "aac_256k",
                        "format": { "protocol": "hls", "mime_type": "audio/mp4; codecs=\"mp4a.40.2\"" }
                    }
                ]
            }
        });
        let ranked = extract_and_rank_streams(&data);
        assert_eq!(ranked.len(), 4);
        assert_eq!(ranked[0].badge, "ORIGINAL");
        assert_eq!(ranked[1].badge, "AAC 256k");
        assert_eq!(ranked[2].badge, "MP3 128k");
        assert_eq!(ranked[3].badge, "OPUS 64k");
    }
}
