import { create } from "zustand";
import { invoke } from "@tauri-apps/api/core";
import { normKey } from "../lib/format";
import type { Track } from "../lib/types";

/** Broad genre groups shown in the app (service genres are mapped onto these). */
const GROUPS: [RegExp, string][] = [
  [/phonk/i, "Фонк"],
  [/metal|metall/i, "Метал"],
  [/rap|hip.?hop|trap|drill|grime|рэп|хип/i, "Рэп / Хип-хоп"],
  [/r&b|rnb|soul|funk/i, "R&B / Соул"],
  [/rock|punk|grunge|рок/i, "Рок"],
  [/alternative|indie|альтерн|инди/i, "Альтернатива / Инди"],
  [/techno|house|electr|edm|dance|trance|dubstep|drum|bass|club|электр|танц/i, "Электроника"],
  [/pop|поп|эстрад/i, "Поп"],
  [/jazz|blues|джаз/i, "Джаз / Блюз"],
  [/classical|soundtrack|film|game|score|anime|класс/i, "Классика / Саундтреки"],
  [/latin|reggaeton|reggae|brazil|african|латин/i, "Латино / Регги"],
  [/folk|country|acoustic|singer|шансон|фолк/i, "Фолк / Шансон"],
  [/kid|child|детск/i, "Детское"],
];

export const UNKNOWN = "Не определён";

export function groupOf(raw: string | undefined): string {
  if (!raw) return UNKNOWN;
  for (const [re, name] of GROUPS) if (re.test(raw)) return name;
  return "Другое";
}

const KEY = "nota-genres";
type Cache = Record<string, string>; // normKey -> service genre

function loadCache(): Cache {
  try {
    return JSON.parse(localStorage.getItem(KEY) || "{}");
  } catch {
    return {};
  }
}

const keyOf = (t: Track) => normKey(t.artist, t.title);

interface GenresState {
  /** normKey -> raw genre ("" = looked up, nothing found this session). */
  raw: Cache;
  pending: number;
  done: number;
  /** Look up genres for the tracks that don't have one yet (background, batched). */
  ensure: (tracks: Track[]) => void;
}

const inFlight = new Set<string>();
let queue: Track[] = [];
let running = false;
let saveTimer: ReturnType<typeof setTimeout> | undefined;

function persist(raw: Cache) {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    // keep only real genres on disk; "not found" is retried next launch
    const out: Cache = {};
    for (const [k, v] of Object.entries(raw)) if (v) out[k] = v;
    try {
      localStorage.setItem(KEY, JSON.stringify(out));
    } catch {
      /* storage full: keep in memory */
    }
  }, 800);
}

export const useGenres = create<GenresState>((set, get) => ({
  raw: loadCache(),
  pending: 0,
  done: 0,

  ensure: (tracks) => {
    const raw = get().raw;
    const fresh: Track[] = [];
    for (const t of tracks) {
      const k = keyOf(t);
      if (k in raw || inFlight.has(k) || !t.artist) continue;
      inFlight.add(k);
      fresh.push(t);
    }
    if (!fresh.length) return;
    queue.push(...fresh);
    set({ pending: get().pending + fresh.length });
    if (!running) void run();
  },
}));

async function run() {
  running = true;
  try {
    while (queue.length) {
      const batch = queue.splice(0, 16);
      const items = batch.map((t) => ({ id: keyOf(t), artist: t.artist, title: t.title }));
      let res: Record<string, string> = {};
      try {
        res = await invoke<Record<string, string>>("track_genres", { items });
      } catch {
        await new Promise((r) => setTimeout(r, 3000));
      }
      const raw = { ...useGenres.getState().raw };
      for (const it of items) {
        inFlight.delete(it.id);
        if (it.id in res) raw[it.id] = res[it.id];
      }
      const s = useGenres.getState();
      useGenres.setState({ raw, done: s.done + batch.length });
      persist(raw);
    }
  } finally {
    running = false;
    useGenres.setState({ pending: 0, done: 0 });
  }
}

/** Broad genre of a track (or UNKNOWN). */
export function genreOf(t: Track, raw: Cache = useGenres.getState().raw): string {
  return groupOf(raw[keyOf(t)]);
}

/** Genre -> count, most common first (UNKNOWN last). */
export function genreCounts(tracks: Track[], raw: Cache): [string, number][] {
  const m = new Map<string, number>();
  for (const t of tracks) {
    const g = genreOf(t, raw);
    m.set(g, (m.get(g) ?? 0) + 1);
  }
  return [...m.entries()].sort((a, b) => (a[0] === UNKNOWN ? 1 : b[0] === UNKNOWN ? -1 : b[1] - a[1]));
}
