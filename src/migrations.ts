import type { RinD1Database } from "@openrin/contracts";
import type { PluginMigration } from "@openrin/plugin-kernel/server";

const INIT_STATEMENTS = [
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

export const FRIEND_CIRCLE_OWNED_TABLES = [
  "friend_circle_sources",
  "friend_circle_items",
] as const;

export const FRIEND_CIRCLE_MIGRATIONS: readonly PluginMigration[] = [
  {
    name: "0001_init_friend_circle",
    ownedTables: FRIEND_CIRCLE_OWNED_TABLES,
    sql: `${INIT_STATEMENTS.join(";\n")};`,
  },
];

const ensuredDbs = new WeakSet<object>();
const inFlightEnsures = new WeakMap<object, Promise<void>>();

async function runEnsure(db: RinD1Database): Promise<void> {
  if (typeof db.batch === "function") {
    await db.batch(INIT_STATEMENTS.map((sql) => db.prepare(sql)));
  } else {
    for (const sql of INIT_STATEMENTS) {
      await db.prepare(sql).run();
    }
  }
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

export default FRIEND_CIRCLE_MIGRATIONS;
