//! Songs behind Apple Music, Deezer and Tidal links, and the details that yt-dlp leaves out of Bandcamp albums.

use super::ytdlp::catalog_track;
use crate::models::{ResolveResult, TrackInfo};
use regex::Regex;
use reqwest::Client;
use serde_json::Value;
use std::time::Duration;

const TIMEOUT: Duration = Duration::from_secs(10);
const ONLY_SONGS: &str =
    "Only single songs work from Apple Music, Deezer and Tidal. For an album or a playlist use a Spotify or YouTube link.";
const NOT_FOUND: &str = "This song was not found. Check that the link is public.";

#[derive(Debug, Clone, Copy, PartialEq)]
enum Service {
    Apple,
    Deezer,
    Tidal,
}

fn service_of(link: &str) -> Option<Service> {
    let host = url::Url::parse(link.trim()).ok()?.host_str()?.to_lowercase();
    [("music.apple.com", Service::Apple), ("deezer.com", Service::Deezer), ("tidal.com", Service::Tidal)]
        .into_iter()
        .find(|(site, _)| host == *site || host.ends_with(&format!(".{site}")))
        .map(|(_, service)| service)
}

pub fn is_link(link: &str) -> bool {
    service_of(link).is_some()
}

/// Number of the song in a link. `None` for albums, playlists and shortened links.
fn song_id(service: Service, link: &str) -> Option<String> {
    let link = url::Url::parse(link.trim()).ok()?;
    let segments: Vec<&str> = link.path_segments()?.filter(|s| !s.is_empty()).collect();
    let after = |name: &str| segments.iter().position(|s| *s == name).map(|i| &segments[i + 1..]).unwrap_or_default();
    let id = match service {
        // An album link with ?i= is the link of one song
        Service::Apple => link.query_pairs().find(|(k, _)| k == "i").map(|(_, v)| v.into_owned())
            .or_else(|| after("song").last().map(|s| s.to_string())),
        Service::Deezer | Service::Tidal => after("track").first().map(|s| s.to_string()),
    }?;
    (!id.is_empty() && id.chars().all(|c| c.is_ascii_digit())).then_some(id)
}

pub async fn resolve(http: &Client, link: &str) -> Result<ResolveResult, String> {
    let service = service_of(link).ok_or(NOT_FOUND)?;
    let mut link = link.trim().to_string();
    let mut id = song_id(service, &link);
    if id.is_none() && service == Service::Deezer {
        // Shared from the phone: link.deezer.com/s/...
        let page = http.get(&link).timeout(TIMEOUT).send().await.map_err(|e| format!("Could not open this link: {e}"))?;
        link = page.url().to_string();
        id = song_id(service, &link);
    }
    let id = id.ok_or(ONLY_SONGS)?;
    let get = |address: String| async move {
        // Without a browser's name the pages come with their details inside
        let answer = http.get(&address).header("User-Agent", "curl/8.0").timeout(TIMEOUT).send().await;
        let answer = answer.and_then(|r| r.error_for_status()).map_err(|e| format!("Could not read this link: {e}"))?;
        answer.text().await.map_err(|e| format!("Could not read this link: {e}"))
    };
    let json = |text: String| serde_json::from_str::<Value>(&text).unwrap_or_default();
    let track = match service {
        Service::Apple => {
            // Some songs are sold in some countries only
            let country = url::Url::parse(&link).ok()
                .and_then(|l| l.path_segments()?.next().filter(|s| s.len() == 2).map(str::to_string))
                .unwrap_or_else(|| "us".into());
            apple_song(&json(get(format!("https://itunes.apple.com/lookup?id={id}&country={country}")).await?))
        }
        Service::Deezer => deezer_song(&json(get(format!("https://api.deezer.com/track/{id}")).await?)),
        Service::Tidal => tidal_song(&get(format!("https://tidal.com/track/{id}")).await?),
    };
    let track = TrackInfo { permalink_url: link.clone(), ..track.ok_or(NOT_FOUND)? };
    Ok(ResolveResult {
        kind: "track".into(),
        title: track.title.clone(),
        artist: track.artist.clone(),
        artwork_url: track.artwork_url.clone(),
        permalink_url: link,
        tracks: vec![track],
        duplicate_count: 0,
        missing_count: 0,
    })
}

fn text(v: &Value) -> Option<String> {
    v.as_str().map(str::trim).filter(|s| !s.is_empty()).map(str::to_string)
}

/// First four digits in a row: "2001-03-12", "17 May 2019 14:55:46 GMT".
fn year(v: &Value) -> Option<u32> {
    v.as_str()?.split(|c: char| !c.is_ascii_digit()).find(|part| part.len() == 4)?.parse().ok()
}

fn number(v: &Value) -> Option<u32> {
    v.as_u64().map(|n| n as u32).filter(|n| *n > 0)
}

fn apple_song(answer: &Value) -> Option<TrackInfo> {
    let song = answer["results"].as_array()?.iter().find(|r| r["kind"] == "song")?;
    let cover = |side: u32| text(&song["artworkUrl100"]).map(|u| u.replace("100x100bb", &format!("{side}x{side}bb")));
    let (title, artist) = (text(&song["trackName"])?, text(&song["artistName"])?);
    Some(TrackInfo {
        album: text(&song["collectionName"]).or_else(|| Some(title.clone())),
        genre: text(&song["primaryGenreName"]),
        year: year(&song["releaseDate"]),
        track_number: number(&song["trackNumber"]),
        track_total: number(&song["trackCount"]),
        artwork_url: cover(300),
        artwork_url_hi_res: cover(640),
        ..catalog_track(&format!("apple:{}", song["trackId"]), &title, &artist, song["trackTimeMillis"].as_u64().unwrap_or(0))
    })
}

fn deezer_song(song: &Value) -> Option<TrackInfo> {
    let title = text(&song["title"])?;
    let names: Vec<String> = song["contributors"].as_array().into_iter().flatten().filter_map(|a| text(&a["name"])).collect();
    let artist = if names.is_empty() { text(&song["artist"]["name"])? } else { names.join(", ") };
    let cover = |size: &str| text(&song["album"][size]);
    Some(TrackInfo {
        album: text(&song["album"]["title"]).or_else(|| Some(title.clone())),
        year: year(&song["release_date"]),
        track_number: number(&song["track_position"]),
        artwork_url: cover("cover_medium"),
        artwork_url_hi_res: cover("cover_xl").or_else(|| cover("cover_big")),
        ..catalog_track(&format!("deezer:{}", song["id"]), &title, &artist, song["duration"].as_u64().unwrap_or(0) * 1000)
    })
}

fn tidal_song(html: &str) -> Option<TrackInfo> {
    let song = linked_data(html).into_iter().find(|d| d["@type"] == "MusicRecording")?;
    let title = text(&song["name"])?;
    let artists: Vec<String> = match &song["byArtist"] {
        Value::Array(list) => list.iter().filter_map(|a| text(&a["name"])).collect(),
        one => text(&one["name"]).into_iter().collect(),
    };
    let released = super::ytdlp::extract_meta_tag(html, "music:release_date").map(Value::from);
    Some(TrackInfo {
        album: text(&song["inAlbum"]["name"]).or_else(|| Some(title.clone())),
        year: released.as_ref().and_then(year),
        artwork_url: text(&song["image"]),
        artwork_url_hi_res: text(&song["image"]),
        ..catalog_track(
            &format!("tidal:{}", song["url"]),
            &title,
            &Some(artists.join(", ")).filter(|a| !a.is_empty())?,
            seconds(&song["duration"]).map_or(0, |s| (s * 1000.0) as u64),
        )
    })
}

/// The schema.org descriptions inside a page.
fn linked_data(html: &str) -> Vec<Value> {
    let Ok(re) = Regex::new(r#"(?s)<script[^>]*application/ld\+json[^>]*>(.*?)</script>"#) else { return vec![] };
    re.captures_iter(html).filter_map(|c| serde_json::from_str(c[1].trim()).ok()).collect()
}

/// Length written as "PT6M10S" or "P00H03M25S".
fn seconds(v: &Value) -> Option<f64> {
    let re = Regex::new(r"^P(?:\d+D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?$").ok()?;
    let found = re.captures(v.as_str()?)?;
    let part = |i: usize| found.get(i).and_then(|m| m.as_str().parse::<f64>().ok()).unwrap_or(0.0);
    Some(part(1) * 3600.0 + part(2) * 60.0 + part(3)).filter(|s| *s > 0.0)
}

/// yt-dlp lists only the names and links of an album. Its page also has the artist, cover, year and lengths.
pub async fn complete_bandcamp_album(http: &Client, link: &str, album: &mut Value) {
    let page = async { http.get(link).timeout(TIMEOUT).send().await?.text().await };
    if let Ok(html) = page.await {
        add_bandcamp_details(&html, album);
    }
}

fn add_bandcamp_details(html: &str, album: &mut Value) {
    let Some(page) = linked_data(html).into_iter().find(|d| d["@type"] == "MusicAlbum") else { return };
    let image = &page["image"];
    let cover = text(image).or_else(|| text(&image[0])).or_else(|| text(&page["albumRelease"][0]["image"][0]));
    let artist = text(&page["byArtist"]["name"]);
    let released = year(&page["datePublished"]);
    let songs: Vec<&Value> = page["track"]["itemListElement"].as_array().into_iter().flatten().map(|e| &e["item"]).collect();
    if let Some(entries) = album["entries"].as_array_mut() {
        for entry in entries.iter_mut().filter(|e| e.is_object()) {
            let song = songs.iter().find(|s| s["@id"].is_string() && s["@id"] == entry["url"]);
            // On a compilation every song has its own artist
            if let Some(own) = song.and_then(|s| text(&s["byArtist"]["name"])) {
                entry["artist"] = own.into();
            }
            entry["duration"] = song.and_then(|s| seconds(&s["duration"])).into();
            entry["uploader"] = artist.clone().into();
            entry["thumbnail"] = cover.clone().into();
            entry["release_year"] = released.into();
        }
    }
    album["uploader"] = artist.into();
    album["thumbnail"] = cover.into();
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn song_links_are_told_from_albums_and_other_sites() {
        let id = |link: &str| service_of(link).and_then(|s| song_id(s, link));
        for (link, want) in [
            ("https://music.apple.com/us/album/never-gonna-give-you-up/1559885420?i=1559885421", Some("1559885421")),
            ("https://music.apple.com/us/song/never-gonna-give-you-up/1559885421", Some("1559885421")),
            ("https://music.apple.com/us/album/whenever-you-need-somebody/1559885420", None),
            ("https://www.deezer.com/pl/track/3135556?utm_source=deezer", Some("3135556")),
            ("https://www.deezer.com/album/302127", None),
            ("https://link.deezer.com/s/abc", None),
            ("https://listen.tidal.com/track/211822900/u", Some("211822900")),
            ("https://tidal.com/browse/playlist/1", None),
        ] {
            assert!(is_link(link), "{link}");
            assert_eq!(id(link).as_deref(), want, "{link}");
        }
        assert!(!is_link("https://nottidal.com/track/1") && !is_link("https://open.spotify.com/track/1"));
    }

    #[test]
    fn apple_and_deezer_answers_become_tracks() {
        let track = apple_song(&json!({ "results": [{
            "kind": "song", "trackId": 1559885421, "artistName": "Rick Astley", "trackName": "Never Gonna Give You Up",
            "collectionName": "Whenever You Need Somebody", "releaseDate": "1987-07-27T07:00:00Z", "trackTimeMillis": 213573,
            "trackNumber": 1, "trackCount": 10, "artworkUrl100": "https://x/100x100bb.jpg", "primaryGenreName": "Pop" }] })).unwrap();
        assert_eq!((track.title.as_str(), track.artist.as_str()), ("Never Gonna Give You Up", "Rick Astley"));
        assert_eq!((track.album.as_deref(), track.year), (Some("Whenever You Need Somebody"), Some(1987)));
        assert_eq!(track.artwork_url_hi_res.as_deref(), Some("https://x/640x640bb.jpg"));
        assert_eq!(track.best_stream.unwrap().url, "ytmatch::Rick Astley|||Never Gonna Give You Up|||214");
        assert!(apple_song(&json!({ "resultCount": 0, "results": [] })).is_none());

        let track = deezer_song(&json!({ "id": 3135556, "title": "Harder", "duration": 226, "release_date": "2001-03-12",
            "contributors": [{ "name": "Daft Punk" }], "album": { "title": "Discovery" } })).unwrap();
        assert_eq!((track.artist.as_str(), track.album.as_deref(), track.year, track.duration_ms), ("Daft Punk", Some("Discovery"), Some(2001), 226_000));
        assert!(deezer_song(&json!({ "error": { "code": 800 } })).is_none());
    }

    #[test]
    fn tidal_page_becomes_a_track() {
        let html = r#"<meta property="music:release_date" content="2013-05-20"><script type="application/ld+json">{"@type":"MusicRecording",
            "url":"https://tidal.com/track/2","byArtist":[{"name":"Daft Punk"},{"name":"Nile Rodgers"}],"duration":"PT6M10S",
            "inAlbum":{"name":"Random Access Memories"},"name":"Get Lucky"}</script><script type="application/ld+json">{"@graph":[]}</script>"#;
        let track = tidal_song(html).unwrap();
        assert_eq!((track.title.as_str(), track.artist.as_str()), ("Get Lucky", "Daft Punk, Nile Rodgers"));
        assert_eq!((track.album.as_deref(), track.year, track.duration_ms), (Some("Random Access Memories"), Some(2013), 370_000));
    }

    #[test]
    fn bandcamp_album_gets_its_artist_cover_and_lengths() {
        let html = r#"<script type="application/ld+json">{"@type":"MusicAlbum","datePublished":"17 May 2019 00:00:00 GMT",
            "image":"https://f4/a.jpg","byArtist":{"name":"Broke For Free"},"track":{"itemListElement":[
            {"item":{"@id":"https://b/track/one","duration":"P00H03M25S"}},
            {"item":{"@id":"https://b/track/two","duration":"P01H00M05S","byArtist":{"name":"Guest"}}}]}}</script>"#;
        let mut album = json!({ "entries": [{ "url": "https://b/track/one" }, { "url": "https://b/track/two" }, null] });
        add_bandcamp_details(html, &mut album);
        assert_eq!((&album["uploader"], &album["thumbnail"]), (&json!("Broke For Free"), &json!("https://f4/a.jpg")));
        let (one, two) = (&album["entries"][0], &album["entries"][1]);
        assert_eq!((&one["duration"], &one["release_year"], &one["artist"]), (&json!(205.0), &json!(2019), &Value::Null));
        assert_eq!((&two["duration"], &two["artist"]), (&json!(3605.0), &json!("Guest")));
        assert!(album["entries"][2].is_null());
    }

    #[tokio::test]
    #[ignore]
    async fn test_live_catalog_links() {
        let http = Client::new();
        for (link, artist, album) in [
            ("https://music.apple.com/us/album/never-gonna-give-you-up/1559885420?i=1559885421", "Rick Astley", "Whenever You Need Somebody"),
            ("https://www.deezer.com/track/3135556", "Daft Punk", "Discovery"),
            ("https://tidal.com/track/211822900", "Daft Punk, Pharrell Williams, Nile Rodgers", "Random Access Memories"),
        ] {
            let track = resolve(&http, link).await.unwrap().tracks.remove(0);
            println!("{} | {} | {:?} | {:?} | {} ms | {:?}", track.artist, track.title, track.album, track.year, track.duration_ms, track.artwork_url_hi_res);
            assert_eq!((track.artist.as_str(), track.album.as_deref()), (artist, Some(album)));
            assert!(track.year.is_some() && track.duration_ms > 0 && track.artwork_url_hi_res.is_some());
        }
        let album = super::super::ytdlp::resolve_universal(&http, "https://brokeforfree.bandcamp.com/album/bff", true).await.unwrap();
        println!("{} | {} | {:?} | {} {}", album.artist, album.title, album.artwork_url, album.tracks[0].artist, album.tracks[0].duration_ms);
        assert_eq!((album.artist.as_str(), album.tracks[0].artist.as_str()), ("Broke For Free", "Broke For Free"));
        assert!(album.tracks.iter().all(|t| t.duration_ms > 0 && t.artwork_url.is_some()));
    }
}
