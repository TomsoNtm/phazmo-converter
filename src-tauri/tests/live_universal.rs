use reqwest::Client;
use serde_json::json;
use sounddrop_lib::universal::ytdlp::{
    download_with_ytdlp, extract_primary_artist, resolve_universal, resolve_ytmatch_url,
    score_yt_music_candidate,
};
use std::sync::{atomic::AtomicBool, Arc};

#[test]
fn test_yt_music_scorer_prefers_official_over_wrong_reupload_and_slowed() {
    let wrong_reupload = json!({
        "title": "Nie Jestes Nim",
        "uploader": "13kJohny",
        "duration": 139.0,
        "view_count": 617
    });
    let slowed = json!({
        "title": "Ogryzek - Nie Jestes Nim (slowed + reverb)",
        "uploader": "RandomEdits",
        "duration": 128.0,
        "view_count": 50000
    });
    let official = json!({
        "title": "Nie Jestes Nim",
        "uploader": "Ogryzek",
        "duration": 105.0,
        "view_count": 33177
    });

    let s_wrong = score_yt_music_candidate(&wrong_reupload, "Ogryzek, gustaw muszla", "Nie Jestes Nim", Some(104.0));
    let s_slowed = score_yt_music_candidate(&slowed, "Ogryzek, gustaw muszla", "Nie Jestes Nim", Some(104.0));
    let s_official = score_yt_music_candidate(&official, "Ogryzek, gustaw muszla", "Nie Jestes Nim", Some(104.0));

    assert!(s_official > s_wrong + 200);
    assert!(s_official > s_slowed + 200);
}

#[test]
fn test_primary_artist_and_soundcloud_30s_preview_rejection() {
    assert_eq!(
        extract_primary_artist("ak47liltwan, gustaw muszla, benzoplaymaker"),
        "ak47liltwan"
    );
    let sc_preview_30s = json!({
        "title": "nie ucz ojca dzieci robić",
        "uploader": "ak47liltwan",
        "duration": 30.0
    });
    let sc_full = json!({
        "title": "ak47liltwan, gustaw muszla - nie ucz ojca dzieci robić",
        "uploader": "Huraganek",
        "duration": 107.18
    });
    let s_prev = score_yt_music_candidate(
        &sc_preview_30s,
        "ak47liltwan, gustaw muszla, benzoplaymaker",
        "nie ucz ojca dzieci robić",
        Some(107.0),
    );
    let s_full = score_yt_music_candidate(
        &sc_full,
        "ak47liltwan, gustaw muszla, benzoplaymaker",
        "nie ucz ojca dzieci robić",
        Some(107.0),
    );
    assert!(s_full > s_prev + 150, "Full SC track ({}) must beat 30s Go+ preview ({})", s_full, s_prev);
}

#[test]
fn test_art_track_beats_official_music_video() {
    let music_video = json!({
        "title": "ak47liltwan x gustaw muszla x brokos - MANEKIN (official video)",
        "uploader": "ak47liltwan ",
        "duration": 89.0,
        "view_count": 250000
    });
    let art_track = json!({
        "title": "manekin",
        "uploader": "ak47liltwan ",
        "duration": 89.0,
        "view_count": 40000
    });
    let s_mv = score_yt_music_candidate(
        &music_video,
        "ak47liltwan, gustaw muszla, Brokos",
        "manekin",
        Some(88.4),
    );
    let s_art = score_yt_music_candidate(
        &art_track,
        "ak47liltwan, gustaw muszla, Brokos",
        "manekin",
        Some(88.4),
    );
    assert!(s_art > s_mv, "Clean Art Track ({}) must beat official video ({})", s_art, s_mv);
}

#[test]
fn test_rejects_vixa_mashup_and_remixes_for_co_co_co() {
    let vixa_mash = json!({
        "title": "WŁODAR x BASSPUMP - CO! CO! CO! ALE TO VIXA (DJ KAMSU MASH)",
        "uploader": "DJ KAMSU",
        "duration": 125.0,
        "view_count": 15000
    });
    let remix = json!({
        "title": "WŁODAR - CO! CO! CO! (ORZ3U REMIX)",
        "uploader": "ORZ3U",
        "duration": 141.0,
        "view_count": 20000
    });
    let real_sc = json!({
        "title": "WŁODAR - CO! CO! CO! (prod. PEDRO)",
        "uploader": "Mixer Dudi",
        "duration": 125.9
    });
    let s_vixa = score_yt_music_candidate(&vixa_mash, "WŁODAR, Pedro", "CO! CO! CO!", Some(120.0));
    let s_remix = score_yt_music_candidate(&remix, "WŁODAR, Pedro", "CO! CO! CO!", Some(120.0));
    let s_real = score_yt_music_candidate(&real_sc, "WŁODAR, Pedro", "CO! CO! CO!", Some(120.0));

    assert!(s_vixa < 40, "Vixa mashup must be rejected, got {}", s_vixa);
    assert!(s_remix < 40, "Remix must be rejected, got {}", s_remix);
    assert!(s_real >= 100, "Real CO! CO! CO! upload must pass, got {}", s_real);
}

#[tokio::test]
#[ignore]
async fn live_regression_spotify_instant_track_and_album() {
    let http = Client::new();

    // 1. Single track must resolve in < 1.5s via embed + match official Ogryzek on lazy resolve
    let t0 = std::time::Instant::now();
    let res = resolve_universal(
        &http,
        None, "https://open.spotify.com/intl-pl/track/4s402UuUcXEjnXDsQcQVNH?si=1ab3a7fe9af247f7",
        true,
    )
    .await
    .expect("Spotify single track must resolve");
    println!("Spotify track resolved in {:.2}s: {} — {}", t0.elapsed().as_secs_f32(), res.artist, res.title);
    assert_eq!(res.kind, "track");
    let track = &res.tracks[0];
    assert!(track.title.to_lowercase().contains("nie jestes nim"));
    let spec = track
        .best_stream
        .as_ref()
        .unwrap()
        .url
        .strip_prefix("ytmatch::")
        .expect("Expected lazy ytmatch:: stream");
    let matched_url = resolve_ytmatch_url(&http, None, spec, &[])
        .await
        .expect("Expected strict YT match")
        .url;
    println!("Lazy YT match resolved to: {}", matched_url);
    assert!(matched_url.contains("xnM1N8L4lgc"), "Must match official Ogryzek upload xnM1N8L4lgc, got {}", matched_url);

    // 2. Regression: 3-artist Spotify collab ("nie ucz ojca dzieci robić") that previously returned 0 YT results
    let collab = resolve_universal(
        &http,
        None, "https://open.spotify.com/intl-pl/track/1o88SkWo3YHpCQMpudajEz?si=c2e8a9b8ec864867",
        true,
    )
    .await
    .expect("3-artist Spotify collab must resolve");
    let c_spec = collab.tracks[0]
        .best_stream
        .as_ref()
        .unwrap()
        .url
        .strip_prefix("ytmatch::")
        .expect("Expected lazy ytmatch:: stream");
    let c_url = resolve_ytmatch_url(&http, None, c_spec, &[])
        .await
        .expect("3-artist collab must resolve via primary-artist / SoundCloud cascade")
        .url;
    println!("3-artist collab resolved to: {}", c_url);
    assert!(
        c_url.contains("Oc16WH6FIss") || c_url.contains("soundcloud.com/"),
        "Expected official YT Oc16WH6FIss or SoundCloud backup, got {}",
        c_url
    );

    // 3. Regression: "Jedna Karta" previously failed with YouTube HTTP 403 Forbidden without JS runtime
    let jk = resolve_universal(
        &http,
        None, "https://open.spotify.com/intl-pl/track/38xHdn2qcCBkfNt0e0dZqs?si=bfb7b4aa65064025",
        true,
    )
    .await
    .expect("Jedna Karta Spotify track must resolve");
    let jk_spec = jk.tracks[0]
        .best_stream
        .as_ref()
        .unwrap()
        .url
        .strip_prefix("ytmatch::")
        .expect("Expected lazy ytmatch:: stream");
    let jk_url = resolve_ytmatch_url(&http, None, jk_spec, &[])
        .await
        .expect("Jedna Karta must match YT")
        .url;
    let tmp_dir = tempfile::tempdir().unwrap();
    let tmp_out = tmp_dir.path().join("jedna_karta.raw");
    download_with_ytdlp(&http, &jk_url, &tmp_out, false, None, Arc::new(AtomicBool::new(false)), |_, _| {})
        .await
        .expect("Jedna Karta download must succeed without HTTP 403");
    let sz = std::fs::metadata(&tmp_out).unwrap().len();
    println!("Jedna Karta downloaded cleanly ({} bytes) from {}", sz, jk_url);
    assert!(sz > 100_000, "Downloaded audio too small: {} bytes", sz);

    // 4. Regression: CO! CO! CO! (auto-translated on YT to WHAT! WHAT! WHAT!) must match YT Music Song -Y_r2vZZNtE!
    let coco = resolve_universal(
        &http,
        None, "https://open.spotify.com/intl-pl/track/3Ww6Yj4BpHXIw7NXYb8bge?si=f892a13ffe13465b",
        true,
    )
    .await
    .expect("CO! CO! CO! Spotify track must resolve");
    let coco_spec = coco.tracks[0]
        .best_stream
        .as_ref()
        .unwrap()
        .url
        .strip_prefix("ytmatch::")
        .expect("Expected lazy ytmatch:: stream");
    let coco_url = resolve_ytmatch_url(&http, None, coco_spec, &[])
        .await
        .expect("CO! CO! CO! must match YT Music Song")
        .url;
    println!("CO! CO! CO! matched YT Music Song: {}", coco_url);
    assert!(
        coco_url.contains("-Y_r2vZZNtE"),
        "Must match official YT Music Song -Y_r2vZZNtE, got {}",
        coco_url
    );

    // 5. Full Spotify album must resolve all 14 tracks instantly!
    let t1 = std::time::Instant::now();
    let alb = resolve_universal(
        &http,
        None, "https://open.spotify.com/album/4yP0hdKOZPNshxUOjY0cZj",
        true,
    )
    .await
    .expect("Spotify album must resolve");
    println!("Spotify album '{}' ({} tracks) resolved in {:.2}s", alb.title, alb.tracks.len(), t1.elapsed().as_secs_f32());
    assert_eq!(alb.kind, "playlist");
    assert_eq!(alb.tracks.len(), 14);
}

/// The fast way has to give the same track as yt-dlp. `cargo test --test live_universal -- --ignored same_track --nocapture`
#[tokio::test]
#[ignore]
async fn test_live_fast_youtube_link_gives_the_same_track_as_ytdlp() {
    let (http, daemon) = (Client::new(), sounddrop_lib::universal::daemon::WarmYtDlpDaemon::new());
    daemon.arch6.prewarm(&http).await;
    for link in [
        "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
        "https://music.youtube.com/watch?v=4D7u5KF7SP8",
        "https://youtu.be/g2DE56UK1QI?si=abc",
        "https://www.youtube.com/shorts/rArpPMQQ9SI",
        "https://www.youtube.com/watch?v=9bZkp7q19f0&t=10s",
        "https://www.youtube.com/watch?v=jNQXAC9IVRw",
    ] {
        let started = std::time::Instant::now();
        assert!(daemon.arch6.describe_video(&http, link).await.is_ok(), "{link}");
        println!("{link}: {} ms", started.elapsed().as_millis());
        let tracks = futures_util::future::join_all([Some(&daemon), None].map(|daemon| resolve_universal(&http, daemon, link, true))).await;
        let [fast, slow] = [0, 1].map(|i| {
            let mut list = serde_json::to_value(tracks[i].as_ref().unwrap()).unwrap();
            let track = &mut list["tracks"][0];
            // Counted on, and the same picture as JPEG or WebP
            track["playbackCount"].take();
            for key in ["artworkUrl", "artworkUrlHiRes"] {
                track[key] = json!(track[key].as_str().unwrap().replace("vi_webp", "vi").replace(".webp", ".jpg"));
            }
            list["artworkUrl"].take();
            list
        });
        assert_eq!(fast, slow, "{link}");
    }
}
