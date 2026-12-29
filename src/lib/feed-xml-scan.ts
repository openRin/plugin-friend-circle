function isAsciiWs(code: number): boolean {
  return code === 32 || code === 9 || code === 10 || code === 13 || code === 12;
}

function asciiLowerCode(code: number): number {
  return code >= 65 && code <= 90 ? code + 32 : code;
}

function asciiMatchesAt(text: string, pos: number, lowerToken: string): boolean {
  if (pos < 0 || pos + lowerToken.length > text.length) return false;
  for (let i = 0; i < lowerToken.length; i += 1) {
    if (asciiLowerCode(text.charCodeAt(pos + i)) !== lowerToken.charCodeAt(i)) return false;
  }
  return true;
}

function isTagStartChar(code: number): boolean {
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || code === 33 || code === 63;
}

export function unwrapCdata(input: string): string {
  const trimmed = input.trim();
  const cdataOpen = "<![CDATA[";
  const cdataClose = "]]>";
  let start = trimmed.indexOf(cdataOpen);
  if (start === -1) return trimmed;
  const parts: string[] = [];
  let cursor = 0;
  while (start !== -1) {
    const close = trimmed.indexOf(cdataClose, start + cdataOpen.length);
    if (close === -1) break;
    parts.push(trimmed.slice(cursor, start), trimmed.slice(start + cdataOpen.length, close));
    cursor = close + cdataClose.length;
    start = trimmed.indexOf(cdataOpen, cursor);
  }
  if (cursor === 0) return trimmed;
  parts.push(trimmed.slice(cursor));
  return parts.join("");
}

export function stripRawBlock(text: string, lowerTag: string): string {
  const closeToken = `</${lowerTag}`;
  const len = text.length;
  let cursor = 0;
  let parts: string[] | null = null;

  while (cursor < len) {
    const lt = text.indexOf("<", cursor);
    if (lt === -1) break;
    const afterName = lt + 1 + lowerTag.length;
    if (
      afterName <= len &&
      asciiMatchesAt(text, lt + 1, lowerTag) &&
      (afterName === len ||
        text.charCodeAt(afterName) === 62 ||
        text.charCodeAt(afterName) === 47 ||
        isAsciiWs(text.charCodeAt(afterName)))
    ) {
      if (!parts) parts = [];
      parts.push(text.slice(cursor, lt), " ");
      let closePos = text.indexOf("</", afterName);
      let closeEnd = -1;
      while (closePos !== -1) {
        if (asciiMatchesAt(text, closePos, closeToken)) {
          let q = closePos + closeToken.length;
          while (q < len && isAsciiWs(text.charCodeAt(q))) q += 1;
          if (q < len && text.charCodeAt(q) === 62) {
            closeEnd = q + 1;
            break;
          }
        }
        closePos = text.indexOf("</", closePos + 2);
      }
      if (closeEnd === -1) {
        cursor = len;
        break;
      }
      cursor = closeEnd;
      continue;
    }
    const nextLt = text.indexOf("<", lt + 1);
    if (nextLt === -1) break;
    if (parts) parts.push(text.slice(cursor, nextLt));
    cursor = nextLt;
  }

  if (!parts) return text;
  if (cursor < len) parts.push(text.slice(cursor));
  return parts.join("");
}

export function stripHtmlComments(text: string): string {
  const openToken = "<!--";
  const closeToken = "-->";
  let open = text.indexOf(openToken);
  if (open === -1) return text;
  const parts: string[] = [];
  let cursor = 0;
  while (open !== -1) {
    parts.push(text.slice(cursor, open), " ");
    const close = text.indexOf(closeToken, open + openToken.length);
    if (close === -1) {
      cursor = text.length;
      break;
    }
    cursor = close + closeToken.length;
    open = text.indexOf(openToken, cursor);
  }
  if (cursor < text.length) parts.push(text.slice(cursor));
  return parts.join("");
}

export function stripTagsSimple(text: string, stripTrailingUnclosed: boolean): string {
  const len = text.length;
  let cursor = 0;
  let scan = 0;
  let parts: string[] | null = null;

  while (scan < len) {
    const lt = text.indexOf("<", scan);
    if (lt === -1) break;
    let firstIdx = lt + 1;
    if (firstIdx < len && text.charCodeAt(firstIdx) === 47) firstIdx += 1;
    if (firstIdx >= len || !isTagStartChar(text.charCodeAt(firstIdx))) {
      scan = lt + 1;
      continue;
    }
    const gt = text.indexOf(">", firstIdx);
    if (gt === -1) {
      if (stripTrailingUnclosed) {
        if (!parts) parts = [];
        parts.push(text.slice(cursor, lt), " ");
        cursor = len;
      }
      break;
    }
    if (!parts) parts = [];
    parts.push(text.slice(cursor, lt), " ");
    cursor = gt + 1;
    scan = cursor;
  }

  if (!parts) return text;
  if (cursor < len) parts.push(text.slice(cursor));
  return parts.join("");
}

function findTagOpen(xml: string, lowerTag: string, from: number): { contentStart: number } | null {
  const len = xml.length;
  let pos = from;
  while (pos < len) {
    const lt = xml.indexOf("<", pos);
    if (lt === -1) return null;
    const afterName = lt + 1 + lowerTag.length;
    if (afterName >= len || !asciiMatchesAt(xml, lt + 1, lowerTag)) {
      pos = lt + 1;
      continue;
    }
    const nextCode = xml.charCodeAt(afterName);
    if (nextCode === 62) return { contentStart: afterName + 1 };
    if (!isAsciiWs(nextCode)) {
      pos = lt + 1;
      continue;
    }
    let q = afterName + 1;
    let quote = 0;
    let lastNonWs = 0;
    while (q < len) {
      const ch = xml.charCodeAt(q);
      if (quote !== 0) {
        if (ch === quote) quote = 0;
      } else if (ch === 34 || ch === 39) {
        quote = ch;
        lastNonWs = ch;
      } else if (ch === 62) {
        if (lastNonWs === 47) {
          pos = q + 1;
          break;
        }
        return { contentStart: q + 1 };
      } else if (!isAsciiWs(ch)) {
        lastNonWs = ch;
      }
      q += 1;
    }
    if (q >= len) return null;
  }
  return null;
}

function findTagClose(
  xml: string,
  lowerTag: string,
  from: number,
): { contentEnd: number; end: number } | null {
  const closeToken = `</${lowerTag}`;
  const len = xml.length;
  let pos = xml.indexOf("</", from);
  while (pos !== -1) {
    if (asciiMatchesAt(xml, pos, closeToken)) {
      let q = pos + closeToken.length;
      while (q < len && isAsciiWs(xml.charCodeAt(q))) q += 1;
      if (q < len && xml.charCodeAt(q) === 62) return { contentEnd: pos, end: q + 1 };
    }
    pos = xml.indexOf("</", pos + 2);
  }
  return null;
}

export function extractTagContent(block: string, tagNames: readonly string[]): string {
  for (const tag of tagNames) {
    const lowerTag = tag.toLowerCase();
    const open = findTagOpen(block, lowerTag, 0);
    if (!open) continue;
    const close = findTagClose(block, lowerTag, open.contentStart);
    if (!close) continue;
    return block.slice(open.contentStart, close.contentEnd).trim();
  }
  return "";
}

export function extractAllBlocks(xml: string, tagName: string): string[] {
  const lowerTag = tagName.toLowerCase();
  const blocks: string[] = [];
  let cursor = 0;
  while (cursor < xml.length) {
    const open = findTagOpen(xml, lowerTag, cursor);
    if (!open) break;
    const close = findTagClose(xml, lowerTag, open.contentStart);
    if (!close) break;
    blocks.push(xml.slice(open.contentStart, close.contentEnd));
    cursor = close.end;
  }
  return blocks;
}
