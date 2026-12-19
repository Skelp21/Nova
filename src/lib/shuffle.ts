import type { Track } from "./types";

/** Uniform random int in [0, n) from the crypto RNG (better than Math.random). */
function rnd(n: number): number {
  const buf = new Uint32Array(1);
  crypto.getRandomValues(buf);
  return buf[0] % n;
}

export function fisherYates<T>(arr: T[]): T[] {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = rnd(i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

export function artistKey(t: Track): string {
  return (t.artist || "").toLowerCase().split(/[,&/;]| feat\.? | ft\.? /)[0].trim();
}

let recentProvider: () => Set<string> = () => new Set();
/** The library store registers itself here (no circular imports). */
export function setRecentProvider(f: () => Set<string>) {
  recentProvider = f;
}

/**
 * "Smart" shuffle that *feels* random:
 * - crypto RNG;
 * - songs you heard recently go to the end;
 * - the same artist never plays twice in a row (and, if possible, not within 3 tracks).
 */
export function smartShuffle(tracks: Track[]): Track[] {
  if (tracks.length < 3) return fisherYates(tracks);
  const recent = recentProvider();
  const mixed = fisherYates(tracks);
  const fresh = mixed.filter((t) => !recent.has(t.id));
  const old = mixed.filter((t) => recent.has(t.id));
  const a = fresh.length >= 5 ? [...fresh, ...old] : mixed;

  // spread artists: look ahead for a track whose artist isn't among the last `gap` ones
  for (const gap of [3, 1]) {
    for (let i = 1; i < a.length; i++) {
      const near = new Set<string>();
      for (let k = Math.max(0, i - gap); k < i; k++) near.add(artistKey(a[k]));
      if (!near.has(artistKey(a[i]))) continue;
      for (let j = i + 1; j < Math.min(a.length, i + 300); j++) {
        if (!near.has(artistKey(a[j]))) {
          const [t] = a.splice(j, 1);
          a.splice(i, 0, t);
          break;
        }
      }
    }
  }
  return a;
}
