import type { CSSProperties } from "react";
import { lineWords, type SungWord } from "../lib/lrc";
import { FONT_STACKS, textColorOf, type LyricStyle } from "../lib/lyricStyle";
import { sizedCover } from "./Cover";

export interface LyricLines {
  before: string[];
  current: string;
  after: string[];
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
 * `animKey` changes when the current line changes (small slide-in animation).
 */
export function LyricCard({
  style: s,
  title,
  artist,
  cover,
  lines,
  animKey,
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

  let before: string[] = [];
  let after: string[] = [];
  if (s.layout === "card") {
    after = lines.after.slice(0, n - 1);
  } else {
    const k = Math.max(0, Math.floor((n - 1) / 2));
    before = lines.before.slice(-k);
    after = lines.after.slice(0, n - 1 - before.length);
  }
  const cls = [
    "lc",
    `lc-${s.layout}`,
    `lc-bg-${s.bg}`,
    s.blur ? "lc-blur" : "",
    s.glow ? "lc-glow" : "",
    s.vignette ? "lc-vignette" : "",
    s.align === "center" ? "lc-center" : "",
    s.karaoke !== "none" ? `lc-k lc-k-${s.karaoke}` : "",
  ].join(" ");
  const sing = s.karaoke !== "none" && lines.current.trim() && lines.current !== "♪";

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
      <div key={`l${animKey ?? ""}`} className={`lc-lines lc-anim-${s.anim}`} {...drag}>
        {before.map((l, i) => (
          <p key={`b${i}`} className="lc-side" {...drag}>
            {l || "♪"}
          </p>
        ))}
        <p className="lc-cur lc-now" {...drag}>
          {sing ? <SungLine text={lines.current} progress={lines.progress ?? 0} words={lines.words} mode={s.karaoke} /> : lines.current || "♪"}
        </p>
        {after.map((l, i) => (
          <p key={`a${i}`} className={s.layout === "card" ? "lc-cur lc-more" : "lc-side"} {...drag}>
            {l || "♪"}
          </p>
        ))}
      </div>
    </div>
  );
}

/** Invented sample text for previews. */
export const SAMPLE_LINES: LyricLines = {
  before: ["Город засыпает под шум дождя", "Я снова один на краю окна"],
  current: "Здесь будет текст песни — строка за строкой",
  after: ["Слова загораются в такт музыке", "Следующая строка уже на подходе", "И музыка снова ведёт за собой", "Пока не закончится песня"],
};
