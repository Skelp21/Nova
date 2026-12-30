/**
 * Per-track lyrics sync correction (seconds, + = text later), set with the
 * "earlier / later" buttons. Shared by the main window and the lyrics overlay.
 */
const KEY = "nota-lyr-offsets";

function all(): Record<string, number> {
  try {
    return JSON.parse(localStorage.getItem(KEY) || "{}");
  } catch {
    return {};
  }
}

export function getOffset(trackId?: string): number {
  if (!trackId) return 0;
  return all()[trackId] ?? 0;
}

export function setOffset(trackId: string, value: number) {
  const m = all();
  const v = Math.round(value * 4) / 4;
  if (Math.abs(v) < 0.01) delete m[trackId];
  else m[trackId] = Math.max(-30, Math.min(30, v));
  // keep the list small
  const keys = Object.keys(m);
  if (keys.length > 500) for (const k of keys.slice(0, keys.length - 500)) delete m[k];
  try {
    localStorage.setItem(KEY, JSON.stringify(m));
  } catch {
    /* ignore */
  }
  window.dispatchEvent(new CustomEvent("lyr-offset", { detail: { trackId, value: m[trackId] ?? 0 } }));
}

export const OFFSET_KEY = KEY;
export const fmtOffset = (v: number) => (v === 0 ? "0 с" : `${v > 0 ? "+" : "−"}${Math.abs(v).toFixed(2).replace(/\.?0+$/, "")} с`);
