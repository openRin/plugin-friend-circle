/** @jsxImportSource @openrin/jsx */
import type { RinD1Database } from "@openrin/contracts";
import type { SsrNode } from "@openrin/jsx";
import { defineSsrPlugin, type SsrPageDefinition } from "@openrin/plugin-kernel/ssr";
import type { RinTheme, ThemeSiteViewModel } from "@openrin/theme-sdk";
import { getCircleCopy, getCircleNavLabel, registerFriendCirclePublicI18n } from "./i18n/public.ts";
import { renderSafeCardTemplate } from "./lib/card-template.ts";
import {
  buildMirrorPathsForChannelLocales,
  matchAnyChannelPath,
  matchAnyChannelRandomPath,
} from "./lib/paths.ts";
import {
  DEFAULT_CHANNEL_ROUTE_PATH,
  DEFAULT_CHANNEL_SLUG,
  FRIEND_CIRCLE_PLUGIN_ID,
  MAX_MIRROR_PAGES,
  PUBLIC_PAGE_SIZE,
} from "./lib/types.ts";
import { readWithFriendCircleSchemaFallback } from "./migrations.ts";
import {
  countEnabledPublicItems,
  getChannelByRoutePath,
  listEnabledPublicChannels,
  listEnabledSourcesForFilter,
  listPublicChannelItems,
  pickRandomItemUrl,
} from "./server/repository.ts";
import {
  type CirclePageData,
  renderCircleContent,
  renderShowcaseSlotContent,
} from "./ssr/circle-view.tsx";
import {
  createEmptyCircleFallback,
  createRandomRedirectResponse,
  isRouteAllowedByHint,
  readRouteMap,
  readShowcaseChannels,
} from "./ssr/route-hints.ts";

registerFriendCirclePublicI18n();

export interface MirrorPathsContext {
  readonly db: RinD1Database;
  readonly locales?: readonly string[];
  readonly defaultLocale?: string;
}

export type MirrorableSsrPageDefinition<TData> = SsrPageDefinition<TData> & {
  readonly pluginId?: string;
  readonly mirrorPaths?: (ctx: MirrorPathsContext) => Promise<string[]>;
};

export async function buildCircleMirrorPaths(ctx: MirrorPathsContext): Promise<string[]> {
  const channelCounts = await readWithFriendCircleSchemaFallback(ctx.db, async () => {
    const channels = await listEnabledPublicChannels(ctx.db);
    return Promise.all(
      channels.map(async (ch) => ({
        routePath: ch.routePath,
        total: await countEnabledPublicItems(ctx.db, ch.id),
      })),
    );
  }, []);
  const paths = new Set<string>();
  const defaultLocale = ctx.defaultLocale ?? "zh-CN";

  for (const ch of channelCounts) {
    const totalPages = Math.min(
      MAX_MIRROR_PAGES,
      Math.max(1, Math.ceil(ch.total / Math.max(1, PUBLIC_PAGE_SIZE))),
    );
    for (const p of buildMirrorPathsForChannelLocales(
      ch.routePath,
      totalPages,
      ctx.locales,
      defaultLocale,
    )) {
      paths.add(p);
    }
  }
  return [...paths];
}

function resolveRequestedPage(url: URL, params: Record<string, string>): number {
  const paramPage = Number(params.page);
  if (Number.isSafeInteger(paramPage) && paramPage > 1) return paramPage;
  const queryPage = Number(url.searchParams.get("page") ?? "1");
  return Number.isSafeInteger(queryPage) && queryPage > 0 ? queryPage : 1;
}

export const friendCircleSsrPlugin = defineSsrPlugin({
  id: FRIEND_CIRCLE_PLUGIN_ID,
  inject: { required: ["ssr"] },
  apply(ctx) {
    const ssr = ctx.require("ssr");

    ctx.onDispose(
      ssr.addNavItem(
        (site) => {
          const s = site as unknown as ThemeSiteViewModel;
          const locale = typeof s.locale === "string" ? s.locale : "zh-CN";
          const routeMap = readRouteMap(site, undefined);
          if (routeMap && !Object.hasOwn(routeMap, DEFAULT_CHANNEL_ROUTE_PATH)) {
            return null;
          }
          return {
            id: "friend-circle",
            label: getCircleNavLabel(locale),
            labelKey: "nav.friendCircle",
            path: DEFAULT_CHANNEL_ROUTE_PATH,
            activePatterns: [/^\/circle(?:\/.*)?$/],
          };
        },
        { order: 35 },
      ),
    );

    if (typeof ssr.addSlot === "function") {
      ctx.onDispose(
        ssr.addSlot("showcase:after-content", (slotCtx) => {
          const channels = readShowcaseChannels(slotCtx.site);
          if (channels.length === 0) return null;
          const locale = typeof slotCtx.site.locale === "string" ? slotCtx.site.locale : "zh-CN";
          return {
            node: renderShowcaseSlotContent(channels, locale, slotCtx.renderIsland),
          };
        }),
      );
    }

    ctx.onDispose(
      ssr.addPage<null>({
        id: "friend-circle-random",
        priority: 10,
        match: matchAnyChannelRandomPath,
        async load({ db, preloadedSite, site }, params) {
          const routePath = params.routePath || DEFAULT_CHANNEL_ROUTE_PATH;
          if (!isRouteAllowedByHint(routePath, preloadedSite, site)) return null;
          return readWithFriendCircleSchemaFallback(
            db,
            async () => {
              const channel = await getChannelByRoutePath(db, routePath);
              if (!channel?.enabled) return null;
              const target =
                (await pickRandomItemUrl(db, undefined, channel.id)) ?? channel.routePath;
              return createRandomRedirectResponse(target);
            },
            routePath === DEFAULT_CHANNEL_ROUTE_PATH
              ? createRandomRedirectResponse(routePath)
              : null,
          );
        },
        render() {
          return null;
        },
      }),
    );

    const circlePageDef: MirrorableSsrPageDefinition<CirclePageData> = {
      id: "friend-circle",
      pluginId: FRIEND_CIRCLE_PLUGIN_ID,
      mirrorPaths: buildCircleMirrorPaths,
      match: matchAnyChannelPath,
      async load({ db, url, preloadedSite, site }, params) {
        const routePath = params.routePath || DEFAULT_CHANNEL_ROUTE_PATH;
        // Zero-D1-query fast rejection when routeMap is present in site hint.
        if (!isRouteAllowedByHint(routePath, preloadedSite, site)) return null;

        const page = resolveRequestedPage(url, params);
        const rawSource = url.searchParams.get("source");
        const parsedSource = rawSource ? Number(rawSource) : null;
        const sourceId =
          parsedSource !== null && Number.isInteger(parsedSource) && parsedSource > 0
            ? parsedSource
            : null;

        const loaded = await readWithFriendCircleSchemaFallback(
          db,
          async () => {
            const channel = await getChannelByRoutePath(db, routePath);
            if (!channel?.enabled) return null;
            const [feed, sources] = await Promise.all([
              listPublicChannelItems(db, channel.id, {
                page,
                pageSize: PUBLIC_PAGE_SIZE,
                sourceId,
              }),
              listEnabledSourcesForFilter(db, channel.id),
            ]);
            return { channel, feed, sources };
          },
          routePath === DEFAULT_CHANNEL_ROUTE_PATH ? createEmptyCircleFallback(page) : null,
        );
        if (!loaded) return null;
        const { channel, feed, sources } = loaded;

        const customTemplate = channel.cardTemplate.trim();
        let customCardHtmlMap: Record<number, string> | undefined;
        if (customTemplate) {
          customCardHtmlMap = {};
          for (const item of feed.items) {
            customCardHtmlMap[item.id] = await renderSafeCardTemplate(customTemplate, item);
          }
        }

        return {
          data: {
            channel: {
              id: channel.id,
              slug: channel.slug,
              routePath: channel.routePath,
              title: channel.title,
              layout: channel.layout,
              columns: channel.columns,
              hasCustomTemplate: customTemplate.length > 0,
            },
            items: feed.items,
            total: feed.total,
            page: feed.page,
            pageSize: feed.pageSize,
            sourceId,
            sources,
            enabledSourceCount: feed.enabledSourceCount,
            totalAllItems: feed.totalAllItems,
            customCardHtmlMap,
          },
          site: preloadedSite,
        };
      },
      render({ data, theme, site, render, slots, renderIsland }) {
        const t = theme as unknown as RinTheme;
        const s = site as unknown as ThemeSiteViewModel & { defaultLocale?: string };
        const pageData = data as CirclePageData;
        const locale = typeof s.locale === "string" ? s.locale : "zh-CN";
        const defaultLocale = typeof s.defaultLocale === "string" ? s.defaultLocale : locale;
        const copy = getCircleCopy(locale);
        const pageTitle =
          pageData.channel.slug === DEFAULT_CHANNEL_SLUG && pageData.channel.title === "友链朋友圈"
            ? copy.title
            : pageData.channel.title;

        const islandNode = renderIsland({
          name: "friend-circle:circle",
          hydrate: "idle",
          props: {
            page: pageData.page,
            pageSize: pageData.pageSize,
            sourceId: pageData.sourceId,
            channelSlug: pageData.channel.slug,
            routePath: pageData.channel.routePath,
            layout: pageData.channel.layout,
            columns: pageData.channel.columns,
          },
        }) as SsrNode;
        const content = renderCircleContent(pageData, locale, islandNode, defaultLocale);

        if (t.Layout) {
          const Layout = t.Layout;
          return (
            <Layout
              site={s}
              render={render as never}
              headerActions={slots.headerActions as never}
              title={pageTitle}
            >
              {content as SsrNode}
            </Layout>
          );
        }
        return content;
      },
    };

    ctx.onDispose(ssr.addPage<CirclePageData>(circlePageDef));
  },
});

export default friendCircleSsrPlugin;
