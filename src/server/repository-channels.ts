import type { RinD1Database } from "@openrin/contracts";
import {
  FRIEND_CIRCLE_ROUTES_SETTING_KEY,
  FRIEND_CIRCLE_SHOWCASE_SETTING_KEY,
  type FriendCircleChannelDTO,
  type FriendCircleChannelLayout,
  type FriendCircleShowcaseChannelEntry,
} from "../lib/types.ts";

interface ChannelRow {
  id: number;
  slug: string;
  route_path: string;
  title: string;
  layout: string;
  columns: number;
  card_template: string;
  mount_showcase_slot: number;
  show_in_nav: number;
  enabled: number;
  sort_order: number;
  source_count?: number;
  item_count?: number;
  pending_count?: number;
  created_at: string;
  updated_at: string;
}

function normalizeLayout(raw: string): FriendCircleChannelLayout {
  if (raw === "product" || raw === "compact") return raw;
  return "article";
}

function normalizeColumns(raw: number): 1 | 2 | 3 {
  if (raw === 2) return 2;
  if (raw === 3) return 3;
  return 1;
}

function mapChannelRow(row: ChannelRow): FriendCircleChannelDTO {
  return {
    id: Number(row.id),
    slug: row.slug,
    routePath: row.route_path,
    title: row.title,
    layout: normalizeLayout(row.layout),
    columns: normalizeColumns(Number(row.columns)),
    cardTemplate: row.card_template ?? "",
    mountShowcaseSlot: Number(row.mount_showcase_slot) === 1,
    showInNav: Number(row.show_in_nav) === 1,
    enabled: Number(row.enabled) === 1,
    sortOrder: Number(row.sort_order ?? 0),
    sourceCount: Number(row.source_count ?? 0),
    itemCount: Number(row.item_count ?? 0),
    pendingCount: Number(row.pending_count ?? 0),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

const CHANNEL_SELECT_WITH_COUNTS = `SELECT
  c.*,
  (SELECT COUNT(*) FROM friend_circle_sources s WHERE s.channel_id = c.id) AS source_count,
  (SELECT COUNT(*) FROM friend_circle_items i INNER JOIN friend_circle_sources s ON s.id = i.source_id WHERE s.channel_id = c.id AND i.status = 'approved') AS item_count,
  (SELECT COUNT(*) FROM friend_circle_items i INNER JOIN friend_circle_sources s ON s.id = i.source_id WHERE s.channel_id = c.id AND i.status = 'pending') AS pending_count
FROM friend_circle_channels c`;

export async function listChannels(db: RinD1Database): Promise<FriendCircleChannelDTO[]> {
  const res = await db
    .prepare(`${CHANNEL_SELECT_WITH_COUNTS} ORDER BY c.sort_order ASC, c.id ASC`)
    .all<ChannelRow>();
  return (res.results ?? []).map(mapChannelRow);
}

export async function listEnabledPublicChannels(
  db: RinD1Database,
): Promise<FriendCircleChannelDTO[]> {
  const res = await db
    .prepare(
      `${CHANNEL_SELECT_WITH_COUNTS} WHERE c.enabled = 1 ORDER BY c.sort_order ASC, c.id ASC`,
    )
    .all<ChannelRow>();
  return (res.results ?? []).map(mapChannelRow);
}

export async function getChannelById(
  db: RinD1Database,
  id: number,
): Promise<FriendCircleChannelDTO | null> {
  const row = await db
    .prepare(`${CHANNEL_SELECT_WITH_COUNTS} WHERE c.id = ? LIMIT 1`)
    .bind(id)
    .first<ChannelRow>();
  return row ? mapChannelRow(row) : null;
}

export async function getChannelBySlug(
  db: RinD1Database,
  slug: string,
): Promise<FriendCircleChannelDTO | null> {
  const row = await db
    .prepare(`${CHANNEL_SELECT_WITH_COUNTS} WHERE c.slug = ? LIMIT 1`)
    .bind(slug.trim().toLowerCase())
    .first<ChannelRow>();
  return row ? mapChannelRow(row) : null;
}

export async function getChannelByRoutePath(
  db: RinD1Database,
  routePath: string,
): Promise<FriendCircleChannelDTO | null> {
  const clean = routePath.trim().toLowerCase().replace(/\/+$/, "") || "/circle";
  const row = await db
    .prepare(`${CHANNEL_SELECT_WITH_COUNTS} WHERE c.route_path = ? LIMIT 1`)
    .bind(clean)
    .first<ChannelRow>();
  return row ? mapChannelRow(row) : null;
}

export async function createChannel(
  db: RinD1Database,
  input: {
    slug: string;
    routePath: string;
    title: string;
    layout?: FriendCircleChannelLayout;
    columns?: 1 | 2 | 3;
    cardTemplate?: string;
    mountShowcaseSlot?: boolean;
    showInNav?: boolean;
    enabled?: boolean;
    sortOrder?: number;
  },
  nowIso = new Date().toISOString(),
): Promise<FriendCircleChannelDTO> {
  const row = await db
    .prepare(
      `INSERT INTO friend_circle_channels (
        slug, route_path, title, layout, columns, card_template,
        mount_showcase_slot, show_in_nav, enabled, sort_order, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      RETURNING *`,
    )
    .bind(
      input.slug,
      input.routePath,
      input.title.trim(),
      input.layout ?? "article",
      input.columns ?? 1,
      input.cardTemplate ?? "",
      input.mountShowcaseSlot ? 1 : 0,
      input.showInNav === false ? 0 : 1,
      input.enabled === false ? 0 : 1,
      input.sortOrder ?? 0,
      nowIso,
      nowIso,
    )
    .first<ChannelRow>();
  if (!row) {
    throw new Error("Failed to insert friend circle channel");
  }
  await syncChannelRoutesSetting(db, nowIso);
  return mapChannelRow(row);
}

export async function updateChannel(
  db: RinD1Database,
  id: number,
  input: {
    slug?: string;
    routePath?: string;
    title?: string;
    layout?: FriendCircleChannelLayout;
    columns?: 1 | 2 | 3;
    cardTemplate?: string;
    mountShowcaseSlot?: boolean;
    showInNav?: boolean;
    enabled?: boolean;
    sortOrder?: number;
  },
  nowIso = new Date().toISOString(),
): Promise<FriendCircleChannelDTO | null> {
  const existing = await getChannelById(db, id);
  if (!existing) return null;

  const row = await db
    .prepare(
      `UPDATE friend_circle_channels
       SET slug = ?, route_path = ?, title = ?, layout = ?, columns = ?, card_template = ?,
           mount_showcase_slot = ?, show_in_nav = ?, enabled = ?, sort_order = ?, updated_at = ?
       WHERE id = ?
       RETURNING *`,
    )
    .bind(
      input.slug !== undefined ? input.slug : existing.slug,
      input.routePath !== undefined ? input.routePath : existing.routePath,
      input.title !== undefined ? input.title.trim() : existing.title,
      input.layout !== undefined ? input.layout : existing.layout,
      input.columns !== undefined ? input.columns : existing.columns,
      input.cardTemplate !== undefined ? input.cardTemplate : existing.cardTemplate,
      input.mountShowcaseSlot !== undefined
        ? input.mountShowcaseSlot
          ? 1
          : 0
        : existing.mountShowcaseSlot
          ? 1
          : 0,
      input.showInNav !== undefined ? (input.showInNav ? 1 : 0) : existing.showInNav ? 1 : 0,
      input.enabled !== undefined ? (input.enabled ? 1 : 0) : existing.enabled ? 1 : 0,
      input.sortOrder !== undefined ? input.sortOrder : existing.sortOrder,
      nowIso,
      id,
    )
    .first<ChannelRow>();
  if (!row) return null;
  await syncChannelRoutesSetting(db, nowIso);
  return getChannelById(db, id);
}

export async function deleteChannel(
  db: RinD1Database,
  id: number,
  nowIso = new Date().toISOString(),
): Promise<"deleted" | "not_found" | "last_channel"> {
  const existing = await getChannelById(db, id);
  if (!existing) return "not_found";
  const countRow = await db
    .prepare("SELECT COUNT(*) AS total FROM friend_circle_channels")
    .first<{ total: number }>();
  if (Number(countRow?.total ?? 0) <= 1) return "last_channel";

  await db.batch([
    db
      .prepare(
        "DELETE FROM friend_circle_items WHERE source_id IN (SELECT id FROM friend_circle_sources WHERE channel_id = ?)",
      )
      .bind(id),
    db.prepare("DELETE FROM friend_circle_sources WHERE channel_id = ?").bind(id),
    db.prepare("DELETE FROM friend_circle_channels WHERE id = ?").bind(id),
  ]);
  await syncChannelRoutesSetting(db, nowIso);
  return "deleted";
}

function isMissingSiteSettingsError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /no such table:\s*site_settings/i.test(msg);
}

export async function syncChannelRoutesSetting(
  db: RinD1Database,
  nowIso = new Date().toISOString(),
): Promise<{ routes: Record<string, string>; showcase: FriendCircleShowcaseChannelEntry[] }> {
  const enabledChannels = await listEnabledPublicChannels(db);
  const routes: Record<string, string> = {};
  const showcase: FriendCircleShowcaseChannelEntry[] = [];

  for (const ch of enabledChannels) {
    routes[ch.routePath] = ch.slug;
    if (ch.mountShowcaseSlot) {
      showcase.push({
        slug: ch.slug,
        routePath: ch.routePath,
        title: ch.title,
        layout: ch.layout,
        columns: ch.columns,
      });
    }
  }

  try {
    await db.batch([
      db
        .prepare(
          `INSERT INTO site_settings (key, value_json, is_public, updated_at)
           VALUES (?, ?, 1, ?)
           ON CONFLICT (key) DO UPDATE SET
             value_json = excluded.value_json,
             is_public = 1,
             updated_at = excluded.updated_at`,
        )
        .bind(FRIEND_CIRCLE_ROUTES_SETTING_KEY, JSON.stringify(routes), nowIso),
      db
        .prepare(
          `INSERT INTO site_settings (key, value_json, is_public, updated_at)
           VALUES (?, ?, 1, ?)
           ON CONFLICT (key) DO UPDATE SET
             value_json = excluded.value_json,
             is_public = 1,
             updated_at = excluded.updated_at`,
        )
        .bind(FRIEND_CIRCLE_SHOWCASE_SETTING_KEY, JSON.stringify(showcase), nowIso),
    ]);
  } catch (err) {
    if (!isMissingSiteSettingsError(err)) throw err;
  }

  return { routes, showcase };
}
