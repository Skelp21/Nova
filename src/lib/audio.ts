import Hls from "hls.js";
import type { StreamInfo } from "./types";

export const EQ_FREQS = [32, 64, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];

export const EQ_PRESETS: Record<string, number[]> = {
  "Ровно": [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  "Бас": [6, 5, 4, 2, 0, 0, 0, 0, 0, 0],
  "Супер-бас": [9, 8, 6, 3, 0, -1, -1, 0, 0, 0],
  "Вокал": [-2, -1, 0, 2, 4, 4, 3, 1, 0, -1],
  "Рок": [5, 3, 1, -1, -2, -1, 1, 3, 4, 5],
  "Электроника": [5, 4, 1, 0, -2, 1, 0, 2, 4, 5],
  "Поп": [-1, 1, 3, 4, 3, 0, -1, -1, 0, 1],
  "Джаз": [3, 2, 1, 2, -1, -1, 0, 1, 2, 3],
  "Классика": [4, 3, 2, 1, -1, -1, 0, 2, 3, 4],
  "Ночь (тихо)": [3, 2, 1, 0, -1, -2, -2, -3, -4, -5],
};

export interface EqState {
  enabled: boolean;
  preamp: number; // dB
  bands: number[]; // dB
}

/**
 * Two audio elements ("decks") routed through one Web Audio chain:
 * deck -> preamp -> 10 biquad bands -> output.
 * The active deck plays; the other one silently buffers the NEXT track so that
 * switching tracks is instant (no waiting for the network after a song ends).
 * The graph is built lazily on first play (needs a user gesture).
 */
class AudioEngine {
  private decks: [HTMLAudioElement, HTMLAudioElement];
  private active = 0;
  /** What the idle deck has preloaded (a key, usually the stream URL), "" if nothing. */
  private preloadedKey = "";
  private hls: Hls | null = null;
  private ctx: AudioContext | null = null;
  private preamp: GainNode | null = null;
  private filters: BiquadFilterNode[] = [];
  private eq: EqState = { enabled: false, preamp: 0, bands: EQ_FREQS.map(() => 0) };
  private volume = 1;
  private rate = 1;

  constructor() {
    const make = () => {
      const a = new Audio();
      a.crossOrigin = "anonymous";
      a.preload = "auto";
      return a;
    };
    this.decks = [make(), make()];
  }

  /**
   * How much later the sound actually reaches the speakers than el.currentTime says
   * (Web Audio buffers + the system output). Lyrics subtract it to match the voice.
   */
  outputLatency(): number {
    const c = this.ctx as (AudioContext & { outputLatency?: number }) | null;
    if (!c) return 0;
    const v = (c.baseLatency || 0) + (c.outputLatency || 0);
    return isFinite(v) && v > 0 && v < 1.5 ? v : 0;
  }

  /** The deck that is playing now (changes when a preloaded track starts). */
  get el(): HTMLAudioElement {
    return this.decks[this.active];
  }

  /** Both decks, for attaching event listeners (check `e.target === engine.el`). */
  get elements(): readonly HTMLAudioElement[] {
    return this.decks;
  }

  private get idle(): HTMLAudioElement {
    return this.decks[1 - this.active];
  }

  private ensureGraph() {
    if (this.ctx) return;
    const ctx = new AudioContext({ latencyHint: "playback" });
    const pre = ctx.createGain();
    for (const d of this.decks) ctx.createMediaElementSource(d).connect(pre);
    const filters = EQ_FREQS.map((f, i) => {
      const b = ctx.createBiquadFilter();
      b.type = i === 0 ? "lowshelf" : i === EQ_FREQS.length - 1 ? "highshelf" : "peaking";
      b.frequency.value = f;
      b.Q.value = 1.1;
      return b;
    });
    let node: AudioNode = pre;
    for (const f of filters) {
      node.connect(f);
      node = f;
    }
    node.connect(ctx.destination);
    this.ctx = ctx;
    this.preamp = pre;
    this.filters = filters;
    this.applyEq();
  }

  private applyEq() {
    if (!this.ctx || !this.preamp) return;
    const t = this.ctx.currentTime;
    const on = this.eq.enabled;
    this.preamp.gain.setTargetAtTime(on ? Math.pow(10, this.eq.preamp / 20) : 1, t, 0.02);
    this.filters.forEach((f, i) => f.gain.setTargetAtTime(on ? this.eq.bands[i] ?? 0 : 0, t, 0.02));
  }

  setEq(eq: EqState) {
    this.eq = eq;
    this.applyEq();
  }

  private static clear(a: HTMLAudioElement) {
    a.pause();
    a.removeAttribute("src");
    a.load();
  }

  /** Start buffering the next track on the idle deck (plain streams only, not HLS). */
  preload(stream: StreamInfo) {
    if (stream.kind === "hls") return;
    if (this.preloadedKey === stream.url) return;
    const d = this.idle;
    this.preloadedKey = stream.url;
    d.volume = this.el.volume;
    d.playbackRate = this.rate;
    d.src = stream.url;
    d.load();
    // Phones (Android WebView, iOS) ignore preload until the element has played once,
    // so the idle deck stayed empty and the next song started from zero. Start it muted
    // for a moment and pause: from then on the phone really buffers it.
    d.muted = true;
    d.play()
      .then(() => {
        setTimeout(() => {
          if (d === this.idle) {
            d.pause();
            d.currentTime = 0;
          }
        }, 60);
      })
      .catch(() => {
        /* not allowed: plain preload is still there */
      });
  }

  /** True if the idle deck holds this stream and it hasn't failed. */
  hasPreloaded(stream: StreamInfo): boolean {
    return stream.kind !== "hls" && this.preloadedKey === stream.url && !this.idle.error;
  }

  dropPreload() {
    this.idle.muted = false;
    if (!this.preloadedKey) return;
    this.preloadedKey = "";
    AudioEngine.clear(this.idle);
  }

  load(stream: StreamInfo) {
    this.hls?.destroy();
    this.hls = null;
    if (this.hasPreloaded(stream)) {
      // instant switch: the idle deck already has the data
      const old = this.el;
      this.active = 1 - this.active;
      this.preloadedKey = "";
      this.el.muted = false;
      if (this.el.currentTime > 0.05) this.el.currentTime = 0;
      AudioEngine.clear(old);
      this.applyVolume();
      return;
    }
    this.dropPreload();
    if (stream.kind === "hls" && Hls.isSupported()) {
      const hls = new Hls({ enableWorker: true, lowLatencyMode: false });
      const el = this.el;
      hls.on(Hls.Events.ERROR, (_e, data) => {
        if (data.fatal) el.dispatchEvent(new Event("error"));
      });
      hls.loadSource(stream.url);
      hls.attachMedia(el);
      this.hls = hls;
    } else {
      this.el.src = stream.url;
      this.el.load();
    }
  }

  async play() {
    this.ensureGraph();
    if (this.ctx?.state === "suspended") await this.ctx.resume();
    await this.el.play();
  }

  pause() {
    this.el.pause();
  }

  stop() {
    this.hls?.destroy();
    this.hls = null;
    AudioEngine.clear(this.el);
  }

  seek(t: number) {
    if (isFinite(t)) this.el.currentTime = Math.max(0, t);
  }

  private applyVolume() {
    for (const d of this.decks) {
      d.volume = this.volume;
      d.playbackRate = this.rate;
      d.preservesPitch = true;
    }
  }

  setVolume(v: number, muted: boolean) {
    // Perceptual curve: slider 50% ≈ -12 dB.
    this.volume = muted ? 0 : Math.min(1, Math.max(0, v * v));
    this.applyVolume();
  }

  setRate(r: number) {
    this.rate = r;
    this.applyVolume();
  }
}

export const engine = new AudioEngine();
