import { finalizeFeedItems, parseAtomEntry, parseFeed, parseRssItem } from "./feed-parser.ts";
import {
  createXmlBlockScanner,
  detectXmlStreamFormat,
  type XmlBlockScanner,
  type XmlStreamFormat,
} from "./feed-stream.ts";
import {
  FETCH_TIMEOUT_MS,
  MAX_FEED_BYTES,
  MAX_ITEMS_PER_FETCH,
  MAX_XML_STREAM_BYTES,
  type ParsedFeedItem,
  type ParsedFeedResult,
} from "./types.ts";
import { validateExternalFeedUrl } from "./url-guard.ts";

const MAX_REDIRECTS = 3;
const FEED_ACCEPT =
  "application/feed+json, application/json, application/atom+xml, application/rss+xml, application/xml, text/xml;q=0.9, */*;q=0.1";
const JSON_CONTENT_TYPE_RE = /\bapplication\/(?:feed\+)?json\b|\+json\b/i;

export type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

interface XmlStreamState {
  format: XmlStreamFormat;
  scanner: XmlBlockScanner;
  items: ParsedFeedItem[];
}

function isJsonContentType(contentType: string | null): boolean {
  return contentType !== null && JSON_CONTENT_TYPE_RE.test(contentType);
}

function pushXmlChunk(
  state: XmlStreamState,
  chunk: string,
  baseUrl: string,
  nowIso: string,
): boolean {
  const blocks = state.scanner.push(chunk);
  const parseItem = state.format === "rss" ? parseRssItem : parseAtomEntry;
  for (const block of blocks) {
    const item = parseItem(block, baseUrl, nowIso);
    if (item) {
      state.items.push(item);
      if (state.items.length >= MAX_ITEMS_PER_FETCH) return true;
    }
  }
  return false;
}

async function readAndParseFeedResponse(
  response: Response,
  baseUrl: string,
  nowIso: string,
  maxBytes: number,
  maxStreamBytes: number,
): Promise<ParsedFeedResult> {
  const contentLength = Number(response.headers.get("content-length") ?? "0");
  if (
    isJsonContentType(response.headers.get("content-type")) &&
    Number.isFinite(contentLength) &&
    contentLength > maxBytes
  ) {
    await response.body?.cancel().catch(() => {});
    throw new Error(`Feed exceeds maximum allowed size (${maxBytes} bytes)`);
  }

  if (!response.body) {
    const text = await response.text();
    const withinMaxBytes =
      text.length <= maxBytes && new TextEncoder().encode(text).byteLength <= maxBytes;
    if (withinMaxBytes) {
      return parseFeed(text, baseUrl, nowIso);
    }
    const format = detectXmlStreamFormat(text);
    if (!format) {
      throw new Error(`Feed exceeds maximum allowed size (${maxBytes} bytes)`);
    }
    const wasTruncated = text.length > maxStreamBytes;
    const sample = wasTruncated ? text.slice(0, maxStreamBytes) : text;
    const state: XmlStreamState = {
      format,
      scanner: createXmlBlockScanner(format === "rss" ? "item" : "entry"),
      items: [],
    };
    pushXmlChunk(state, sample, baseUrl, nowIso);
    if (state.items.length > 0) {
      return { format: state.format, items: finalizeFeedItems(state.items) };
    }
    if (wasTruncated) {
      throw new Error(`Feed exceeds maximum allowed size (${maxStreamBytes} bytes)`);
    }
    return { format: state.format, items: [] };
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: false });
  const prefixParts: string[] = [];
  let totalBytes = 0;
  let streamDone = false;
  let xmlState: XmlStreamState | null = null;
  let stoppedEarly = false;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        streamDone = true;
        break;
      }
      if (!value || value.byteLength === 0) continue;

      const remaining = maxStreamBytes - totalBytes;
      const hitStreamCap = value.byteLength > remaining;
      const chunk = hitStreamCap ? value.subarray(0, remaining) : value;
      totalBytes += chunk.byteLength;

      const decoded = decoder.decode(chunk, { stream: true });

      if (!xmlState) {
        prefixParts.push(decoded);
        if (totalBytes > maxBytes || hitStreamCap) {
          const prefix = prefixParts.join("");
          prefixParts.length = 0;
          const format = detectXmlStreamFormat(prefix);
          if (!format) {
            await reader.cancel().catch(() => {});
            throw new Error(`Feed exceeds maximum allowed size (${maxBytes} bytes)`);
          }
          xmlState = {
            format,
            scanner: createXmlBlockScanner(format === "rss" ? "item" : "entry"),
            items: [],
          };
          const reachedMaxItems = pushXmlChunk(xmlState, prefix, baseUrl, nowIso);
          if (reachedMaxItems || hitStreamCap || totalBytes >= maxStreamBytes) {
            stoppedEarly = true;
            await reader.cancel().catch(() => {});
            break;
          }
        }
      } else {
        const reachedMaxItems = pushXmlChunk(xmlState, decoded, baseUrl, nowIso);
        if (reachedMaxItems || hitStreamCap || totalBytes >= maxStreamBytes) {
          stoppedEarly = true;
          await reader.cancel().catch(() => {});
          break;
        }
      }
    }
  } finally {
    reader.releaseLock();
  }

  if (!xmlState) {
    prefixParts.push(decoder.decode());
    return parseFeed(prefixParts.join(""), baseUrl, nowIso);
  }

  if (streamDone && !stoppedEarly && xmlState.items.length < MAX_ITEMS_PER_FETCH) {
    const tail = decoder.decode();
    if (tail) pushXmlChunk(xmlState, tail, baseUrl, nowIso);
  }

  if (xmlState.items.length > 0) {
    return { format: xmlState.format, items: finalizeFeedItems(xmlState.items) };
  }
  if (!streamDone) {
    throw new Error(`Feed exceeds maximum allowed size (${maxStreamBytes} bytes)`);
  }
  return { format: xmlState.format, items: [] };
}

export async function fetchAndParseFeed(
  feedUrl: string,
  options?: {
    fetchImpl?: FetchLike;
    maxBytes?: number;
    maxStreamBytes?: number;
    timeoutMs?: number;
    nowIso?: string;
  },
): Promise<ParsedFeedResult & { finalUrl: string }> {
  const fetchImpl = options?.fetchImpl ?? fetch;
  const maxBytes = options?.maxBytes ?? MAX_FEED_BYTES;
  const maxStreamBytes = Math.max(maxBytes, options?.maxStreamBytes ?? MAX_XML_STREAM_BYTES);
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

    const parsed = await readAndParseFeedResponse(
      response,
      currentUrl,
      nowIso,
      maxBytes,
      maxStreamBytes,
    );
    return { ...parsed, finalUrl: currentUrl };
  }

  throw new Error("Feed fetch aborted after redirects");
}
