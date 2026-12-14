import { Music2 } from "lucide-react";
import { memo, useEffect, useRef, useState } from "react";

/**
 * Asks the image CDN for a cover close to the size it is shown at, instead of
 * decoding 500px images for 40px rows (saves memory, CPU and traffic).
 */
export function sizedCover(url: string, px: number): string {
  const want = Math.ceil(px * Math.min(window.devicePixelRatio || 1, 2));
  // YouTube Music / Google: =w544-h544
  if (/=w\d+-h\d+/.test(url)) return url.replace(/=w\d+-h\d+/, `=w${want}-h${want}`);
  // SoundCloud: -t500x500 / -large
  if (/sndcdn\.com/.test(url)) {
    const tag = want <= 67 ? "t67x67" : want <= 100 ? "large" : want <= 200 ? "t200x200" : want <= 300 ? "t300x300" : "t500x500";
    return url.replace(/-(t\d+x\d+|large|crop)\./, `-${tag}.`);
  }
  // Yandex: …/400x400
  if (/avatars\.yandex\.net/.test(url)) {
    const s = want <= 100 ? 100 : want <= 200 ? 200 : 400;
    return url.replace(/\/\d+x\d+$/, `/${s}x${s}`);
  }
  return url;
}

export const Cover = memo(function Cover({
  src,
  size,
  radius = 6,
  className = "",
}: {
  src?: string | null;
  size: number;
  radius?: number;
  className?: string;
}) {
  const [broken, setBroken] = useState(false);
  const style = { width: size, height: size, borderRadius: radius, minWidth: size };
  if (!src || broken)
    return (
      <div className={`cover cover-empty ${className}`} style={style}>
        <Music2 size={Math.max(14, size * 0.38)} />
      </div>
    );
  return (
    <img
      className={`cover ${className}`}
      style={style}
      src={sizedCover(src, size)}
      loading="lazy"
      decoding="async"
      draggable={false}
      referrerPolicy="no-referrer"
      onError={() => setBroken(true)}
    />
  );
});

/** 2x2 mosaic of the first covers, for playlists. */
export const Mosaic = memo(function Mosaic({ covers, size }: { covers: (string | null | undefined)[]; size: number }) {
  const list = covers.filter(Boolean).slice(0, 4) as string[];
  if (list.length < 4) return <Cover src={list[0]} size={size} radius={8} />;
  return (
    <div className="mosaic" style={{ width: size, height: size, minWidth: size }}>
      {list.map((c, i) => (
        <img key={i} src={sizedCover(c, size / 2)} loading="lazy" decoding="async" draggable={false} referrerPolicy="no-referrer" />
      ))}
    </div>
  );
});

/**
 * Soft full-size background made from a cover. Instead of a CSS blur (which the
 * GPU recomputes on every repaint) the cover is drawn into a tiny canvas and
 * stretched: bilinear upscaling gives the blur for free.
 */
export const BlurredCover = memo(function BlurredCover({ src, className }: { src: string; className: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const img = new Image();
    img.referrerPolicy = "no-referrer";
    img.decoding = "async";
    img.onload = () => {
      const c = ref.current;
      const ctx = c?.getContext("2d");
      if (!c || !ctx) return;
      ctx.clearRect(0, 0, c.width, c.height);
      ctx.drawImage(img, 0, 0, c.width, c.height);
    };
    img.src = sizedCover(src, 60);
    return () => {
      img.onload = null;
    };
  }, [src]);
  return <canvas ref={ref} width={12} height={12} className={className} aria-hidden />;
});
