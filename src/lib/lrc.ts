export interface LrcWord {
  time: number; // seconds, absolute
  text: string; // includes the trailing space, if any
}

export interface LrcLine {
  time: number;
  text: string;
  /** Exact word timings, only when the lyrics have them ("enhanced" LRC: <mm:ss.xx>word). */
  words?: LrcWord[];
}

const WORD_TAG = /<(\d+):(\d+(?:\.\d+)?)>/g;

function parseWords(text: string): { text: string; words?: LrcWord[] } {
  if (!/<\d+:\d+(?:\.\d+)?>/.test(text)) return { text };
  const words: LrcWord[] = [];
  const parts = text.split(WORD_TAG);
  // split() with 2 capture groups: [before, mm, ss, chunk, mm, ss, chunk, ...]
  for (let i = 1; i + 2 < parts.length + 1; i += 3) {
    const t = parseInt(parts[i], 10) * 60 + parseFloat(parts[i + 1]);
    const chunk = parts[i + 2] ?? "";
    if (chunk.trim()) words.push({ time: t, text: chunk });
  }
  const plain = text.replace(WORD_TAG, "").replace(/\s+/g, " ").trim();
  return { text: plain, words: words.length ? words : undefined };
}

/** Parses "[mm:ss.xx] text" lines (several timestamps per line allowed). */
export function parseLrc(src: string): LrcLine[] {
  const out: LrcLine[] = [];
  const tag = /\[(\d+):(\d+(?:\.\d+)?)\]/g;
  for (const raw of src.split(/\r?\n/)) {
    const times: number[] = [];
    let m: RegExpExecArray | null;
    tag.lastIndex = 0;
    let lastEnd = 0;
    while ((m = tag.exec(raw))) {
      times.push(parseInt(m[1], 10) * 60 + parseFloat(m[2]));
      lastEnd = tag.lastIndex;
    }
    if (!times.length) continue;
    const { text, words } = parseWords(raw.slice(lastEnd).trim());
    for (const t of times) out.push({ time: t, text, words });
  }
  return out.sort((a, b) => a.time - b.time);
}

export function activeIndex(lines: LrcLine[], t: number): number {
  let lo = 0;
  let hi = lines.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (lines[mid].time <= t + 0.15) {
      ans = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return ans;
}

/** A word of the current line with the part of the line (0..1) during which it is sung. */
export interface SungWord {
  text: string;
  from: number;
  to: number;
}

/**
 * Splits the current line into words with their timing inside the line.
 * Exact timings if the lyrics have them, otherwise spread by word length
 * (a long word takes longer to sing).
 */
export function lineWords(text: string, start: number, end: number, words?: LrcWord[]): SungWord[] {
  const dur = Math.max(0.3, end - start);
  if (words?.length) {
    return words.map((w, i) => {
      const next = words[i + 1]?.time ?? end;
      return { text: w.text, from: clamp01((w.time - start) / dur), to: clamp01((next - start) / dur) };
    });
  }
  const parts = text.match(/\S+\s*/g) ?? [];
  const weight = (p: string) => p.trim().length + 1.5;
  const total = parts.reduce((s, p) => s + weight(p), 0) || 1;
  let acc = 0;
  return parts.map((p) => {
    const from = acc / total;
    acc += weight(p);
    return { text: p, from, to: acc / total };
  });
}

/**
 * How long the line is actually sung: until the next line, but no longer than
 * its length suggests (so an instrumental pause doesn't stretch the highlight).
 */
export function lineEnd(text: string, start: number, nextStart: number | undefined, songEnd: number): number {
  const est = Math.max(1.6, text.replace(/\s/g, "").length * 0.085 + 0.6);
  const limit = nextStart ?? Math.min(songEnd || start + est, start + est * 1.5);
  return Math.min(limit, start + est * 1.5);
}

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
