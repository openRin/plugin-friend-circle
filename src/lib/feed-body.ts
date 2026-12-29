import { finalizeFeedItems, parseAtomEntry, parseFeed, parseRssItem } from "./feed-parser.ts";
import {
  createXmlBlockScanner,
  detectXmlStreamFormat,
  type XmlBlockScanner,
  type XmlStreamFormat,
} from "./feed-stream.ts";
import { MAX_ITEMS_PER_FETCH, type ParsedFeedItem, type ParsedFeedResult } from "./types.ts";

const JSON_CONTENT_TYPE_RE = /\bapplication\/(?:feed\+)?json\b|\+json\b/i;
const UTF8_ENCODER = new TextEncoder();
const UTF8_DECODER = new TextDecoder("utf-8", { fatal: false });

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

export async function readAndParseFeedResponse(
  response: Response,
  baseUrl: string,
  nowIso: string,
  maxBytes: number,
  maxStreamBytes: number,
  signal: AbortSignal,
): Promise<ParsedFeedResult> {
  if (signal.aborted) {
    await response.body?.cancel(signal.reason).catch(() => {});
    throw signal.reason ?? new Error("Feed fetch timed out");
  }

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
    if (signal.aborted) throw signal.reason ?? new Error("Feed fetch timed out");
    const textBytes = UTF8_ENCODER.encode(text);
    if (textBytes.byteLength <= maxBytes) return parseFeed(text, baseUrl, nowIso);
    const format = detectXmlStreamFormat(text);
    if (!format) throw new Error(`Feed exceeds maximum allowed size (${maxBytes} bytes)`);
    const wasTruncated = textBytes.byteLength > maxStreamBytes;
    const sample = wasTruncated ? UTF8_DECODER.decode(textBytes.subarray(0, maxStreamBytes)) : text;
    const state: XmlStreamState = {
      format,
      scanner: createXmlBlockScanner(format === "rss" ? "item" : "entry"),
      items: [],
    };
    const reachedMaxItems = pushXmlChunk(state, sample, baseUrl, nowIso);
    if (state.items.length > 0) {
      return {
        format: state.format,
        items: finalizeFeedItems(state.items),
        ...(wasTruncated && !reachedMaxItems ? { truncated: true } : {}),
      };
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
  let truncatedByCap = false;

  const onAbort = () => {
    reader.cancel(signal.reason).catch(() => {});
  };
  signal.addEventListener("abort", onAbort, { once: true });

  try {
    while (true) {
      if (signal.aborted) {
        await reader.cancel(signal.reason).catch(() => {});
        throw signal.reason ?? new Error("Feed fetch timed out");
      }
      const { done, value } = await reader.read();
      if (signal.aborted) {
        await reader.cancel(signal.reason).catch(() => {});
        throw signal.reason ?? new Error("Feed fetch timed out");
      }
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
            truncatedByCap = !reachedMaxItems;
            await reader.cancel().catch(() => {});
            break;
          }
        }
      } else {
        const reachedMaxItems = pushXmlChunk(xmlState, decoded, baseUrl, nowIso);
        if (reachedMaxItems || hitStreamCap || totalBytes >= maxStreamBytes) {
          stoppedEarly = true;
          truncatedByCap = !reachedMaxItems;
          await reader.cancel().catch(() => {});
          break;
        }
      }
    }
  } finally {
    signal.removeEventListener("abort", onAbort);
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
    return {
      format: xmlState.format,
      items: finalizeFeedItems(xmlState.items),
      ...(truncatedByCap ? { truncated: true } : {}),
    };
  }
  if (!streamDone) {
    throw new Error(`Feed exceeds maximum allowed size (${maxStreamBytes} bytes)`);
  }
  return { format: xmlState.format, items: [] };
}
