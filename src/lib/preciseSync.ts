/**
 * Precise lyrics sync (PC): the song is decoded here, sent to whisper.cpp (tiny model),
 * and the words it hears are matched to the lyrics — every lyric word gets the exact
 * moment it is sung. Results are cached per track, so each song is processed once.
 */
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { create } from "zustand";
import { api } from "./api";
import { parseLrc, type LrcLine } from "./lrc";
import { isMobile } from "./platform";
import type { Track } from "./types";

const ON_KEY = "nota-precise-sync";
const CACHE_PREFIX = "nota-aligned2:";
const INDEX_KEY = "nota-aligned-index";

export const preciseAvailable = !isMobile;
export const preciseEnabled = () => preciseAvailable && localStorage.getItem(ON_KEY) !== "0";
export function setPreciseEnabled(on: boolean) {
  localStorage.setItem(ON_KEY, on ? "1" : "0");
  if (on) failed.clear();
  plog(on ? "включено" : "выключено");
  usePrecise.setState({ enabled: on });
  if (on) kick();
}

export interface AlignedLyrics {
  v: 1;
  lines: LrcLine[];
  quality: number; // share of lyric words heard by the model
}

export function getAligned(trackId?: string): AlignedLyrics | null {
  if (!trackId) return null;
  try {
    const v = JSON.parse(localStorage.getItem(CACHE_PREFIX + trackId) || "null");
    return v && v.v === 1 ? v : null;
  } catch {
    return null;
  }
}

function putAligned(trackId: string, a: AlignedLyrics) {
  try {
    const idx: string[] = JSON.parse(localStorage.getItem(INDEX_KEY) || "[]").filter((x: string) => x !== trackId);
    idx.push(trackId);
    while (idx.length > 300) localStorage.removeItem(CACHE_PREFIX + idx.shift());
    localStorage.setItem(INDEX_KEY, JSON.stringify(idx));
    localStorage.setItem(CACHE_PREFIX + trackId, JSON.stringify(a));
  } catch {
    /* storage full */
  }
  window.dispatchEvent(new CustomEvent("lyr-aligned", { detail: trackId }));
}

export const ALIGNED_PREFIX = CACHE_PREFIX;

type Stage = "idle" | "download-bin" | "download-model" | "decode" | "listen" | "done" | "fail";
interface PreciseState {
  log: string[];
  enabled: boolean;
  trackId: string;
  trackTitle: string;
  stage: Stage;
  pct: number;
  error: string;
}
export const usePrecise = create<PreciseState>(() => ({
  log: [],
  enabled: preciseEnabled(),
  trackId: "",
  trackTitle: "",
  stage: "idle",
  pct: 0,
  error: "",
}));

/** Short journal of what precise sync did (shown in the lyrics panel). */
export function plog(msg: string) {
  const t = new Date().toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
  usePrecise.setState((s) => ({ log: [...s.log.slice(-29), `${t} ${msg}`] }));
}

// ---------------------------------------------------------------- matching

const norm = (w: string) =>
  w
    .toLowerCase()
    .replace(/ё/g, "е")
    .replace(/[’‘`]/g, "'")
    .replace(/in'$/, "ing")
    .replace(/[^\p{L}\p{N}]+/gu, "");

function similarity(a: string, b: string): number {
  if (!a || !b) return 0;
  if (a === b) return 1;
  const n = a.length;
  const m = b.length;
  if (Math.abs(n - m) > Math.max(n, m) * 0.6) return 0;
  let prev = Array.from({ length: m + 1 }, (_, j) => j);
  for (let i = 1; i <= n; i++) {
    const cur = [i];
    for (let j = 1; j <= m; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return 1 - prev[m] / Math.max(n, m);
}

interface HeardWord {
  t: number;
  e: number;
  w: string;
}

/**
 * Global alignment (Needleman–Wunsch) of lyric words to heard words; uses the
 * line times from the synced lyrics (if any) as a soft hint.
 */
function align(lyricLines: { text: string; time?: number }[], heard: HeardWord[], songLen: number): AlignedLyrics | null {
  const L: { li: number; raw: string; n: string }[] = [];
  lyricLines.forEach((l, li) => {
    for (const raw of l.text.match(/\S+\s*/g) ?? []) {
      const n = norm(raw);
      if (n) L.push({ li, raw, n });
    }
  });
  const H = heard.map((h) => ({ ...h, n: norm(h.w) })).filter((h) => h.n);
  const n = L.length;
  const m = H.length;
  if (n < 3 || m < 3 || n * m > 4_000_000) return null;

  const GAP = -0.45;
  const W = m + 1;
  const score = new Float32Array((n + 1) * W);
  const move = new Uint8Array((n + 1) * W); // 1 diag, 2 up (skip lyric), 3 left (skip heard)
  for (let i = 1; i <= n; i++) {
    score[i * W] = i * GAP;
    move[i * W] = 2;
  }
  for (let j = 1; j <= m; j++) {
    score[j] = j * GAP;
    move[j] = 3;
  }
  const hint = (i: number, j: number) => {
    const t = lyricLines[L[i].li].time;
    if (t == null) return 0;
    const d = Math.abs(H[j].t - t);
    return d > 4 ? Math.min(1.5, (d - 4) * 0.08) : 0;
  };
  for (let i = 1; i <= n; i++) {
    for (let j = 1; j <= m; j++) {
      const sim = similarity(L[i - 1].n, H[j - 1].n);
      const sub = (sim >= 0.5 ? 2 * sim : -0.7) - hint(i - 1, j - 1);
      const d = score[(i - 1) * W + j - 1] + sub;
      const u = score[(i - 1) * W + j] + GAP;
      const l = score[i * W + j - 1] + GAP;
      let best = d;
      let mv = 1;
      if (u > best) {
        best = u;
        mv = 2;
      }
      if (l > best) {
        best = l;
        mv = 3;
      }
      score[i * W + j] = best;
      move[i * W + j] = mv;
    }
  }
  // traceback: lyric word -> time it was heard
  const time: (number | null)[] = new Array(n).fill(null);
  let i = n;
  let j = m;
  let matched = 0;
  while (i > 0 && j > 0) {
    const mv = move[i * W + j];
    if (mv === 1) {
      if (similarity(L[i - 1].n, H[j - 1].n) >= 0.5) {
        time[i - 1] = H[j - 1].t;
        matched++;
      }
      i--;
      j--;
    } else if (mv === 2) i--;
    else j--;
  }
  const quality = matched / n;
  // with synced lyrics a weak match does more harm than good
  const hasSynced = lyricLines.some((l) => l.time != null);
  if (quality < (hasSynced ? 0.35 : 0.2)) return null;

  // keep times increasing; fill unmatched words by spreading them between known ones
  let last = -1;
  for (let k = 0; k < n; k++) {
    const t = time[k];
    if (t != null) {
      if (t < last) time[k] = null;
      else last = t;
    }
  }
  const known = time.map((t, k) => (t != null ? k : -1)).filter((k) => k >= 0);
  const filled: number[] = new Array(n);
  for (let k = 0; k < n; k++) {
    if (time[k] != null) {
      filled[k] = time[k]!;
      continue;
    }
    const prevK = [...known].reverse().find((x) => x < k);
    const nextK = known.find((x) => x > k);
    if (prevK != null && nextK != null) {
      const a = filled[prevK] ?? time[prevK]!;
      const b = time[nextK]!;
      filled[k] = a + ((b - a) * (k - prevK)) / (nextK - prevK);
    } else if (prevK != null) {
      filled[k] = Math.min(songLen || Infinity, (filled[prevK] ?? time[prevK]!) + 0.35 * (k - prevK));
    } else if (nextK != null) {
      filled[k] = Math.max(0, time[nextK]! - 0.35 * (nextK - k));
    } else filled[k] = 0;
  }

  // lines: with enough heard words use word times; otherwise the synced line time
  // shifted by how much the heard words differ from the synced lyrics around it
  const lines: LrcLine[] = [];
  const offsets: number[] = [];
  lyricLines.forEach((l, li) => {
    const ks = L.map((w, k) => (w.li === li ? k : -1)).filter((k) => k >= 0);
    const firstHeard = ks.find((k) => time[k] != null);
    if (l.time != null && firstHeard != null) offsets.push(time[firstHeard]! - l.time);
  });
  offsets.sort((a, b) => a - b);
  const medianOffset = offsets.length ? offsets[Math.floor(offsets.length / 2)] : 0;
  lyricLines.forEach((l, li) => {
    const ks = L.map((w, k) => (w.li === li ? k : -1)).filter((k) => k >= 0);
    if (!ks.length) {
      if (l.time != null) lines.push({ time: l.time + medianOffset, text: l.text });
      return;
    }
    const heardShare = ks.filter((k) => time[k] != null).length / ks.length;
    const start = filled[ks[0]];
    const expected = l.time != null ? l.time + medianOffset : null;
    // the synced lyrics are usually right to ~1 s: a line the model put far away from
    // them was misheard — keep the synced time and only shift its words along
    const trusted = expected == null || Math.abs(start - expected) <= 1.8;
    if ((heardShare >= 0.5 || l.time == null) && trusted) {
      lines.push({ time: start, text: l.text, words: ks.map((k) => ({ time: filled[k], text: L[k].raw })) });
    } else if (expected != null && heardShare >= 0.5) {
      const d = expected - start;
      lines.push({ time: expected, text: l.text, words: ks.map((k) => ({ time: filled[k] + d, text: L[k].raw })) });
    } else {
      lines.push({ time: expected ?? start, text: l.text });
    }
  });
  lines.sort((a, b) => a.time - b.time);
  return { v: 1, lines, quality };
}

// ---------------------------------------------------------------- audio

/** fetch() that gives up after `ms`. */
async function fetchT(url: string, init: RequestInit, ms: number): Promise<Response> {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), ms);
  try {
    return await fetch(url, { ...init, signal: ctl.signal });
  } finally {
    clearTimeout(t);
  }
}

/**
 * Downloads the whole song quickly: YouTube slows down one long download to
 * playback speed, but serves many small byte ranges at full speed.
 */
async function fetchWhole(url: string, onPct: (p: number) => void): Promise<ArrayBuffer> {
  const CHUNK = 512 * 1024;
  const first = await fetchT(url, { headers: { Range: `bytes=0-${CHUNK - 1}` } }, 20000);
  const total = Number(first.headers.get("Content-Range")?.split("/")[1] ?? NaN);
  const head = new Uint8Array(await first.arrayBuffer());
  if (first.status !== 206 || !isFinite(total) || total <= head.length) {
    if (first.status === 200) return head.buffer; // the server sent everything at once
    if (head.length >= total) return head.buffer;
    throw new Error("сервер не отдаёт файл частями");
  }
  const out = new Uint8Array(total);
  out.set(head, 0);
  const ranges: [number, number][] = [];
  for (let a = head.length; a < total; a += CHUNK) ranges.push([a, Math.min(total, a + CHUNK) - 1]);
  let done = 0;
  const worker = async () => {
    while (ranges.length) {
      const [a, b] = ranges.shift()!;
      let ok = false;
      for (let attempt = 0; attempt < 3 && !ok; attempt++) {
        try {
          const r = await fetchT(url, { headers: { Range: `bytes=${a}-${b}` } }, 20000);
          const buf = new Uint8Array(await r.arrayBuffer());
          if (buf.length !== b - a + 1) throw new Error("short");
          out.set(buf, a);
          ok = true;
        } catch {
          /* retry */
        }
      }
      if (!ok) throw new Error("не удалось скачать звук");
      done++;
      onPct((done / (done + ranges.length)) * 100);
    }
  };
  await Promise.all([worker(), worker(), worker(), worker(), worker(), worker()]);
  return out.buffer;
}

/**
 * HLS (SoundCloud and others): the song comes as a playlist of small pieces.
 * Downloads all pieces (6 at a time) and glues them into one file.
 */
async function fetchHls(url: string, onPct: (p: number) => void): Promise<ArrayBuffer> {
  const getText = async (u: string) => (await fetchT(u, {}, 20000)).text();
  let base = url;
  let text = await getText(url);
  // master playlist: take the first variant
  if (/#EXT-X-STREAM-INF/.test(text)) {
    const v = text.split(/\r?\n/).find((l) => l.trim() && !l.startsWith("#"));
    if (!v) throw new Error("пустой плейлист");
    base = new URL(v.trim(), url).toString();
    text = await getText(base);
  }
  if (/#EXT-X-KEY:METHOD=(?!NONE)/.test(text)) throw new Error("поток зашифрован");
  const parts: string[] = [];
  for (const l of text.split(/\r?\n/)) {
    const m = /#EXT-X-MAP:.*URI="([^"]+)"/.exec(l);
    if (m) parts.push(new URL(m[1], base).toString());
    else if (l.trim() && !l.startsWith("#")) parts.push(new URL(l.trim(), base).toString());
  }
  if (!parts.length) throw new Error("в плейлисте нет кусков");
  const bufs: Uint8Array[] = new Array(parts.length);
  let next = 0;
  let done = 0;
  const worker = async () => {
    while (next < parts.length) {
      const i = next++;
      let ok = false;
      for (let a = 0; a < 3 && !ok; a++) {
        try {
          const r = await fetchT(parts[i], {}, 20000);
          if (!r.ok) throw new Error(String(r.status));
          bufs[i] = new Uint8Array(await r.arrayBuffer());
          ok = true;
        } catch {
          /* retry */
        }
      }
      if (!ok) throw new Error("не скачался кусок звука");
      onPct((++done / parts.length) * 100);
    }
  };
  await Promise.all(Array.from({ length: 6 }, worker));
  const total = bufs.reduce((n, b) => n + b.length, 0);
  const out = new Uint8Array(total);
  let at = 0;
  for (const b of bufs) {
    out.set(b, at);
    at += b.length;
  }
  return out.buffer;
}

async function decodeTo16k(url: string, hls: boolean, onPct: (p: number) => void): Promise<Uint8Array> {
  const ab = hls ? await fetchHls(url, onPct) : await fetchWhole(url, onPct);
  plog(`звук скачан: ${(ab.byteLength / 1048576).toFixed(1)} МБ`);
  const probe = new OfflineAudioContext(1, 1, 44100);
  const buf = await probe.decodeAudioData(ab);
  const len = Math.ceil(buf.duration * 16000);
  const off = new OfflineAudioContext(1, len, 16000);
  const src = off.createBufferSource();
  src.buffer = buf;
  // keep the voice band: less drums and bass for the model to fight with
  const hp = off.createBiquadFilter();
  hp.type = "highpass";
  hp.frequency.value = 140;
  const lp = off.createBiquadFilter();
  lp.type = "lowpass";
  lp.frequency.value = 5200;
  src.connect(hp).connect(lp).connect(off.destination);
  src.start();
  const out = (await off.startRendering()).getChannelData(0);
  const pcm = new Int16Array(out.length);
  let peak = 0;
  for (let i = 0; i < out.length; i++) peak = Math.max(peak, Math.abs(out[i]));
  const gain = peak > 0 ? 0.9 / peak : 1;
  for (let i = 0; i < out.length; i++) pcm[i] = Math.max(-32768, Math.min(32767, Math.round(out[i] * gain * 32767)));
  return new Uint8Array(pcm.buffer);
}

// ---------------------------------------------------------------- queue

const queue: Track[] = [];
const failed = new Set<string>();
let busy = false;

/** Ask for precise sync of these tracks (current first). Cheap if already done. */
export function requestPrecise(tracks: Track[]) {
  if (!preciseEnabled()) return plog("выключено — пропускаю");
  for (const t of [...tracks].reverse()) {
    if (!t) continue;
    if (getAligned(t.id)) {
      plog(`«${t.title}» уже подогнан`);
      continue;
    }
    if (failed.has(t.id)) {
      plog(`«${t.title}» раньше не вышел — пропускаю`);
      continue;
    }
    const at = queue.findIndex((q) => q.id === t.id);
    if (at >= 0) queue.splice(at, 1);
    queue.unshift(t);
  }
  queue.splice(4);
  kick();
}

function kick() {
  if (busy) {
    if (queue.length) plog(`жду: занят «${usePrecise.getState().trackTitle}»`);
    return;
  }
  if (!queue.length || !preciseEnabled()) return;
  const t = queue.shift()!;
  busy = true;
  const limit = new Promise<void>((resolve) =>
    setTimeout(() => {
      if (usePrecise.getState().trackId === t.id && usePrecise.getState().stage !== "done") {
        failed.add(t.id);
        usePrecise.setState({ stage: "fail", error: "слишком долго (больше 4 минут)" });
      }
      resolve();
    }, 4 * 60 * 1000),
  );
  void Promise.race([process(t), limit]).finally(() => {
    busy = false;
    kick();
  });
}

let progressBound = false;
async function process(track: Track) {
  if (!progressBound) {
    progressBound = true;
    listen<{ stage: Stage; pct: number }>("align-progress", ({ payload }) => usePrecise.setState({ stage: payload.stage, pct: payload.pct }));
  }
  plog(`начинаю «${track.title}»`);
  const set = (stage: Stage, pct = 0, error = "") => usePrecise.setState({ trackId: track.id, trackTitle: track.title, stage, pct, error });
  try {
    set("decode");
    const lyr = await api.lyrics(track.title, track.artist, track.duration);
    const synced = lyr.synced ? parseLrc(lyr.synced) : [];
    const lyricLines: { text: string; time?: number }[] = synced.length
      ? synced.filter((l) => l.text.trim()).map((l) => ({ text: l.text, time: l.time }))
      : (lyr.plain ?? "")
          .split("\n")
          .map((t) => t.trim())
          .filter(Boolean)
          .map((text) => ({ text }));
    if (lyricLines.length < 2) throw new Error("нет текста");
    const stream = await api.resolveStream(track);
    plog(`звук: ${stream.kind === "hls" ? "HLS-плейлист" : "файл"}`);
    const pcm = await decodeTo16k(stream.url, stream.kind === "hls", (p) => set("decode", p));
    plog(`звук разобран: ${(pcm.length / 32000).toFixed(0)} с`);
    // tell the model the language: auto-detection on songs often guesses wrong
    // (an English song "heard" as Russian gives nonsense words)
    const all = lyricLines.map((l) => l.text).join(" ");
    const cyr = (all.match(/[а-яё]/gi) ?? []).length;
    const lat = (all.match(/[a-z]/gi) ?? []).length;
    const lang = cyr > lat * 1.5 ? "ru" : lat > cyr * 1.5 ? "en" : "auto";
    plog(`язык: ${lang}`);
    const prompt = lyricLines
      .slice(0, 6)
      .map((l) => l.text)
      .join(" ");
    set("listen");
    plog("запускаю распознавание");
    const heard = await invoke<HeardWord[]>("align_audio", pcm, { headers: { "x-prompt": encodeURIComponent(prompt), "x-lang": lang } });
    plog(`нейросеть услышала слов: ${heard.length}`);
    const res = align(lyricLines, heard, pcm.length / 32000);
    if (!res) throw new Error("не удалось сопоставить голос с текстом");
    plog(`сопоставлено ${(res.quality * 100).toFixed(0)}% слов`);
    putAligned(track.id, res);
    set("done", 100);
  } catch (e) {
    failed.add(track.id);
    const msg = e instanceof Error ? e.message : String(e);
    plog(`ошибка: ${msg}`);
    set("fail", 0, msg);
  }
}
