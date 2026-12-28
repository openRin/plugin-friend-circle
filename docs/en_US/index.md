# Friend Circle

`@openrin/plugin-friend-circle` (repository `openRin/plugin-friend-circle`) is an official standalone OpenRin plugin providing multi-channel RSS 2.0, Atom, and JSON Feed 1.1 aggregation, customizable public routes and layouts, `_openrin_product` app/product cards, moderation with permanent block tombstones, source pinning, and `/circle/random` neighbor jumps.

## Highlights

- **Multi-channel public routes**: Keep `/circle` and create additional single-segment public channels (automatically rejecting reserved system routes) with independent titles, layouts (Article Timeline, 1–3 column Product Grid, Compact List), and optional `HTMLRewriter`-sanitized custom card templates.
- **Product card protocol (`_openrin_product`)**: Parses JSON Feed 1.1 `tagline`, `version`, `icon`, and multi-platform download pills (`ios`, `android`, `macos`, `windows`, `linux`, `web`, `github`, `direct`) using verified vector icons, degrading gracefully for standard RSS/Atom feeds.
- **Pre-moderation & block tombstones**: Configure `auto` or `review` mode and `pinned` ordering per source. Blocked items remain as `blocked` tombstones (capped at 200 per source) so future syncs and retention pruning never resurrect them.
- **Zero-D1 404 guard & decoupled slot**: Syncs public route mappings to `site_settings` (`friend_circle.routes` and `friend_circle.showcase_channels`) so unknown paths return `null` with 0 D1 queries, and mounts into `showcase:after-content` without importing `plugin-showcase`.
- **Workers Free Tier friendly & SSRF-safe**: Queue/Cron fan-out (`friend-circle:fetch-feed`), 8s timeout, 512 KiB cap for full reads and JSON Feeds, streaming prefix scan for oversized RSS/Atom feeds (stops after 20 items or 4 MiB, newest-first prefix), and strict `http:` / `https:` + private-IP/redirect SSRF blocking.
- **4-locale i18n & MCP ready**: Ships `en`, `zh-CN`, `zh-TW`, and `ja` dictionaries and registers `list_friend_circle` and `moderate_friend_circle_items`.

## Preview

![Friend Circle /circle public timeline with source filter chips and random neighbor button](/screenshots/plugin-friend-circle-public.webp)

![Friend Circle product wall channel /radar parsing JSON Feed 1.1 _openrin_product metadata with multi-platform icons](/screenshots/plugin-friend-circle-products.webp)

![Friend Circle admin console with channel switcher, source manager, and moderation tab](/screenshots/plugin-friend-circle-admin.webp)

## Install & Quick Setup

1. Add the plugin to `RIN_PLUGINS` in your OpenRin deployment environment:

```bash
RIN_PLUGINS="openRin/plugin-friend-circle#main"
```

2. Redeploy and open **Friend Circle** (`/admin/circle`) in the Admin console:
   - Select or create channels with **New Channel** to configure route path, layout preset, and optional custom card template.
   - Manage feeds in the **Sources** tab (with per-source **Hold for review** and **Pin** toggles), import approved links from `friends`, or open **Schedule** to configure auto-sync (`interval`, `daily` fixed hour in site timezone, or `off` — gated on the global Worker Cron trigger).
   - Use the **Moderation** tab to approve, block, or restore items individually or in batch.
   - Click **Copy JSON API** to share the CORS-enabled public endpoint with external apps or widgets.

## R2 Static Mirror Support

- **Static pre-rendering (`mirrorPaths`)**: Exports localized `/:slug` and `/:slug/page/2..N` paths for all enabled channels (capped at 20 pages per channel per locale).
- **Dynamic Worker bypass (`workerRoutes`)**: Keeps `/circle/random` (and `/:slug/random`) live with HTTP `302` (`Cache-Control: no-store`); `/api/v1/friend-circle/random` serves as fallback.
- **Progressive island (`circle`)**: Zero-Vue vanilla TS island (zero `innerHTML`) supporting article/product/compact rendering, live filtering/pagination, and lazy `showcase:after-content` slots; channels with custom templates fall back to sanitized SSR navigation.

<details>
<summary>Developer Reference (Schema, API, Product Protocol & MCP)</summary>

### JSON Feed 1.1 `_openrin_product` Extension

```json
{
  "id": "app-demo",
  "url": "https://example.com/apps/demo",
  "title": "Demo App",
  "summary": "Fast cross-platform utility",
  "_openrin_product": {
    "tagline": "Fast cross-platform utility",
    "version": "v2.4.0",
    "icon": "https://example.com/icon.png",
    "platforms": [
      { "os": "ios", "label": "App Store", "url": "https://apps.apple.com/..." },
      { "os": "windows", "label": "Windows", "url": "https://example.com/demo.exe" }
    ]
  }
}
```

### Database Schema & Migrations

- `0001_init_friend_circle`: Creates `friend_circle_sources` and `friend_circle_items`.
- `0002_channels_and_moderation`: Adds `friend_circle_channels` (seeded with `id = 1, slug = 'circle', route_path = '/circle'`) and idempotently upgrades `friend_circle_sources` (`channel_id`, `moderation_mode`, `pinned`, `UNIQUE (channel_id, feed_url)`) and `friend_circle_items` (`status`, `meta_json`).

### Public Read HTTP API (CORS enabled)

| Method & Path | Description |
| --- | --- |
| `GET /api/v1/friend-circle/channels` | Returns all enabled public channels. |
| `GET /api/v1/friend-circle/channels/:slug/items` | Returns approved items ordered by `pinned DESC, published_at DESC` with parsed `meta`. |
| `GET /api/v1/friend-circle/items` | Backward-compatible default `circle` endpoint (supports optional `?channel=<slug>`). |
| `GET /api/v1/friend-circle/random` | Responds with HTTP `302` (`Cache-Control: no-store`) to a random approved item. |

### Admin HTTP API (`site:manage`)

- Channels: `GET /channels`, `POST /channels`, `PATCH/PUT /channels/:id`, `DELETE /channels/:id` (cannot delete the last remaining channel).
- Sources: `GET /sources`, `POST /sources`, `PATCH/PUT /sources/:id`, `DELETE /sources/:id`, `POST /sources/:id/sync`, `POST /sync-all`, `POST /import-from-friends`.
- Sync schedule: `GET /sync-schedule`, `PATCH/PUT /sync-schedule` (persists `interval` / `daily` / `off` under private setting `friend_circle.sync_schedule`).
- Moderation: `GET /items`, `PATCH /items/:id/status`, `POST /items/batch-status`.

### MCP Tools

- `list_friend_circle` (read-only): `{ channelId?, channelSlug?, page?, pageSize?, sourceId? }`
- `moderate_friend_circle_items` (mutating): `{ ids: number[], status: "approved" | "pending" | "blocked" }`

</details>
