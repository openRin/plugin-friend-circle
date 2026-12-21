import type { SupportedLocale } from "@openrin/contracts/lite";
import { buildLocalizedPath, normalizeLocaleTag } from "@openrin/i18n/routing";
import { DEFAULT_CHANNEL_ROUTE_PATH } from "./types.ts";

export const RESERVED_TOP_LEVEL_SLUGS: ReadonlySet<string> = new Set([
  "admin",
  "api",
  "post",
  "posts",
  "tags",
  "categories",
  "archive",
  "moments",
  "friends",
  "search",
  "apps",
  "downloads",
  "polls",
  "guestbook",
  "now",
  "uses",
  "shelf",
  "blob",
  "rss.xml",
  "atom.xml",
  "feed.json",
  "sitemap.xml",
  "robots.txt",
  "favicon.ico",
  "setup",
  "login",
]);

const SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{0,46}[a-z0-9])?$/;
const CHANNEL_ROOT_RE = /^\/([a-z0-9](?:[a-z0-9-]{0,46}[a-z0-9])?)$/;
const CHANNEL_PAGE_RE = /^\/([a-z0-9](?:[a-z0-9-]{0,46}[a-z0-9])?)\/page\/([1-9]\d*)$/;
const CHANNEL_RANDOM_RE = /^\/([a-z0-9](?:[a-z0-9-]{0,46}[a-z0-9])?)\/random$/;

export function normalizeChannelSlug(raw: string): string | null {
  const slug = raw.trim().toLowerCase();
  if (!SLUG_RE.test(slug)) return null;
  if (RESERVED_TOP_LEVEL_SLUGS.has(slug)) return null;
  return slug;
}

export function normalizeChannelRoutePath(raw: string): string | null {
  let clean = raw.trim().toLowerCase();
  if (!clean) return null;
  if (!clean.startsWith("/")) clean = `/${clean}`;
  clean = clean.replace(/\/+$/, "");
  if (!clean || clean === "/") return null;
  const match = CHANNEL_ROOT_RE.exec(clean);
  const seg = match?.[1];
  if (!seg) return null;
  if (RESERVED_TOP_LEVEL_SLUGS.has(seg)) return null;
  return `/${seg}`;
}

export function localizeCirclePath(path: string, locale?: string, defaultLocale?: string): string {
  const cleanPath = path.startsWith("/") ? path : `/${path}`;
  if (!locale || !defaultLocale || locale === defaultLocale) {
    return cleanPath;
  }
  const normalizedLocale = normalizeLocaleTag(locale);
  const normalizedDefault = normalizeLocaleTag(defaultLocale);
  if (normalizedLocale && normalizedDefault) {
    return buildLocalizedPath(cleanPath, normalizedLocale, normalizedDefault);
  }
  if (locale.toLowerCase() === defaultLocale.toLowerCase()) {
    return cleanPath;
  }
  return `/${locale.trim().toLowerCase()}${cleanPath}`;
}

export function getLocalePrefix(
  locale?: string,
  defaultLocale?: string,
  routePath = DEFAULT_CHANNEL_ROUTE_PATH,
): string {
  const base = routePath.startsWith("/") ? routePath : `/${routePath}`;
  const localized = localizeCirclePath(base, locale, defaultLocale);
  if (localized === base) return "";
  return localized.endsWith(base) ? localized.slice(0, -base.length) : "";
}

export function buildChannelHref(
  routePath: string,
  page: number,
  sourceId: number | null,
  locale?: string,
  defaultLocale?: string,
): string {
  const cleanRoute =
    (routePath.startsWith("/") ? routePath : `/${routePath}`).replace(/\/+$/, "") || "/circle";
  const safePage = Number.isSafeInteger(page) && page > 1 ? page : 1;
  if (sourceId && Number.isInteger(sourceId) && sourceId > 0) {
    const params = new URLSearchParams();
    params.set("source", String(sourceId));
    if (safePage > 1) params.set("page", String(safePage));
    return localizeCirclePath(`${cleanRoute}?${params.toString()}`, locale, defaultLocale);
  }
  const base = safePage > 1 ? `${cleanRoute}/page/${safePage}` : cleanRoute;
  return localizeCirclePath(base, locale, defaultLocale);
}

export function buildCircleHref(
  page: number,
  sourceId: number | null,
  locale?: string,
  defaultLocale?: string,
): string {
  return buildChannelHref(DEFAULT_CHANNEL_ROUTE_PATH, page, sourceId, locale, defaultLocale);
}

export function matchCirclePath(path: string): Record<string, string> | null {
  if (path === "/circle") return { routePath: "/circle", page: "1" };
  const pageMatch = /^\/circle\/page\/([1-9]\d*)$/.exec(path);
  if (pageMatch?.[1]) return { routePath: "/circle", page: pageMatch[1] };
  return null;
}

export function matchAnyChannelRandomPath(path: string): Record<string, string> | null {
  const m = CHANNEL_RANDOM_RE.exec(path);
  const seg = m?.[1];
  if (!seg || RESERVED_TOP_LEVEL_SLUGS.has(seg)) return null;
  return { routePath: `/${seg}` };
}

export function matchAnyChannelPath(path: string): Record<string, string> | null {
  const rootMatch = CHANNEL_ROOT_RE.exec(path);
  if (rootMatch?.[1]) {
    const seg = rootMatch[1];
    if (RESERVED_TOP_LEVEL_SLUGS.has(seg)) return null;
    return { routePath: `/${seg}`, page: "1" };
  }
  const pageMatch = CHANNEL_PAGE_RE.exec(path);
  if (pageMatch?.[1] && pageMatch[2]) {
    const seg = pageMatch[1];
    if (RESERVED_TOP_LEVEL_SLUGS.has(seg)) return null;
    return { routePath: `/${seg}`, page: pageMatch[2] };
  }
  return null;
}

export function buildMirrorPathsForChannelLocales(
  routePath: string,
  totalPages: number,
  locales?: readonly string[],
  defaultLocale = "zh-CN",
): string[] {
  const cleanRoute =
    (routePath.startsWith("/") ? routePath : `/${routePath}`).replace(/\/+$/, "") || "/circle";
  const rawLocales = locales && locales.length > 0 ? locales : [defaultLocale];
  const paths = new Set<string>();
  const normalizedDefault = normalizeLocaleTag(defaultLocale);

  for (const loc of rawLocales) {
    const normalizedLoc = normalizeLocaleTag(loc);
    const build = (p: string): string => {
      if (normalizedLoc && normalizedDefault) {
        return buildLocalizedPath(
          p,
          normalizedLoc as SupportedLocale,
          normalizedDefault as SupportedLocale,
        );
      }
      return localizeCirclePath(p, loc, defaultLocale);
    };
    paths.add(build(cleanRoute));
    for (let page = 2; page <= totalPages; page += 1) {
      paths.add(build(`${cleanRoute}/page/${page}`));
    }
  }
  return [...paths];
}

export function buildMirrorPathsForLocales(
  totalPages: number,
  locales?: readonly string[],
  defaultLocale = "zh-CN",
): string[] {
  return buildMirrorPathsForChannelLocales(
    DEFAULT_CHANNEL_ROUTE_PATH,
    totalPages,
    locales,
    defaultLocale,
  );
}
