# AGENTS.md — `@openrin/plugin-friend-circle`

Official standalone OpenRin plugin (`openRin/plugin-friend-circle`) for aggregating neighbor RSS 2.0, Atom, and JSON Feed 1.0/1.1 feeds into a themed `/circle` timeline with `/circle/random` redirect.

## Commands

- `bun install` — install dependencies (`@openrin/*@1.0.1`).
- `bun run check` — run `tsc --noEmit`.
- `bun test` — run unit and integration tests (`bun:sqlite`).

## Conventions & Guardrails

- **Workers Free Tier**: No `waitUntil`, no Node-only APIs in `src/`, no heavy XML libraries. Feed fetching uses `AbortSignal.timeout(8000)`, caps full reads & JSON Feeds at 512 KiB (`MAX_FEED_BYTES`), and stream-parses oversized RSS/Atom feeds up to 20 items / 4 MiB (`MAX_XML_STREAM_BYTES`) before cancelling the stream.
- **SSRF & Link Safety**: Reject non-`http:`/`https:` URLs, `localhost`, `.local`, and private IP literals (`127.*`, `10.*`, `192.168.*`, `172.16-31.*`, `169.254.*`, `::1`, `0.0.0.0`).
- **Bounded Storage**: Keep at most 20 parsed items per fetch and prune D1 to at most 30 items per source (`UNIQUE (source_id, guid)`).
- **Queue & Cron**: Cron only enqueues enabled sources (max 50 per batch) into `friend-circle:fetch-feed`; each queue message refreshes a single source.
- **Styling**: Pure `.less` consuming global `var(--rin-*)` tokens. Never use `@import "@openrin/ui/styles/*.less"`, Tailwind, or `border-left*` / `border-inline-start*`.
- **i18n**: Keep all 4 locales (`en`, `zh-CN`, `zh-TW`, `ja`) in strict key parity inside `src/i18n/`.
- **Docs**: Keep `docs/zh_CN/index.md` (`# 友链朋友圈`) and `docs/en_US/index.md` (`# Friend Circle`) concise and aligned with `rin.plugin.json`.
- **Files**: Target `< 300` lines per file, `strict: true`, zero `any`, zero hand-written `<svg>`.
