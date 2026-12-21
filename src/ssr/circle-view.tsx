/** @jsxImportSource @openrin/jsx */
import type { SsrNode } from "@openrin/jsx";
import { Column, Container, Icon, Row, Surface, Text } from "@openrin/ui/ssr";
import { ArrowRight, Shuffle } from "lucide";
import { getCircleCopy } from "../i18n/public.ts";
import { buildChannelHref, getLocalePrefix } from "../lib/paths.ts";
import {
  DEFAULT_CHANNEL_ROUTE_PATH,
  DEFAULT_CHANNEL_SLUG,
  type FriendCircleChannelLayout,
  type FriendCircleItemDTO,
  type FriendCircleShowcaseChannelEntry,
} from "../lib/types.ts";
import { renderCircleItems } from "./circle-cards.tsx";

export interface CircleFilterSource {
  id: number;
  name: string;
  avatarUrl: string;
  itemCount: number;
  pinned?: boolean;
}

export interface CircleChannelViewMeta {
  id: number;
  slug: string;
  routePath: string;
  title: string;
  layout: FriendCircleChannelLayout;
  columns: 1 | 2 | 3;
  hasCustomTemplate: boolean;
}

export interface CirclePageData {
  channel: CircleChannelViewMeta;
  items: FriendCircleItemDTO[];
  total: number;
  page: number;
  pageSize: number;
  sourceId: number | null;
  sources: CircleFilterSource[];
  enabledSourceCount: number;
  totalAllItems: number;
  customCardHtmlMap?: Record<number, string>;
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
  const channel = data.channel ?? {
    id: 1,
    slug: DEFAULT_CHANNEL_SLUG,
    routePath: DEFAULT_CHANNEL_ROUTE_PATH,
    title: copy.title,
    layout: "article" as const,
    columns: 1 as const,
    hasCustomTemplate: false,
  };
  const totalPages = Math.max(1, Math.ceil(data.total / Math.max(1, data.pageSize)));
  const localePrefix = getLocalePrefix(locale, defaultLocale, channel.routePath);
  const displayTitle =
    channel.slug === DEFAULT_CHANNEL_SLUG && channel.title === "友链朋友圈"
      ? copy.title
      : channel.title;
  const randomHref =
    channel.routePath === DEFAULT_CHANNEL_ROUTE_PATH
      ? "/circle/random"
      : `${channel.routePath}/random`;

  return (
    <Container size={channel.layout === "product" && channel.columns >= 2 ? "lg" : "md"}>
      <div
        data-fc-root="true"
        data-fc-channel-slug={channel.slug}
        data-fc-route-path={channel.routePath}
        data-fc-layout={channel.layout}
        data-fc-columns={String(channel.columns)}
        data-fc-custom-template={channel.hasCustomTemplate ? "true" : undefined}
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
        data-fc-pinned-label={copy.pinnedBadge}
        data-fc-detail-label={copy.openDetail}
      >
        <Column gap={5} class="rin-circle-page">
          <Row align="center" justify="between" gap={4} wrap class="rin-circle-header">
            <Column gap={1} class="rin-circle-heading">
              <Text as="h1" size="xl" weight="bold">
                {displayTitle}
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
            <a href={randomHref} class="rin-circle-random-btn" rel="nofollow">
              <Icon icon={Shuffle} size={14} />
              <span>{copy.randomNeighbor}</span>
            </a>
          </Row>

          {data.sources.length > 0 ? (
            <nav aria-label={displayTitle} class="rin-circle-filters" data-fc-filters="true">
              <Row gap={2} wrap align="center">
                <a
                  href={buildChannelHref(channel.routePath, 1, null, locale, defaultLocale)}
                  class="rin-circle-chip"
                  data-fc-source-id=""
                  data-active={data.sourceId === null ? "true" : undefined}
                >
                  {copy.allSources}
                </a>
                {data.sources.map((src) => (
                  <a
                    key={src.id}
                    href={buildChannelHref(channel.routePath, 1, src.id, locale, defaultLocale)}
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
              renderCircleItems({
                items: data.items,
                layout: channel.layout,
                columns: channel.columns,
                pinnedLabel: copy.pinnedBadge,
                openDetailLabel: copy.openDetail,
                customCardHtmlMap: data.customCardHtmlMap,
              })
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
                    href={buildChannelHref(
                      channel.routePath,
                      data.page - 1,
                      data.sourceId,
                      locale,
                      defaultLocale,
                    )}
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
                    href={buildChannelHref(
                      channel.routePath,
                      data.page + 1,
                      data.sourceId,
                      locale,
                      defaultLocale,
                    )}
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

export function renderShowcaseSlotContent(
  channels: readonly FriendCircleShowcaseChannelEntry[],
  locale: string,
  renderIsland: (opts: {
    name: string;
    props: Record<string, unknown>;
    hydrate?: "load" | "idle" | "visible";
  }) => unknown,
): SsrNode {
  const copy = getCircleCopy(locale);
  return (
    <Column gap={6} class="rin-circle-showcase-slots">
      {channels.map((ch) => (
        <section
          key={ch.slug}
          class="rin-circle-showcase-slot"
          data-fc-root="true"
          data-fc-slot-channel={ch.slug}
          data-fc-channel-slug={ch.slug}
          data-fc-route-path={ch.routePath}
          data-fc-layout={ch.layout}
          data-fc-columns={String(ch.columns)}
          data-fc-page="1"
          data-fc-page-size="6"
          data-fc-empty-title={copy.emptyTitle}
          data-fc-empty-desc={copy.emptyDesc}
          data-fc-pinned-label={copy.pinnedBadge}
          data-fc-detail-label={copy.openDetail}
        >
          <Column gap={3}>
            <Row align="center" justify="between" gap={3} class="rin-circle-slot-header">
              <Text as="h2" size="lg" weight="bold">
                {ch.title}
              </Text>
              <a href={ch.routePath} class="rin-circle-slot-more">
                <span>{copy.viewAll}</span>
                <Icon icon={ArrowRight} size={13} />
              </a>
            </Row>
            <div data-fc-list="true" />
            {
              renderIsland({
                name: "friend-circle:circle",
                hydrate: "visible",
                props: {
                  channelSlug: ch.slug,
                  routePath: ch.routePath,
                  layout: ch.layout,
                  columns: ch.columns,
                  embedded: true,
                  pageSize: 6,
                },
              }) as SsrNode
            }
          </Column>
        </section>
      ))}
    </Column>
  );
}
