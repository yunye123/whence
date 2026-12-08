import { isPublicHostOrIp, openPinnedPublicResponse } from './public-http';

const MAX_HTML = 2 * 1024 * 1024;
const PAGE_TIMEOUT_MS = 15_000;

/** Public http(s) only. Private and credentialled URLs fail before any connection. */
export function assertPublicPageUrl(value: string): URL {
  let url: URL;
  try { url = new URL(value); } catch { throw new Error('链接格式不正确，无法抓取正文。'); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || !isPublicHostOrIp(url.hostname)) {
    throw new Error('这个地址不在公开网络上，无法抓取正文。');
  }
  return url;
}

/**
 * Fetch one public HTML page. Same public-address and DNS check as video download, at most 5 redirects,
 * HTML only, 2 MiB, about 15 seconds, no cookies and no hidden window. Anything else is "no page".
 */
export async function fetchWebPage(value: string): Promise<{ html: string; url: string } | null> {
  const { response, finalUrl } = await openPinnedPublicResponse(value, {
    validateUrl: assertPublicPageUrl,
    headers: { 'User-Agent': 'Mozilla/5.0 FIELD/0.1', Accept: 'text/html,application/xhtml+xml;q=0.9' },
    timeoutMs: PAGE_TIMEOUT_MS,
    messages: {
      tooManyRedirects: '网页重定向次数过多，只保存链接。',
      nonPublic: '这个地址不在公开网络上，无法抓取正文。',
      timeout: '网页响应超时，只保存链接。',
    },
  });
  if (!response.statusCode || response.statusCode < 200 || response.statusCode >= 300) {
    response.destroy();
    return null;
  }
  const type = String(response.headers['content-type'] ?? '');
  if (!/text\/html|application\/xhtml\+xml/i.test(type)) {
    response.destroy();
    return null;
  }
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of response) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buffer.length;
    if (total > MAX_HTML) {
      response.destroy();
      return null;
    }
    chunks.push(buffer);
  }
  const html = Buffer.concat(chunks).toString('utf8').trim();
  return html ? { html, url: finalUrl.href } : null;
}
