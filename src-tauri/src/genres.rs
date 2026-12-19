//! Track genre lookup: Deezer (album genre) first, iTunes Search as a fallback.
//! Both are public APIs without keys. The frontend caches the results.
use crate::http::client;
use futures_util::stream::{self, StreamExt};
use serde::Deserialize;
use serde_json::Value;
use std::collections::HashMap;
use std::sync::Mutex;
use std::time::Duration;

#[derive(Deserialize)]
pub struct GenreQuery {
    pub id: String,
    pub artist: String,
    pub title: String,
}

static ALBUMS: Mutex<Option<HashMap<u64, String>>> = Mutex::new(None);

/// "Song (feat. X) [Remix]" -> "Song"
fn clean(s: &str) -> String {
    static RE: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    let re = RE.get_or_init(|| regex::Regex::new(r"(?i)\(.*?\)|\[.*?\]|\s(feat|ft)\.?\s.*$|\s-\s.*$").unwrap());
    re.replace_all(s, "").trim().to_string()
}

fn first_artist(s: &str) -> String {
    s.split([',', '&', '/', ';']).next().unwrap_or(s).trim().to_string()
}

async fn get_json(url: &str) -> Option<Value> {
    for attempt in 0..2 {
        let r = client().get(url).timeout(Duration::from_secs(10)).send().await.ok()?;
        let v: Value = r.json().await.ok()?;
        // Deezer quota error (code 4): wait and retry once
        if v.pointer("/error/code").and_then(Value::as_i64) == Some(4) && attempt == 0 {
            tokio::time::sleep(Duration::from_millis(1200)).await;
            continue;
        }
        return Some(v);
    }
    None
}

async fn deezer_album_genre(album: u64) -> Option<String> {
    if let Some(g) = ALBUMS.lock().ok()?.as_ref().and_then(|m| m.get(&album).cloned()) {
        return Some(g);
    }
    let v = get_json(&format!("https://api.deezer.com/album/{album}")).await?;
    let g = v.pointer("/genres/data/0/name")?.as_str()?.to_string();
    if let Ok(mut m) = ALBUMS.lock() {
        m.get_or_insert_with(Default::default).insert(album, g.clone());
    }
    Some(g)
}

async fn deezer(artist: &str, title: &str) -> Option<String> {
    let strict = format!("artist:\"{artist}\" track:\"{title}\"");
    let loose = format!("{artist} {title}");
    for q in [strict, loose] {
        let url = format!("https://api.deezer.com/search?limit=1&q={}", urlencoding::encode(&q));
        let Some(v) = get_json(&url).await else { continue };
        if let Some(album) = v.pointer("/data/0/album/id").and_then(Value::as_u64) {
            if let Some(g) = deezer_album_genre(album).await {
                return Some(g);
            }
        }
    }
    None
}

async fn itunes(artist: &str, title: &str) -> Option<String> {
    let url = format!(
        "https://itunes.apple.com/search?entity=song&limit=1&term={}",
        urlencoding::encode(&format!("{artist} {title}"))
    );
    let v = get_json(&url).await?;
    v.pointer("/results/0/primaryGenreName")?.as_str().map(str::to_string)
}

/// Returns id -> genre (as the service names it) for the tracks it could find.
/// Tracks with nothing found get "" so the frontend doesn't ask again.
pub async fn lookup(items: Vec<GenreQuery>) -> HashMap<String, String> {
    stream::iter(items)
        .map(|q| async move {
            let artist = first_artist(&q.artist);
            let title = clean(&q.title);
            let g = match deezer(&artist, &title).await {
                Some(g) => Some(g),
                None => itunes(&artist, &title).await,
            };
            (q.id, g.unwrap_or_default())
        })
        .buffer_unordered(4)
        .collect()
        .await
}
