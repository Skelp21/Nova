//! Precise lyrics sync (PC): whisper.cpp with the tiny model listens to the song and
//! returns when each word is sung. The frontend matches those words to the lyrics.
//! whisper.cpp (~4 MB) and the model (~31 MB) are downloaded once, on first use.
use crate::http::{client, err};
use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Emitter};

const BIN_URL: &str = "https://github.com/ggml-org/whisper.cpp/releases/latest/download/whisper-bin-x64.zip";
const MODEL_URL: &str = "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-tiny-q5_1.bin";
const MODEL_NAME: &str = "ggml-tiny-q5_1.bin";

#[derive(Serialize, Clone)]
struct Progress {
    stage: &'static str, // "download-bin" | "download-model" | "listen"
    pct: f32,
}

#[derive(Serialize)]
pub struct Word {
    /// start, seconds
    pub t: f64,
    /// end, seconds
    pub e: f64,
    pub w: String,
}

fn dir() -> Result<PathBuf, String> {
    Ok(crate::providers::youtube::TOOLS_DIR.get().cloned().ok_or("нет папки инструментов")?.join("whisper"))
}

fn emit(app: &AppHandle, stage: &'static str, pct: f32) {
    let _ = app.emit("align-progress", Progress { stage, pct });
}

async fn download(app: &AppHandle, url: &str, dest: &Path, stage: &'static str) -> Result<(), String> {
    let r = client().get(url).send().await.map_err(err)?.error_for_status().map_err(err)?;
    let total = r.content_length().unwrap_or(0) as f32;
    let tmp = dest.with_extension("download");
    let mut f = tokio::fs::File::create(&tmp).await.map_err(err)?;
    let mut got = 0f32;
    let mut last = -1f32;
    let mut s = r.bytes_stream();
    while let Some(chunk) = s.next().await {
        let chunk = chunk.map_err(err)?;
        tokio::io::AsyncWriteExt::write_all(&mut f, &chunk).await.map_err(err)?;
        got += chunk.len() as f32;
        if total > 0.0 {
            let pct = (got / total * 100.0).floor();
            if pct != last {
                last = pct;
                emit(app, stage, pct);
            }
        }
    }
    tokio::io::AsyncWriteExt::flush(&mut f).await.map_err(err)?;
    drop(f);
    tokio::fs::rename(&tmp, dest).await.map_err(err)?;
    Ok(())
}

fn find_cli(root: &Path) -> Option<PathBuf> {
    let rd = std::fs::read_dir(root).ok()?;
    let mut dirs = vec![];
    for e in rd.flatten() {
        let p = e.path();
        if p.is_dir() {
            dirs.push(p);
        } else if p.file_name().map_or(false, |n| n.eq_ignore_ascii_case("whisper-cli.exe")) {
            return Some(p);
        }
    }
    dirs.into_iter().find_map(|d| find_cli(&d))
}

/// whisper-cli.exe and the model, downloading them the first time.
async fn ensure(app: &AppHandle) -> Result<(PathBuf, PathBuf), String> {
    if !cfg!(windows) {
        return Err("Точная синхронизация пока только для Windows".into());
    }
    let d = dir()?;
    tokio::fs::create_dir_all(&d).await.map_err(err)?;
    let bin_dir = d.join("bin");
    let cli = match find_cli(&bin_dir) {
        Some(c) => c,
        None => {
            let zip_path = d.join("whisper-bin-x64.zip");
            download(app, BIN_URL, &zip_path, "download-bin").await?;
            let zp = zip_path.clone();
            let bd = bin_dir.clone();
            tokio::task::spawn_blocking(move || -> Result<(), String> {
                let f = std::fs::File::open(&zp).map_err(err)?;
                let mut z = zip::ZipArchive::new(f).map_err(err)?;
                z.extract(&bd).map_err(err)?;
                Ok(())
            })
            .await
            .map_err(err)??;
            let _ = tokio::fs::remove_file(&zip_path).await;
            find_cli(&bin_dir).ok_or("whisper-cli.exe не найден в архиве")?
        }
    };
    let model = d.join(MODEL_NAME);
    if !model.exists() {
        download(app, MODEL_URL, &model, "download-model").await?;
    }
    Ok((cli, model))
}

fn wav_header(samples: u32) -> Vec<u8> {
    let data = samples * 2;
    let mut h = Vec::with_capacity(44);
    h.extend_from_slice(b"RIFF");
    h.extend_from_slice(&(36 + data).to_le_bytes());
    h.extend_from_slice(b"WAVEfmt ");
    h.extend_from_slice(&16u32.to_le_bytes());
    h.extend_from_slice(&1u16.to_le_bytes()); // PCM
    h.extend_from_slice(&1u16.to_le_bytes()); // mono
    h.extend_from_slice(&16000u32.to_le_bytes());
    h.extend_from_slice(&32000u32.to_le_bytes());
    h.extend_from_slice(&2u16.to_le_bytes());
    h.extend_from_slice(&16u16.to_le_bytes());
    h.extend_from_slice(b"data");
    h.extend_from_slice(&data.to_le_bytes());
    h
}

#[derive(Deserialize)]
struct Offsets {
    from: f64,
    to: f64,
}
#[derive(Deserialize)]
struct Segment {
    offsets: Offsets,
    text: String,
}
#[derive(Deserialize)]
struct Output {
    transcription: Vec<Segment>,
}

async fn run(cli: &Path, model: &Path, wav: &Path, out: &Path, prompt: &str, lang: &str, dtw: bool, app: &AppHandle) -> Result<(), String> {
    let threads = std::thread::available_parallelism().map(|n| n.get()).unwrap_or(4);
    let threads = (threads / 2).clamp(1, 4); // leave CPU for the music and games
    let mut cmd = tokio::process::Command::new(cli);
    cmd.current_dir(cli.parent().unwrap_or(Path::new(".")));
    cmd.arg("-m").arg(model).arg("-f").arg(wav);
    cmd.args(["-l", lang, "-t", &threads.to_string(), "-ml", "1", "-sow", "-ojf", "-np", "-pp"]);
    cmd.arg("-of").arg(out);
    if !prompt.is_empty() {
        cmd.arg("--prompt").arg(prompt);
    }
    if dtw {
        cmd.args(["-dtw", "tiny"]);
    }
    cmd.stdout(std::process::Stdio::null()).stderr(std::process::Stdio::piped());
    #[cfg(windows)]
    {
        cmd.creation_flags(0x0800_0000); // no console window
    }
    let mut child = cmd.spawn().map_err(err)?;
    if let Some(stderr) = child.stderr.take() {
        let app = app.clone();
        tokio::spawn(async move {
            use tokio::io::AsyncBufReadExt;
            let mut lines = tokio::io::BufReader::new(stderr).lines();
            while let Ok(Some(l)) = lines.next_line().await {
                // "whisper_print_progress_callback: progress =  40%"
                if let Some(p) = l.split("progress =").nth(1) {
                    if let Ok(v) = p.trim().trim_end_matches('%').trim().parse::<f32>() {
                        emit(&app, "listen", v);
                    }
                }
            }
        });
    }
    let st = child.wait().await.map_err(err)?;
    if st.success() {
        Ok(())
    } else {
        Err(format!("whisper завершился с кодом {:?}", st.code()))
    }
}

/// `pcm`: 16 kHz mono 16-bit little-endian samples. `prompt`: start of the lyrics
/// (helps the model to hear the right words).
pub async fn transcribe(app: AppHandle, pcm: Vec<u8>, prompt: String, lang: String) -> Result<Vec<Word>, String> {
    let (cli, model) = ensure(&app).await?;
    emit(&app, "listen", 0.0);
    let d = dir()?;
    let id = format!("job-{}", std::process::id() as u64 ^ (pcm.len() as u64));
    let wav = d.join(format!("{id}.wav"));
    let out = d.join(&id);
    let mut file = wav_header((pcm.len() / 2) as u32);
    file.extend_from_slice(&pcm);
    tokio::fs::write(&wav, &file).await.map_err(err)?;
    drop(file);
    let prompt: String = prompt.chars().take(220).collect();
    let mut res = run(&cli, &model, &wav, &out, &prompt, &lang, true, &app).await;
    if res.is_err() {
        // older/newer builds without DTW timestamps for this model: plain timestamps
        res = run(&cli, &model, &wav, &out, &prompt, &lang, false, &app).await;
    }
    let _ = tokio::fs::remove_file(&wav).await;
    res?;
    let json_path = out.with_extension("json");
    let raw = tokio::fs::read(&json_path).await.map_err(err)?;
    let _ = tokio::fs::remove_file(&json_path).await;
    let o: Output = serde_json::from_slice(&raw).map_err(err)?;
    Ok(o
        .transcription
        .into_iter()
        .filter_map(|s| {
            let w = s.text.trim().to_string();
            if w.is_empty() || w.starts_with('[') || w.starts_with('(') || w.contains('♪') {
                return None;
            }
            Some(Word { t: s.offsets.from / 1000.0, e: s.offsets.to / 1000.0, w })
        })
        .collect())
}
