import {
  FRIEND_CIRCLE_ROUTES_SETTING_KEY,
  FRIEND_CIRCLE_SHOWCASE_SETTING_KEY,
  type FriendCircleShowcaseChannelEntry,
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
  return Object.prototype.hasOwnProperty.call(routeMap, routePath);
}
