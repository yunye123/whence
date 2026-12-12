import { mediaClock, PREVIEW_LABEL } from '../shared/media-progress';

/** FFmpeg -progress reports the output timestamp in microseconds, independent of encoding speed. */
export function previewProgress(durationMs: number, report: (percent: number, message: string) => void) {
  const total = durationMs > 0 ? ` / ${mediaClock(durationMs / 1000)}` : '';
  let lastSecond = 0, lastPercent = 0;
  report(0, `${PREVIEW_LABEL} 0:00${total}`);
  return (line: string) => {
    const match = /^out_time_us=(\d+)$/.exec(line);
    if (!match) return;
    const micros = Number(match[1]);
    if (!Number.isSafeInteger(micros)) return;
    const elapsed = Math.min(micros / 1000, durationMs > 0 ? durationMs : Infinity);
    const second = Math.floor(elapsed / 1000);
    const percent = durationMs > 0 ? Math.min(99, Math.floor(elapsed * 100 / durationMs)) : 0;
    if (second < lastSecond || percent < lastPercent || (second === lastSecond && percent === lastPercent)) return;
    lastSecond = second;
    lastPercent = percent;
    report(percent, `${PREVIEW_LABEL} ${mediaClock(second)}${total}`);
  };
}
