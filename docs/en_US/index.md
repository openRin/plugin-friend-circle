# Friend Circle

`@openrin/plugin-friend-circle` (repository `openRin/plugin-friend-circle`) is an official standalone OpenRin plugin that aggregates neighbor blogs' RSS 2.0, Atom, and JSON Feed 1.0/1.1 posts into a themed `/circle` timeline with a `/circle/random` neighbor jump.

## Highlights

- **Zero-dependency native parser**: Parses RSS 2.0, Atom, and JSON Feed 1.0/1.1 with no heavy XML libraries; handles CDATA, HTML entity decoding, safe HTML stripping, and concise 240-char summaries.
- **Workers Free Tier friendly**: Fans out feed refreshes via Queue (`friend-circle:fetch-feed`) and Cron so each invocation processes a single feed within an 8s timeout and 512 KiB read cap.
- **SSRF & link safety**: Enforces `http:` / `https:` links only and blocks `localhost`, `.local`, and private IP literals (including across redirects).
- **4-locale i18n & MCP ready**: Ships complete `en`, `zh-CN`, `zh-TW`, and `ja` dictionaries and exposes the `list_friend_circle` MCP tool.

## Preview

![Friend Circle /circle public timeline with source filter chips and random neighbor button](/screenshots/plugin-friend-circle-public.webp)

![Friend Circle admin feed source manager and sync status table](/screenshots/plugin-friend-circle-admin.webp)

## Install & Quick Setup

1. Add the plugin to `RIN_PLUGINS` in your OpenRin deployment environment:

```bash
RIN_PLUGINS="openRin/plugin-friend-circle#main"
```

2. Redeploy and open **Friend Circle** (`/admin/circle`) in the Admin console:
   - Click **Add Source** to add a neighbor's name, site URL, and feed URL (optionally triggering an immediate sync).
   - Use the per-row sync button to refresh a single source, or **Sync All** to enqueue all enabled feeds.
3. A **Friend Circle** navigation item (`/circle`) automatically appears on your site with source filter chips and pagination.

## Random Neighbor & Friend Import

- **Random Neighbor (`/circle/random`)**: The `/circle` header includes a **Random Neighbor** pill button. Requesting `/circle/random` picks a random recent post from enabled sources and responds with HTTP `302` (`Cache-Control: no-store`), falling back to `/circle` when no posts are available yet. In deployments whose static mirror does not yet bypass `workerRoutes`, `/api/v1/friend-circle/random` works immediately as a fallback endpoint.
- **Import from Friends**: Clicking **Import from Friends** safely queries approved rows from the `friends` table (gracefully reporting when the table is absent). When `rss_url` is unset, it probes `/rss.xml`, `/feed.xml`, `/atom.xml`, and `/feed.json` within a bounded subrequest budget.

## R2 Static Mirror Support

- **Static pre-rendering (`mirrorPaths`)**: Exports localized `/circle` and `/circle/page/2..N` paths based on total enabled items (capped at 20 pages per locale) so R2 static mirrors can serve the timeline directly from object storage.
- **Dynamic Worker bypass (`workerRoutes`)**: Declares `"workerRoutes": ["/circle/random"]` so random neighbor redirects are always handled live by the Worker (with `/api/v1/friend-circle/random` as an immediate fallback).
- **Interactive island (`circle`)**: Mounts a zero-Vue vanilla TS island (`friend-circle:circle`, hydrated on `idle`) that intercepts source filter chips and pagination links, fetches `/api/v1/friend-circle/items`, updates the DOM safely without `innerHTML`, syncs browser history, and falls back to full navigation on network failure.
- **Incremental cache scope**: Admin source and sync mutations emit `X-Rin-Cache-Scope: plugin:friend-circle` so `r2-mirror` can refresh `/circle` pages incrementally.

<details>
<summary>Developer Reference (Manifest, Schema, API & MCP)</summary>

### Plugin Manifest

| Field | Value |
| --- | --- |
| `manifestVersion` | `2` |
| `id` | `friend-circle` |
| `kind` | `plugin` |
| `author` | `openRin` |
| `defaultEnabled` | `true` |
| `workerRoutes` | `["/circle/random"]` |
| `islands` | `{ "circle": "./src/island.ts" }` |
| `serverCapabilities.routes` | `["/v1/admin/friend-circle", "/v1/friend-circle"]` |
| `serverCapabilities.publicReadRoutes` | `["/v1/friend-circle"]` |
| `serverCapabilities.services` | `["db", "router", "queue", "cron", "mcp"]` |

### Database Schema (`0001_init_friend_circle`)

- `friend_circle_sources`: Stores source metadata, enabled flag, sync status (`pending` / `ok` / `error`), last error message, and cached post count.
- `friend_circle_items`: Stores aggregated items deduplicated by `UNIQUE (source_id, guid)`, capped at 20 parsed items per fetch and pruned to 30 items per source, indexed on `(published_at DESC)` and `(source_id, published_at DESC)`.

### Public Read HTTP API

Mounted at `/api/v1/friend-circle` without authentication (powers live filtering, pagination, and random redirects on R2 static mirrors):

| Method & Path | Description |
| --- | --- |
| `GET /items` | Returns `{ items, sources, total, page, pageSize }` (`pageSize` max 50, optional `source` filter) with `Cache-Control: public, max-age=60, s-maxage=120`. |
| `GET /random` | Responds with HTTP `302` (`Cache-Control: no-store`) to a random recent neighbor post, or `/circle` when empty. |

### Admin HTTP API

Mounted at `/api/v1/admin/friend-circle` and protected by `site:manage`:

| Method & Path | Description |
| --- | --- |
| `GET /sources` | Paginated source list with optional search (`page`, `pageSize`, `q`). |
| `POST /sources` | Create a source; queues an initial fetch when `syncNow: true` and queue is available. |
| `PUT /sources/:id` | Update source details or enabled flag. |
| `DELETE /sources/:id` | Delete a source and all of its cached items. |
| `POST /sources/:id/sync` | Refresh a single source (queued when available, otherwise safe inline fetch). |
| `POST /sync-all` | Enqueue all enabled sources for refresh. |
| `POST /import-from-friends` | Import approved links from the `friends` table with bounded feed discovery. |

### Queue, Cron & MCP Tool

- **Queue**: Task type `friend-circle:fetch-feed` with payload `{ sourceId: number }`.
- **Cron**: Job ID `friend-circle:scheduled-sync`, enqueues up to 50 enabled sources per run (never uses `waitUntil`).
- **MCP Tool**: `list_friend_circle` (read-only), accepting `{ page?, pageSize?, sourceId? }`.

</details>
