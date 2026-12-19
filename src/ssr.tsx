/** @jsxImportSource @openrin/jsx */
import type { RinD1Database } from "@openrin/contracts";
import type { SsrNode } from "@openrin/jsx";
import { defineSsrPlugin, type SsrPageDefinition } from "@openrin/plugin-kernel/ssr";
import type { RinTheme, ThemeSiteViewModel } from "@openrin/theme-sdk";
import {
  getCircleCopy,
  getCircleNavLabel,
  registerFriendCirclePublicI18n,
} from "./i18n/public.ts";
import { buildMirrorPathsForLocales, matchCirclePath } from "./lib/paths.ts";
import {
  FRIEND_CIRCLE_PLUGIN_ID,
  MAX_MIRROR_PAGES,
  PUBLIC_PAGE_SIZE,
} from "./lib/types.ts";
import { ensureFriendCircleTables } from "./migrations.ts";
import {
  countEnabledPublicItems,
  listEnabledSourcesForFilter,
  listPublicItems,
  pickRandomItemUrl,
} from "./server/repository.ts";
import { type CirclePageData, renderCircleContent } from "./ssr/circle-view.tsx";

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
  await ensureFriendCircleTables(ctx.db);
  const total = await countEnabledPublicItems(ctx.db);
  const totalPages = Math.min(
    MAX_MIRROR_PAGES,
    Math.max(1, Math.ceil(total / Math.max(1, PUBLIC_PAGE_SIZE))),
  );
  return buildMirrorPathsForLocales(totalPages, ctx.locales, ctx.defaultLocale ?? "zh-CN");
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
          return {
            id: "friend-circle",
            label: getCircleNavLabel(locale),
            labelKey: "nav.friendCircle",
            path: "/circle",
            activePatterns: [/^\/circle(?:\/.*)?$/],
          };
        },
        { order: 35 },
      ),
    );

    ctx.onDispose(
      ssr.addPage<null>({
        id: "friend-circle-random",
        priority: 10,
        match: (path) => (path === "/circle/random" ? {} : null),
        async load({ db }) {
          await ensureFriendCircleTables(db);
          const target = (await pickRandomItemUrl(db)) ?? "/circle";
          return {
            data: null,
            rawResponse: {
              body: "",
              contentType: "text/plain; charset=utf-8",
              status: 302,
              cacheControl: "no-store",
              headers: { Location: target },
            },
          };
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
      match: matchCirclePath,
      async load({ db, url, preloadedSite }, params) {
        await ensureFriendCircleTables(db);
        const page = resolveRequestedPage(url, params);
        const rawSource = url.searchParams.get("source");
        const parsedSource = rawSource ? Number(rawSource) : null;
        const sourceId =
          parsedSource !== null && Number.isInteger(parsedSource) && parsedSource > 0
            ? parsedSource
            : null;

        const [feed, sources] = await Promise.all([
          listPublicItems(db, { page, pageSize: PUBLIC_PAGE_SIZE, sourceId }),
          listEnabledSourcesForFilter(db),
        ]);

        return {
          data: {
            items: feed.items,
            total: feed.total,
            page: feed.page,
            pageSize: feed.pageSize,
            sourceId,
            sources,
            enabledSourceCount: feed.enabledSourceCount,
            totalAllItems: feed.totalAllItems,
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
        const islandNode = renderIsland({
          name: "friend-circle:circle",
          hydrate: "idle",
          props: {
            page: pageData.page,
            pageSize: pageData.pageSize,
            sourceId: pageData.sourceId,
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
              title={copy.title}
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
