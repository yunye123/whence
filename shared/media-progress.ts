export const PREVIEW_LABEL = '转码中';
export const DOWNLOAD_WAITING = '已下载，等待上一条转写结束。';

export function previewWithoutDuration(message: string) {
  return message.startsWith(`${PREVIEW_LABEL} `) && !message.includes('/');
}

/** Saved boards group preparation with downloading. Refine the display without changing their schema. */
export function importPhaseLabel(task: { status: string; message: string }): string | undefined {
  if (task.status === 'downloading' && task.message.startsWith(PREVIEW_LABEL)) {
    return previewWithoutDuration(task.message) ? task.message : PREVIEW_LABEL;
  }
  if (task.status === 'queued' && task.message === DOWNLOAD_WAITING) return '已下载，等待处理';
  return undefined;
}

export function mediaClock(seconds: number) {
  const whole = Math.max(0, Math.floor(seconds));
  const hours = Math.floor(whole / 3600), minutes = Math.floor((whole % 3600) / 60), rest = String(whole % 60).padStart(2, '0');
  return hours ? `${hours}:${String(minutes).padStart(2, '0')}:${rest}` : `${minutes}:${rest}`;
}
