/** Look of the floating lyrics window: presets + every setting can be tuned. */

export type LyricLayout = "card" | "focus";
export type LyricBg = "color" | "cover" | "none";
export type LyricFont = "sans" | "rounded" | "condensed" | "serif" | "mono";
/** How the next line comes in. */
export type LyricAnim = "slide" | "scroll" | "fade" | "zoom" | "blur" | "none";
/** How the sung part of the current line is highlighted. */
export type LyricKaraoke = "none" | "fill" | "words" | "bounce" | "glow";

export interface LyricStyle {
  layout: LyricLayout; // card: a block of lines; focus: current line big, neighbours small
  bg: LyricBg;
  bgColor: string; // card colour, or the tint over a blurred cover
  textColor: string; // "auto" = white or black, whatever reads better on the background
  fontSize: number; // px, the current line
  iconSize: number; // px, the cover in the header (0 = no header)
  radius: number; // px, corner rounding of the window
  lines: number; // how many lines are visible
  blur: boolean; // blur the lines around the current one
  glow: boolean; // glowing text
  vignette: boolean; // dark soft edges
  font: LyricFont;
  align: "left" | "center";
  anim: LyricAnim;
  karaoke: LyricKaraoke;
  karaokeColor: string; // "auto" = the text colour; not yet sung words are dimmed
  width: number; // suggested window size for the preset
  height: number;
}

export interface LyricPreset {
  id: string;
  name: string;
  style: LyricStyle;
}

const base: LyricStyle = {
  layout: "card",
  bg: "color",
  bgColor: "#4a4a4a",
  textColor: "#ffffff",
  fontSize: 30,
  iconSize: 44,
  radius: 16,
  lines: 4,
  blur: false,
  glow: false,
  vignette: false,
  font: "sans",
  align: "left",
  anim: "slide",
  karaoke: "none",
  karaokeColor: "auto",
  width: 460,
  height: 420,
};

const p = (id: string, name: string, s: Partial<LyricStyle>): LyricPreset => ({ id, name, style: { ...base, ...s } });

export const LYRIC_PRESETS: LyricPreset[] = [
  p("graphite", "Графит", {}),
  p("crimson", "Малиновый неон", { bgColor: "#c8102e", textColor: "#140406", glow: true, vignette: true, lines: 2, fontSize: 26, iconSize: 36, width: 460, height: 260 }),
  p("powder", "Пудра", { bgColor: "#c59a98", textColor: "#3b1c1c", glow: true, vignette: true, lines: 2, fontSize: 24, iconSize: 36, width: 440, height: 250 }),
  p("blue", "Синий", { bgColor: "#1463f3", textColor: "#0b0b10", lines: 6, fontSize: 24, iconSize: 40, radius: 18, width: 460, height: 440 }),
  p("night", "Ночь (размытие)", { layout: "focus", bg: "cover", bgColor: "#121212", blur: true, lines: 3, fontSize: 34, iconSize: 56, radius: 22, width: 520, height: 440 }),
  p("olive", "Оливка (размытие)", { layout: "focus", bg: "cover", bgColor: "#3a4018", blur: true, lines: 3, fontSize: 34, iconSize: 56, radius: 22, width: 520, height: 440 }),
  p("fog", "Туман (размытие)", { layout: "focus", bg: "cover", bgColor: "#8f8f8f", blur: true, lines: 5, fontSize: 32, iconSize: 56, radius: 22, width: 440, height: 600 }),
  p("violet", "Фиолетовый неон", { bgColor: "#2a0b52", textColor: "#f3d9ff", glow: true, lines: 3, fontSize: 28, width: 460, height: 340 }),
  p("mint", "Мята", { bgColor: "#2f8f6f", textColor: "#ffffff", lines: 4, width: 460, height: 400 }),
  p("lemon", "Лимон", { bgColor: "#efe14a", textColor: "#111111", lines: 3, font: "rounded", width: 460, height: 340 }),
  p("classic", "Классика", { layout: "focus", bgColor: "#000000", lines: 3, align: "center", fontSize: 32, iconSize: 0, radius: 14, width: 620, height: 200 }),
  // karaoke presets: the words light up exactly when they are sung
  p("karaoke", "Караоке", { layout: "focus", bgColor: "#0d0d12", lines: 3, align: "center", fontSize: 36, iconSize: 0, radius: 16, karaoke: "fill", karaokeColor: "#ffd84a", anim: "scroll", width: 680, height: 230 }),
  p("karaoke-neon", "Караоке неон", { layout: "focus", bgColor: "#1a0533", textColor: "#ffffff", lines: 3, align: "center", fontSize: 36, iconSize: 0, glow: true, karaoke: "glow", karaokeColor: "#ff5ce1", anim: "zoom", width: 680, height: 240 }),
  p("karaoke-night", "Караоке размытие", { layout: "focus", bg: "cover", bgColor: "#121212", blur: true, lines: 3, fontSize: 34, iconSize: 56, radius: 22, karaoke: "words", anim: "scroll", width: 520, height: 440 }),
  p("karaoke-bounce", "Прыгающие слова", { layout: "focus", bgColor: "#1463f3", textColor: "#ffffff", lines: 3, align: "center", fontSize: 34, iconSize: 0, karaoke: "bounce", karaokeColor: "#ffe27a", anim: "fade", width: 640, height: 230 }),
  p("karaoke-fog", "Подсветка в тумане", { layout: "focus", bg: "cover", bgColor: "#8f8f8f", blur: true, lines: 5, fontSize: 32, iconSize: 56, radius: 22, karaoke: "fill", anim: "blur", width: 440, height: 600 }),
  p("minimal", "Без фона", { layout: "focus", bg: "none", lines: 3, align: "center", fontSize: 32, iconSize: 0, radius: 0, width: 620, height: 190 }),
];

export const DEFAULT_STYLE = LYRIC_PRESETS[0].style;
export const STYLE_KEY = "nota-lyr-style";

export function loadStyle(): LyricStyle {
  try {
    const v = JSON.parse(localStorage.getItem(STYLE_KEY) || "null");
    return v ? { ...DEFAULT_STYLE, ...v } : DEFAULT_STYLE;
  } catch {
    return DEFAULT_STYLE;
  }
}

export function saveStyle(s: LyricStyle) {
  try {
    localStorage.setItem(STYLE_KEY, JSON.stringify(s));
  } catch {
    /* ignore */
  }
}

export const FONT_STACKS: Record<LyricFont, string> = {
  sans: `"Inter", "Segoe UI Variable Display", "Segoe UI", system-ui, sans-serif`,
  rounded: `"Nunito", "SF Pro Rounded", "Segoe UI Variable Display", "Segoe UI", system-ui, sans-serif`,
  condensed: `"Bahnschrift SemiCondensed", "Arial Narrow", "Roboto Condensed", sans-serif`,
  serif: `Georgia, "Times New Roman", serif`,
  mono: `"Cascadia Code", Consolas, "Courier New", monospace`,
};

export const FONT_NAMES: Record<LyricFont, string> = {
  sans: "Обычный",
  rounded: "Округлый",
  condensed: "Узкий",
  serif: "С засечками",
  mono: "Моноширинный",
};

export const PALETTE = [
  "#4a4a4a", "#121212", "#000000", "#c8102e", "#c59a98", "#1463f3",
  "#2a0b52", "#2f8f6f", "#efe14a", "#e86a17", "#3a4018", "#8f8f8f",
];

/** White or near-black text, whichever is readable on `hex`. */
export function readableOn(hex: string): string {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return "#ffffff";
  const n = parseInt(m[1], 16);
  const lin = (c: number) => {
    const v = c / 255;
    return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
  };
  const L = 0.2126 * lin((n >> 16) & 255) + 0.7152 * lin((n >> 8) & 255) + 0.0722 * lin(n & 255);
  return L > 0.4 ? "#111111" : "#ffffff";
}

export function textColorOf(s: LyricStyle): string {
  if (s.textColor !== "auto") return s.textColor;
  return s.bg === "color" ? readableOn(s.bgColor) : "#ffffff";
}

export const ANIM_NAMES: Record<LyricAnim, string> = {
  slide: "Выезд снизу",
  scroll: "Прокрутка",
  fade: "Затухание",
  zoom: "Увеличение",
  blur: "Из размытия",
  none: "Без анимации",
};

export const KARAOKE_NAMES: Record<LyricKaraoke, string> = {
  none: "Выкл",
  fill: "Заливка",
  words: "По словам",
  bounce: "Прыжок слова",
  glow: "Свечение слова",
};
