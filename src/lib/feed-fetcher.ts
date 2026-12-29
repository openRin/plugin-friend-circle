import { readAndParseFeedResponse } from "./feed-body.ts";
import {
  FETCH_TIMEOUT_MS,
  MAX_FEED_BYTES,
  MAX_XML_STREAM_BYTES,
  type ParsedFeedResult,
} from "./types.ts";
import { validateExternalFeedUrl } from "./url-guard.ts";

const MAX_REDIRECTS = 3;
const FEED_ACCEPT =
  "application/feed+json, application/json, application/atom+xml, application/rss+xml, application/xml, text/xml;q=0.9, */*;q=0.1";

export type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

export interface FetchFeedOptions {
  fetchImpl?: FetchLike;
  maxBytes?: number;
  maxStreamBytes?: number;
  timeoutMs?: number;
  nowIso?: string;
  etag?: string;
  lastModified?: string;
}

export interface FetchedFeed extends ParsedFeedResult {
  finalUrl: string;
  notModified?: false;
  etag?: string;
  lastModified?: string;
}

export interface FetchedFeedNotModified {
  finalUrl: string;
  notModified: true;
  etag?: string;
  lastModified?: string;
}

export type FetchFeedResult = FetchedFeed | FetchedFeedNotModified;

function readResponseValidators(response: Response): { etag?: string; lastModified?: string } {
  const etag = response.headers.get("etag")?.trim() || undefined;
  const lastModified = response.headers.get("last-modified")?.trim() || undefined;
  return {
    ...(etag ? { etag } : {}),
    ...(lastModified ? { lastModified } : {}),
  };
}

export async function fetchAndParseFeed(
  feedUrl: string,
  options?: FetchFeedOptions,
): Promise<FetchFeedResult> {
  const fetchImpl = options?.fetchImpl ?? fetch;
  const maxBytes = options?.maxBytes ?? MAX_FEED_BYTES;
  const maxStreamBytes = Math.max(maxBytes, options?.maxStreamBytes ?? MAX_XML_STREAM_BYTES);
  const timeoutMs = options?.timeoutMs ?? FETCH_TIMEOUT_MS;
  const nowIso = options?.nowIso ?? new Date().toISOString();

  let currentUrl = validateExternalFeedUrl(feedUrl);
  if (!currentUrl) {
    throw new Error("Feed URL is invalid or targets a blocked host");
  }

  const headers: Record<string, string> = {
    Accept: FEED_ACCEPT,
    "User-Agent": "OpenRin-FriendCircle/1.0",
  };
  const ifNoneMatch = options?.etag?.trim();
  const ifModifiedSince = options?.lastModified?.trim();
  if (ifNoneMatch) headers["If-None-Match"] = ifNoneMatch;
  if (ifModifiedSince) headers["If-Modified-Since"] = ifModifiedSince;

  const signal = AbortSignal.timeout(timeoutMs);

  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const response = await fetchImpl(currentUrl, {
      method: "GET",
      redirect: "manual",
      headers,
      signal,
    });

    if (response.status === 304) {
      await response.body?.cancel().catch(() => {
        // Best-effort cleanup for 304 Not Modified response.
      });
      return {
        notModified: true,
        finalUrl: currentUrl,
        ...readResponseValidators(response),
      };
    }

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
      signal,
    );
    return {
      ...parsed,
      finalUrl: currentUrl,
      ...readResponseValidators(response),
    };
  }

  throw new Error("Feed fetch aborted after redirects");
}
