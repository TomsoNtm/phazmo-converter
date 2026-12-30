use futures_util::stream::{self, StreamExt};
use regex::Regex;
use reqwest::Client;
use thiserror::Error;

#[derive(Debug, Error)]
pub enum ClientIdError {
    #[error("HTTP error while fetching SoundCloud client_id: {0}")]
    Http(#[from] reqwest::Error),
    #[error("Could not extract a valid SoundCloud client_id from web assets")]
    NotFound,
}

const USER_AGENT: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

/// Validate whether a cached client_id still works against SoundCloud API v2.
pub async fn validate_client_id(http: &Client, client_id: &str) -> bool {
    let url = format!(
        "https://api-v2.soundcloud.com/resolve?url=https://soundcloud.com/soundcloud&client_id={}",
        client_id
    );
    match http
        .get(&url)
        .header("User-Agent", USER_AGENT)
        .send()
        .await
    {
        Ok(resp) => resp.status().is_success(),
        Err(_) => false,
    }
}

/// Scrape a fresh SoundCloud API v2 client_id from SoundCloud's public web bundles.
pub async fn fetch_fresh_client_id(http: &Client) -> Result<String, ClientIdError> {
    let html = http
        .get("https://soundcloud.com")
        .header("User-Agent", USER_AGENT)
        .send()
        .await?
        .text()
        .await?;

    let script_re = Regex::new(r#"src="(https://a-v2\.sndcdn\.com/assets/[^"]+\.js)""#).unwrap();
    let mut script_urls: Vec<String> = script_re
        .captures_iter(&html)
        .filter_map(|c| c.get(1).map(|m| m.as_str().to_string()))
        .collect();

    // The client_id usually lives in one of the last bundles — reverse to find it faster.
    script_urls.reverse();

    let id_re = Regex::new(r#"client_id\s*[:=]\s*["']([a-zA-Z0-9]{32})["']"#).unwrap();

    // Fetch bundles concurrently (up to 6 at a time); returning drops the downloads that are still running
    let mut results = stream::iter(script_urls)
        .map(|url| {
            let client = http.clone();
            let re = id_re.clone();
            async move {
                let text = client
                    .get(&url)
                    .header("User-Agent", USER_AGENT)
                    .send()
                    .await
                    .ok()?
                    .text()
                    .await
                    .ok()?;
                re.captures(&text)
                    .and_then(|c| c.get(1))
                    .map(|m| m.as_str().to_string())
            }
        })
        .buffer_unordered(6);

    while let Some(candidate) = results.next().await {
        let Some(candidate) = candidate else { continue };
        if validate_client_id(http, &candidate).await {
            return Ok(candidate);
        }
    }

    Err(ClientIdError::NotFound)
}
