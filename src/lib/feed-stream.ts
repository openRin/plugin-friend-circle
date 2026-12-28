export type XmlStreamFormat = "rss" | "atom";

export interface XmlBlockScanner {
  push(chunk: string): string[];
}

type ScanMode = "outside" | "open_tag" | "inside" | "skip";

const CDATA_OPEN = "<![CDATA[";
const CDATA_CLOSE = "]]>";
const COMMENT_OPEN = "<!--";
const COMMENT_CLOSE = "-->";
const FORMAT_SAMPLE_CHARS = 65_536;
const MAX_CLOSE_TAG_WS = 64;

function isAsciiWs(code: number): boolean {
  return code === 32 || code === 9 || code === 10 || code === 13 || code === 12;
}

function asciiLowerCode(code: number): number {
  return code >= 65 && code <= 90 ? code + 32 : code;
}

function asciiMatchesAt(text: string, pos: number, lowerToken: string): boolean {
  if (pos + lowerToken.length > text.length) return false;
  for (let i = 0; i < lowerToken.length; i++) {
    if (asciiLowerCode(text.charCodeAt(pos + i)) !== lowerToken.charCodeAt(i)) return false;
  }
  return true;
}

function isAsciiPartialPrefix(text: string, pos: number, lowerToken: string): boolean {
  const avail = text.length - pos;
  if (avail <= 0 || avail > lowerToken.length) return false;
  for (let i = 0; i < avail; i++) {
    if (asciiLowerCode(text.charCodeAt(pos + i)) !== lowerToken.charCodeAt(i)) return false;
  }
  return true;
}

function trailingPartialCloseLength(text: string, closeToken: string): number {
  const len = text.length;
  if (
    len >= 2 &&
    text.charCodeAt(len - 2) === closeToken.charCodeAt(0) &&
    text.charCodeAt(len - 1) === closeToken.charCodeAt(1)
  ) {
    return 2;
  }
  return len >= 1 && text.charCodeAt(len - 1) === closeToken.charCodeAt(0) ? 1 : 0;
}

/** 0 = no match, 1 = full match, -1 = partial prefix at end of buffer */
function matchSpecialOpen(buf: string, pos: number, token: string): -1 | 0 | 1 {
  if (buf.length - pos < token.length) {
    return token.startsWith(buf.slice(pos)) ? -1 : 0;
  }
  return buf.startsWith(token, pos) ? 1 : 0;
}

export function detectXmlStreamFormat(sample: string): XmlStreamFormat | null {
  const trimmed = sample
    .slice(0, FORMAT_SAMPLE_CHARS)
    .replace(/^\uFEFF/, "")
    .trimStart();
  if (!trimmed || trimmed.startsWith("{")) return null;

  const rootMatch = /<(rss|channel|rdf:rdf|feed)(?=[\s>])/i.exec(trimmed);
  if (rootMatch) return rootMatch[1]!.toLowerCase() === "feed" ? "atom" : "rss";

  const itemMatch = /<(item|entry)(?=[\s>])/i.exec(trimmed);
  if (itemMatch) return itemMatch[1]!.toLowerCase() === "entry" ? "atom" : "rss";

  return null;
}

export function createXmlBlockScanner(tagName: "item" | "entry"): XmlBlockScanner {
  const openToken = `<${tagName}`;
  const closeToken = `</${tagName}`;
  const openLen = openToken.length;
  const closeLen = closeToken.length;

  let mode: ScanMode = "outside";
  let skipClose = "";
  let skipInItem = false;
  let pending = "";
  let openQuote = 0;
  let prevWasSlash = false;
  let itemParts: string[] = [];

  return {
    push(chunk: string): string[] {
      if (!chunk && !pending) return [];
      const buf = pending ? pending + chunk : chunk;
      pending = "";
      const len = buf.length;
      const blocks: string[] = [];
      let pos = 0;
      let segStart = 0;

      const enterSkip = (openStr: string, closeStr: string, inItem: boolean): void => {
        if (inItem) itemParts.push(buf.slice(segStart, pos + openStr.length));
        pos += openStr.length;
        segStart = pos;
        mode = "skip";
        skipClose = closeStr;
        skipInItem = inItem;
      };

      const deferTail = (inItem: boolean): void => {
        if (inItem && pos > segStart) itemParts.push(buf.slice(segStart, pos));
        pending = buf.slice(pos);
        segStart = len;
      };

      while (pos < len) {
        if (mode === "skip") {
          const closeIdx = buf.indexOf(skipClose, pos);
          if (closeIdx !== -1) {
            if (skipInItem) itemParts.push(buf.slice(segStart, closeIdx + skipClose.length));
            pos = closeIdx + skipClose.length;
            segStart = pos;
            mode = skipInItem ? "inside" : "outside";
            continue;
          }
          const hold = trailingPartialCloseLength(buf, skipClose);
          if (skipInItem && len - hold > segStart) itemParts.push(buf.slice(segStart, len - hold));
          pending = hold > 0 ? buf.slice(len - hold) : "";
          segStart = len;
          break;
        }

        if (mode === "open_tag") {
          const ch = buf.charCodeAt(pos++);
          if (openQuote !== 0) {
            if (ch === openQuote) openQuote = 0;
          } else if (ch === 34 || ch === 39) {
            openQuote = ch;
            prevWasSlash = false;
          } else if (ch === 62) {
            mode = prevWasSlash ? "outside" : "inside";
            if (mode === "inside") {
              itemParts = [];
              segStart = pos;
            }
            prevWasSlash = false;
          } else if (ch === 47) {
            prevWasSlash = true;
          } else if (!isAsciiWs(ch)) {
            prevWasSlash = false;
          }
          continue;
        }

        const lt = buf.indexOf("<", pos);
        if (lt === -1) {
          pos = len;
          break;
        }
        pos = lt;
        const inItem = mode === "inside";

        const cdataMatch = matchSpecialOpen(buf, pos, CDATA_OPEN);
        if (cdataMatch === -1) {
          deferTail(inItem);
          break;
        }
        if (cdataMatch === 1) {
          enterSkip(CDATA_OPEN, CDATA_CLOSE, inItem);
          continue;
        }

        const commentMatch = matchSpecialOpen(buf, pos, COMMENT_OPEN);
        if (commentMatch === -1) {
          deferTail(inItem);
          break;
        }
        if (commentMatch === 1) {
          enterSkip(COMMENT_OPEN, COMMENT_CLOSE, inItem);
          continue;
        }

        const avail = len - pos;
        if (!inItem) {
          if (avail <= openLen) {
            if (isAsciiPartialPrefix(buf, pos, openToken)) {
              deferTail(false);
              break;
            }
          } else if (asciiMatchesAt(buf, pos, openToken)) {
            const nextCh = buf.charCodeAt(pos + openLen);
            if (nextCh === 62) {
              mode = "inside";
              itemParts = [];
              pos += openLen + 1;
              segStart = pos;
              continue;
            }
            if (nextCh === 47 || isAsciiWs(nextCh)) {
              mode = "open_tag";
              openQuote = 0;
              prevWasSlash = nextCh === 47;
              pos += openLen + 1;
              continue;
            }
          }
        } else {
          if (avail < closeLen) {
            if (isAsciiPartialPrefix(buf, pos, closeToken)) {
              deferTail(true);
              break;
            }
          } else if (asciiMatchesAt(buf, pos, closeToken)) {
            let q = pos + closeLen;
            while (
              q < len &&
              q - (pos + closeLen) < MAX_CLOSE_TAG_WS &&
              isAsciiWs(buf.charCodeAt(q))
            ) {
              q += 1;
            }
            if (q === len && q - (pos + closeLen) < MAX_CLOSE_TAG_WS) {
              deferTail(true);
              break;
            }
            if (q < len && buf.charCodeAt(q) === 62) {
              if (pos > segStart) itemParts.push(buf.slice(segStart, pos));
              blocks.push(itemParts.join(""));
              itemParts = [];
              mode = "outside";
              pos = q + 1;
              segStart = pos;
              continue;
            }
          }
        }
        pos += 1;
      }

      if (mode === "inside" && segStart < len) itemParts.push(buf.slice(segStart, len));
      return blocks;
    },
  };
}
