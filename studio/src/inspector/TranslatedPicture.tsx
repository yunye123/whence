import { useEffect, useRef, useState } from 'react';
import type { Box, PictureTranslation, Region } from '../picture-translation';

function cleanLine(ctx: CanvasRenderingContext2D, row: Box) {
  const pad = Math.ceil(Math.min(row.h, row.w) * 0.06);
  const x = Math.max(0, row.x - pad), y = Math.max(0, row.y - pad);
  const w = Math.min(ctx.canvas.width - x, row.w + pad * 2);
  const h = Math.min(ctx.canvas.height - y, row.h + pad * 2);
  if (w <= 0 || h <= 0) return '#111';
  const pixels = ctx.getImageData(x, y, w, h);
  const data = pixels.data;
  const at = (i: number, j: number) => (j * w + i) * 4;
  const light = (p: number) => (data[p] * 3 + data[p+1] * 6 + data[p+2]) / 10;
  const border: number[] = [];
  for (let i = 0; i < w; i++) border.push(at(i, 0), at(i, h-1));
  for (let j = 0; j < h; j++) border.push(at(0, j), at(w-1, j));
  border.sort((a,b) => light(a) - light(b));
  const median = border[Math.floor(border.length / 2)];
  const bg = light(median);
  const flat = light(border[Math.floor(border.length * .85)]) - light(border[Math.floor(border.length * .15)]) < 18;
  // For textured backgrounds interpolate across the shorter dimension of each
  // text line. Never cover the full paragraph rectangle or its neighbouring art.
  const source = data.slice();
  for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
    const p = at(i,j);
    const a = w > h ? at(i,0) : at(0,j);
    const b = w > h ? at(i,h-1) : at(w-1,j);
    const t = w > h ? j / h : i / w;
    for (let c = 0; c < 3; c++) data[p+c] = flat ? source[median+c] : source[a+c] * (1-t) + source[b+c] * t;
    data[p+3] = 255;
  }
  ctx.putImageData(pixels, x, y);
  return bg < 135 ? '#fafafa' : '#151515';
}

function typeset(ctx: CanvasRenderingContext2D, region: Region, color: string) {
  const { x, y, w, h, rows, zh } = region;
  if (!zh) return;
  const rotated = h > w * 2 && rows.length === 1;
  const width = rotated ? h : w, height = rotated ? w : h;
  const prose = rows.length > 1 || region.text.length > 26;
  const bold = /^[A-Z ]+$/.test(region.text);
  ctx.save();
  ctx.translate(x + w / 2, y + h / 2);
  if (rotated) ctx.rotate(-Math.PI / 2);
  ctx.fillStyle = color;
  ctx.textAlign = prose ? 'left' : 'center';
  ctx.textBaseline = 'middle';
  const text = zh.replace(/\s*\n\s*/g, '');
  let size = Math.floor(Math.min(...rows.map(r => rotated ? r.w : r.h)) * (prose ? .86 : .9));
  let lines: string[] = [];
  for (; size >= 1; size--) {
    ctx.font = (bold ? 'bold ' : '') + size + 'px "Noto Serif SC", "SimSun", "Microsoft YaHei", sans-serif';
    lines = [''];
    for (const ch of text) {
      const last = lines.length - 1;
      if (lines[last] && ctx.measureText(lines[last] + ch).width > width && !/[。，！？、：；”）]/.test(ch)) lines.push(ch);
      else lines[last] += ch;
    }
    if ((lines.length === 1 || prose) && size * (1 + (lines.length - 1) * 1.32) <= height) break;
  }
  lines.forEach((line, i) => ctx.fillText(line, prose ? -width / 2 : 0, (i - (lines.length-1)/2) * size * 1.32, width));
  ctx.restore();
}

export function paintTranslation(canvas: HTMLCanvasElement, image: HTMLImageElement, picture: PictureTranslation) {
  if (image.naturalWidth !== picture.width || image.naturalHeight !== picture.height) return false;
  canvas.width = picture.width;
  canvas.height = picture.height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return false;
  ctx.drawImage(image, 0, 0);
  const ready = picture.regions.filter(region => region.zh);
  const colors = ready.map(region => region.rows.map(row => cleanLine(ctx, row))[0]);
  ready.forEach((region, i) => typeset(ctx, region, colors[i]));
  return ready.length > 0;
}

export function TranslatedPicture({ src, alt, picture }: { src: string; alt: string; picture?: PictureTranslation }) {
  const image = useRef<HTMLImageElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [original, setOriginal] = useState(false);
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const element = image.current;
    setReady(false);
    setOriginal(false);
    if (!element || !picture) return;
    const draw = () => {
      try { if (canvas.current) setReady(paintTranslation(canvas.current, element, picture)); }
      catch { setReady(false); }
    };
    if (element.complete && element.naturalWidth) draw();
    else element.addEventListener('load', draw);
    return () => element.removeEventListener('load', draw);
  }, [src, picture]);
  return <span className="translated-picture">
    <img ref={image} className="md-figure" src={src} alt={alt} style={{ display: ready && !original ? 'none' : 'block' }} />
    <canvas ref={canvas} className="md-figure" role="img" aria-label={picture?.regions.map(r => r.zh || r.text).join(' ')}
      style={{ display: ready && !original ? 'block' : 'none' }} />
    {ready && <button type="button" aria-pressed={original} onClick={() => setOriginal(!original)}>{original ? '看译图' : '看原图'}</button>}
  </span>;
}
