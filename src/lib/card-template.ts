import { escapeHtml } from "@openrin/jsx";
import { sanitizeRenderedHtml } from "@openrin/markdown/edge";
import type { FriendCircleItemDTO } from "./types.ts";
import { sanitizeHttpUrl } from "./url-guard.ts";

function formatDate(iso: string): string {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return iso.slice(0, 10);
  return new Date(ms).toISOString().slice(0, 10);
}

function buildPlatformsMarkup(item: FriendCircleItemDTO): string {
  const platforms = item.meta?.platforms ?? [];
  if (platforms.length === 0) return "";
  const pills: string[] = [];
  for (const p of platforms) {
    const safeUrl = sanitizeHttpUrl(p.url);
    if (!safeUrl) continue;
    pills.push(
      `<a class="rin-circle-platform-pill" href="${escapeHtml(safeUrl)}" target="_blank" rel="noopener noreferrer" data-os="${escapeHtml(p.os)}">${escapeHtml(p.label)}</a>`,
    );
  }
  if (pills.length === 0) return "";
  return `<div class="rin-circle-platforms">${pills.join("")}</div>`;
}

/**
 * Renders a channel's custom card HTML template with strict placeholder escaping
 * and passes the final markup through Workers-native `HTMLRewriter` sanitization.
 */
export async function renderSafeCardTemplate(
  template: string,
  item: FriendCircleItemDTO,
): Promise<string> {
  const safeLink = sanitizeHttpUrl(item.link) ?? "";
  const safeIcon = item.meta?.icon ? (sanitizeHttpUrl(item.meta.icon) ?? "") : "";
  const safeAvatar = item.sourceAvatarUrl ? (sanitizeHttpUrl(item.sourceAvatarUrl) ?? "") : "";
  const rawSummary = item.meta?.tagline || item.summary || "";

  const values: Readonly<Record<string, string>> = {
    title: escapeHtml(item.title),
    summary: escapeHtml(rawSummary),
    link: escapeHtml(safeLink),
    icon: escapeHtml(safeIcon || safeAvatar),
    version: escapeHtml(item.meta?.version ?? ""),
    "source.name": escapeHtml(item.sourceName),
    "source.avatar": escapeHtml(safeAvatar),
    publishedAt: escapeHtml(formatDate(item.publishedAt)),
    platforms: buildPlatformsMarkup(item),
  };

  const substituted = template.replace(/\{\{\s*([a-zA-Z0-9_.]+)\s*\}\}/g, (_full, key: string) => {
    return Object.prototype.hasOwnProperty.call(values, key) ? values[key]! : "";
  });

  return sanitizeRenderedHtml(substituted);
}
