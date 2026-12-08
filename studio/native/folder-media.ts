import type { BoardStorage } from './board-storage';
import { serveLocalMediaRange } from './range-response';

export function folderMediaResponse(storage: BoardStorage, request: Request): Promise<Response> {
  return serveLocalMediaRange(request, async url => {
    const id = decodeURIComponent(url.pathname.slice(1));
    if (!/^[a-zA-Z0-9:_-]{1,160}$/.test(id)) return new Response('Invalid media', { status: 403 });
    return storage.mediaFile(url.hostname, id);
  }, 'Media unavailable');
}
