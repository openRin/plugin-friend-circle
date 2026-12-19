import { MAX_ITEMS_PER_FETCH, MAX_SUMMARY_LENGTH, type ParsedFeedItem, type ParsedFeedResult } from "./types.ts";
import { sanitizeHttpUrl } from "./url-guard.ts";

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
    if (entity.startsWith("#x") || entity.startsWith("#X")) {
      const code = parseInt(entity.slice(2), 16);
      return Number.isFinite(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : full;
    }
    if (entity.startsWith("#")) {
      const code = parseInt(entity.slice(1), 10);
      return Number.isFinite(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : full;
    }
    return NAMED_ENTITIES[entity.toLowerCase()] ?? full;
  });
}

function unwrapCdata(input: string): string {
  const trimmed = input.trim();
  if (trimmed.startsWith("<![CDATA[") && trimmed.endsWith("]]>")) {
    return trimmed.slice(9, -3);
  }
  return trimmed.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1");
}

function stripTagsToText(input: string, maxLength = MAX_SUMMARY_LENGTH): string {
  const unwrapped = unwrapCdata(input);
  const decodedFirst = decodeHtmlEntities(unwrapped);
  const withoutBlocks = decodedFirst
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ");
  const stripped = withoutBlocks.replace(/<[^>]+>/g, " ");
  const collapsed = decodeHtmlEntities(stripped).replace(/\s+/g, " ").trim();
  if (collapsed.length <= maxLength) return collapsed;
  return `${collapsed.slice(0, Math.max(0, maxLength - 1)).trimEnd()}…`;
}

function normalizeIsoDate(raw: string | undefined | null, fallbackIso: string): string {
  if (!raw) return fallbackIso;
  const cleaned = unwrapCdata(raw).trim();
  if (!cleaned) return fallbackIso;
  const ms = Date.parse(cleaned);
  if (Number.isNaN(ms)) return fallbackIso;
  return new Date(ms).toISOString();
}

function extractTagContent(block: string, tagNames: readonly string[]): string {
  for (const tag of tagNames) {
    const escaped = tag.replace(":", "\\:");
    const re = new RegExp(`<${escaped}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${escaped}>`, "i");
    const m = block.match(re);
    if (m?.[1] !== undefined) {
      return m[1].trim();
    }
  }
  return "";
}

function extractAllBlocks(xml: string, tagName: string): string[] {
  const re = new RegExp(`<${tagName}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tagName}>`, "gi");
  const blocks: string[] = [];
  let match: RegExpExecArray | null;
  while ((match = re.exec(xml)) !== null) {
    blocks.push(match[1] ?? "");
  }
  return blocks;
}

function extractXmlAttribute(tag: string, name: string): string {
  const re = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, "i");
  const m = tag.match(re);
  return m ? decodeHtmlEntities(m[1] ?? m[2] ?? "") : "";
}

function extractAtomLink(block: string): string {
  const linkTags = block.match(/<link\b[^>]*>/gi) ?? [];
  let alternate = "";
  let fallback = "";
  for (const tag of linkTags) {
    const href = extractXmlAttribute(tag, "href").trim();
    if (!href) continue;
    const rel = extractXmlAttribute(tag, "rel").trim().toLowerCase();
    if (!fallback) fallback = href;
    if (!rel || rel === "alternate") {
      alternate = href;
      break;
    }
  }
  if (alternate || fallback) return alternate || fallback;
  return unwrapCdata(extractTagContent(block, ["link"]));
}

function extractAtomAuthor(block: string): string {
  const authorBlock = extractTagContent(block, ["author"]);
  if (!authorBlock) return "";
  const nestedName = extractTagContent(authorBlock, ["name"]);
  return stripTagsToText(nestedName || authorBlock, 100);
}

function finalizeItems(items: ParsedFeedItem[]): ParsedFeedItem[] {
  return items
    .sort((a, b) => Date.parse(b.publishedAt) - Date.parse(a.publishedAt))
    .slice(0, MAX_ITEMS_PER_FETCH);
}

function parseJsonFeed(text: string, baseUrl: string, nowIso: string): ParsedFeedResult | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;
  const obj = parsed as Record<string, unknown>;
  const rawItems = Array.isArray(obj.items) ? obj.items : null;
  if (!rawItems) return null;

  const items: ParsedFeedItem[] = [];
  for (const raw of rawItems) {
    if (!raw || typeof raw !== "object") continue;
    const entry = raw as Record<string, unknown>;
    const rawLink =
      typeof entry.url === "string"
        ? entry.url
        : typeof entry.external_url === "string"
          ? entry.external_url
          : "";
    const link = sanitizeHttpUrl(rawLink, baseUrl);
    if (!link) continue;

    const rawGuid =
      typeof entry.id === "string" || typeof entry.id === "number" ? String(entry.id).trim() : link;
    const title = stripTagsToText(typeof entry.title === "string" ? entry.title : link, 200) || link;
    const summaryRaw =
      typeof entry.summary === "string"
        ? entry.summary
        : typeof entry.content_text === "string"
          ? entry.content_text
          : typeof entry.content_html === "string"
            ? entry.content_html
            : "";
    const authorArr = Array.isArray(entry.authors) ? entry.authors : [];
    const firstAuthor = authorArr[0] && typeof authorArr[0] === "object"
      ? (authorArr[0] as Record<string, unknown>).name
      : entry.author && typeof entry.author === "object"
        ? (entry.author as Record<string, unknown>).name
        : "";
    const publishedRaw =
      typeof entry.date_published === "string"
        ? entry.date_published
        : typeof entry.date_modified === "string"
          ? entry.date_modified
          : "";

    items.push({
      guid: (rawGuid || link).slice(0, 500),
      title,
      link,
      summary: stripTagsToText(summaryRaw),
      author: typeof firstAuthor === "string" ? stripTagsToText(firstAuthor, 100) : "",
      publishedAt: normalizeIsoDate(publishedRaw, nowIso),
    });
  }
  return { format: "json", items: finalizeItems(items) };
}

function parseRssFeed(xml: string, baseUrl: string, nowIso: string): ParsedFeedResult {
  const blocks = extractAllBlocks(xml, "item");
  const items: ParsedFeedItem[] = [];
  for (const block of blocks) {
    const rawLink = decodeHtmlEntities(unwrapCdata(extractTagContent(block, ["link"])));
    const link = sanitizeHttpUrl(rawLink, baseUrl);
    if (!link) continue;

    const rawGuid = decodeHtmlEntities(unwrapCdata(extractTagContent(block, ["guid"])));
    const title = stripTagsToText(extractTagContent(block, ["title"]), 200) || link;
    const summaryRaw = extractTagContent(block, ["description", "content:encoded", "summary"]);
    const authorRaw = extractTagContent(block, ["dc:creator", "author"]);
    const dateRaw = extractTagContent(block, ["pubDate", "dc:date", "published", "updated"]);

    items.push({
      guid: (rawGuid || link).slice(0, 500),
      title,
      link,
      summary: stripTagsToText(summaryRaw),
      author: stripTagsToText(authorRaw, 100),
      publishedAt: normalizeIsoDate(dateRaw, nowIso),
    });
  }
  return { format: "rss", items: finalizeItems(items) };
}

function parseAtomFeed(xml: string, baseUrl: string, nowIso: string): ParsedFeedResult {
  const blocks = extractAllBlocks(xml, "entry");
  const items: ParsedFeedItem[] = [];
  for (const block of blocks) {
    const link = sanitizeHttpUrl(extractAtomLink(block), baseUrl);
    if (!link) continue;

    const rawGuid = decodeHtmlEntities(unwrapCdata(extractTagContent(block, ["id"])));
    const title = stripTagsToText(extractTagContent(block, ["title"]), 200) || link;
    const summaryRaw = extractTagContent(block, ["summary", "content"]);
    const dateRaw = extractTagContent(block, ["published", "updated"]);

    items.push({
      guid: (rawGuid || link).slice(0, 500),
      title,
      link,
      summary: stripTagsToText(summaryRaw),
      author: extractAtomAuthor(block),
      publishedAt: normalizeIsoDate(dateRaw, nowIso),
    });
  }
  return { format: "atom", items: finalizeItems(items) };
}

export function parseFeed(raw: string, baseUrl: string, nowIso = new Date().toISOString()): ParsedFeedResult {
  const trimmed = raw.replace(/^\uFEFF/, "").trim();
  if (!trimmed) {
    throw new Error("Feed response body is empty");
  }
  if (trimmed.startsWith("{")) {
    const jsonFeed = parseJsonFeed(trimmed, baseUrl, nowIso);
    if (jsonFeed) return jsonFeed;
    throw new Error("Invalid JSON Feed document");
  }
  if (/<entry(?:\s|>)/i.test(trimmed) && !/<item(?:\s|>)/i.test(trimmed)) {
    return parseAtomFeed(trimmed, baseUrl, nowIso);
  }
  if (/<item(?:\s|>)/i.test(trimmed) || /<rss(?:\s|>)/i.test(trimmed) || /<channel(?:\s|>)/i.test(trimmed)) {
    return parseRssFeed(trimmed, baseUrl, nowIso);
  }
  if (/<feed(?:\s|>)/i.test(trimmed)) {
    return parseAtomFeed(trimmed, baseUrl, nowIso);
  }
  throw new Error("Unsupported feed format");
}
