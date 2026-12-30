//! SoundCloud through api-v2 with a client_id scraped from the public site.
use crate::http::{client, err};
use crate::model::{RawStream, Track};
use serde_json::Value;
use std::sync::Mutex;

const API: &str = "https://api-v2.soundcloud.com";

static CLIENT_ID: Mutex<Option<String>> = Mutex::new(None);

// Sync helpers so no lock guard ever lives across an `.await`.
fn cached_id() -> Option<String> {
    CLIENT_ID.lock().ok().and_then(|g| g.clone())
}

fn store_id(id: &str) {
    if let Ok(mut g) = CLIENT_ID.lock() {
        *g = Some(id.to_string());
    }
}

async fn client_id(force: bool) -> Result<String, String> {
    if !force {
        if let Some(id) = cached_id() {
            return Ok(id);
        }
    }
    let html = client().get("https://soundcloud.com/").send().await.map_err(err)?.text().await.map_err(err)?;
    let script_re = regex::Regex::new(r#"<script crossorigin src="(https://a-v2\.sndcdn\.com/assets/[^"]+\.js)""#).unwrap();
    let id_re = regex::Regex::new(r#"client_id\s*[:=]\s*"([a-zA-Z0-9]{32})""#).unwrap();
    let scripts: Vec<String> = script_re.captures_iter(&html).map(|c| c[1].to_string()).collect();
    // The id usually lives in one of the last bundles.
    for src in scripts.iter().rev() {
        if let Ok(resp) = client().get(src).send().await {
            if let Ok(js) = resp.text().await {
                if let Some(c) = id_re.captures(&js) {
                    let id = c[1].to_string();
                    store_id(&id);
                    return Ok(id);
                }
            }
        }
    }
    Err("SoundCloud: не удалось получить client_id".into())
}

async fn get_json(path_and_query: &str) -> Result<Value, String> {
    for attempt in 0..2 {
        let id = client_id(attempt > 0).await?;
        let sep = if path_and_query.contains('?') { '&' } else { '?' };
        let resp = client()
            .get(format!("{API}{path_and_query}{sep}client_id={id}"))
            .send()
            .await
            .map_err(err)?;
        if resp.status() == 401 || resp.status() == 403 {
            continue; // client_id rotated — fetch a fresh one
        }
        return resp.error_for_status().map_err(err)?.json().await.map_err(err);
    }
    Err("SoundCloud: доступ запрещён".into())
}

fn parse_track(v: &Value) -> Option<Track> {
    let id = v.get("id")?.as_u64()?;
    let mut t = Track::new("soundcloud", id.to_string());
    t.title = v.get("title")?.as_str()?.to_string();
    t.artist = v
        .pointer("/publisher_metadata/artist")
        .and_then(|a| a.as_str())
        .filter(|a| !a.is_empty())
        .or_else(|| v.pointer("/user/username").and_then(|a| a.as_str()))
        .unwrap_or("")
        .to_string();
    t.duration = (v.get("full_duration").or(v.get("duration")).and_then(|d| d.as_u64()).unwrap_or(0) / 1000) as u32;
    t.cover = v
        .get("artwork_url")
        .and_then(|a| a.as_str())
        .or_else(|| v.pointer("/user/avatar_url").and_then(|a| a.as_str()))
        .map(|u| u.replace("-large.", "-t500x500."));
    t.link = v.get("permalink_url").and_then(|l| l.as_str()).map(String::from);
    t.unavailable = v.get("policy").and_then(|p| p.as_str()) == Some("SNIP");
    Some(t)
}

pub async fn search(query: &str, limit: usize) -> Result<Vec<Track>, String> {
    let res = get_json(&format!("/search/tracks?q={}&limit={limit}", urlencoding::encode(query))).await?;
    Ok(res
        .get("collection")
        .and_then(|c| c.as_array())
        .map(|a| a.iter().filter_map(parse_track).collect())
        .unwrap_or_default())
}

pub async fn stream(track_id: &str) -> Result<RawStream, String> {
    let track = get_json(&format!("/tracks/{track_id}")).await?;
    let auth = track.get("track_authorization").and_then(|a| a.as_str()).unwrap_or("");
    let codings = track
        .pointer("/media/transcodings")
        .and_then(|t| t.as_array())
        .ok_or("SoundCloud: нет потоков")?;
    let score = |c: &&Value| -> i32 {
        let proto = c.pointer("/format/protocol").and_then(|p| p.as_str()).unwrap_or("");
        let mime = c.pointer("/format/mime_type").and_then(|p| p.as_str()).unwrap_or("");
        let snipped = c.get("snipped").and_then(|s| s.as_bool()).unwrap_or(false);
        let mut s = 0;
        if proto == "progressive" { s += 10; }
        if mime.contains("mpeg") { s += 5; }
        if mime.contains("mp4") || mime.contains("aac") { s += 3; }
        if mime.contains("ogg") { s -= 3; } // hls.js can't play Ogg segments
        if snipped { s -= 100; }
        s
    };
    // Try every transcoding from best to worst: SoundCloud lists some that
    // no longer resolve (404) and some that are DRM-encrypted.
    let mut candidates: Vec<&Value> = codings
        .iter()
        .filter(|c| {
            let proto = c.pointer("/format/protocol").and_then(|p| p.as_str()).unwrap_or("");
            !proto.contains("encrypted")
        })
        .collect();
    candidates.sort_by_key(|c| -score(c));
    let mut last_err = String::from("SoundCloud: нет потоков");
    for c in candidates {
        let Some(base) = c.get("url").and_then(|u| u.as_str()) else { continue };
        let hls = c.pointer("/format/protocol").and_then(|p| p.as_str()) != Some("progressive");
        let mime = c.pointer("/format/mime_type").and_then(|p| p.as_str()).unwrap_or("");
        let path = base.strip_prefix(API).unwrap_or(base);
        match get_json(&format!("{path}?track_authorization={auth}")).await {
            Ok(resolved) => {
                if let Some(url) = resolved.get("url").and_then(|u| u.as_str()) {
                    let ext = if mime.contains("mpeg") { "mp3" } else if mime.contains("mp4") || mime.contains("aac") { "m4a" } else { "ogg" };
                    return Ok(RawStream { url: url.to_string(), hls, profile: "browser", ext, headers: vec![] });
                }
            }
            Err(e) => last_err = e,
        }
    }
    Err(last_err)
}

/// Fills tracks that the playlist endpoint returned only as ids.
async fn full_tracks(items: &[Value]) -> Result<Vec<Track>, String> {
    let mut out: Vec<Option<Track>> = items.iter().map(parse_track).collect();
    let missing: Vec<u64> = items
        .iter()
        .zip(&out)
        .filter(|(_, t)| t.is_none())
        .filter_map(|(v, _)| v.get("id").and_then(|i| i.as_u64()))
        .collect();
    let mut fetched = std::collections::HashMap::new();
    for chunk in missing.chunks(50) {
        let ids = chunk.iter().map(|i| i.to_string()).collect::<Vec<_>>().join(",");
        let res = get_json(&format!("/tracks?ids={ids}")).await?;
        for t in res.as_array().cloned().unwrap_or_default() {
            if let (Some(id), Some(track)) = (t.get("id").and_then(|i| i.as_u64()), parse_track(&t)) {
                fetched.insert(id, track);
            }
        }
    }
    for (slot, v) in out.iter_mut().zip(items) {
        if slot.is_none() {
            if let Some(id) = v.get("id").and_then(|i| i.as_u64()) {
                *slot = fetched.remove(&id);
            }
        }
    }
    Ok(out.into_iter().flatten().collect())
}

/// Imports a SoundCloud link: playlist/album/set, a user's likes
/// (soundcloud.com/<user> or …/likes) or a single track.
/// Turns whatever the phone app shares into a canonical "https://soundcloud.com/..." link:
/// - pulls the URL out of share text ("Listen to X on #SoundCloud https://on.soundcloud.com/abc");
/// - follows short links (on.soundcloud.com, soundcloud.app.goo.gl);
/// - m.soundcloud.com / www. -> soundcloud.com, drops ?si=…&utm_… and trailing "/".
async fn canonical_link(text: &str) -> Result<String, String> {
    static RE: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    let re = RE.get_or_init(|| regex::Regex::new(r#"(?i)(https?://)?([a-z0-9.-]*soundcloud\.(com|app\.goo\.gl)/[^\s<>"']*)"#).unwrap());
    let caps = re.captures(text).ok_or("Нужна ссылка на SoundCloud (плейлист, альбом, лайки или трек)")?;
    let mut url = format!("https://{}", &caps[2]);
    let host = url::Url::parse(&url).ok().and_then(|u| u.host_str().map(str::to_lowercase)).unwrap_or_default();
    if host == "on.soundcloud.com" || host.ends_with("app.goo.gl") {
        // short link: let the server redirect us to the real page
        let r = crate::http::client()
            .get(&url)
            .send()
            .await
            .map_err(|_| "SoundCloud: короткая ссылка не открылась".to_string())?;
        url = r.url().to_string();
    }
    let mut u = url::Url::parse(&url).map_err(|_| "SoundCloud: неверная ссылка".to_string())?;
    let h = u.host_str().unwrap_or("").to_lowercase();
    if h == "m.soundcloud.com" || h == "www.soundcloud.com" || h == "mobi.soundcloud.com" {
        let _ = u.set_host(Some("soundcloud.com"));
    }
    if u.host_str() != Some("soundcloud.com") {
        return Err("SoundCloud: ссылка ведёт не на soundcloud.com".into());
    }
    u.set_query(None);
    u.set_fragment(None);
    Ok(u.to_string().trim_end_matches('/').to_string())
}

pub async fn import(link: &str) -> Result<(String, Vec<Track>), String> {
    let url = canonical_link(link).await?;
    let likes = url.ends_with("/likes");
    let resolve_url = if likes { url.trim_end_matches("/likes").to_string() } else { url.clone() };
    let obj = get_json(&format!("/resolve?url={}", urlencoding::encode(&resolve_url)))
        .await
        .map_err(|_| "SoundCloud: ссылка не найдена или закрыта".to_string())?;
    match obj.get("kind").and_then(|k| k.as_str()).unwrap_or("") {
        "playlist" | "system-playlist" => {
            let name = obj.get("title").and_then(|t| t.as_str()).unwrap_or("SoundCloud").to_string();
            let items = obj.get("tracks").and_then(|t| t.as_array()).cloned().unwrap_or_default();
            Ok((name, full_tracks(&items).await?))
        }
        "track" => {
            let t = parse_track(&obj).ok_or("SoundCloud: не удалось прочитать трек")?;
            Ok((t.title.clone(), vec![t]))
        }
        "user" => {
            let id = obj.get("id").and_then(|i| i.as_u64()).ok_or("SoundCloud: нет id пользователя")?;
            let name = obj.get("username").and_then(|n| n.as_str()).unwrap_or("SoundCloud");
            let mut tracks = Vec::new();
            let mut next = Some(format!("/users/{id}/track_likes?limit=200"));
            while let Some(path) = next.take() {
                let page = get_json(&path).await?;
                for item in page.get("collection").and_then(|c| c.as_array()).cloned().unwrap_or_default() {
                    if let Some(t) = item.get("track").and_then(parse_track) {
                        tracks.push(t);
                    }
                }
                next = page
                    .get("next_href")
                    .and_then(|n| n.as_str())
                    .map(|n| n.strip_prefix(API).unwrap_or(n).to_string())
                    // next_href already carries query params; drop a stale client_id
                    .map(|n| regex::Regex::new(r"[&?]client_id=[^&]*").unwrap().replace(&n, "").to_string());
                if tracks.len() >= 5000 {
                    break;
                }
            }
            Ok((format!("Лайки {name} (SoundCloud)"), tracks))
        }
        other => Err(format!("SoundCloud: такой тип ссылки не поддерживается ({other})")),
    }
}
