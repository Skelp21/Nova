import { useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { lineWords, type SungWord } from "../lib/lrc";
import { FONT_STACKS, textColorOf, type LyricStyle } from "../lib/lyricStyle";
import { sizedCover } from "./Cover";

export interface LyricLines {
  /** All lines of the song (or a sample). */
  texts: string[];
  /** Index of the line being sung now (-1 = before the first line). */
  index: number;
  /** Shown when there are no lines (searching, not found…). */
  status?: string;
  /** 0..1: how much of the current line has been sung (for karaoke highlighting). */
  progress?: number;
  /** Words of the current line with their timing inside it (optional). */
  words?: SungWord[];
}

/** The current line, word by word, lit up as it is sung. */
function SungLine({ text, progress, words, mode }: { text: string; progress: number; words?: SungWord[]; mode: LyricStyle["karaoke"] }) {
  const list = words ?? lineWords(text, 0, 1);
  return (
    <>
      {list.map((w, i) => {
        const local = w.to > w.from ? (progress - w.from) / (w.to - w.from) : progress >= w.from ? 1 : 0;
        const p = local < 0 ? 0 : local > 1 ? 1 : local;
        const state = p >= 1 ? "done" : p > 0 ? "now" : "todo";
        const style =
          mode === "fill" ? ({ "--w": `${(p * 100).toFixed(1)}%` } as CSSProperties) : mode === "bounce" && state === "now" ? ({ "--w": p } as CSSProperties) : undefined;
        return (
          <span key={i} className={`lc-w lc-w-${state}`} style={style}>
            {w.text}
          </span>
        );
      })}
    </>
  );
}

/**
 * The lyrics card itself: used by the floating window and by the style editor preview.
 */
export function LyricCard({
  style: s,
  title,
  artist,
  cover,
  lines,
  dragRegion = false,
}: {
  style: LyricStyle;
  title?: string;
  artist?: string;
  cover?: string | null;
  lines: LyricLines;
  animKey?: string | number;
  dragRegion?: boolean;
}) {
  const fg = textColorOf(s);
  const vars = {
    "--lc-bg": s.bgColor,
    "--lc-fg": fg,
    "--lc-size": `${s.fontSize}px`,
    "--lc-radius": `${s.radius}px`,
    "--lc-hi": s.karaokeColor === "auto" ? fg : s.karaokeColor,
    fontFamily: FONT_STACKS[s.font],
    textAlign: s.align,
  } as CSSProperties;
  const drag = dragRegion ? { "data-tauri-drag-region": true } : {};
  const n = Math.max(1, s.lines);
  const sing = s.karaoke !== "none";
  const texts = lines.texts.length ? lines.texts : [lines.status || "♪"];
  const index = Math.max(0, Math.min(texts.length - 1, lines.index));
  const k = Math.max(0, Math.floor((n - 1) / 2)); // neighbours above/below in "focus"

  // one long ribbon of lines that slides smoothly to the current line
  const view = useRef<HTMLDivElement>(null);
  const items = useRef(new Map<number, HTMLParagraphElement>());
  const [shift, setShift] = useState(0);
  const [ready, setReady] = useState(false);
  const measure = () => {
    const v = view.current;
    const el = items.current.get(index);
    if (!v || !el) return;
    const target = s.layout === "focus" ? v.clientHeight / 2 - (el.offsetTop + el.offsetHeight / 2) : -el.offsetTop;
    setShift(target);
  };
  const measureRef = useRef(measure);
  measureRef.current = measure;
  useLayoutEffect(measure, [index, texts.length, texts[index], s.fontSize, s.layout, s.font, s.iconSize, s.lines]);
  useLayoutEffect(() => {
    const v = view.current;
    if (!v) return;
    const ro = new ResizeObserver(() => measureRef.current());
    ro.observe(v);
    // the first position is set without animation
    const r = requestAnimationFrame(() => setReady(true));
    return () => {
      ro.disconnect();
      cancelAnimationFrame(r);
    };
  }, []);
  const from = Math.max(0, index - 8);
  const to = Math.min(texts.length, index + 12);
  const cls = [
    "lc",
    `lc-${s.layout}`,
    `lc-bg-${s.bg}`,
    s.blur ? "lc-blur" : "",
    s.glow ? "lc-glow" : "",
    s.vignette ? "lc-vignette" : "",
    s.align === "center" ? "lc-center" : "",
    sing ? `lc-k lc-k-${s.karaoke}` : "",
  ].join(" ");

  return (
    <div className={cls} style={vars} {...drag}>
      {s.bg === "cover" && (
        <div className="lc-backdrop" {...drag}>
          {cover && <img src={sizedCover(cover, 120)} referrerPolicy="no-referrer" draggable={false} alt="" />}
          <div className="lc-tint" />
        </div>
      )}
      {s.iconSize > 0 && (
        <div className="lc-head" {...drag}>
          {cover ? (
            <img
              className="lc-cover"
              src={sizedCover(cover, s.iconSize)}
              style={{ width: s.iconSize, height: s.iconSize }}
              referrerPolicy="no-referrer"
              draggable={false}
              alt=""
            />
          ) : (
            <div className="lc-cover lc-cover-empty" style={{ width: s.iconSize, height: s.iconSize }} />
          )}
          <div className="lc-meta" {...drag}>
            <div className="lc-title">{title || "Название трека"}</div>
            <div className="lc-sub">{s.layout === "card" ? `Трек · ${artist || "Исполнитель"}` : artist || "Исполнитель"}</div>
          </div>
        </div>
      )}
      <div ref={view} className={`lc-lines lc-anim-${s.anim}`} {...drag}>
        <div className={`lc-track ${ready ? "" : "lc-instant"}`} style={{ transform: `translateY(${shift}px)` }} {...drag}>
          {texts.slice(from, to).map((t, j) => {
            const i = from + j;
            const d = i - index;
            const visible = s.layout === "focus" ? Math.abs(d) <= k : d >= 0 && d < n;
            const cls = [
              "lc-line",
              d === 0 ? "lc-active" : "lc-side",
              d < 0 ? "lc-past" : d > 0 ? "lc-future" : "",
              visible ? "" : "lc-hidden",
            ].join(" ");
            return (
              <p
                key={i}
                ref={(el) => {
                  if (el) items.current.set(i, el);
                  else items.current.delete(i);
                }}
                className={cls}
                {...drag}
              >
                {d === 0 && sing && t.trim() && t !== "♪" && lines.texts.length ? (
                  <SungLine text={t} progress={lines.progress ?? 0} words={lines.words} mode={s.karaoke} />
                ) : (
                  t || "♪"
                )}
              </p>
            );
          })}
        </div>
      </div>
    </div>
  );
}

/** Invented sample text for previews. */
export const SAMPLE_TEXTS = [
  "Город засыпает под шум дождя",
  "Я снова один на краю окна",
  "Здесь будет текст песни — строка за строкой",
  "Слова загораются в такт музыке",
  "Следующая строка уже на подходе",
  "И музыка снова ведёт за собой",
  "Пока не закончится песня",
];
export const SAMPLE_LINES: LyricLines = { texts: SAMPLE_TEXTS, index: 2 };
