/**
 * The ONLY place in the MCP server that performs HTTP requests.
 * (scripts/check-forbidden-apis.mjs fails the build if fetch() appears elsewhere.)
 *
 *  - only http/https, only public addresses (SSRF guard on every redirect hop);
 *  - no cookies, no credentials, no cache, no telemetry: a plain anonymous GET;
 *  - hard limits on size, time and redirects.
 */
import { assertPublicHost } from './net-guard.js';

export interface SafeFetchOptions {
  headers?: Record<string, string>;
  maxBytes?: number;
  timeoutMs?: number;
  maxRedirects?: number;
}

export interface SafeFetchResult {
  url: string;
  status: number;
  contentType: string;
  text: string;
  truncated: boolean;
}

const USER_AGENT = 'Mozilla/5.0 (compatible; ClaudeEyez/0.1; local; no-cookies)';

function charsetOf(contentType: string): string {
  const match = /charset\s*=\s*"?([\w-]+)"?/i.exec(contentType);
  return match?.[1]?.toLowerCase() ?? 'utf-8';
}

async function readLimited(response: Response, maxBytes: number): Promise<{ bytes: Uint8Array; truncated: boolean }> {
  if (!response.body) return { bytes: new Uint8Array(), truncated: false };
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  let truncated = false;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (total + value.length > maxBytes) {
      chunks.push(value.subarray(0, maxBytes - total));
      total = maxBytes;
      truncated = true;
      await reader.cancel().catch(() => undefined);
      break;
    }
    chunks.push(value);
    total += value.length;
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return { bytes, truncated };
}

export async function safeFetch(rawUrl: string, options: SafeFetchOptions = {}): Promise<SafeFetchResult> {
  const maxBytes = options.maxBytes ?? 5 * 1024 * 1024;
  const timeoutMs = options.timeoutMs ?? 20_000;
  const maxRedirects = options.maxRedirects ?? 5;
  let url = new URL(rawUrl);
  const firstOrigin = url.origin;
  // Credentials (e.g. the optional GitHub token) are only sent to the origin they were meant for.
  const headersFor = (target: URL): Record<string, string> => {
    const h = { ...options.headers };
    if (target.origin !== firstOrigin) for (const k of Object.keys(h)) if (/^(authorization|cookie)$/i.test(k)) delete h[k];
    return h;
  };

  for (let hop = 0; hop <= maxRedirects; hop++) {
    if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error(`Unsupported protocol ${url.protocol}`);
    if (url.username || url.password) throw new Error('URLs with embedded credentials are not allowed');
    await assertPublicHost(url.hostname);

    const response = await fetch(url, {
      method: 'GET',
      redirect: 'manual',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      signal: AbortSignal.timeout(timeoutMs),
      headers: {
        'user-agent': USER_AGENT,
        accept: 'text/html,application/xhtml+xml,text/plain,text/markdown,application/json;q=0.9,*/*;q=0.5',
        'accept-language': 'en,pt;q=0.9,*;q=0.5',
        ...headersFor(url),
      },
    });

    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location');
      await response.body?.cancel().catch(() => undefined);
      if (!location) throw new Error(`Redirect without location (HTTP ${response.status})`);
      url = new URL(location, url);
      continue;
    }

    const contentType = response.headers.get('content-type') ?? '';
    const { bytes, truncated } = await readLimited(response, maxBytes);
    let text: string;
    try {
      text = new TextDecoder(charsetOf(contentType)).decode(bytes);
    } catch {
      text = new TextDecoder('utf-8').decode(bytes);
    }
    return { url: url.toString(), status: response.status, contentType, text, truncated };
  }
  throw new Error(`Too many redirects (> ${maxRedirects})`);
}
