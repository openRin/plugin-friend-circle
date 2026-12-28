# @openrin/plugin-friend-circle

Official standalone OpenRin plugin that aggregates neighbor blogs' RSS 2.0, Atom, and JSON Feed 1.0/1.1 posts into a themed `/circle` timeline with a `/circle/random` neighbor jump.

## Features

- Zero-dependency Workers-native feed parser supporting RSS 2.0, Atom, and JSON Feed 1.0/1.1.
- SSRF-safe bounded fetcher (`AbortSignal.timeout(8000)`, 512 KiB full-read/JSON cap, streaming RSS/Atom prefix scan up to 20 items / 4 MiB, blocks localhost/private IPs).
- Queue fan-out (`friend-circle:fetch-feed`) + cron scheduler so every refresh stays well within Workers Free Tier limits.
- Public themed `/circle` timeline (source filter chips + pagination) and `/circle/random` HTTP 302 redirect.
- Vue 3 Admin console (`/admin/circle`) with source CRUD, search, pagination, one-click sync, and safe import from the `friends` table.
- Optional MCP tool `list_friend_circle` and full 4-locale i18n (`en`, `zh-CN`, `zh-TW`, `ja`).

## Preview

<a href="https://docs.openrin.org/screenshots/plugin-friend-circle-public.webp"><img src="https://docs.openrin.org/screenshots/plugin-friend-circle-public-1440w.webp" alt="Friend Circle /circle public timeline with source filter chips and random neighbor button" /></a>

<a href="https://docs.openrin.org/screenshots/plugin-friend-circle-admin.webp"><img src="https://docs.openrin.org/screenshots/plugin-friend-circle-admin-1440w.webp" alt="Friend Circle admin feed source manager and sync status table" /></a>

## Installation

Add the plugin to `RIN_PLUGINS` in your OpenRin deployment:

```bash
RIN_PLUGINS="openRin/plugin-friend-circle#main"
```

## Development

```bash
bun install
bun run check
bun test
```

## Documentation

- [中文文档](docs/zh_CN/index.md)
- [English Documentation](docs/en_US/index.md)

## License

MIT © openRin
