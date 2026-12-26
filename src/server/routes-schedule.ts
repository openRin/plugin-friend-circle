import type { RinD1Database } from "@openrin/contracts";
import type { Router } from "@openrin/contracts/router";
import type { ServerEnv } from "@openrin/server";
import { validateJson } from "@openrin/server/errors";
import { type UpdateSyncScheduleInput, UpdateSyncScheduleSchema } from "../lib/types.ts";
import { readSyncSchedule, saveSyncSchedule } from "./repository.ts";
import { type D1QuotaRouteContext, handleD1QuotaRouteError } from "./route-utils.ts";

export function registerSyncScheduleAdminRoutes(
  app: Router<ServerEnv>,
  getDb: () => RinD1Database,
): void {
  app.get("/sync-schedule", async (c) => {
    const db = c.get("rawDb") ?? getDb();
    const schedule = await readSyncSchedule(db);
    return c.json({ schedule });
  });

  const handleSave = async (
    c: D1QuotaRouteContext & {
      get: (k: "rawDb") => RinD1Database | undefined;
      req: { valid: <T>(t: "json") => T };
    },
  ) => {
    const db = c.get("rawDb") ?? getDb();
    const input = c.req.valid<UpdateSyncScheduleInput>("json");
    try {
      const schedule = await saveSyncSchedule(db, input);
      return c.json({ schedule });
    } catch (err) {
      const degraded = handleD1QuotaRouteError(c, err);
      if (degraded) return degraded;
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
