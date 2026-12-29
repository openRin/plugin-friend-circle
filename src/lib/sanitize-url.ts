function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

export function isSafeRelativeUrl(trimmed: string): boolean {
  return (
    trimmed.length > 1 &&
    trimmed.startsWith("/") &&
    !trimmed.startsWith("//") &&
    !trimmed.includes("\\") &&
    !hasControlChar(trimmed)
  );
}

export function sanitizeHttpUrl(raw: string, baseUrl?: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed || hasControlChar(trimmed)) return null;
  let parsed: URL;
  try {
    parsed = baseUrl ? new URL(trimmed, baseUrl) : new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
  if (parsed.username || parsed.password) return null;
  return parsed.toString();
}

export function sanitizeAvatarUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed || hasControlChar(trimmed)) return null;
  if (isSafeRelativeUrl(trimmed)) return trimmed;
  return sanitizeHttpUrl(trimmed);
}
