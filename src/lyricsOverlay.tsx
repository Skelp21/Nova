import { emit, listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { LogicalSize } from "@tauri-apps/api/dpi";
import { Lock, Minus, Palette, Plus, X } from "lucide-react";
import { StrictMode, useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { api } from "./lib/api";
import { activeIndex, lineEnd, lineWords, parseLrc } from "./lib/lrc";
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

  const texts = lines.length ? lines.map((l) => l.text) : plain;
  const at = lines.length ? i : pi;
  const current = texts.length ? (at >= 0 ? texts[at] : "♪") : status;
  const before = texts.length && at > 0 ? texts.slice(Math.max(0, at - 3), at) : [];
  const after = texts.length ? texts.slice(Math.max(0, at + 1), at + 7) : [];
  // karaoke: how far into the current line we are
  let progress = 0;
  let words: ReturnType<typeof lineWords> | undefined;
  if (lines.length && i >= 0) {
    const L = lines[i];
    const end = lineEnd(L.text, L.time, lines[i + 1]?.time, s?.duration ?? 0);
    progress = Math.max(0, Math.min(1, (now - L.time) / Math.max(0.3, end - L.time)));
    words = lineWords(L.text, L.time, end, L.words);
  } else if (plain.length && s?.duration) {
    const per = s.duration / plain.length;
    progress = Math.max(0, Math.min(1, (now - pi * per) / per));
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
        lines={{ before, current: current || " ", after, progress, words }}
        animKey={`${track?.id}-${at}`}
        dragRegion
      />
      {!locked && (
        <div className="lyr-tools">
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
