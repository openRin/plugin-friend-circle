import { DEFAULT_PLATFORM_LABELS, normalizePlatformOs } from "./platform-icons.ts";
import {
  MAX_ITEMS_PER_FETCH,
  MAX_PLATFORM_LINKS,
  MAX_SUMMARY_LENGTH,
  type OpenRinProductMeta,
  type ParsedFeedItem,
  type ParsedFeedResult,
  type ProductPlatformLink,
} from "./types.ts";
import { sanitizeHttpUrl } from "./url-guard.ts";

const MAX_STRIP_INPUT_CHARS = 32_768;

const NAMED_ENTITIES: Readonly<Record<string, string>> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  ndash: "–",
  mdash: "—",
  hellip: "…",
  copy: "©",
  lsquo: "‘",
  rsquo: "’",
  ldquo: "“",
  rdquo: "”",
};

export function decodeHtmlEntities(input: string): string {
  return input.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (full, entity: string) => {
    if (entity.startsWith("#")) {
      const isHex = entity[1] === "x" || entity[1] === "X";
      const code = parseInt(entity.slice(isHex ? 2 : 1), isHex ? 16 : 10);
      return Number.isFinite(code) && code >= 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : full;
    }
    return NAMED_ENTITIES[entity.toLowerCase()] ?? full;
  });
}

function unwrapCdata(input: string): string {
  const trimmed = input.trim();
  if (trimmed.startsWith("<![CDATA[") && trimmed.endsWith("]]>")) return trimmed.slice(9, -3);
  return trimmed.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1");
}

function stripTagsToText(input: string, maxLength = MAX_SUMMARY_LENGTH): string {
  const unwrapped = unwrapCdata(input).replace(/^\s*<!\[CDATA\[/, "");
  const wasTruncated = unwrapped.length > MAX_STRIP_INPUT_CHARS;
  const bounded = wasTruncated ? unwrapped.slice(0, MAX_STRIP_INPUT_CHARS) : unwrapped;
  const decodedFirst = decodeHtmlEntities(bounded);
  const withoutBlocks = decodedFirst
    .replace(/<script[\s\S]*?(?:<\/script>|$)/gi, " ")
    .replace(/<style[\s\S]*?(?:<\/style>|$)/gi, " ")
    .replace(/<!--[\s\S]*?(?:-->|$)/g, " ");
  const withoutTags = withoutBlocks.replace(/<\/?[a-zA-Z!?][^>]*>/g, " ");
  const trimmedTags = wasTruncated ? withoutTags.replace(/<[a-zA-Z/!?][^>]*$/, " ") : withoutTags;
  const collapsed = decodeHtmlEntities(trimmedTags).replace(/\s+/g, " ").trim();
  if (collapsed.length <= maxLength) return collapsed;
  return `${collapsed.slice(0, Math.max(0, maxLength - 1)).trimEnd()}…`;
}

function normalizeIsoDate(raw: string | undefined | null, fallbackIso: string): string {
  const cleaned = raw ? unwrapCdata(raw).trim() : "";
  if (!cleaned) return fallbackIso;
  const ms = Date.parse(cleaned);
  return Number.isNaN(ms) ? fallbackIso : new Date(ms).toISOString();
}

function extractTagContent(block: string, tagNames: readonly string[]): string {
  for (const tag of tagNames) {
    const escaped = tag.replace(":", "\\:");
    const m = block.match(new RegExp(`<${escaped}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${escaped}>`, "i"));
    if (m?.[1] !== undefined) return m[1].trim();
  }
  return "";
}

function extractAllBlocks(xml: string, tagName: string): string[] {
  const re = new RegExp(`<${tagName}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tagName}>`, "gi");
  const blocks: string[] = [];
  for (let m = re.exec(xml); m !== null; m = re.exec(xml)) blocks.push(m[1] ?? "");
  return blocks;
}

function extractXmlAttribute(tag: string, name: string): string {
  const m = tag.match(new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, "i"));
  return m ? decodeHtmlEntities(m[1] ?? m[2] ?? "") : "";
}

function extractAtomLink(block: string): string {
  let fallback = "";
  for (const tag of block.match(/<link\b[^>]*>/gi) ?? []) {
    const href = extractXmlAttribute(tag, "href").trim();
    if (!href) continue;
    const rel = extractXmlAttribute(tag, "rel").trim().toLowerCase();
    if (!rel || rel === "alternate") return href;
    if (!fallback) fallback = href;
  }
  return fallback || unwrapCdata(extractTagContent(block, ["link"]));
}

function extractAtomAuthor(block: string): string {
  const authorBlock = extractTagContent(block, ["author"]);
  if (!authorBlock) return "";
  return stripTagsToText(extractTagContent(authorBlock, ["name"]) || authorBlock, 100);
}

export function finalizeFeedItems(items: ParsedFeedItem[]): ParsedFeedItem[] {
  return items
    .sort((a, b) => Date.parse(b.publishedAt) - Date.parse(a.publishedAt))
    .slice(0, MAX_ITEMS_PER_FETCH);
}

function extractProductMeta(
  entry: Record<string, unknown>,
  baseUrl: string,
): OpenRinProductMeta | null {
  const rawProd =
    entry._openrin_product && typeof entry._openrin_product === "object"
      ? (entry._openrin_product as Record<string, unknown>)
      : null;
  const fallbackImage =
    sanitizeHttpUrl(strOr(entry.image), baseUrl) ??
    sanitizeHttpUrl(strOr(entry.banner_image), baseUrl);
  if (!rawProd) return fallbackImage ? { icon: fallbackImage } : null;

  const meta: OpenRinProductMeta = {};
  const tagline = stripTagsToText(strOr(rawProd.tagline), 180);
  if (tagline) meta.tagline = tagline;
  const version = stripTagsToText(strOr(rawProd.version), 48);
  if (version) meta.version = version;
  const icon = sanitizeHttpUrl(strOr(rawProd.icon), baseUrl) ?? fallbackImage;
  if (icon) meta.icon = icon;

  if (Array.isArray(rawProd.platforms)) {
    const platforms: ProductPlatformLink[] = [];
    for (const rawLink of rawProd.platforms) {
      if (platforms.length >= MAX_PLATFORM_LINKS || !rawLink || typeof rawLink !== "object") {
        continue;
      }
      const p = rawLink as Record<string, unknown>;
      const os = normalizePlatformOs(p.os);
      const url = sanitizeHttpUrl(strOr(p.url), baseUrl);
      if (!os || !url) continue;
      platforms.push({
        os,
        label: stripTagsToText(strOr(p.label), 32) || DEFAULT_PLATFORM_LABELS[os],
        url,
      });
    }
    if (platforms.length > 0) meta.platforms = platforms;
  }
  return meta.tagline || meta.version || meta.icon || meta.platforms?.length ? meta : null;
}

function strOr(v: unknown): string {
  return typeof v === "string" ? v : "";
}

function parseJsonFeed(text: string, baseUrl: string, nowIso: string): ParsedFeedResult | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;
  const rawItems = (parsed as Record<string, unknown>).items;
  if (!Array.isArray(rawItems)) return null;

  const items: ParsedFeedItem[] = [];
  for (const raw of rawItems) {
    if (!raw || typeof raw !== "object") continue;
    const entry = raw as Record<string, unknown>;
    const link = sanitizeHttpUrl(strOr(entry.url) || strOr(entry.external_url), baseUrl);
    if (!link) continue;
    const rawGuid =
      typeof entry.id === "string" || typeof entry.id === "number" ? String(entry.id).trim() : link;
    const title = stripTagsToText(strOr(entry.title) || link, 200) || link;
    const summaryRaw =
      strOr(entry.summary) || strOr(entry.content_text) || strOr(entry.content_html);
    const authorArr = Array.isArray(entry.authors) ? entry.authors : [];
    const authorObj =
      authorArr[0] && typeof authorArr[0] === "object"
        ? (authorArr[0] as Record<string, unknown>)
        : entry.author && typeof entry.author === "object"
          ? (entry.author as Record<string, unknown>)
          : null;
    items.push({
      guid: (rawGuid || link).slice(0, 500),
      title,
      link,
      summary: stripTagsToText(summaryRaw),
      author: stripTagsToText(strOr(authorObj?.name), 100),
      publishedAt: normalizeIsoDate(
        strOr(entry.date_published) || strOr(entry.date_modified),
        nowIso,
      ),
      meta: extractProductMeta(entry, baseUrl),
    });
  }
  return { format: "json", items: finalizeFeedItems(items) };
}

export function parseRssItem(
  block: string,
  baseUrl: string,
  nowIso: string,
): ParsedFeedItem | null {
  const rawLink = decodeHtmlEntities(unwrapCdata(extractTagContent(block, ["link"])));
  const link = sanitizeHttpUrl(rawLink, baseUrl);
  if (!link) return null;
  const rawGuid = decodeHtmlEntities(unwrapCdata(extractTagContent(block, ["guid"])));
  return {
    guid: (rawGuid || link).slice(0, 500),
    title: stripTagsToText(extractTagContent(block, ["title"]), 200) || link,
    link,
    summary: stripTagsToText(
      extractTagContent(block, ["description", "content:encoded", "summary"]),
    ),
    author: stripTagsToText(extractTagContent(block, ["dc:creator", "author"]), 100),
    publishedAt: normalizeIsoDate(
      extractTagContent(block, ["pubDate", "dc:date", "published", "updated"]),
      nowIso,
    ),
    meta: null,
  };
}

function parseRssFeed(xml: string, baseUrl: string, nowIso: string): ParsedFeedResult {
  const items = extractAllBlocks(xml, "item").flatMap(
    (b) => parseRssItem(b, baseUrl, nowIso) ?? [],
  );
  return { format: "rss", items: finalizeFeedItems(items) };
}

export function parseAtomEntry(
  block: string,
  baseUrl: string,
  nowIso: string,
): ParsedFeedItem | null {
  const link = sanitizeHttpUrl(extractAtomLink(block), baseUrl);
  if (!link) return null;
  const rawGuid = decodeHtmlEntities(unwrapCdata(extractTagContent(block, ["id"])));
  return {
    guid: (rawGuid || link).slice(0, 500),
    title: stripTagsToText(extractTagContent(block, ["title"]), 200) || link,
    link,
    summary: stripTagsToText(extractTagContent(block, ["summary", "content"])),
    author: extractAtomAuthor(block),
    publishedAt: normalizeIsoDate(extractTagContent(block, ["published", "updated"]), nowIso),
    meta: null,
  };
}

function parseAtomFeed(xml: string, baseUrl: string, nowIso: string): ParsedFeedResult {
  const items = extractAllBlocks(xml, "entry").flatMap(
    (b) => parseAtomEntry(b, baseUrl, nowIso) ?? [],
  );
  return { format: "atom", items: finalizeFeedItems(items) };
}

export function parseFeed(
  raw: string,
  baseUrl: string,
  nowIso = new Date().toISOString(),
): ParsedFeedResult {
  const trimmed = raw.replace(/^\uFEFF/, "").trim();
  if (!trimmed) throw new Error("Feed response body is empty");
  if (trimmed.startsWith("{")) {
    const jsonFeed = parseJsonFeed(trimmed, baseUrl, nowIso);
    if (jsonFeed) return jsonFeed;
    throw new Error("Invalid JSON Feed document");
  }
  const hasItem = /<item(?:\s|>)/i.test(trimmed);
  if (/<entry(?:\s|>)/i.test(trimmed) && !hasItem) return parseAtomFeed(trimmed, baseUrl, nowIso);
  if (hasItem || /<(?:rss|channel)(?:\s|>)/i.test(trimmed))
    return parseRssFeed(trimmed, baseUrl, nowIso);
  if (/<feed(?:\s|>)/i.test(trimmed)) return parseAtomFeed(trimmed, baseUrl, nowIso);
  throw new Error("Unsupported feed format");
}
