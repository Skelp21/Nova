import { Download, ListPlus, Play, Search, Shuffle, Tags } from "lucide-react";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { TrackList } from "../components/TrackList";
import { Mosaic } from "../components/Cover";
import { fmtTotal, tracksWord } from "../lib/format";
import { artistKey } from "../lib/shuffle";
import { genreCounts, genreOf, useGenres } from "../store/genres";
import { toast } from "../store/ui";
import type { Track } from "../lib/types";
import { useLibrary } from "../store/library";
import { usePlayer } from "../store/player";

/** Header + filter + track list, shared by liked/playlist/history/downloads. */
export function Collection({
  kicker,
  title,
  tracks,
  context,
  playlistId,
  cover,
  actions,
  subtitle,
  emptyText,
}: {
  kicker: string;
  title: string;
  tracks: Track[];
  context: string;
  playlistId?: string;
  cover?: ReactNode;
  actions?: ReactNode;
  subtitle?: string;
  emptyText?: string;
}) {
  const [filter, setFilter] = useState("");
  const [genre, setGenre] = useState<string | null>(null);
  const [sort, setSort] = useState<SortKey>("order");
  const raw = useGenres((s) => s.raw);
  const pending = useGenres((s) => s.pending);
  const done = useGenres((s) => s.done);

  // find genres in the background for tracks that don't have one yet
  useEffect(() => {
    if (tracks.length) useGenres.getState().ensure(tracks);
  }, [tracks]);

  const counts = useMemo(() => genreCounts(tracks, raw), [tracks, raw]);
  const shown = useMemo(() => {
    const f = filter.trim().toLowerCase();
    let list = tracks;
    if (f) list = list.filter((t) => `${t.title} ${t.artist} ${t.album ?? ""}`.toLowerCase().includes(f));
    if (genre) list = list.filter((t) => genreOf(t, raw) === genre);
    return sortTracks(list, sort, raw);
  }, [tracks, filter, genre, sort, raw]);
  const narrowed = !!filter || !!genre || sort !== "order";
  const total = tracks.reduce((s, t) => s + (t.duration || 0), 0);
  const p = usePlayer.getState;
  const ctxName = genre ? `${context} · ${genre}` : context;

  return (
    <div className="page">
      <div className="collection-head">
        {cover ?? <Mosaic covers={tracks.map((t) => t.cover)} size={180} />}
        <div className="ch-text">
          <div className="kicker">{kicker}</div>
          <h1>{title}</h1>
          <div className="muted">
            {subtitle ? `${subtitle} · ` : ""}
            {tracksWord(tracks.length)}
            {total > 0 ? ` · ${fmtTotal(total)}` : ""}
          </div>
          <div className="ch-actions">
            <button
              className="btn primary round"
              disabled={!shown.length}
              onClick={() => {
                usePlayer.setState({ shuffle: false });
                p().playList(shown, 0, ctxName);
              }}
            >
              <Play size={18} fill="currentColor" /> Слушать
            </button>
            <button
              className="btn ghost round"
              disabled={!shown.length}
              onClick={() => {
                // shuffle mode on: smart order, random first track
                usePlayer.setState({ shuffle: true });
                p().playList(shown, Math.floor(Math.random() * shown.length), ctxName);
              }}
            >
              <Shuffle size={16} /> Перемешать
            </button>
            {genre && shown.length > 0 && (
              <button
                className="icon-btn"
                title="Сохранить эти треки как новый плейлист"
                onClick={() => {
                  useLibrary.getState().createPlaylist(`${title} · ${genre}`, shown);
                  toast(`Создан плейлист «${title} · ${genre}»`, "success");
                }}
              >
                <ListPlus size={18} />
              </button>
            )}
            <button
              className="icon-btn"
              title="Скачать всё"
              disabled={!tracks.length}
              onClick={() => useLibrary.getState().download(tracks.filter((t) => !t.unavailable))}
            >
              <Download size={18} />
            </button>
            {actions}
          </div>
        </div>
      </div>
      {tracks.length > 1 && (
        <div className="coll-tools">
          {tracks.length > 8 && (
            <div className="filter">
              <Search size={15} />
              <input placeholder="Фильтр" value={filter} onChange={(e) => setFilter(e.target.value)} />
            </div>
          )}
          <select className="select" value={sort} onChange={(e) => setSort(e.target.value as SortKey)} title="Сортировка">
            {SORTS.map(([k, label]) => (
              <option key={k} value={k}>
                {label}
              </option>
            ))}
          </select>
          {pending > 0 && (
            <span className="muted small">
              <Tags size={13} /> Определяю жанры… {done}/{pending}
            </span>
          )}
        </div>
      )}
      {tracks.length > 1 && counts.length > 1 && (
        <div className="genre-chips">
          <button className={`chip ${genre ? "" : "on"}`} onClick={() => setGenre(null)}>
            Все жанры
          </button>
          {counts.map(([g, n]) => (
            <button key={g} className={`chip ${genre === g ? "on" : ""}`} onClick={() => setGenre(genre === g ? null : g)}>
              {g} <span className="chip-n">{n}</span>
            </button>
          ))}
        </div>
      )}
      <TrackList tracks={shown} context={ctxName} playlistId={narrowed ? undefined : playlistId} emptyText={emptyText} />
    </div>
  );
}

type SortKey = "order" | "genre" | "artist" | "title" | "durationAsc" | "durationDesc";
const SORTS: [SortKey, string][] = [
  ["order", "Как в плейлисте"],
  ["genre", "По жанру"],
  ["artist", "По исполнителю"],
  ["title", "По названию"],
  ["durationAsc", "Сначала короткие"],
  ["durationDesc", "Сначала длинные"],
];

const coll = new Intl.Collator("ru", { sensitivity: "base", numeric: true });

function sortTracks(list: Track[], sort: SortKey, raw: Record<string, string>): Track[] {
  if (sort === "order") return list;
  const a = list.slice();
  switch (sort) {
    case "genre":
      return a.sort((x, y) => coll.compare(genreOf(x, raw), genreOf(y, raw)) || coll.compare(artistKey(x), artistKey(y)));
    case "artist":
      return a.sort((x, y) => coll.compare(x.artist, y.artist) || coll.compare(x.title, y.title));
    case "title":
      return a.sort((x, y) => coll.compare(x.title, y.title));
    case "durationAsc":
      return a.sort((x, y) => (x.duration || 0) - (y.duration || 0));
    case "durationDesc":
      return a.sort((x, y) => (y.duration || 0) - (x.duration || 0));
  }
}
