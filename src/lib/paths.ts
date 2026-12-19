import type { SupportedLocale } from "@openrin/contracts/lite";
import { buildLocalizedPath, normalizeLocaleTag } from "@openrin/i18n/routing";

const CIRCLE_PAGE_RE = /^\/circle\/page\/([1-9]\d*)$/;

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

export function getLocalePrefix(locale?: string, defaultLocale?: string): string {
  const localized = localizeCirclePath("/circle", locale, defaultLocale);
  if (localized === "/circle") return "";
  return localized.endsWith("/circle") ? localized.slice(0, -"/circle".length) : "";
}

export function buildCircleHref(
  page: number,
  sourceId: number | null,
  locale?: string,
  defaultLocale?: string,
): string {
  const safePage = Number.isSafeInteger(page) && page > 1 ? page : 1;
  if (sourceId && Number.isInteger(sourceId) && sourceId > 0) {
    const params = new URLSearchParams();
    params.set("source", String(sourceId));
    if (safePage > 1) params.set("page", String(safePage));
    return localizeCirclePath(`/circle?${params.toString()}`, locale, defaultLocale);
  }
  const base = safePage > 1 ? `/circle/page/${safePage}` : "/circle";
  return localizeCirclePath(base, locale, defaultLocale);
}

export function matchCirclePath(path: string): Record<string, string> | null {
  if (path === "/circle") return { page: "1" };
  const match = CIRCLE_PAGE_RE.exec(path);
  if (match?.[1]) return { page: match[1] };
  return null;
}

export function buildMirrorPathsForLocales(
  totalPages: number,
  locales?: readonly string[],
  defaultLocale = "zh-CN",
): string[] {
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
    paths.add(build("/circle"));
    for (let page = 2; page <= totalPages; page += 1) {
      paths.add(build(`/circle/page/${page}`));
    }
  }
  return [...paths];
}
