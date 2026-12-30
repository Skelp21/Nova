import { emit, listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { Lock, Minus, PaintBucket, Plus, X } from "lucide-react";
import { StrictMode, useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { api } from "./lib/api";
import { activeIndex, parseLrc } from "./lib/lrc";
import type { LyricsState } from "./lib/integrations";
import type { Lyrics } from "./lib/types";
import "./styles/app.css";

try {
  const v = JSON.parse(localStorage.getItem("nota-theme-vars") || "null");
  if (v) for (const k of ["bg", "card", "fg", "accent"]) document.documentElement.style.setProperty(`--${k}`, v[k]);
} catch {
  /* defaults from CSS */
}

const win = getCurrentWindow();
const PREF = "nota-lyr-overlay";
interface Prefs {
  size: number; // px of the current line
  bg: boolean; // dark card behind the text
}
function loadPrefs(): Prefs {
  try {
    return { size: 30, bg: true, ...JSON.parse(localStorage.getItem(PREF) || "{}") };
  } catch {
    return { size: 30, bg: true };
  }
}

function Overlay() {
  const [s, setS] = useState<LyricsState | null>(null);
  const [lyr, setLyr] = useState<Lyrics | null>(null);
  const [status, setStatus] = useState("");
  const [now, setNow] = useState(0);
  const [prefs, setPrefs] = useState<Prefs>(loadPrefs);
  const [locked, setLocked] = useState(false);
  const got = useRef<{ state: LyricsState; at: number } | null>(null);

  useEffect(() => {
    localStorage.setItem(PREF, JSON.stringify(prefs));
  }, [prefs]);

  // player state from the main window
  useEffect(() => {
    const un = listen<LyricsState>("lyr:state", (e) => {
      got.current = { state: e.payload, at: performance.now() };
      setS(e.payload);
    });
    const unlock = listen("lyr:unlock", () => {
      setLocked(false);
      win.setIgnoreCursorEvents(false).catch(() => {});
    });
    emit("lyr:ready");
    const bye = () => emit("lyr:bye");
    window.addEventListener("beforeunload", bye);
    return () => {
      un.then((f) => f());
      unlock.then((f) => f());
    };
  }, []);

  // lyrics for the current track
  const track = s?.track;
  useEffect(() => {
    setLyr(null);
    if (!track) return setStatus("Ничего не играет");
    let alive = true;
    setStatus("Ищу текст…");
    api
      .lyrics(track.title, track.artist, track.duration)
      .then((l) => alive && (setLyr(l), setStatus(l.synced || l.plain ? "" : "Текст не найден")))
      .catch(() => alive && setStatus("Текст не найден"));
    return () => {
      alive = false;
    };
  }, [track?.id]);

  // smooth clock between updates from the main window
  useEffect(() => {
    let raf = 0;
    const tick = () => {
      const g = got.current;
      if (g) setNow(g.state.position + (g.state.playing ? (performance.now() - g.at) / 1000 : 0));
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, []);

  const lines = useMemo(() => (lyr?.synced ? parseLrc(lyr.synced) : []), [lyr]);
  const i = lines.length ? activeIndex(lines, now) : -1;
  const plain = !lines.length && lyr?.plain ? lyr.plain.split("\n").filter((l) => l.trim()) : [];
  // no timing: show plain lines spread over the song
  const pi = plain.length && s?.duration ? Math.min(plain.length - 1, Math.floor((now / s.duration) * plain.length)) : 0;

  const prev = lines.length ? lines[i - 1]?.text : plain[pi - 1];
  const cur = lines.length ? (i >= 0 ? lines[i].text || "♪" : "♪") : plain[pi];
  const next = lines.length ? lines[i + 1]?.text : plain[pi + 1];

  const lock = async () => {
    setLocked(true);
    await win.setIgnoreCursorEvents(true).catch(() => {});
  };

  return (
    <div
      className={`lyr-card ${prefs.bg ? "with-bg" : ""} ${locked ? "locked" : ""}`}
      style={{ ["--lyr-size" as string]: `${prefs.size}px` }}
      data-tauri-drag-region
    >
      {!locked && (
        <div className="lyr-tools">
          <span className="ellipsis lyr-title" data-tauri-drag-region>
            {track ? `${track.artist} — ${track.title}` : "Yarvi"}
          </span>
          <button className="icon-btn small" title="Меньше" onClick={() => setPrefs((p) => ({ ...p, size: Math.max(16, p.size - 2) }))}>
            <Minus size={14} />
          </button>
          <button className="icon-btn small" title="Больше" onClick={() => setPrefs((p) => ({ ...p, size: Math.min(64, p.size + 2) }))}>
            <Plus size={14} />
          </button>
          <button className="icon-btn small" title="Фон" onClick={() => setPrefs((p) => ({ ...p, bg: !p.bg }))}>
            <PaintBucket size={14} />
          </button>
          <button className="icon-btn small" title="Закрепить: окно перестанет мешать кликам" onClick={lock}>
            <Lock size={14} />
          </button>
          <button
            className="icon-btn small"
            title="Закрыть"
            onClick={async () => {
              await emit("lyr:bye");
              win.close();
            }}
          >
            <X size={14} />
          </button>
        </div>
      )}
      <div className="lyr-lines" data-tauri-drag-region>
        {cur || status ? (
          <>
            <p className="lyr-side" data-tauri-drag-region>
              {prev || " "}
            </p>
            <p className="lyr-cur" key={`${track?.id}-${lines.length ? i : pi}`} data-tauri-drag-region>
              {cur || status}
            </p>
            <p className="lyr-side" data-tauri-drag-region>
              {next || " "}
            </p>
          </>
        ) : null}
      </div>
      {!locked && <div className="lyr-resize" onMouseDown={() => win.startResizeDragging("SouthEast").catch(() => {})} />}
    </div>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Overlay />
  </StrictMode>,
);
