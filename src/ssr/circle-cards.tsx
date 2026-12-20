/** @jsxImportSource @openrin/jsx */
import { raw, type SsrNode } from "@openrin/jsx";
import { Avatar, Column, Icon, Row, Surface } from "@openrin/ui/ssr";
import { ExternalLink, Pin } from "lucide";
import type { FriendCircleChannelLayout, FriendCircleItemDTO } from "../lib/types.ts";
import { sanitizeHttpUrl } from "../lib/url-guard.ts";
import { PlatformIcon } from "./platform-icon.tsx";

function formatDate(iso: string): string {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return iso.slice(0, 10);
  return new Date(ms).toISOString().slice(0, 10);
}

export interface RenderCardsOptions {
  items: readonly FriendCircleItemDTO[];
  layout: FriendCircleChannelLayout;
  columns: 1 | 2 | 3;
  pinnedLabel: string;
  openDetailLabel: string;
  customCardHtmlMap?: Readonly<Record<number, string>>;
}

function renderCustomCard(item: FriendCircleItemDTO, html: string): SsrNode {
  return (
    <Surface
      key={item.id}
      as="article"
      variant="bordered"
      padding="md"
      class="rin-circle-card rin-circle-card-custom"
    >
      {raw(html)}
    </Surface>
  );
}

function renderPinnedTag(pinned: boolean | undefined, label: string): SsrNode | null {
  if (!pinned) return null;
  return (
    <span class="rin-circle-pinned-badge">
      <Icon icon={Pin} size={11} />
      <span>{label}</span>
    </span>
  );
}

function renderArticleCard(item: FriendCircleItemDTO, pinnedLabel: string): SsrNode {
  const safeLink = sanitizeHttpUrl(item.link) ?? "#";
  const safeSite = sanitizeHttpUrl(item.sourceSiteUrl) ?? safeLink;
  const safeAvatar = item.sourceAvatarUrl ? sanitizeHttpUrl(item.sourceAvatarUrl) : null;

  return (
    <Surface key={item.id} as="article" variant="bordered" padding="md" class="rin-circle-card">
      <Column gap={2}>
        <Row align="center" justify="between" gap={3} class="rin-circle-card-meta">
          <a href={safeSite} target="_blank" rel="noopener noreferrer" class="rin-circle-source">
            <Avatar src={safeAvatar} name={item.sourceName} alt={item.sourceName} size="sm" />
            <span class="rin-circle-source-name">{item.sourceName}</span>
            {renderPinnedTag(item.sourcePinned, pinnedLabel)}
          </a>
          <time datetime={item.publishedAt} class="rin-circle-date">
            {formatDate(item.publishedAt)}
          </time>
        </Row>

        <a
          href={safeLink}
          target="_blank"
          rel="noopener noreferrer"
          class="rin-circle-title-link"
        >
          <span class="rin-circle-title">{item.title}</span>
          <Icon icon={ExternalLink} size={13} class="rin-circle-ext-icon" />
        </a>

        {item.summary ? <p class="rin-circle-summary">{item.summary}</p> : null}
      </Column>
    </Surface>
  );
}

function renderProductCard(
  item: FriendCircleItemDTO,
  pinnedLabel: string,
  openDetailLabel: string,
): SsrNode {
  const safeLink = sanitizeHttpUrl(item.link) ?? "#";
  const safeSite = sanitizeHttpUrl(item.sourceSiteUrl) ?? safeLink;
  const rawIcon = item.meta?.icon || item.sourceAvatarUrl;
  const safeIcon = rawIcon ? sanitizeHttpUrl(rawIcon) : null;
  const tagline = item.meta?.tagline || item.summary || "";
  const version = item.meta?.version ?? "";
  const platforms = (item.meta?.platforms ?? []).filter((p) => sanitizeHttpUrl(p.url) !== null);

  return (
    <Surface
      key={item.id}
      as="article"
      variant="bordered"
      padding="md"
      class="rin-circle-card rin-circle-product-card"
    >
      <Column gap={3} class="rin-circle-product-inner">
        <Row align="start" gap={3} class="rin-circle-product-head">
          <a
            href={safeLink}
            target="_blank"
            rel="noopener noreferrer"
            class="rin-circle-product-icon-wrap"
            tabindex="-1"
            aria-hidden="true"
          >
            {safeIcon ? (
              <img src={safeIcon} alt="" loading="lazy" class="rin-circle-product-icon" />
            ) : (
              <Avatar src={null} name={item.title} alt={item.title} size="md" />
            )}
          </a>
          <Column gap={1} class="rin-circle-product-title-col">
            <Row align="center" gap={2} wrap class="rin-circle-product-title-row">
              <a
                href={safeLink}
                target="_blank"
                rel="noopener noreferrer"
                class="rin-circle-product-title"
              >
                {item.title}
              </a>
              {version ? <span class="rin-circle-version-pill">{version}</span> : null}
              {renderPinnedTag(item.sourcePinned, pinnedLabel)}
            </Row>
            <Row align="center" gap={2} class="rin-circle-product-submeta">
              <a
                href={safeSite}
                target="_blank"
                rel="noopener noreferrer"
                class="rin-circle-product-source"
              >
                {item.sourceName}
              </a>
              <span aria-hidden="true" class="rin-circle-dot">
                ·
              </span>
              <time datetime={item.publishedAt} class="rin-circle-date">
                {formatDate(item.publishedAt)}
              </time>
            </Row>
          </Column>
        </Row>

        {tagline ? <p class="rin-circle-product-tagline">{tagline}</p> : null}

        <Row align="center" justify="between" gap={2} wrap class="rin-circle-product-footer">
          {platforms.length > 0 ? (
            <div class="rin-circle-platforms">
              {platforms.map((p, idx) => {
                const safePlatformUrl = sanitizeHttpUrl(p.url) ?? "#";
                return (
                  <a
                    key={`${p.os}-${idx}`}
                    href={safePlatformUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    class="rin-circle-platform-pill"
                    data-os={p.os}
                  >
                    <PlatformIcon os={p.os} size={13} />
                    <span>{p.label}</span>
                  </a>
                );
              })}
            </div>
          ) : (
            <span />
          )}
          <a
            href={safeLink}
            target="_blank"
            rel="noopener noreferrer"
            class="rin-circle-detail-link"
          >
            <span>{openDetailLabel}</span>
            <Icon icon={ExternalLink} size={12} />
          </a>
        </Row>
      </Column>
    </Surface>
  );
}

function renderCompactRow(item: FriendCircleItemDTO, pinnedLabel: string): SsrNode {
  const safeLink = sanitizeHttpUrl(item.link) ?? "#";
  const safeAvatar = item.sourceAvatarUrl ? sanitizeHttpUrl(item.sourceAvatarUrl) : null;

  return (
    <article key={item.id} class="rin-circle-compact-row">
      <a href={safeLink} target="_blank" rel="noopener noreferrer" class="rin-circle-compact-main">
        <Avatar src={safeAvatar} name={item.sourceName} alt={item.sourceName} size="sm" />
        <span class="rin-circle-compact-title">{item.title}</span>
        {item.meta?.version ? (
          <span class="rin-circle-version-pill">{item.meta.version}</span>
        ) : null}
        {renderPinnedTag(item.sourcePinned, pinnedLabel)}
      </a>
      <Row align="center" gap={2} class="rin-circle-compact-meta">
        <span class="rin-circle-compact-source">{item.sourceName}</span>
        <time datetime={item.publishedAt} class="rin-circle-date">
          {formatDate(item.publishedAt)}
        </time>
      </Row>
    </article>
  );
}

export function renderCircleItems(opts: RenderCardsOptions): SsrNode {
  const { items, layout, columns, pinnedLabel, openDetailLabel, customCardHtmlMap } = opts;
  const hasCustom = customCardHtmlMap !== undefined && Object.keys(customCardHtmlMap).length > 0;

  if (hasCustom) {
    return (
      <div class="rin-circle-grid" data-layout={layout} data-columns={String(columns)}>
        {items.map((item) =>
          renderCustomCard(item, customCardHtmlMap[item.id] ?? ""),
        )}
      </div>
    );
  }

  if (layout === "compact") {
    return (
      <Surface variant="bordered" padding="none" class="rin-circle-compact-list">
        {items.map((item) => renderCompactRow(item, pinnedLabel))}
      </Surface>
    );
  }

  if (layout === "product") {
    return (
      <div class="rin-circle-grid" data-layout="product" data-columns={String(columns)}>
        {items.map((item) => renderProductCard(item, pinnedLabel, openDetailLabel))}
      </div>
    );
  }

  return (
    <Column gap={3} class="rin-circle-list">
      {items.map((item) => renderArticleCard(item, pinnedLabel))}
    </Column>
  );
}
