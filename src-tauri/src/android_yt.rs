//! Bridge to the Kotlin `YtResolverPlugin` (NewPipeExtractor) on Android.
use crate::model::RawStream;
use serde::{Deserialize, Serialize};
use std::sync::OnceLock;
use tauri::plugin::{Builder, PluginHandle, TauriPlugin};
use tauri::Wry;

static HANDLE: OnceLock<PluginHandle<Wry>> = OnceLock::new();

pub fn init() -> TauriPlugin<Wry> {
    Builder::new("ytresolver")
        .setup(|_app, api| {
            let handle = api.register_android_plugin("dev.skelp.nota", "YtResolverPlugin")?;
            let _ = HANDLE.set(handle);
            Ok(())
        })
        .build()
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Args {
    video_id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Resolved {
    url: String,
    user_agent: String,
    ext: String,
}

pub async fn resolve(video_id: &str) -> Result<RawStream, String> {
    let handle: &'static PluginHandle<Wry> = HANDLE.get().ok_or("NewPipe не запущен")?;
    let args = Args { video_id: video_id.to_string() };
    // The plugin call blocks until Kotlin answers: keep it off the async workers.
    let r: Resolved = tokio::task::spawn_blocking(move || handle.run_mobile_plugin::<Resolved>("resolve", args))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())?;
    Ok(RawStream {
        url: r.url,
        hls: false,
        profile: "browser",
        ext: if r.ext == "m4a" { "m4a" } else { "webm" },
        headers: vec![("User-Agent".into(), r.user_agent)],
    })
}
