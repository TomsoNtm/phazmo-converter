use sounddrop_lib::soundcloud::api::SoundCloudClient;

#[tokio::test]
#[ignore]
async fn live_client_id_and_resolve() {
    let client = SoundCloudClient::new(None, String::new());
    let cid = client
        .get_client_id()
        .await
        .expect("Failed to scrape live SoundCloud client_id");
    assert_eq!(cid.len(), 32, "Expected 32-char SoundCloud client_id");
    println!("Live client_id obtained: {}...", &cid[..6]);

    // Resolve SoundCloud's own official profile/tracks
    let res = client
        .resolve("https://soundcloud.com/soundcloud", true)
        .await
        .expect("Failed to resolve SoundCloud profile");
    println!(
        "Resolved {} ({}) with {} tracks",
        res.title,
        res.kind,
        res.tracks.len()
    );
    if let Some(first) = res.tracks.first() {
        println!(
            "First track: {} - {} | best stream: {:?}",
            first.artist,
            first.title,
            first.best_stream.as_ref().map(|s| &s.badge)
        );
        assert!(!first.streams.is_empty(), "Expected at least one audio stream");
        let best = first.best_stream.as_ref().unwrap();
        let media_url = client
            .resolve_media_url(&best.url)
            .await
            .expect("Failed to resolve signed media URL with track_authorization");
        assert!(media_url.starts_with("https://"), "Expected signed CDN URL");
        println!("Resolved CDN media URL OK ({} chars)", media_url.len());
    }

    // Also verify the exact track reported by the user
    let user_track = client
        .resolve("https://soundcloud.com/kanciarz233/mlody-west-co-noc-crush-2", true)
        .await
        .expect("Failed to resolve user track");
    let t = &user_track.tracks[0];
    println!(
        "User track parsed: artist='{}', title='{}', filename='{}', stream={:?}",
        t.artist,
        t.title,
        t.suggested_filename,
        t.best_stream.as_ref().map(|s| &s.badge)
    );
    let mut any_ok = false;
    for s in &t.streams {
        match client.resolve_media_url(&s.url).await {
            Ok(media_url) => {
                println!(
                    "  [OK] {:?} {:?} {} -> {}...",
                    s.protocol,
                    s.codec,
                    s.badge,
                    &media_url[..media_url.len().min(80)]
                );
                any_ok = true;
            }
            Err(e) => {
                println!("  [ERR] {:?} {:?} {} -> {}", s.protocol, s.codec, s.badge, e);
            }
        }
    }
    assert!(any_ok, "Expected at least one working stream for user track");
}
