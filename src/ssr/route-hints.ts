import {
  DEFAULT_CHANNEL_ID,
  DEFAULT_CHANNEL_ROUTE_PATH,
  DEFAULT_CHANNEL_SLUG,
  FRIEND_CIRCLE_ROUTES_SETTING_KEY,
  FRIEND_CIRCLE_SHOWCASE_SETTING_KEY,
  type FriendCircleShowcaseChannelEntry,
  PUBLIC_PAGE_SIZE,
} from "../lib/types.ts";

function readPublicSetting(
  primary: Record<string, unknown> | undefined,
  fallback: Record<string, unknown> | undefined,
  key: string,
): unknown {
  const fromPrimary = (primary?.publicSettings as Record<string, unknown> | undefined)?.[key];
  if (fromPrimary !== undefined) return fromPrimary;
  return (fallback?.publicSettings as Record<string, unknown> | undefined)?.[key];
}

export function readRouteMap(
  preloadedSite: Record<string, unknown> | undefined,
  site: Record<string, unknown> | undefined,
): Record<string, string> | null {
  const raw = readPublicSetting(preloadedSite, site, FRIEND_CIRCLE_ROUTES_SETTING_KEY);
  if (!raw) return null;
  if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw) as unknown;
      return parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? (parsed as Record<string, string>)
        : null;
    } catch {
      return null;
    }
  }
  return typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, string>) : null;
}

export function readShowcaseChannels(
  site: Record<string, unknown> | undefined,
): FriendCircleShowcaseChannelEntry[] {
  const raw = readPublicSetting(site, undefined, FRIEND_CIRCLE_SHOWCASE_SETTING_KEY);
  if (!raw) return [];
  const parsed =
    typeof raw === "string"
      ? (() => {
          try {
            return JSON.parse(raw) as unknown;
          } catch {
            return null;
          }
        })()
      : raw;
  if (!Array.isArray(parsed)) return [];
  return parsed.filter(
    (item): item is FriendCircleShowcaseChannelEntry =>
      Boolean(item) &&
      typeof item === "object" &&
      typeof (item as FriendCircleShowcaseChannelEntry).slug === "string" &&
      typeof (item as FriendCircleShowcaseChannelEntry).routePath === "string",
  );
}

export function isRouteAllowedByHint(
  routePath: string,
  preloadedSite: Record<string, unknown> | undefined,
  site: Record<string, unknown> | undefined,
): boolean {
  const routeMap = readRouteMap(preloadedSite, site);
  if (!routeMap) return true;
  return Object.hasOwn(routeMap, routePath);
}

export function createRandomRedirectResponse(location: string) {
  return {
    data: null,
    rawResponse: {
      body: "",
      contentType: "text/plain; charset=utf-8",
      status: 302,
      cacheControl: "no-store",
      headers: { Location: location },
    },
  };
}

export function createEmptyCircleFallback(page: number) {
  return {
    channel: {
      id: DEFAULT_CHANNEL_ID,
      slug: DEFAULT_CHANNEL_SLUG,
      routePath: DEFAULT_CHANNEL_ROUTE_PATH,
      title: "友链朋友圈",
      layout: "article" as const,
      columns: 1 as const,
      cardTemplate: "",
      mountShowcaseSlot: false,
      showInNav: true,
      enabled: true,
      sortOrder: 0,
      sourceCount: 0,
      itemCount: 0,
      pendingCount: 0,
      createdAt: "",
      updatedAt: "",
    },
    feed: {
      items: [],
      total: 0,
      page,
      pageSize: PUBLIC_PAGE_SIZE,
      enabledSourceCount: 0,
      totalAllItems: 0,
    },
    sources: [],
  };
}
