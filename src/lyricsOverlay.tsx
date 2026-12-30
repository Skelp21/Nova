import { emit, listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { LogicalSize } from "@tauri-apps/api/dpi";
import { ChevronsLeft, ChevronsRight, Lock, Minus, Palette, Plus, X } from "lucide-react";
import { StrictMode, useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { api } from "./lib/api";
import { activeIndex, lineEnd, lineWords, parseLrc, songPace } from "./lib/lrc";
import { fmtOffset, getOffset, OFFSET_KEY, setOffset } from "./lib/lyricOffset";
import { ALIGNED_PREFIX, getAligned } from "./lib/preciseSync";
import type { LyricsState } from "./lib/integrations";
import type { Lyrics } from "./lib/types";
import { LyricCard } from "./components/LyricCard";
import { loadStyle, saveStyle, STYLE_KEY, type LyricStyle } from "./lib/lyricStyle";
import "./styles/app.css";

try {
  const v = JSON.parse(localStorage.getItem("nota-theme-vars") || "null");
  if (v) for (const k of ["bg", "card", "fg", "accent"]) document.documentElement.style.setProperty(`--${k}`, v[k]);
} catch {
  /* defaults from CSS */
}

const win = getCurrentWindow();
function Overlay() {
  const [s, setS] = useState<LyricsState | null>(null);
  const [lyr, setLyr] = useState<Lyrics | null>(null);
  const [status, setStatus] = useState("");
  const [now, setNow] = useState(0);
  const [style, setStyle] = useState<LyricStyle>(loadStyle);
  const [locked, setLocked] = useState(false);
  const got = useRef<{ state: LyricsState; at: number } | null>(null);

  // style edited in the main window: live update (+ suggested window size for a preset)
  useEffect(() => {
    const onStorage = (e: StorageEvent) => e.key === STYLE_KEY && setStyle(loadStyle());
    window.addEventListener("storage", onStorage);
    const un = listen<LyricStyle>("lyr:style", (e) => setStyle(e.payload));
    const unSize = listen<{ width: number; height: number }>("lyr:resize", (e) => {
      win.setSize(new LogicalSize(e.payload.width, e.payload.height)).catch(() => {});
    });
    return () => {
      window.removeEventListener("storage", onStorage);
      un.then((f) => f());
      unSize.then((f) => f());
    };
  }, []);
  const changeStyle = (f: (s: LyricStyle) => LyricStyle) =>
    setStyle((prev) => {
      const next = f(prev);
      saveStyle(next);
      return next;
    });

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
  // real audio length (a video version may differ from the catalogue length)
  const durKey = s?.duration ? Math.round(s.duration / 5) : 0;
  useEffect(() => {
    setLyr(null);
    if (!track) return setStatus("Ничего не играет");
    let alive = true;
    setStatus("Ищу текст…");
    api
      .lyrics(track.title, track.artist, Math.round(s?.duration || track.duration))
      .then((l) => alive && (setLyr(l), setStatus(l.synced || l.plain ? "" : "Текст не найден")))
      .catch(() => alive && setStatus("Текст не найден"));
    return () => {
      alive = false;
    };
  }, [track?.id, durKey]);

  // smooth clock between updates from the main window
  useEffect(() => {
    let raf = 0;
    const tick = () => {
      const g = got.current;
      if (g) {
        // extrapolate between updates, but never more than ~1.5 s (updates come every second)
        const dt = g.state.playing ? Math.min(1.5, (performance.now() - g.at) / 1000) * (g.state.rate || 1) : 0;
        setNow(g.state.position + dt);
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, []);

  // precise word timings (made in the main window by the voice model), if ready
  const [aligned, setAligned] = useState(() => getAligned(track?.id));
  useEffect(() => {
    setAligned(getAligned(track?.id));
    const onStorage = (e: StorageEvent) => e.key === ALIGNED_PREFIX + track?.id && setAligned(getAligned(track?.id));
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [track?.id]);
  const lines = useMemo(() => aligned?.lines ?? (lyr?.synced ? parseLrc(lyr.synced) : []), [lyr, aligned]);
  const pace = useMemo(() => songPace(lines), [lines]);
  // manual sync correction for this track (+ = text later)
  const [offset, setOff] = useState(0);
  useEffect(() => setOff(getOffset(track?.id)), [track?.id]);
  useEffect(() => {
    const onStorage = (e: StorageEvent) => e.key === OFFSET_KEY && setOff(getOffset(track?.id));
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [track?.id]);
  const nudge = (d: number) => {
    if (!track) return;
    const v = offset + d;
    setOffset(track.id, v);
    setOff(getOffset(track.id));
  };
  const t = now - offset;
  const i = lines.length ? activeIndex(lines, t) : -1;
  const plain = !lines.length && lyr?.plain ? lyr.plain.split("\n").filter((l) => l.trim()) : [];
  // no timing: show plain lines spread over the song
  const pi = plain.length && s?.duration ? Math.min(plain.length - 1, Math.max(0, Math.floor((t / s.duration) * plain.length))) : 0;

  const texts = lines.length ? lines.map((l) => l.text) : plain;
  const at = lines.length ? i : pi;

  // karaoke: how far into the current line we are
  let progress = 0;
  let words: ReturnType<typeof lineWords> | undefined;
  if (lines.length && i >= 0) {
    const L = lines[i];
    const end = lineEnd(L.text, L.time, lines[i + 1]?.time, s?.duration ?? 0, pace);
    progress = Math.max(0, Math.min(1, (t - L.time) / Math.max(0.3, end - L.time)));
    words = lineWords(L.text, L.time, end, L.words);
  } else if (plain.length && s?.duration) {
    const per = s.duration / plain.length;
    progress = Math.max(0, Math.min(1, (t - pi * per) / per));
  }

  const lock = async () => {
    setLocked(true);
    await win.setIgnoreCursorEvents(true).catch(() => {});
  };

  return (
    <div className={`lyr-wrap ${locked ? "locked" : ""}`} data-tauri-drag-region>
      <LyricCard
        style={style}
        title={track?.title}
        artist={track?.artist}
        cover={track?.cover}
        lines={{ texts, index: at, status, progress, words }}
        dragRegion
      />
      {!locked && (
        <div className="lyr-tools">
          <button className="icon-btn small" title="Текст раньше (если опаздывает)" onClick={() => nudge(-0.25)}>
            <ChevronsLeft size={14} />
          </button>
          <span className="lyr-offset" title="Сдвиг текста для этого трека. Двойной клик — сброс" onDoubleClick={() => track && (setOffset(track.id, 0), setOff(0))}>
            {fmtOffset(offset)}
          </span>
          <button className="icon-btn small" title="Текст позже (если спешит)" onClick={() => nudge(0.25)}>
            <ChevronsRight size={14} />
          </button>
          <button className="icon-btn small" title="Меньше" onClick={() => changeStyle((p) => ({ ...p, fontSize: Math.max(14, p.fontSize - 2) }))}>
            <Minus size={14} />
          </button>
          <button className="icon-btn small" title="Больше" onClick={() => changeStyle((p) => ({ ...p, fontSize: Math.min(72, p.fontSize + 2) }))}>
            <Plus size={14} />
          </button>
          <button className="icon-btn small" title="Стиль: пресеты, цвета, размеры" onClick={() => emit("lyr:open-style").catch(() => {})}>
            <Palette size={14} />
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
      {!locked && <div className="lyr-resize" onMouseDown={() => win.startResizeDragging("SouthEast").catch(() => {})} />}
    </div>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Overlay />
  </StrictMode>,
);
