import { parseFeed } from "./feed-parser.ts";
import { FETCH_TIMEOUT_MS, MAX_FEED_BYTES, type ParsedFeedResult } from "./types.ts";
import { validateExternalFeedUrl } from "./url-guard.ts";

const MAX_REDIRECTS = 3;
const FEED_ACCEPT =
  "application/feed+json, application/json, application/atom+xml, application/rss+xml, application/xml, text/xml;q=0.9, */*;q=0.1";

export type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

async function readBoundedText(response: Response, maxBytes: number): Promise<string> {
  const contentLength = Number(response.headers.get("content-length") ?? "0");
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    throw new Error(`Feed exceeds maximum allowed size (${maxBytes} bytes)`);
  }
  if (!response.body) {
    const text = await response.text();
    if (new TextEncoder().encode(text).byteLength > maxBytes) {
      throw new Error(`Feed exceeds maximum allowed size (${maxBytes} bytes)`);
    }
    return text;
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new Error(`Feed exceeds maximum allowed size (${maxBytes} bytes)`);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder("utf-8", { fatal: false }).decode(merged);
}

export async function fetchAndParseFeed(
  feedUrl: string,
  options?: {
    fetchImpl?: FetchLike;
    maxBytes?: number;
    timeoutMs?: number;
    nowIso?: string;
  },
): Promise<ParsedFeedResult & { finalUrl: string }> {
  const fetchImpl = options?.fetchImpl ?? fetch;
  const maxBytes = options?.maxBytes ?? MAX_FEED_BYTES;
  const timeoutMs = options?.timeoutMs ?? FETCH_TIMEOUT_MS;
  const nowIso = options?.nowIso ?? new Date().toISOString();

  let currentUrl = validateExternalFeedUrl(feedUrl);
  if (!currentUrl) {
    throw new Error("Feed URL is invalid or targets a blocked host");
  }

  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const response = await fetchImpl(currentUrl, {
      method: "GET",
      redirect: "manual",
      headers: {
        Accept: FEED_ACCEPT,
        "User-Agent": "OpenRin-FriendCircle/1.0",
      },
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (response.status >= 300 && response.status < 400) {
      await response.body?.cancel().catch(() => {
        // Best-effort cleanup before following redirect hop.
      });
      const location = response.headers.get("location");
      if (!location) {
        throw new Error(`Feed redirect (${response.status}) missing Location header`);
      }
      if (hop === MAX_REDIRECTS) {
        throw new Error("Feed exceeded maximum redirect hops");
      }
      let nextRaw: string;
      try {
        nextRaw = new URL(location, currentUrl).toString();
      } catch {
        throw new Error("Feed redirect URL is invalid");
      }
      const nextSafe = validateExternalFeedUrl(nextRaw);
      if (!nextSafe) {
        throw new Error("Feed redirect targets a blocked host");
      }
      currentUrl = nextSafe;
      continue;
    }

    if (!response.ok) {
      await response.body?.cancel().catch(() => {
        // Best-effort cleanup before throwing HTTP status error.
      });
      throw new Error(`Feed returned HTTP ${response.status}`);
    }

    const body = await readBoundedText(response, maxBytes);
    const parsed = parseFeed(body, currentUrl, nowIso);
    return { ...parsed, finalUrl: currentUrl };
  }

  throw new Error("Feed fetch aborted after redirects");
}
