/** @jsxImportSource @openrin/jsx */
import type { SsrNode } from "@openrin/jsx";
import { Avatar, Column, Container, Icon, Row, Surface, Text } from "@openrin/ui/ssr";
import { ExternalLink, Shuffle } from "lucide";
import { getCircleCopy } from "../i18n/public.ts";
import { buildCircleHref, getLocalePrefix } from "../lib/paths.ts";
import type { FriendCircleItemDTO } from "../lib/types.ts";
import { sanitizeHttpUrl } from "../lib/url-guard.ts";

export interface CircleFilterSource {
  id: number;
  name: string;
  avatarUrl: string;
  itemCount: number;
}

export interface CirclePageData {
  items: FriendCircleItemDTO[];
  total: number;
  page: number;
  pageSize: number;
  sourceId: number | null;
  sources: CircleFilterSource[];
  enabledSourceCount: number;
  totalAllItems: number;
}

function formatDate(iso: string): string {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return iso.slice(0, 10);
  return new Date(ms).toISOString().slice(0, 10);
}

function formatTemplate(tpl: string, vars: Record<string, string | number>): string {
  return tpl.replace(/\{(\w+)\}/g, (_, key: string) => String(vars[key] ?? ""));
}

export function renderCircleContent(
  data: CirclePageData,
  locale: string,
  islandNode?: SsrNode,
  defaultLocale?: string,
): SsrNode {
  const copy = getCircleCopy(locale);
  const totalPages = Math.max(1, Math.ceil(data.total / Math.max(1, data.pageSize)));
  const localePrefix = getLocalePrefix(locale, defaultLocale);

  return (
    <Container size="md">
      <div
        data-fc-root="true"
        data-fc-page={String(data.page)}
        data-fc-page-size={String(data.pageSize)}
        data-fc-total={String(data.total)}
        data-fc-source={data.sourceId ? String(data.sourceId) : ""}
        data-fc-locale-prefix={localePrefix}
        data-fc-prev-label={copy.prevPage}
        data-fc-next-label={copy.nextPage}
        data-fc-page-info={copy.pageInfo}
        data-fc-empty-title={copy.emptyTitle}
        data-fc-empty-desc={copy.emptyDesc}
      >
        <Column gap={5} class="rin-circle-page">
          <Row align="center" justify="between" gap={4} wrap class="rin-circle-header">
            <Column gap={1} class="rin-circle-heading">
              <Text as="h1" size="xl" weight="bold">
                {copy.title}
              </Text>
              <Row gap={2} align="center" wrap class="rin-circle-stats">
                <Text size="xs" tone="muted" data-fc-count="sources">
                  {formatTemplate(copy.statsSources, { count: data.enabledSourceCount })}
                </Text>
                <Text size="xs" tone="muted" aria-hidden="true">
                  ·
                </Text>
                <Text size="xs" tone="muted" data-fc-count="posts">
                  {formatTemplate(copy.statsPosts, { count: data.totalAllItems })}
                </Text>
              </Row>
            </Column>
            <a href="/circle/random" class="rin-circle-random-btn" rel="nofollow">
              <Icon icon={Shuffle} size={14} />
              <span>{copy.randomNeighbor}</span>
            </a>
          </Row>

          {data.sources.length > 0 ? (
            <nav aria-label={copy.title} class="rin-circle-filters" data-fc-filters="true">
              <Row gap={2} wrap align="center">
                <a
                  href={buildCircleHref(1, null, locale, defaultLocale)}
                  class="rin-circle-chip"
                  data-fc-source-id=""
                  data-active={data.sourceId === null ? "true" : undefined}
                >
                  {copy.allSources}
                </a>
                {data.sources.map((src) => (
                  <a
                    key={src.id}
                    href={buildCircleHref(1, src.id, locale, defaultLocale)}
                    class="rin-circle-chip"
                    data-fc-source-id={String(src.id)}
                    data-active={data.sourceId === src.id ? "true" : undefined}
                  >
                    {src.name}
                  </a>
                ))}
              </Row>
            </nav>
          ) : null}

          <div data-fc-list="true">
            {data.items.length === 0 ? (
              <Surface variant="bordered" padding="lg" class="rin-circle-empty">
                <Column gap={2} align="center">
                  <Text size="md" weight="medium">
                    {copy.emptyTitle}
                  </Text>
                  <Text size="sm" tone="muted">
                    {copy.emptyDesc}
                  </Text>
                </Column>
              </Surface>
            ) : (
              <Column gap={3} class="rin-circle-list">
                {data.items.map((item) => {
                  const safeLink = sanitizeHttpUrl(item.link) ?? "#";
                  const safeSite = sanitizeHttpUrl(item.sourceSiteUrl) ?? safeLink;
                  const safeAvatar = item.sourceAvatarUrl
                    ? sanitizeHttpUrl(item.sourceAvatarUrl)
                    : null;
                  return (
                    <Surface
                      key={item.id}
                      as="article"
                      variant="bordered"
                      padding="md"
                      class="rin-circle-card"
                    >
                      <Column gap={2}>
                        <Row align="center" justify="between" gap={3} class="rin-circle-card-meta">
                          <a
                            href={safeSite}
                            target="_blank"
                            rel="noopener noreferrer"
                            class="rin-circle-source"
                          >
                            <Avatar
                              src={safeAvatar}
                              name={item.sourceName}
                              alt={item.sourceName}
                              size="sm"
                            />
                            <span class="rin-circle-source-name">{item.sourceName}</span>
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
                })}
              </Column>
            )}
          </div>

          <nav
            aria-label="Pagination"
            class="rin-circle-pagination"
            data-fc-pagination="true"
            hidden={totalPages <= 1 ? true : undefined}
          >
            {totalPages > 1 ? (
              <div class="rin-circle-pagination-bar">
                {data.page > 1 ? (
                  <a
                    href={buildCircleHref(data.page - 1, data.sourceId, locale, defaultLocale)}
                    rel="prev"
                    class="rin-circle-page-link rin-circle-page-prev"
                    data-fc-page={String(data.page - 1)}
                  >
                    {copy.prevPage}
                  </a>
                ) : null}
                <Text size="xs" tone="muted" class="rin-circle-page-info">
                  {formatTemplate(copy.pageInfo, { page: data.page, totalPages })}
                </Text>
                {data.page < totalPages ? (
                  <a
                    href={buildCircleHref(data.page + 1, data.sourceId, locale, defaultLocale)}
                    rel="next"
                    class="rin-circle-page-link rin-circle-page-next"
                    data-fc-page={String(data.page + 1)}
                  >
                    {copy.nextPage}
                  </a>
                ) : null}
              </div>
            ) : null}
          </nav>

          {islandNode ?? null}
        </Column>
      </div>
    </Container>
  );
}
