import type { RinD1Database } from "@openrin/contracts";
import type { PluginMigration } from "@openrin/plugin-kernel/server";

const INIT_0001_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS friend_circle_sources (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  site_url TEXT NOT NULL,
  feed_url TEXT NOT NULL UNIQUE,
  avatar_url TEXT NOT NULL DEFAULT '',
  enabled INTEGER NOT NULL DEFAULT 1,
  last_status TEXT NOT NULL DEFAULT 'pending',
  last_error TEXT NOT NULL DEFAULT '',
  last_fetched_at TEXT,
  item_count INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
)`,
  `CREATE TABLE IF NOT EXISTS friend_circle_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source_id INTEGER NOT NULL,
  guid TEXT NOT NULL,
  title TEXT NOT NULL,
  link TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  author TEXT NOT NULL DEFAULT '',
  published_at TEXT NOT NULL,
  fetched_at TEXT NOT NULL,
  UNIQUE (source_id, guid)
)`,
  `CREATE INDEX IF NOT EXISTS idx_friend_circle_items_published_at ON friend_circle_items (published_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_friend_circle_items_source_published_at ON friend_circle_items (source_id, published_at DESC)`,
] as const;

const CHANNELS_TABLE_SQL = `CREATE TABLE IF NOT EXISTS friend_circle_channels (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  slug TEXT NOT NULL UNIQUE,
  route_path TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  layout TEXT NOT NULL DEFAULT 'article',
  columns INTEGER NOT NULL DEFAULT 1,
  card_template TEXT NOT NULL DEFAULT '',
  mount_showcase_slot INTEGER NOT NULL DEFAULT 0,
  show_in_nav INTEGER NOT NULL DEFAULT 1,
  enabled INTEGER NOT NULL DEFAULT 1,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
)`;

const SEED_DEFAULT_CHANNEL_SQL = `INSERT OR IGNORE INTO friend_circle_channels (
  id, slug, route_path, title, layout, columns, card_template,
  mount_showcase_slot, show_in_nav, enabled, sort_order, created_at, updated_at
) VALUES (
  1, 'circle', '/circle', '友链朋友圈', 'article', 1, '',
  0, 1, 1, 0, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z'
)`;

const MIGRATION_0002_SQL_STATEMENTS = [
  CHANNELS_TABLE_SQL,
  SEED_DEFAULT_CHANNEL_SQL,
  `CREATE INDEX IF NOT EXISTS idx_friend_circle_channels_sort ON friend_circle_channels (sort_order ASC, id ASC)`,
  `CREATE TABLE IF NOT EXISTS friend_circle_sources_v2 (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  channel_id INTEGER NOT NULL DEFAULT 1,
  name TEXT NOT NULL,
  site_url TEXT NOT NULL,
  feed_url TEXT NOT NULL,
  avatar_url TEXT NOT NULL DEFAULT '',
  enabled INTEGER NOT NULL DEFAULT 1,
  moderation_mode TEXT NOT NULL DEFAULT 'auto',
  pinned INTEGER NOT NULL DEFAULT 0,
  last_status TEXT NOT NULL DEFAULT 'pending',
  last_error TEXT NOT NULL DEFAULT '',
  last_fetched_at TEXT,
  item_count INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (channel_id, feed_url)
)`,
  `INSERT INTO friend_circle_sources_v2 (
  id, channel_id, name, site_url, feed_url, avatar_url, enabled,
  moderation_mode, pinned, last_status, last_error, last_fetched_at,
  item_count, created_at, updated_at
) SELECT
  id, 1, name, site_url, feed_url, avatar_url, enabled,
  'auto', 0, last_status, last_error, last_fetched_at,
  item_count, created_at, updated_at
FROM friend_circle_sources`,
  `DROP TABLE friend_circle_sources`,
  `ALTER TABLE friend_circle_sources_v2 RENAME TO friend_circle_sources`,
  `CREATE INDEX IF NOT EXISTS idx_friend_circle_sources_channel ON friend_circle_sources (channel_id, pinned DESC, id DESC)`,
  `ALTER TABLE friend_circle_items ADD COLUMN status TEXT NOT NULL DEFAULT 'approved'`,
  `ALTER TABLE friend_circle_items ADD COLUMN meta_json TEXT NOT NULL DEFAULT ''`,
  `CREATE INDEX IF NOT EXISTS idx_friend_circle_items_status_published ON friend_circle_items (source_id, status, published_at DESC)`,
] as const;

const MIGRATION_0003_SQL_STATEMENTS = [
  `ALTER TABLE friend_circle_sources ADD COLUMN etag TEXT NOT NULL DEFAULT ''`,
  `ALTER TABLE friend_circle_sources ADD COLUMN last_modified TEXT NOT NULL DEFAULT ''`,
] as const;

export const FRIEND_CIRCLE_OWNED_TABLES = [
  "friend_circle_channels",
  "friend_circle_sources",
  "friend_circle_items",
] as const;

export const FRIEND_CIRCLE_MIGRATIONS: readonly PluginMigration[] = [
  {
    name: "0001_init_friend_circle",
    ownedTables: ["friend_circle_sources", "friend_circle_items"] as const,
    sql: `${INIT_0001_STATEMENTS.join(";\n")};`,
  },
  {
    name: "0002_channels_and_moderation",
    ownedTables: FRIEND_CIRCLE_OWNED_TABLES,
    sql: `${MIGRATION_0002_SQL_STATEMENTS.join(";\n")};`,
  },
  {
    name: "0003_source_http_validators",
    ownedTables: ["friend_circle_sources"] as const,
    sql: `${MIGRATION_0003_SQL_STATEMENTS.join(";\n")};`,
  },
];

const ensuredDbs = new WeakSet<object>();
const inFlightEnsures = new WeakMap<object, Promise<void>>();

async function getTableColumns(db: RinD1Database, table: string): Promise<Set<string>> {
  const res = await db.prepare(`PRAGMA table_info(${table})`).all<{ name: string }>();
  return new Set((res.results ?? []).map((r) => r.name));
}

async function execStatements(db: RinD1Database, statements: readonly string[]): Promise<void> {
  if (typeof db.batch === "function") {
    await db.batch(statements.map((sql) => db.prepare(sql)));
  } else {
    for (const sql of statements) {
      await db.prepare(sql).run();
    }
  }
}

async function runEnsure(db: RinD1Database): Promise<void> {
  await execStatements(db, [
    ...INIT_0001_STATEMENTS,
    CHANNELS_TABLE_SQL,
    SEED_DEFAULT_CHANNEL_SQL,
    `CREATE INDEX IF NOT EXISTS idx_friend_circle_channels_sort ON friend_circle_channels (sort_order ASC, id ASC)`,
  ]);

  const sourceCols = await getTableColumns(db, "friend_circle_sources");
  if (!sourceCols.has("channel_id")) {
    await execStatements(db, [
      `DROP TABLE IF EXISTS friend_circle_sources_v2`,
      `CREATE TABLE friend_circle_sources_v2 (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  channel_id INTEGER NOT NULL DEFAULT 1,
  name TEXT NOT NULL,
  site_url TEXT NOT NULL,
  feed_url TEXT NOT NULL,
  avatar_url TEXT NOT NULL DEFAULT '',
  enabled INTEGER NOT NULL DEFAULT 1,
  moderation_mode TEXT NOT NULL DEFAULT 'auto',
  pinned INTEGER NOT NULL DEFAULT 0,
  last_status TEXT NOT NULL DEFAULT 'pending',
  last_error TEXT NOT NULL DEFAULT '',
  last_fetched_at TEXT,
  etag TEXT NOT NULL DEFAULT '',
  last_modified TEXT NOT NULL DEFAULT '',
  item_count INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (channel_id, feed_url)
)`,
      `INSERT INTO friend_circle_sources_v2 (
  id, channel_id, name, site_url, feed_url, avatar_url, enabled,
  moderation_mode, pinned, last_status, last_error, last_fetched_at,
  etag, last_modified, item_count, created_at, updated_at
) SELECT
  id, 1, name, site_url, feed_url, avatar_url, enabled,
  'auto', 0, last_status, last_error, last_fetched_at,
  '', '', item_count, created_at, updated_at
FROM friend_circle_sources`,
      `DROP TABLE friend_circle_sources`,
      `ALTER TABLE friend_circle_sources_v2 RENAME TO friend_circle_sources`,
    ]);
  } else {
    const missingCols: ReadonlyArray<readonly [string, string]> = [
      ["moderation_mode", "TEXT NOT NULL DEFAULT 'auto'"],
      ["pinned", "INTEGER NOT NULL DEFAULT 0"],
      ["etag", "TEXT NOT NULL DEFAULT ''"],
      ["last_modified", "TEXT NOT NULL DEFAULT ''"],
    ];
    for (const [col, def] of missingCols) {
      if (!sourceCols.has(col)) {
        await db.prepare(`ALTER TABLE friend_circle_sources ADD COLUMN ${col} ${def}`).run();
      }
    }
  }
  await db
    .prepare(
      `CREATE INDEX IF NOT EXISTS idx_friend_circle_sources_channel ON friend_circle_sources (channel_id, pinned DESC, id DESC)`,
    )
    .run();

  const itemCols = await getTableColumns(db, "friend_circle_items");
  if (!itemCols.has("status")) {
    await db
      .prepare(`ALTER TABLE friend_circle_items ADD COLUMN status TEXT NOT NULL DEFAULT 'approved'`)
      .run();
  }
  if (!itemCols.has("meta_json")) {
    await db
      .prepare(`ALTER TABLE friend_circle_items ADD COLUMN meta_json TEXT NOT NULL DEFAULT ''`)
      .run();
  }
  await db
    .prepare(
      `CREATE INDEX IF NOT EXISTS idx_friend_circle_items_status_published ON friend_circle_items (source_id, status, published_at DESC)`,
    )
    .run();

  ensuredDbs.add(db);
}

export async function ensureFriendCircleTables(db: RinD1Database): Promise<void> {
  if (ensuredDbs.has(db)) return;
  const existing = inFlightEnsures.get(db);
  if (existing) return existing;
  const task = runEnsure(db).finally(() => {
    inFlightEnsures.delete(db);
  });
  inFlightEnsures.set(db, task);
  return task;
}

const MISSING_SCHEMA_RE = /no such (?:table|column)/i;
const D1_READONLY_OR_QUOTA_RE =
  /D1_ERROR.*(?:exceeded|limit|quota)|attempt to write a readonly database|SQLITE_READONLY|database is read-only|daily row/i;
const UNIQUE_CONSTRAINT_RE = /UNIQUE constraint failed/i;

function matchesErrorChain(err: unknown, pattern: RegExp): boolean {
  let current: unknown = err;
  for (let depth = 0; current != null && depth < 5; depth += 1) {
    const msg = current instanceof Error ? current.message : String(current);
    if (pattern.test(msg)) return true;
    current =
      typeof current === "object" && "cause" in current
        ? (current as { cause?: unknown }).cause
        : undefined;
  }
  return false;
}

export function isMissingFriendCircleSchemaError(err: unknown): boolean {
  return matchesErrorChain(err, MISSING_SCHEMA_RE);
}

export function isD1ReadOnlyOrQuotaError(err: unknown): boolean {
  return matchesErrorChain(err, D1_READONLY_OR_QUOTA_RE);
}

export function isUniqueConstraintError(err: unknown): boolean {
  return matchesErrorChain(err, UNIQUE_CONSTRAINT_RE);
}

export async function readWithFriendCircleSchemaFallback<T>(
  _db: RinD1Database,
  fn: () => Promise<T>,
  fallback: T,
): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (!isMissingFriendCircleSchemaError(err)) throw err;
    return fallback;
  }
}

export async function withFriendCircleSchema<T>(
  db: RinD1Database,
  fn: () => Promise<T>,
): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (!isMissingFriendCircleSchemaError(err)) throw err;
    await ensureFriendCircleTables(db);
    return fn();
  }
}

export default FRIEND_CIRCLE_MIGRATIONS;
