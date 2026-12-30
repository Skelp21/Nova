import type { CSSProperties } from "react";
import { FONT_STACKS, textColorOf, type LyricStyle } from "../lib/lyricStyle";
import { sizedCover } from "./Cover";

export interface LyricLines {
  before: string[];
  current: string;
  after: string[];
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
      <div className="lc-lines" {...drag}>
        {before.map((l, i) => (
          <p key={`b${i}`} className="lc-side" {...drag}>
            {l || "♪"}
          </p>
        ))}
        <p key={`c${animKey ?? ""}`} className="lc-cur" {...drag}>
          {lines.current || "♪"}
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
