/** @jsxImportSource @openrin/jsx */
import type { SsrNode } from "@openrin/jsx";
import { Avatar, Column, Container, Icon, Row, Surface, Text } from "@openrin/ui/ssr";
import { ExternalLink, Shuffle } from "lucide";
import { getCircleCopy } from "../i18n/public.ts";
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

function buildCircleHref(page: number, sourceId: number | null): string {
  const params = new URLSearchParams();
  if (sourceId && sourceId > 0) params.set("source", String(sourceId));
  if (page > 1) params.set("page", String(page));
  const qs = params.toString();
  return qs ? `/circle?${qs}` : "/circle";
}

function formatTemplate(tpl: string, vars: Record<string, string | number>): string {
  return tpl.replace(/\{(\w+)\}/g, (_, key: string) => String(vars[key] ?? ""));
}

export function renderCircleContent(data: CirclePageData, locale: string): SsrNode {
  const copy = getCircleCopy(locale);
  const totalPages = Math.max(1, Math.ceil(data.total / Math.max(1, data.pageSize)));

  return (
    <Container size="md">
      <Column gap={5} class="rin-circle-page">
        <Row align="center" justify="between" gap={4} wrap class="rin-circle-header">
          <Column gap={1} class="rin-circle-heading">
            <Text as="h1" size="xl" weight="bold">
              {copy.title}
            </Text>
            <Row gap={2} align="center" wrap class="rin-circle-stats">
              <Text size="xs" tone="muted">
                {formatTemplate(copy.statsSources, { count: data.enabledSourceCount })}
              </Text>
              <Text size="xs" tone="muted" aria-hidden="true">
                ·
              </Text>
              <Text size="xs" tone="muted">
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
          <nav aria-label={copy.title} class="rin-circle-filters">
            <Row gap={2} wrap align="center">
              <a
                href={buildCircleHref(1, null)}
                class="rin-circle-chip"
                data-active={data.sourceId === null ? "true" : undefined}
              >
                {copy.allSources}
              </a>
              {data.sources.map((src) => (
                <a
                  key={src.id}
                  href={buildCircleHref(1, src.id)}
                  class="rin-circle-chip"
                  data-active={data.sourceId === src.id ? "true" : undefined}
                >
                  {src.name}
                </a>
              ))}
            </Row>
          </nav>
        ) : null}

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

        {totalPages > 1 ? (
          <nav aria-label="Pagination" class="rin-circle-pagination">
            <Row gap={3} align="center" justify="center">
              {data.page > 1 ? (
                <a
                  href={buildCircleHref(data.page - 1, data.sourceId)}
                  rel="prev"
                  class="rin-circle-page-link"
                >
                  {copy.prevPage}
                </a>
              ) : null}
              <Text size="xs" tone="muted">
                {formatTemplate(copy.pageInfo, { page: data.page, totalPages })}
              </Text>
              {data.page < totalPages ? (
                <a
                  href={buildCircleHref(data.page + 1, data.sourceId)}
                  rel="next"
                  class="rin-circle-page-link"
                >
                  {copy.nextPage}
                </a>
              ) : null}
            </Row>
          </nav>
        ) : null}
      </Column>
    </Container>
  );
}
