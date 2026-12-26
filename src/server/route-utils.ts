import { skipD1Bookmark } from "@openrin/server/d1-session";
import { AppError } from "@openrin/server/errors";
import { isD1ReadOnlyOrQuotaError } from "../migrations.ts";

export interface D1QuotaRouteContext {
  header: (name: string, value: string) => void;
  json: (data: unknown, status?: number, headers?: Record<string, string>) => Response;
}

export function d1QuotaDegradedResponse(
  c: D1QuotaRouteContext,
  message = "D1 write quota exceeded or database is read-only",
): Response {
  skipD1Bookmark(c);
  return c.json({ error: { code: "SERVICE_UNAVAILABLE", message } }, 503, {
    "X-Rin-Degraded": "d1-write-quota",
  });
}

export function handleD1QuotaRouteError(c: D1QuotaRouteContext, err: unknown): Response | null {
  if (!isD1ReadOnlyOrQuotaError(err)) return null;
  return d1QuotaDegradedResponse(c);
}

export async function runD1Mutation(
  c: D1QuotaRouteContext,
  fn: () => Promise<Response>,
): Promise<Response> {
  try {
    return await fn();
  } catch (err) {
    const degraded = handleD1QuotaRouteError(c, err);
    if (degraded) return degraded;
    throw err;
  }
}

export function parseId(raw: string | undefined): number {
  const num = Number(raw);
  if (!Number.isInteger(num) || num <= 0) {
    throw new AppError("BAD_REQUEST", 400, "friendCircle.invalidId");
  }
  return num;
}

export function parseOptionalInt(raw: string | undefined): number | null {
  if (!raw) return null;
  const num = Number(raw);
  return Number.isInteger(num) && num > 0 ? num : null;
}
