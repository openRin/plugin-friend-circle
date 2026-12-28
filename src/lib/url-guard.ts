import { isBlockedRemoteHost } from "@openrin/server/utils";
import { isSafeRelativeUrl, sanitizeAvatarUrl, sanitizeHttpUrl } from "./sanitize-url.ts";

export { sanitizeAvatarUrl, sanitizeHttpUrl };

// RFC 7526 deprecated 6to4 relay anycast prefix (not yet covered by @openrin/server's list).
const DEPRECATED_6TO4_RELAY_RE = /^192\.88\.99\.(\d{1,3})$/;

export function isBlockedHost(hostname: string): boolean {
  const lower = hostname.trim().toLowerCase().replace(/\.+$/, "");
  if (isBlockedRemoteHost(lower)) return true;
  const relayMatch = lower.match(DEPRECATED_6TO4_RELAY_RE);
  if (relayMatch) {
    const lastOctet = Number(relayMatch[1]);
    if (lastOctet >= 0 && lastOctet <= 255) return true;
  }
  return false;
}

export function validateExternalFeedUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
  if (parsed.username || parsed.password) return null;
  if (isBlockedHost(parsed.hostname)) return null;
  return parsed.toString();
}

export function validateSourceAvatarUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (isSafeRelativeUrl(trimmed)) return trimmed;
  return validateExternalFeedUrl(trimmed);
}
