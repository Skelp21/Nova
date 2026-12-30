import { ArrowDown, ArrowUp, ChevronsLeft, ChevronsRight, Loader2, Palette, PictureInPicture2, Trash2, X } from "lucide-react";
import { fmtOffset, getOffset, setOffset } from "../lib/lyricOffset";
import { getAligned, preciseAvailable, requestPrecise, setPreciseEnabled, usePrecise } from "../lib/preciseSync";
import { useEffect, useMemo, useRef, useState } from "react";
import { api, errText } from "../lib/api";
import { engine } from "../lib/audio";
import { openLyricsOverlay } from "../lib/integrations";
import { isMobile } from "../lib/platform";
import { fmtTime } from "../lib/format";
import { activeIndex, parseLrc } from "../lib/lrc";
import type { Lyrics } from "../lib/types";
import { usePlayer } from "../store/player";
import { toast, useUi } from "../store/ui";
import { Cover } from "./Cover";

export function Queue() {
  const queue = usePlayer((s) => s.queue);
  const index = usePlayer((s) => s.index);
  const context = usePlayer((s) => s.context);
  const p = usePlayer.getState;
  const upcoming = queue.slice(index + 1);
  const cur = queue[index];
  return (
    <div className="panel-body">
      {cur && (
        <>
          <div className="panel-sub">Сейчас играет{context ? ` · ${context}` : ""}</div>
          <div className="q-item active">
            <Cover src={cur.cover} size={40} />
            <div className="grow ellipsis">
              <div className="ellipsis">{cur.title}</div>
              <div className="muted small ellipsis">{cur.artist}</div>
            </div>
          </div>
        </>
      )}
      <div className="panel-sub row">
        <span className="grow">Далее · {upcoming.length}</span>
        {upcoming.length > 0 && (
          <button className="text-btn" onClick={() => p().clearQueue()}>
            Очистить
          </button>
        )}
      </div>
      {upcoming.map((t, k) => {
        const i = index + 1 + k;
        return (
          <div key={`${t.id}-${i}`} className="q-item" onDoubleClick={() => p().jumpTo(i)}>
            <Cover src={t.cover} size={40} />
            <div className="grow ellipsis" onClick={() => p().jumpTo(i)}>
              <div className="ellipsis">{t.title}</div>
              <div className="muted small ellipsis">
                {t.artist} · {fmtTime(t.duration)}
              </div>
            </div>
            <div className="q-actions">
              <button className="icon-btn small" onClick={() => p().moveInQueue(i, i - 1)} disabled={k === 0}>
                <ArrowUp size={14} />
              </button>
              <button className="icon-btn small" onClick={() => p().moveInQueue(i, i + 1)} disabled={i === queue.length - 1}>
                <ArrowDown size={14} />
              </button>
              <button className="icon-btn small" onClick={() => p().removeAt(i)}>
                <Trash2 size={14} />
              </button>
            </div>
          </div>
        );
      })}
      {!queue.length && <div className="empty">Очередь пуста</div>}
    </div>
  );
}

const lyricsCache = new Map<string, Lyrics>();

export function LyricsView() {
  const track = usePlayer((s) => s.queue[s.index] ?? null);
  const position = usePlayer((s) => s.position);
  const duration = usePlayer((s) => s.duration);
  const [data, setData] = useState<Lyrics | null>(null);
  const [offset, setOff] = useState(0);
  useEffect(() => setOff(getOffset(track?.id)), [track?.id]);
  useEffect(() => {
    const on = (e: Event) => {
      const d = (e as CustomEvent<{ trackId: string; value: number }>).detail;
      if (d.trackId === track?.id) setOff(d.value);
    };
    const onStorage = () => setOff(getOffset(track?.id));
    window.addEventListener("lyr-offset", on);
    window.addEventListener("storage", onStorage);
    return () => {
      window.removeEventListener("lyr-offset", on);
      window.removeEventListener("storage", onStorage);
    };
  }, [track?.id]);
  const nudge = (d: number) => track && setOffset(track.id, offset + d);
  const [aligned, setAligned] = useState(() => getAligned(track?.id));
  useEffect(() => {
    setAligned(getAligned(track?.id));
    const on = (e: Event) => (e as CustomEvent<string>).detail === track?.id && setAligned(getAligned(track?.id));
    window.addEventListener("lyr-aligned", on);
    return () => window.removeEventListener("lyr-aligned", on);
  }, [track?.id]);
  const precise = usePrecise();
  const [loading, setLoading] = useState(false);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!track) return setData(null);
    const cached = lyricsCache.get(track.id);
    if (cached) return setData(cached);
    let alive = true;
    setLoading(true);
    setData(null);
    api
      .lyrics(track.title, track.artist, Math.round(duration || track.duration))
      .then((l) => {
        lyricsCache.set(track.id, l);
        if (alive) setData(l);
      })
      .catch(() => alive && setData({}))
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
  }, [track?.id]);

  const lines = useMemo(() => aligned?.lines ?? (data?.synced ? parseLrc(data.synced) : []), [data, aligned]);
  const active = lines.length ? activeIndex(lines, position - engine.outputLatency() - offset) : -1;

  useEffect(() => {
    const el = box.current?.querySelector<HTMLElement>(`[data-i="${active}"]`);
    el?.scrollIntoView({ block: "center", behavior: "smooth" });
  }, [active]);

  if (!track) return <div className="empty">Включите трек</div>;
  if (loading)
    return (
      <div className="empty">
        <Loader2 className="spin" /> Ищу текст…
      </div>
    );
  const stageText: Record<string, string> = {
    "download-bin": "Скачиваю распознавание…",
    "download-model": "Скачиваю модель (31 МБ)…",
    decode: "Скачиваю звук трека…",
    listen: "Слушаю голос…",
  };
  const mine = precise.trackId === track?.id;
  const [showLog, setShowLog] = useState(false);
  const preciseRow = preciseAvailable && (
    <>
    <div className="lyr-sync" onDoubleClick={() => setShowLog((v) => !v)} title="Двойной клик — журнал">
      <span className="muted small grow">
        {aligned
          ? "Текст подогнан под голос ✓"
          : !precise.enabled
            ? "Точная синхронизация выключена"
            : mine && stageText[precise.stage]
              ? `${stageText[precise.stage]} ${precise.pct ? Math.round(precise.pct) + "%" : ""}`
              : mine && precise.stage === "fail"
                ? `Не вышло: ${precise.error}`
                : stageText[precise.stage]
                  ? `Сначала обрабатываю «${precise.trackTitle}»…`
                  : precise.log.length
                    ? precise.log[precise.log.length - 1].replace(/^\S+ /, "")
                    : "Точная синхронизация: ждёт трек"}
      </span>
      <button
        className={`chip ${precise.enabled ? "on" : ""}`}
        title="Нейросеть (31 МБ, скачивается один раз) слушает трек и ставит время каждого слова"
        onClick={() => {
          setPreciseEnabled(!precise.enabled);
          if (!precise.enabled && track) requestPrecise([track]);
        }}
      >
        Точно
      </button>
      <button className="icon-btn small" title="Журнал точной синхронизации" onClick={() => setShowLog((v) => !v)}>
        …
      </button>
    </div>
    {showLog && (
      <div className="lyr-log">
        {precise.log.length ? precise.log.slice(-12).map((l, i) => <div key={i}>{l}</div>) : <div>пока пусто</div>}
      </div>
    )}
    </>
  );
  const sync = (
    <div className="lyr-sync">
      <span className="muted small grow">Синхронизация</span>
      <button className="icon-btn small" title="Текст раньше (если опаздывает)" onClick={() => nudge(-0.25)}>
        <ChevronsLeft size={15} />
      </button>
      <span className="small lyr-sync-val" title="Двойной клик — сброс" onDoubleClick={() => track && setOffset(track.id, 0)}>
        {fmtOffset(offset)}
      </span>
      <button className="icon-btn small" title="Текст позже (если спешит)" onClick={() => nudge(0.25)}>
        <ChevronsRight size={15} />
      </button>
    </div>
  );
  if (lines.length)
    return (
      <>
      {preciseRow}
      {sync}
      <div className="panel-body lyrics" ref={box}>
        {lines.map((l, i) => (
          <p
            key={i}
            data-i={i}
            className={i === active ? "on" : i < active ? "past" : ""}
            onClick={() => usePlayer.getState().seek(Math.max(0, l.time + offset))}
          >
            {l.text || "♪"}
          </p>
        ))}
      </div>
      </>
    );
  if (data?.plain)
    return (
      <div className="panel-body lyrics plain">
        {data.plain.split("\n").map((l, i) => (
          <p key={i}>{l || " "}</p>
        ))}
      </div>
    );
  return <div className="empty">Текст не найден</div>;
}

export function RightPanel() {
  const panel = useUi((s) => s.rightPanel);
  const setPanel = useUi((s) => s.setPanel);
  if (!panel) return null;
  return (
    <aside className="right-panel">
      <div className="panel-head">
        <div className="tabs">
          <button className={panel === "queue" ? "on" : ""} onClick={() => setPanel("queue")}>
            Очередь
          </button>
          <button className={panel === "lyrics" ? "on" : ""} onClick={() => setPanel("lyrics")}>
            Текст
          </button>
        </div>
        {panel === "lyrics" && !isMobile && (
          <button
            className="icon-btn small"
            title="Текст поверх всех окон (повторное нажатие открепит окно)"
            onClick={() => openLyricsOverlay().catch((e) => toast(errText(e), "error"))}
          >
            <PictureInPicture2 size={16} />
          </button>
        )}
        {panel === "lyrics" && !isMobile && (
          <button className="icon-btn small" title="Стиль текста: пресеты, цвета, размеры" onClick={() => useUi.getState().openModal({ type: "lyricStyle" })}>
            <Palette size={16} />
          </button>
        )}
        <button className="icon-btn small" onClick={() => setPanel(null)}>
          <X size={16} />
        </button>
      </div>
      {panel === "queue" ? <Queue /> : <LyricsView />}
    </aside>
  );
}
