import { create } from "zustand";
import { api, errText } from "../lib/api";
import { engine } from "../lib/audio";
import { smartShuffle } from "../lib/shuffle";
import { requestPrecise } from "../lib/preciseSync";
import { isMobile } from "../lib/platform";
import { sourceName, type Source, type StreamInfo, type Track } from "../lib/types";
import { best } from "../lib/importer";
import { useLibrary } from "./library";
import { useSettings } from "./settings";
import { toast } from "./ui";

export type Repeat = "off" | "all" | "one";

interface PlayerState {
  queue: Track[];
  index: number;
  /** Order before shuffle was enabled, to restore it. */
  unshuffled: Track[] | null;
  context: string;
  playing: boolean;
  loading: boolean;
  position: number;
  duration: number;
  buffered: number;
  repeat: Repeat;
  shuffle: boolean;
  wave: boolean;

  current: () => Track | null;
  playList: (tracks: Track[], start?: number, context?: string) => void;
  playNext: (tracks: Track[]) => void;
  addToQueue: (tracks: Track[]) => void;
  removeAt: (i: number) => void;
  moveInQueue: (from: number, to: number) => void;
  clearQueue: () => void;
  jumpTo: (i: number) => void;
  toggle: () => void;
  next: (auto?: boolean) => void;
  prev: () => void;
  seek: (t: number) => void;
  toggleShuffle: () => void;
  cycleRepeat: () => void;
  startWave: (seed?: Track) => Promise<void>;
}

let loadToken = 0;
let failStreak = 0;
let extendingWave = false;
let handlingError = false;
/** A track that hasn't started within this time counts as failed. */
const START_TIMEOUT_MS = 12000;
let startTimer: ReturnType<typeof setTimeout> | undefined;

/** Services already tried for a failing song (keyed by the original track id). */
const triedSources = new Map<string, Set<Source>>();
/** Replacement copy id -> the original track it stands in for. */
const altOf = new Map<string, Track>();

/**
 * When a track can't be played (blocked stream, encrypted upload…), look for the
 * same song in other enabled services, one after another, and play the first copy
 * that is found. If that copy fails too, the next service is tried.
 */
async function findAlternative(failed: Track, check = false): Promise<Track | null> {
  const original = altOf.get(failed.id) ?? failed;
  const tried = triedSources.get(original.id) ?? new Set<Source>([original.source]);
  tried.add(failed.source);
  triedSources.set(original.id, tried);
  const enabled = useSettings.getState().enabledSources;
  const order: Source[] = ["soundcloud", "youtube", "yandex", "vk"];
  for (const src of order.filter((s) => !tried.has(s) && enabled[s])) {
    tried.add(src);
    try {
      const found = await api.search(src, `${original.artist} ${original.title}`, 6);
      const alt = best({ title: original.title, artist: original.artist, duration: original.duration }, found);
      if (!alt) continue;
      if (check && !(await isPlayable(alt))) continue;
      altOf.set(alt.id, original);
      return alt;
    } catch {
      /* this service is unavailable (not signed in etc.) — try the next */
    }
  }
  return null;
}

async function playAlternative(failed: Track): Promise<boolean> {
  const original = altOf.get(failed.id) ?? failed;
  const alt = await findAlternative(failed);
  if (!alt) return false;
  const st = usePlayer.getState();
  if (st.queue[st.index]?.id !== failed.id) return true; // user moved on
  const queue = st.queue.slice();
  queue[st.index] = alt;
  usePlayer.setState({ queue });
  toast(`«${original.title}» играет из ${sourceName(alt.source)}`);
  loadCurrent(true);
  return true;
}

/**
 * Checking ahead: the next few tracks in the queue are tested in the background
 * (link resolved + the first bytes actually downloaded). A track that doesn't work
 * is swapped for a working copy from another service before its turn comes;
 * if there's no copy, it's marked unavailable and skipped.
 */
const CHECK_AHEAD = 3;
const CHECK_VALID_MS = 45 * 60 * 1000;
const checkedOk = new Map<string, number>();
let checking = false;

async function isPlayable(t: Track): Promise<boolean> {
  try {
    const local = useLibrary.getState().downloads[t.id]?.path;
    if (local) return true;
    const stream = await api.resolveStream(t);
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 10000);
    try {
      const r = await fetch(stream.url, { headers: { Range: "bytes=0-1" }, signal: ctl.signal });
      const ok = r.ok || r.status === 206;
      ctl.abort(); // don't download the rest
      return ok;
    } finally {
      clearTimeout(timer);
    }
  } catch {
    return false;
  }
}

async function checkAhead() {
  if (checking) return;
  checking = true;
  try {
    for (let step = 1; step <= CHECK_AHEAD; step++) {
      const { queue, index } = usePlayer.getState();
      const t = queue[index + step];
      if (!t) break;
      if (t.unavailable) continue;
      const at = checkedOk.get(t.id);
      if (at && Date.now() - at < CHECK_VALID_MS) continue;
      if (await isPlayable(t)) {
        checkedOk.set(t.id, Date.now());
        continue;
      }
      const alt = await findAlternative(t, true);
      const st = usePlayer.getState();
      const pos = st.queue.findIndex((q, i) => i > st.index && q.id === t.id);
      if (pos < 0) continue; // queue changed meanwhile
      const q = st.queue.slice();
      if (alt) {
        q[pos] = alt;
        checkedOk.set(alt.id, Date.now());
        toast(`«${t.title}» не грузится — заранее заменён на ${sourceName(alt.source)}`);
      } else {
        q[pos] = { ...t, unavailable: true };
        toast(`«${t.title}» не грузится нигде — будет пропущен`);
      }
      usePlayer.setState({ queue: q });
    }
  } finally {
    checking = false;
  }
}

/** Shared failure path: try another service, otherwise report and skip. */
/** Tracks already re-fetched once after a failure (links expire after a few hours). */
const refreshed = new Set<string>();

async function onTrackFailed(track: Track, reason: string) {
  if (handlingError) return;
  handlingError = true;
  try {
    usePlayer.setState({ loading: true, playing: false });
    // 1) Same track, fresh link: fixes "paused for long, then play" and one-off glitches.
    if (!refreshed.has(track.id) && !useLibrary.getState().downloads[track.id]) {
      refreshed.add(track.id);
      const at = engine.el.currentTime || usePlayer.getState().position;
      handlingError = false;
      await loadCurrent(true, at > 1 ? at : 0, true);
      return;
    }
    if (await playAlternative(track)) return;
    usePlayer.setState({ loading: false });
    toast(`«${track.title}» не играет: ${reason}`, "error");
    failStreak++;
    if (failStreak < 4) usePlayer.getState().next(false);
    else failStreak = 0;
  } finally {
    handlingError = false;
  }
}

export const usePlayer = create<PlayerState>((set, get) => ({
  queue: [],
  index: -1,
  unshuffled: null,
  context: "",
  playing: false,
  loading: false,
  position: 0,
  duration: 0,
  buffered: 0,
  repeat: "off",
  shuffle: false,
  wave: false,

  current: () => get().queue[get().index] ?? null,

  playList: (tracks, start = 0, context = "") => {
    const playable = tracks.filter((t) => !t.unavailable);
    if (!playable.length) {
      toast("Нет доступных треков", "error");
      return;
    }
    const first = tracks[start] && !tracks[start].unavailable ? tracks[start] : playable[0];
    let queue = playable;
    let index = queue.indexOf(first);
    let unshuffled: Track[] | null = null;
    if (get().shuffle) {
      unshuffled = queue;
      queue = [first, ...smartShuffle(queue.filter((t) => t !== first))];
      index = 0;
    }
    set({ queue, index, unshuffled, context, wave: false });
    loadCurrent(true);
  },

  playNext: (tracks) => {
    const { queue, index } = get();
    if (index < 0) return get().playList(tracks);
    const q = queue.slice();
    q.splice(index + 1, 0, ...tracks);
    set({ queue: q });
    toast(tracks.length > 1 ? `${tracks.length} треков сыграют следующими` : "Сыграет следующим");
  },

  addToQueue: (tracks) => {
    if (get().index < 0) return get().playList(tracks);
    set({ queue: [...get().queue, ...tracks] });
    toast(tracks.length > 1 ? `В очередь: ${tracks.length} треков` : "Добавлено в очередь");
  },

  removeAt: (i) => {
    const { queue, index } = get();
    if (i === index) return;
    set({ queue: queue.filter((_, j) => j !== i), index: i < index ? index - 1 : index });
  },

  moveInQueue: (from, to) => {
    const { queue, index } = get();
    if (to < 0 || to >= queue.length) return;
    const q = queue.slice();
    const [x] = q.splice(from, 1);
    q.splice(to, 0, x);
    let ni = index;
    if (from === index) ni = to;
    else if (from < index && to >= index) ni--;
    else if (from > index && to <= index) ni++;
    set({ queue: q, index: ni });
  },

  clearQueue: () => {
    const cur = get().current();
    set({ queue: cur ? [cur] : [], index: cur ? 0 : -1, unshuffled: null, wave: false });
  },

  jumpTo: (i) => {
    if (i < 0 || i >= get().queue.length) return;
    set({ index: i });
    loadCurrent(true);
  },

  toggle: () => {
    if (get().index < 0) return;
    if (engine.el.paused) {
      if (!engine.el.src && !get().loading) return loadCurrent(true, get().position);
      engine.play().catch((e) => toast(errText(e), "error"));
    } else engine.pause();
  },

  next: (auto = false) => {
    const { queue, index, repeat } = get();
    if (auto && repeat === "one") {
      engine.seek(0);
      engine.play().catch(() => {});
      return;
    }
    let n = index + 1;
    while (n < queue.length && queue[n].unavailable) n++;
    if (n < queue.length) {
      set({ index: n });
      loadCurrent(true);
    } else if (repeat === "all" && queue.length) {
      // new random order for every lap when shuffle is on
      if (get().shuffle && queue.length > 2) set({ queue: smartShuffle(queue) });
      set({ index: 0 });
      loadCurrent(true);
    } else if (auto) {
      engine.pause();
      engine.seek(0);
    }
    maybeExtendWave();
  },

  prev: () => {
    const { index } = get();
    if (engine.el.currentTime > 4 || index <= 0) {
      engine.seek(0);
      return;
    }
    set({ index: index - 1 });
    loadCurrent(true);
  },

  seek: (t) => {
    engine.seek(t);
    set({ position: t });
  },

  toggleShuffle: () => {
    const { shuffle, queue, index, unshuffled } = get();
    const cur = queue[index];
    if (!shuffle) {
      const rest = smartShuffle(queue.filter((_, i) => i !== index));
      set({ shuffle: true, unshuffled: queue, queue: cur ? [cur, ...rest] : rest, index: cur ? 0 : -1 });
    } else {
      const base = unshuffled ?? queue;
      // Keep tracks added after shuffling.
      const extra = queue.filter((t) => !base.includes(t));
      const restored = [...base, ...extra];
      set({ shuffle: false, unshuffled: null, queue: restored, index: cur ? restored.indexOf(cur) : -1 });
    }
  },

  cycleRepeat: () => {
    const order: Repeat[] = ["off", "all", "one"];
    set({ repeat: order[(order.indexOf(get().repeat) + 1) % 3] });
  },

  startWave: async (seed) => {
    const lib = useLibrary.getState();
    let s = seed;
    if (!s) {
      const pool = [...lib.likes.slice(0, 50), ...lib.history.slice(0, 30).map((h) => h.track)];
      s = pool.length ? pool[Math.floor(Math.random() * pool.length)] : undefined;
    }
    try {
      if (!s) {
        const found = await api.search("youtube", "хиты 2026", 5);
        s = found[Math.floor(Math.random() * found.length)];
        if (!s) throw new Error("не удалось подобрать треки");
      }
      toast(seed ? `Волна по треку «${s.title}»` : "Запускаю «Мою волну»");
      const list = filterWave(await api.radio(s));
      const queue = seed ? [seed, ...list] : list;
      if (!queue.length) throw new Error("волна пустая");
      set({ queue, index: 0, unshuffled: null, shuffle: false, context: "Моя волна", wave: true });
      loadCurrent(true);
    } catch (e) {
      toast(`Волна: ${errText(e)}`, "error");
    }
  },
}));

function filterWave(list: Track[]): Track[] {
  const { dislikes } = useLibrary.getState();
  const skip = useSettings.getState().waveSkipDisliked ? new Set(dislikes) : new Set<string>();
  const inQueue = new Set(usePlayer.getState().queue.map((t) => t.id));
  return list.filter((t) => !skip.has(t.id) && !inQueue.has(t.id));
}

async function maybeExtendWave() {
  const { wave, queue, index } = usePlayer.getState();
  if (!wave || extendingWave || index < queue.length - 3) return;
  const seed = queue[queue.length - 1];
  if (!seed) return;
  extendingWave = true;
  try {
    const more = filterWave(await api.radio(seed));
    if (more.length) usePlayer.setState({ queue: [...usePlayer.getState().queue, ...more] });
  } catch {
    /* try again on next track */
  } finally {
    extendingWave = false;
  }
}

async function loadCurrent(autoplay: boolean, startAt = 0, fresh = false) {
  const track = usePlayer.getState().current();
  if (!track) return;
  const token = ++loadToken;
  preloadedId = "";
  usePlayer.setState({ loading: true, position: startAt, duration: track.duration, buffered: 0 });
  engine.pause();
  try {
    const local = useLibrary.getState().downloads[track.id]?.path;
    const stream = await api.resolveStream(track, local, fresh);
    if (token !== loadToken) return; // user switched track meanwhile
    engine.load(stream);
    if (startAt > 0) engine.seek(startAt);
    // Phones often just hang on a blocked stream without any error event.
    clearTimeout(startTimer);
    startTimer = setTimeout(() => {
      const st = usePlayer.getState();
      if (token !== loadToken || st.playing || engine.el.currentTime > 0) return;
      if (engine.el.paused && !st.loading) return; // waiting for the user to press play
      engine.stop();
      onTrackFailed(track, "не загрузился за 12 секунд");
    }, START_TIMEOUT_MS);
    if (autoplay) await engine.play();
    useLibrary.getState().pushHistory(track);
    failStreak = 0;
  } catch (e) {
    if (token !== loadToken) return;
    // NotAllowedError = autoplay blocked: just wait for the user to press play.
    if (e instanceof DOMException && e.name === "NotAllowedError") {
      usePlayer.setState({ loading: false, playing: false });
      return;
    }
    // The media element's own "error" event handles load failures.
    if (e instanceof DOMException && (e.name === "NotSupportedError" || e.name === "AbortError")) return;
    await onTrackFailed(track, errText(e));
  }
  maybeExtendWave();
}

/**
 * Next track, made instant:
 * 1) a few seconds after a song starts, its link is resolved (cached in Rust);
 * 2) ~40 s before the end, the idle audio deck starts buffering the audio itself,
 *    so when the song ends the next one starts right away.
 */
const PRELOAD_BEFORE_END = isMobile ? 75 : 40; // seconds (phones: slower networks)
let prefetchedId = "";
let preloadedId = "";
let nextStream: { id: string; stream: StreamInfo } | null = null;

function nextTrack(): Track | undefined {
  const { queue, index, repeat } = usePlayer.getState();
  if (repeat === "one") return undefined;
  return queue.slice(index + 1).find((t) => !t.unavailable);
}

function prefetchNext() {
  const next = nextTrack();
  if (!next || next.id === prefetchedId) return;
  prefetchedId = next.id;
  const local = useLibrary.getState().downloads[next.id]?.path;
  setTimeout(() => {
    if (nextTrack()?.id !== next.id) return;
    api
      .resolveStream(next, local)
      .then((stream) => {
        nextStream = { id: next.id, stream };
        maybePreload(); // short songs: may already be near the end
      })
      .catch(() => {
        prefetchedId = ""; // try again next time
      });
  }, 2500);
}

function maybePreload() {
  const el = engine.el;
  const next = nextTrack();
  if (!next || preloadedId === next.id) return;
  if (!nextStream || nextStream.id !== next.id) {
    prefetchNext(); // queue changed (wave extended, shuffle, edits): resolve the new next track
    return;
  }
  const left = (isFinite(el.duration) ? el.duration : usePlayer.getState().duration) - el.currentTime;
  if (!(left > 0 && left <= PRELOAD_BEFORE_END)) return;
  preloadedId = next.id;
  engine.preload(nextStream.stream);
}

/** Network switched (Wi-Fi <-> mobile): old links are dead, re-fetch what's playing. */
let netTimer: ReturnType<typeof setTimeout> | undefined;
function onNetworkChange() {
  clearTimeout(netTimer);
  netTimer = setTimeout(async () => {
    if (!navigator.onLine) return;
    prefetchedId = "";
    refreshed.clear();
    await api.networkChanged().catch(() => {});
    const st = usePlayer.getState();
    const cur = st.current();
    if (!cur || useLibrary.getState().downloads[cur.id]) return;
    const el = engine.el;
    // stuck (loading / stalled / error) -> restart from the same spot with a fresh link
    const stuck = st.loading || el.error != null || (!el.paused && el.readyState < 3);
    if (stuck) await loadCurrent(st.playing || st.loading, el.currentTime || st.position, true);
  }, 1500);
}

/** Wires the audio element to the store. Call once in the main window. */
export function bindEngine() {
  const s = useSettings.getState();
  engine.setVolume(s.volume, s.muted);
  engine.setRate(s.rate);
  engine.setEq(s.eq);
  useSettings.subscribe((n, p) => {
    if (n.volume !== p.volume || n.muted !== p.muted) engine.setVolume(n.volume, n.muted);
    if (n.rate !== p.rate) engine.setRate(n.rate);
    if (n.eq !== p.eq) engine.setEq(n.eq);
  });

  window.addEventListener("online", onNetworkChange);
  (navigator as any).connection?.addEventListener?.("change", onNetworkChange);

  // Two audio decks: events from the idle (preloading) deck are ignored.
  const el = () => engine.el;
  const on = (type: string, fn: () => void) => {
    for (const d of engine.elements) d.addEventListener(type, (e) => e.target === engine.el && fn());
  };
  let lastPos = 0;
  on("timeupdate", () => {
    const t = el().currentTime;
    if (Math.abs(t - lastPos) >= 0.25) {
      lastPos = t;
      usePlayer.setState({ position: t });
    }
    maybePreload();
  });
  on("durationchange", () => {
    if (isFinite(el().duration) && el().duration > 0) usePlayer.setState({ duration: el().duration });
  });
  on("progress", () => {
    const b = el().buffered;
    if (b.length) usePlayer.setState({ buffered: b.end(b.length - 1) });
  });
  on("play", () => usePlayer.setState({ playing: true }));
  on("pause", () => usePlayer.setState({ playing: false }));
  // A song that gets stuck in its last seconds (the server is slow to send the
  // tail of the file) never fires "ended" — that was the long "loading" after a
  // song. If playback stalls this close to the end, move on to the next track.
  let endGuard: ReturnType<typeof setTimeout> | undefined;
  const left = () => {
    const d = isFinite(el().duration) && el().duration > 0 ? el().duration : usePlayer.getState().duration;
    return d > 0 ? d - el().currentTime : Infinity;
  };
  const armEndGuard = () => {
    clearTimeout(endGuard);
    if (left() > 3) return;
    const at = el().currentTime;
    const deck = el();
    endGuard = setTimeout(() => {
      if (deck !== el() || deck.paused) return;
      if (deck.currentTime - at < 0.25 && left() <= 3) usePlayer.getState().next(true);
    }, 1200);
  };
  on("waiting", () => {
    usePlayer.setState({ loading: true });
    armEndGuard();
  });
  on("stalled", armEndGuard);
  on("playing", () => {
    clearTimeout(endGuard);
    clearTimeout(startTimer);
    failStreak = 0;
    usePlayer.setState({ loading: false, playing: true });
    const cur = usePlayer.getState().current();
    if (cur) {
      refreshed.delete(cur.id); // it works now: allow another refresh later
      checkedOk.set(cur.id, Date.now());
    }
    prefetchNext();
    setTimeout(() => void checkAhead(), 4000); // let the current song get going first
    // precise lyrics sync for this song (and the next one, ahead of time)
    setTimeout(() => {
      const c = usePlayer.getState().current();
      if (c) requestPrecise([c, nextTrack()].filter(Boolean) as Track[]);
    }, 1500);
  });
  on("canplay", () => usePlayer.setState({ loading: false }));
  on("ended", () => {
    clearTimeout(endGuard);
    usePlayer.getState().next(true);
  });
  on("error", () => {
    const t = usePlayer.getState().current();
    if (!t || !el().src) return;
    onTrackFailed(t, "поток не загрузился");
  });
}
