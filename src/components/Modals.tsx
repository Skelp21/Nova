import { openUrl } from "@tauri-apps/plugin-opener";
import { Check, Heart, Loader2, Play, Plus, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { api, errText } from "../lib/api";
import { EQ_FREQS, EQ_PRESETS } from "../lib/audio";
import { fmtTime, normKey } from "../lib/format";
import { smartShuffle } from "../lib/shuffle";
import { emit } from "@tauri-apps/api/event";
import {
  ANIM_NAMES,
  FONT_NAMES,
  FONT_STACKS,
  KARAOKE_NAMES,
  LYRIC_PRESETS,
  loadStyle,
  PALETTE,
  saveStyle,
  type LyricAnim,
  type LyricFont,
  type LyricKaraoke,
  type LyricStyle,
} from "../lib/lyricStyle";
import { openLyricsOverlay } from "../lib/integrations";
import { LyricCard, SAMPLE_LINES, type LyricLines } from "./LyricCard";
import { genreCounts, genreOf, useGenres } from "../store/genres";
import { usePlayer } from "../store/player";
import { matchAll } from "../lib/importer";
import { attachLink, detectKind, linkFromMatch, linkFromTracks, LINK_NAMES, refreshPlaylist } from "../lib/playlistRefresh";
import { SOURCES, sourceName, type Source } from "../lib/types";
import { useLibrary } from "../store/library";
import { useSettings } from "../store/settings";
import { toast, useUi } from "../store/ui";
import { Cover, Mosaic } from "./Cover";

function Shell({ title, children, wide }: { title: string; children: ReactNode; wide?: boolean }) {
  const close = useUi((s) => s.closeModal);
  return (
    <div className="modal-backdrop" onMouseDown={close}>
      <div className={`modal ${wide ? "wide" : ""}`} onMouseDown={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h3>{title}</h3>
          <button className="icon-btn small" onClick={close}>
            <X size={16} />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

function NameModal({ title, initial, onSubmit }: { title: string; initial: string; onSubmit: (name: string) => void }) {
  const [name, setName] = useState(initial);
  const close = useUi((s) => s.closeModal);
  const submit = () => {
    onSubmit(name);
    close();
  };
  return (
    <Shell title={title}>
      <input className="input" autoFocus value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === "Enter" && submit()} placeholder="Название" />
      <div className="modal-actions">
        <button className="btn ghost" onClick={close}>
          Отмена
        </button>
        <button className="btn primary" onClick={submit}>
          Сохранить
        </button>
      </div>
    </Shell>
  );
}

function AddToPlaylist({ tracks }: { tracks: import("../lib/types").Track[] }) {
  const playlists = useLibrary((s) => s.playlists);
  const close = useUi((s) => s.closeModal);
  const openModal = useUi((s) => s.openModal);
  return (
    <Shell title={tracks.length > 1 ? `Добавить ${tracks.length} треков` : "Добавить в плейлист"}>
      <div className="pick-list">
        <button className="pick-item" onClick={() => openModal({ type: "createPlaylist", tracks })}>
          <div className="cover cover-empty" style={{ width: 40, height: 40, borderRadius: 8 }}>
            <Plus size={18} />
          </div>
          <span>Новый плейлист</span>
        </button>
        {playlists.map((p) => (
          <button
            key={p.id}
            className="pick-item"
            onClick={() => {
              const n = useLibrary.getState().addToPlaylist(p.id, tracks);
              toast(n ? `Добавлено в «${p.name}»` : "Уже есть в плейлисте", n ? "success" : "info");
              close();
            }}
          >
            <Mosaic covers={p.tracks.map((t) => t.cover)} size={40} />
            <div className="grow ellipsis">
              <div>{p.name}</div>
              <div className="muted small">{p.tracks.length} тр.</div>
            </div>
          </button>
        ))}
      </div>
    </Shell>
  );
}

function Equalizer() {
  const eq = useSettings((s) => s.eq);
  const preset = useSettings((s) => s.eqPreset);
  const custom = useSettings((s) => s.customPresets);
  const { setEq, set } = useSettings.getState();
  const [newName, setNewName] = useState("");
  const all = { ...EQ_PRESETS, ...custom };
  const fmtHz = (f: number) => (f >= 1000 ? `${f / 1000}к` : `${f}`);
  return (
    <Shell title="Эквалайзер" wide>
      <div className="row gap">
        <label className="switch">
          <input type="checkbox" checked={eq.enabled} onChange={(e) => setEq({ enabled: e.target.checked })} />
          <span />
        </label>
        <span>{eq.enabled ? "Включён" : "Выключен"}</span>
        <div className="grow" />
        <select
          className="select"
          value={all[preset] ? preset : ""}
          onChange={(e) => {
            set({ eqPreset: e.target.value });
            setEq({ bands: all[e.target.value].slice(), enabled: true });
          }}
        >
          <option value="" disabled>
            Свой
          </option>
          {Object.keys(all).map((k) => (
            <option key={k}>{k}</option>
          ))}
        </select>
        <input className="input small" style={{ width: 130 }} placeholder="Имя пресета" value={newName} onChange={(e) => setNewName(e.target.value)} />
        <button
          className="btn ghost small"
          disabled={!newName.trim()}
          onClick={() => {
            const name = newName.trim();
            set({ customPresets: { ...custom, [name]: eq.bands.slice() }, eqPreset: name });
            setNewName("");
          }}
        >
          Сохранить
        </button>
        {custom[preset] && (
          <button
            className="btn ghost small"
            onClick={() => {
              const next = { ...custom };
              delete next[preset];
              set({ customPresets: next, eqPreset: "Ровно" });
            }}
          >
            Удалить
          </button>
        )}
      </div>
      <div className={`eq ${eq.enabled ? "" : "disabled"}`}>
        <div className="eq-band preamp">
          <span className="eq-val">{eq.preamp > 0 ? "+" : ""}{eq.preamp.toFixed(0)}</span>
          <input type="range" min={-12} max={12} step={0.5} value={eq.preamp} onChange={(e) => setEq({ preamp: parseFloat(e.target.value) })} />
          <span className="eq-hz">Пред.</span>
        </div>
        {EQ_FREQS.map((f, i) => (
          <div className="eq-band" key={f}>
            <span className="eq-val">{eq.bands[i] > 0 ? "+" : ""}{eq.bands[i].toFixed(0)}</span>
            <input
              type="range"
              min={-12}
              max={12}
              step={0.5}
              value={eq.bands[i]}
              onChange={(e) => {
                const bands = eq.bands.slice();
                bands[i] = parseFloat(e.target.value);
                setEq({ bands });
                set({ eqPreset: "" });
              }}
              onDoubleClick={() => {
                const bands = eq.bands.slice();
                bands[i] = 0;
                setEq({ bands });
              }}
            />
            <span className="eq-hz">{fmtHz(f)}</span>
          </div>
        ))}
      </div>
      <div className="muted small">Двойной клик по ползунку — сброс полосы в 0 дБ.</div>
    </Shell>
  );
}

function ImportModal() {
  const [tab, setTab] = useState<"spotify" | "apple" | "soundcloud" | "vk" | "yandex">("spotify");
  const [link, setLink] = useState("");
  const source = useSettings((s) => s.importSource);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [missed, setMissed] = useState<string[]>([]);
  const stop = useRef(false);
  const close = useUi((s) => s.closeModal);
  const go = useUi((s) => s.go);

  /** Spotify / Apple Music: read the list, then find each track in the chosen service. */
  const runMatched = async (kind: "spotify" | "apple") => {
    setBusy(true);
    setMissed([]);
    stop.current = false;
    try {
      const pl = kind === "spotify" ? await api.spotifyImport(link.trim()) : await api.appleImport(link.trim());
      if (!pl.items.length) throw new Error("плейлист пустой");
      setProgress({ done: 0, total: pl.items.length });
      const res = await matchAll(pl, source, (done, total) => setProgress({ done, total }), () => stop.current);
      const id = useLibrary.getState().createPlaylist(pl.name, res.tracks, kind === "spotify" ? "Spotify" : "Apple Music");
      useLibrary.getState().updatePlaylist(id, { link: linkFromMatch(kind, link.trim(), source, pl, res.results) });
      setMissed(res.missed);
      toast(`Импортировано ${res.tracks.length} из ${pl.items.length}`, "success");
      go({ name: "playlist", id });
      if (!res.missed.length) close();
    } catch (e) {
      toast(`Импорт: ${errText(e)}`, "error");
    } finally {
      setBusy(false);
    }
  };

  /** SoundCloud tracks are playable as-is: no matching needed. */
  const runSoundcloud = async () => {
    setBusy(true);
    try {
      const { name, tracks } = await api.soundcloudImport(link.trim());
      if (!tracks.length) throw new Error("треков не найдено");
      const id = useLibrary.getState().createPlaylist(name, tracks, "SoundCloud");
      useLibrary.getState().updatePlaylist(id, { link: linkFromTracks("soundcloud", tracks, link.trim()) });
      toast(`Импортировано ${tracks.length} треков`, "success");
      go({ name: "playlist", id });
      close();
    } catch (e) {
      toast(`Импорт: ${errText(e)}`, "error");
    } finally {
      setBusy(false);
    }
  };

  const runService = async (kind: "vk" | "yandex") => {
    setBusy(true);
    try {
      const tracks = kind === "vk" ? await api.vkMyAudio() : await api.yandexLikes();
      const id = useLibrary.getState().createPlaylist(kind === "vk" ? "Моя музыка ВК" : "Мне нравится (Яндекс)", tracks, sourceName(kind));
      useLibrary.getState().updatePlaylist(id, { link: linkFromTracks(kind, tracks) });
      toast(`Импортировано ${tracks.length} треков`, "success");
      go({ name: "playlist", id });
      close();
    } catch (e) {
      toast(errText(e), "error");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Shell title="Импорт музыки" wide>
      <div className="tabs big">
        <button className={tab === "spotify" ? "on" : ""} onClick={() => setTab("spotify")}>
          Spotify
        </button>
        <button className={tab === "apple" ? "on" : ""} onClick={() => setTab("apple")}>
          Apple Music
        </button>
        <button className={tab === "soundcloud" ? "on" : ""} onClick={() => setTab("soundcloud")}>
          SoundCloud
        </button>
        <button className={tab === "vk" ? "on" : ""} onClick={() => setTab("vk")}>
          ВКонтакте
        </button>
        <button className={tab === "yandex" ? "on" : ""} onClick={() => setTab("yandex")}>
          Яндекс Музыка
        </button>
      </div>
      {(tab === "spotify" || tab === "apple") && (
        <>
          <p className="muted">
            {tab === "spotify"
              ? "Вставьте ссылку на публичный плейлист или альбом Spotify."
              : "Вставьте ссылку на плейлист или альбом Apple Music (Поделиться → Скопировать ссылку). Плейлист должен быть публичным."}{" "}
            Каждый трек будет найден в выбранном сервисе и сохранён как плейлист.
          </p>
          <input
            className="input"
            placeholder={tab === "spotify" ? "https://open.spotify.com/playlist/…" : "https://music.apple.com/…/playlist/…"}
            value={link}
            onChange={(e) => setLink(e.target.value)}
            disabled={busy}
          />
          <div className="row gap">
            <span>Искать в:</span>
            {SOURCES.map((s) => (
              <button key={s.id} className={`chip ${source === s.id ? "on" : ""}`} onClick={() => useSettings.getState().set({ importSource: s.id as Source })} disabled={busy}>
                {s.name}
              </button>
            ))}
          </div>
          {progress && (
            <div className="progress-line">
              <div style={{ width: `${(progress.done / progress.total) * 100}%` }} />
              <span>
                {progress.done} / {progress.total}
              </span>
            </div>
          )}
          {missed.length > 0 && (
            <details className="missed">
              <summary>Не нашлось: {missed.length}</summary>
              {missed.map((m) => (
                <div key={m} className="small muted">
                  {m}
                </div>
              ))}
            </details>
          )}
          <div className="modal-actions">
            {busy && (
              <button className="btn ghost" onClick={() => (stop.current = true)}>
                Остановить
              </button>
            )}
            <button className="btn primary" disabled={busy || !link.trim()} onClick={() => runMatched(tab as "spotify" | "apple")}>
              {busy ? <Loader2 size={16} className="spin" /> : null} Импортировать
            </button>
          </div>
        </>
      )}
      {tab === "soundcloud" && (
        <>
          <p className="muted">
            Вставьте ссылку на плейлист или альбом SoundCloud, на профиль (перенесутся его лайки) или на отдельный трек. Треки сохранятся как
            плейлист и будут играть прямо из SoundCloud.
          </p>
          <input
            className="input"
            placeholder="https://soundcloud.com/user/sets/… или https://soundcloud.com/user/likes"
            value={link}
            onChange={(e) => setLink(e.target.value)}
            disabled={busy}
          />
          <div className="modal-actions">
            <button className="btn primary" disabled={busy || !link.trim()} onClick={runSoundcloud}>
              {busy ? <Loader2 size={16} className="spin" /> : null} Импортировать
            </button>
          </div>
        </>
      )}
      {(tab === "vk" || tab === "yandex") && (
        <>
          <p className="muted">
            {tab === "vk"
              ? "Загрузит всю «Мою музыку» из ВКонтакте в новый плейлист. Нужен вход во ВКонтакте в настройках."
              : "Загрузит «Мне нравится» из Яндекс Музыки в новый плейлист. Нужен вход в Яндекс в настройках."}
          </p>
          <div className="modal-actions">
            <button className="btn primary" disabled={busy} onClick={() => runService(tab)}>
              {busy ? <Loader2 size={16} className="spin" /> : null} Импортировать
            </button>
          </div>
        </>
      )}
    </Shell>
  );
}

/** Connect an existing playlist to its Spotify / Apple Music / SoundCloud original. */
function LinkPlaylist({ id }: { id: string }) {
  const pl = useLibrary((s) => s.playlists.find((p) => p.id === id));
  const [url, setUrl] = useState("");
  const close = useUi((s) => s.closeModal);
  const kind = detectKind(url);
  if (!pl) return null;
  return (
    <Shell title="Связать с оригиналом">
      <p className="muted">
        Вставьте ссылку на этот же плейлист в Spotify, Apple Music или SoundCloud. Тогда кнопка «Обновить» будет подтягивать новые треки.
      </p>
      <input className="input" autoFocus placeholder="https://…" value={url} onChange={(e) => setUrl(e.target.value)} />
      {url && !kind && <div className="hint error">Это не ссылка Spotify, Apple Music или SoundCloud</div>}
      <div className="modal-actions">
        <button className="btn ghost" onClick={close}>
          Отмена
        </button>
        <button
          className="btn primary"
          disabled={!kind}
          onClick={() => {
            if (attachLink(pl, url)) {
              close();
              toast(`Связано с ${LINK_NAMES[kind!]}`, "success");
              refreshPlaylist(pl.id);
            }
          }}
        >
          Связать и обновить
        </button>
      </div>
    </Shell>
  );
}

function TrackInfo({ track }: { track: import("../lib/types").Track }) {
  const dl = useLibrary((s) => s.downloads[track.id]);
  return (
    <Shell title="О треке">
      <div className="row gap">
        <Cover src={track.cover} size={120} radius={10} />
        <div className="info-grid">
          <span className="muted">Название</span>
          <span>{track.title}</span>
          <span className="muted">Исполнитель</span>
          <span>{track.artist}</span>
          {track.album && (
            <>
              <span className="muted">Альбом</span>
              <span>{track.album}</span>
            </>
          )}
          <span className="muted">Длительность</span>
          <span>{fmtTime(track.duration)}</span>
          <span className="muted">Источник</span>
          <span>{sourceName(track.source)}</span>
          {dl && (
            <>
              <span className="muted">Файл</span>
              <span className="small break">{dl.path}</span>
            </>
          )}
        </div>
      </div>
      {track.link && (
        <div className="modal-actions">
          <button className="btn ghost" onClick={() => openUrl(track.link!)}>
            Открыть в {sourceName(track.source)}
          </button>
        </div>
      )}
    </Shell>
  );
}

const LIKES = "__likes__";
const COUNTS: [number, string][] = [
  [0, "Все"],
  [30, "30"],
  [50, "50"],
  [100, "100"],
  [200, "200"],
];

/** "Микс": several playlists (and/or liked) -> one shuffled set, optionally by genre. */
function MixModal() {
  const playlists = useLibrary((s) => s.playlists);
  const likes = useLibrary((s) => s.likes);
  const raw = useGenres((s) => s.raw);
  const pending = useGenres((s) => s.pending);
  const close = useUi((s) => s.closeModal);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [genres, setGenres] = useState<Set<string>>(new Set());
  const [count, setCount] = useState(0);
  const [name, setName] = useState(`Микс ${new Date().toLocaleDateString("ru-RU")}`);

  const sources = useMemo(
    () => [
      ...(likes.length ? [{ id: LIKES, name: "Мне нравится", tracks: likes }] : []),
      ...playlists.map((p) => ({ id: p.id, name: p.name, tracks: p.tracks })),
    ],
    [likes, playlists],
  );

  // all tracks from the chosen sources, without duplicates
  const pool = useMemo(() => {
    const seen = new Set<string>();
    const out: import("../lib/types").Track[] = [];
    for (const src of sources) {
      if (!picked.has(src.id)) continue;
      for (const t of src.tracks) {
        const k = normKey(t.artist, t.title);
        if (t.unavailable || seen.has(k)) continue;
        seen.add(k);
        out.push(t);
      }
    }
    return out;
  }, [sources, picked]);

  useEffect(() => {
    if (pool.length) useGenres.getState().ensure(pool);
  }, [pool]);

  const counts = useMemo(() => genreCounts(pool, raw), [pool, raw]);
  const matching = useMemo(() => (genres.size ? pool.filter((t) => genres.has(genreOf(t, raw))) : pool), [pool, genres, raw]);

  const build = () => {
    const mixed = smartShuffle(matching);
    return count ? mixed.slice(0, count) : mixed;
  };
  const toggle = (set: Set<string>, v: string) => {
    const n = new Set(set);
    if (n.has(v)) n.delete(v);
    else n.add(v);
    return n;
  };

  return (
    <Shell title="Собрать микс" wide>
      <div className="muted small">Выберите плейлисты — треки из них перемешаются в один микс без повторов.</div>
      <div className="pick-list mix-list">
        {sources.map((src) => (
          <button key={src.id} className={`pick-item ${picked.has(src.id) ? "picked" : ""}`} onClick={() => setPicked(toggle(picked, src.id))}>
            {src.id === LIKES ? (
              <div className="cover cover-empty" style={{ width: 40, height: 40, borderRadius: 8 }}>
                <Heart size={18} />
              </div>
            ) : (
              <Mosaic covers={src.tracks.map((t) => t.cover)} size={40} />
            )}
            <div className="grow ellipsis">
              <div>{src.name}</div>
              <div className="muted small">{src.tracks.length} тр.</div>
            </div>
            <span className={`mix-check ${picked.has(src.id) ? "on" : ""}`}>{picked.has(src.id) && <Check size={14} />}</span>
          </button>
        ))}
        {!sources.length && <div className="empty">Пока нет плейлистов</div>}
      </div>

      {pool.length > 0 && (
        <>
          <div className="row gap wrap">
            <span className="muted small">Жанры:</span>
            {pending > 0 && <span className="muted small">определяю…</span>}
          </div>
          <div className="genre-chips">
            <button className={`chip ${genres.size ? "" : "on"}`} onClick={() => setGenres(new Set())}>
              Любые
            </button>
            {counts.map(([g, n]) => (
              <button key={g} className={`chip ${genres.has(g) ? "on" : ""}`} onClick={() => setGenres(toggle(genres, g))}>
                {g} <span className="chip-n">{n}</span>
              </button>
            ))}
          </div>
          <div className="row gap wrap">
            <span className="muted small">Сколько треков:</span>
            {COUNTS.map(([n, label]) => (
              <button key={n} className={`chip ${count === n ? "on" : ""}`} onClick={() => setCount(n)}>
                {label}
              </button>
            ))}
          </div>
          <input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="Название микса" />
        </>
      )}

      <div className="modal-actions">
        <span className="muted small grow">{pool.length ? `Подходит треков: ${matching.length}` : ""}</span>
        <button
          className="btn ghost"
          disabled={!matching.length}
          onClick={() => {
            const id = useLibrary.getState().createPlaylist(name.trim() || "Микс", build(), "микса");
            close();
            toast("Микс сохранён как плейлист", "success");
            useUi.getState().go({ name: "playlist", id });
          }}
        >
          Сохранить плейлист
        </button>
        <button
          className="btn primary"
          disabled={!matching.length}
          onClick={() => {
            usePlayer.setState({ shuffle: false }); // already in a smart random order
            usePlayer.getState().playList(build(), 0, name.trim() || "Микс");
            close();
          }}
        >
          <Play size={16} fill="currentColor" /> Слушать
        </button>
      </div>
    </Shell>
  );
}

/** Style editor for the floating lyrics window: presets + fine tuning, live preview. */
function LyricStyleModal() {
  const [st, setSt] = useState<LyricStyle>(loadStyle);
  const [presetId, setPresetId] = useState<string>("");
  const track = usePlayer((s) => s.queue[s.index]);
  const apply = (next: LyricStyle, resize = false) => {
    setSt(next);
    saveStyle(next);
    emit("lyr:style", next).catch(() => {});
    if (resize) emit("lyr:resize", { width: next.width, height: next.height }).catch(() => {});
  };
  const set = <K extends keyof LyricStyle>(k: K, v: LyricStyle[K]) => {
    setPresetId("");
    apply({ ...st, [k]: v });
  };
  const sample = { title: track?.title, artist: track?.artist, cover: track?.cover };

  // live preview: sample lines change every few seconds and get "sung"
  const all = [...SAMPLE_LINES.before, SAMPLE_LINES.current, ...SAMPLE_LINES.after];
  const [tick, setTick] = useState({ i: 2, p: 0 });
  useEffect(() => {
    const LINE = 3200;
    let start = performance.now();
    let i = 2;
    let raf = 0;
    const loop = () => {
      const el = performance.now() - start;
      if (el > LINE) {
        start = performance.now();
        i = (i + 1) % all.length;
      }
      setTick({ i, p: Math.min(1, el / (LINE * 0.85)) });
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, []);
  const live: LyricLines = {
    before: all.slice(Math.max(0, tick.i - 3), tick.i),
    current: all[tick.i],
    after: [...all.slice(tick.i + 1), ...all].slice(0, 6),
    progress: tick.p,
  };

  return (
    <Shell title="Стиль текста поверх окон" wide>
      <div className="ls-preview">
        <div className="ls-preview-box" style={{ width: Math.min(st.width, 520), height: Math.min(st.height, 380) }}>
          <LyricCard style={st} {...sample} lines={live} animKey={tick.i} />
        </div>
      </div>

      <div className="muted small">Готовые стили</div>
      <div className="ls-presets">
        {LYRIC_PRESETS.map((pr) => (
          <button
            key={pr.id}
            className={`ls-preset ${presetId === pr.id ? "on" : ""}`}
            onClick={() => {
              setPresetId(pr.id);
              apply(pr.style, true);
            }}
          >
            <div className="ls-thumb">
              <div
                className="ls-thumb-inner"
                style={{
                  width: pr.style.width,
                  height: pr.style.height,
                  transform: `scale(${Math.min(110 / pr.style.width, 96 / pr.style.height)})`,
                }}
              >
                <LyricCard style={pr.style} {...sample} lines={SAMPLE_LINES} />
              </div>
            </div>
            <span className="small">{pr.name}</span>
          </button>
        ))}
      </div>

      <div className="ls-grid">
        <label>Вид</label>
        <div className="row gap wrap">
          {(["card", "focus"] as const).map((v) => (
            <button key={v} className={`chip ${st.layout === v ? "on" : ""}`} onClick={() => set("layout", v)}>
              {v === "card" ? "Карточка" : "Строка в центре"}
            </button>
          ))}
        </div>

        <label>Фон</label>
        <div className="row gap wrap">
          {(["color", "cover", "none"] as const).map((v) => (
            <button key={v} className={`chip ${st.bg === v ? "on" : ""}`} onClick={() => set("bg", v)}>
              {v === "color" ? "Цвет" : v === "cover" ? "Размытая обложка" : "Прозрачный"}
            </button>
          ))}
        </div>

        <label>{st.bg === "cover" ? "Оттенок" : "Цвет фона"}</label>
        <div className="row gap wrap">
          {PALETTE.map((c) => (
            <button key={c} className={`ls-swatch ${st.bgColor === c ? "on" : ""}`} style={{ background: c }} onClick={() => set("bgColor", c)} />
          ))}
          <input type="color" className="ls-color" value={st.bgColor} onChange={(e) => set("bgColor", e.target.value)} />
        </div>

        <label>Цвет текста</label>
        <div className="row gap wrap">
          <button className={`chip ${st.textColor === "auto" ? "on" : ""}`} onClick={() => set("textColor", "auto")}>
            Авто
          </button>
          {["#ffffff", "#111111", "#f3d9ff", "#ffe27a", "#9ee7ff", "#ff8fa3"].map((c) => (
            <button key={c} className={`ls-swatch ${st.textColor === c ? "on" : ""}`} style={{ background: c }} onClick={() => set("textColor", c)} />
          ))}
          <input
            type="color"
            className="ls-color"
            value={st.textColor === "auto" ? "#ffffff" : st.textColor}
            onChange={(e) => set("textColor", e.target.value)}
          />
        </div>

        <label>Размер текста: {st.fontSize}</label>
        <input type="range" min={14} max={72} value={st.fontSize} onChange={(e) => set("fontSize", +e.target.value)} />

        <label>Обложка: {st.iconSize ? st.iconSize : "скрыта"}</label>
        <input type="range" min={0} max={110} step={2} value={st.iconSize} onChange={(e) => set("iconSize", +e.target.value)} />

        <label>Скругление углов: {st.radius}</label>
        <input type="range" min={0} max={40} value={st.radius} onChange={(e) => set("radius", +e.target.value)} />

        <label>Строк на экране: {st.lines}</label>
        <input type="range" min={1} max={7} value={st.lines} onChange={(e) => set("lines", +e.target.value)} />

        <label>Шрифт</label>
        <div className="row gap wrap">
          {(Object.keys(FONT_NAMES) as LyricFont[]).map((f) => (
            <button key={f} className={`chip ${st.font === f ? "on" : ""}`} style={{ fontFamily: FONT_STACKS[f] }} onClick={() => set("font", f)}>
              {FONT_NAMES[f]}
            </button>
          ))}
        </div>

        <label>Выравнивание</label>
        <div className="row gap wrap">
          <button className={`chip ${st.align === "left" ? "on" : ""}`} onClick={() => set("align", "left")}>
            Слева
          </button>
          <button className={`chip ${st.align === "center" ? "on" : ""}`} onClick={() => set("align", "center")}>
            По центру
          </button>
        </div>

        <label>Смена строки</label>
        <div className="row gap wrap">
          {(Object.keys(ANIM_NAMES) as LyricAnim[]).map((a) => (
            <button key={a} className={`chip ${st.anim === a ? "on" : ""}`} onClick={() => set("anim", a)}>
              {ANIM_NAMES[a]}
            </button>
          ))}
        </div>

        <label>Подсветка пения</label>
        <div className="row gap wrap">
          {(Object.keys(KARAOKE_NAMES) as LyricKaraoke[]).map((k) => (
            <button key={k} className={`chip ${st.karaoke === k ? "on" : ""}`} onClick={() => set("karaoke", k)}>
              {KARAOKE_NAMES[k]}
            </button>
          ))}
        </div>

        {st.karaoke !== "none" && (
          <>
            <label>Цвет подсветки</label>
            <div className="row gap wrap">
              <button className={`chip ${st.karaokeColor === "auto" ? "on" : ""}`} onClick={() => set("karaokeColor", "auto")}>
                Как текст
              </button>
              {["#ffd84a", "#ff5ce1", "#5cf2ff", "#7dff8a", "#ff6b6b", "#ffffff"].map((c) => (
                <button key={c} className={`ls-swatch ${st.karaokeColor === c ? "on" : ""}`} style={{ background: c }} onClick={() => set("karaokeColor", c)} />
              ))}
              <input
                type="color"
                className="ls-color"
                value={st.karaokeColor === "auto" ? "#ffd84a" : st.karaokeColor}
                onChange={(e) => set("karaokeColor", e.target.value)}
              />
            </div>
          </>
        )}

        <label>Эффекты</label>
        <div className="row gap wrap">
          <button className={`chip ${st.blur ? "on" : ""}`} onClick={() => set("blur", !st.blur)}>
            Блюр соседних строк
          </button>
          <button className={`chip ${st.glow ? "on" : ""}`} onClick={() => set("glow", !st.glow)}>
            Свечение
          </button>
          <button className={`chip ${st.vignette ? "on" : ""}`} onClick={() => set("vignette", !st.vignette)}>
            Затемнение краёв
          </button>
        </div>
      </div>

      <div className="modal-actions">
        <span className="muted small grow">Изменения сразу видны в окне с текстом</span>
        <button className="btn ghost" onClick={() => openLyricsOverlay().catch((e) => toast(errText(e), "error"))}>
          Открыть окно с текстом
        </button>
      </div>
    </Shell>
  );
}

export function Modals() {
  const modal = useUi((s) => s.modal);
  if (!modal) return null;
  switch (modal.type) {
    case "addToPlaylist":
      return <AddToPlaylist tracks={modal.tracks} />;
    case "createPlaylist":
      return (
        <NameModal
          title="Новый плейлист"
          initial=""
          onSubmit={(name) => {
            const id = useLibrary.getState().createPlaylist(name, modal.tracks ?? []);
            if (modal.tracks?.length) toast("Плейлист создан", "success");
            else useUi.getState().go({ name: "playlist", id });
          }}
        />
      );
    case "renamePlaylist": {
      const p = useLibrary.getState().playlists.find((x) => x.id === modal.id);
      return <NameModal title="Переименовать" initial={p?.name ?? ""} onSubmit={(n) => useLibrary.getState().renamePlaylist(modal.id, n)} />;
    }
    case "equalizer":
      return <Equalizer />;
    case "import":
      return <ImportModal />;
    case "trackInfo":
      return <TrackInfo track={modal.track} />;
    case "linkPlaylist":
      return <LinkPlaylist id={modal.id} />;
    case "mix":
      return <MixModal />;
    case "lyricStyle":
      return <LyricStyleModal />;
  }
}
