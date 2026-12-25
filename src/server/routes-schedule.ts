import type { RinD1Database } from "@openrin/contracts";
import type { Router } from "@openrin/contracts/router";
import type { ServerEnv } from "@openrin/server";
import { skipD1Bookmark } from "@openrin/server/d1-session";
import { validateJson } from "@openrin/server/errors";
import { type UpdateSyncScheduleInput, UpdateSyncScheduleSchema } from "../lib/types.ts";
import { isD1ReadOnlyOrQuotaError } from "../migrations.ts";
import { readSyncSchedule, saveSyncSchedule } from "./repository.ts";

export function registerSyncScheduleAdminRoutes(
  app: Router<ServerEnv>,
  getDb: () => RinD1Database,
): void {
  app.get("/sync-schedule", async (c) => {
    const db = c.get("rawDb") ?? getDb();
    const schedule = await readSyncSchedule(db);
    return c.json({ schedule });
  });

  const handleSave = async (c: {
    get: (k: "rawDb") => RinD1Database | undefined;
    header: (name: string, value: string) => void;
    req: { valid: <T>(t: "json") => T };
    json: (data: unknown, status?: number, headers?: Record<string, string>) => Response;
  }) => {
    const db = c.get("rawDb") ?? getDb();
    const input = c.req.valid<UpdateSyncScheduleInput>("json");
    try {
      const schedule = await saveSyncSchedule(db, input);
      return c.json({ schedule });
    } catch (err) {
      if (isD1ReadOnlyOrQuotaError(err)) {
        skipD1Bookmark(c);
        return c.json(
          {
            error: {
              code: "SERVICE_UNAVAILABLE",
              message: "D1 write quota exceeded or database is read-only",
            },
          },
          503,
          { "X-Rin-Degraded": "d1-write-quota" },
        );
      }
      throw err;
    }
  };

  app.put(
    "/sync-schedule",
    validateJson(UpdateSyncScheduleSchema, "friendCircle.invalidPayload"),
    handleSave as never,
  );
  app.patch(
    "/sync-schedule",
    validateJson(UpdateSyncScheduleSchema, "friendCircle.invalidPayload"),
    handleSave as never,
  );
}
