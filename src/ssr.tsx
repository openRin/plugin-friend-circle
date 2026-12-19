/** @jsxImportSource @openrin/jsx */
import type { SsrNode } from "@openrin/jsx";
import { defineSsrPlugin } from "@openrin/plugin-kernel/ssr";
import type { RinTheme, ThemeSiteViewModel } from "@openrin/theme-sdk";
import {
  getCircleCopy,
  getCircleNavLabel,
  registerFriendCirclePublicI18n,
} from "./i18n/public.ts";
import { FRIEND_CIRCLE_PLUGIN_ID, PUBLIC_PAGE_SIZE } from "./lib/types.ts";
import { ensureFriendCircleTables } from "./migrations.ts";
import {
  listEnabledSourcesForFilter,
  listPublicItems,
  pickRandomItemUrl,
} from "./server/repository.ts";
import { type CirclePageData, renderCircleContent } from "./ssr/circle-view.tsx";

registerFriendCirclePublicI18n();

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

    ctx.onDispose(
      ssr.addPage<CirclePageData>({
        id: "friend-circle",
        match: (path) => (path === "/circle" ? {} : null),
        async load({ db, url, preloadedSite }) {
          await ensureFriendCircleTables(db);
          const rawPage = Number(url.searchParams.get("page") ?? "1");
          const page = Number.isSafeInteger(rawPage) && rawPage > 0 ? rawPage : 1;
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
        render({ data, theme, site, render, slots }) {
          const t = theme as unknown as RinTheme;
          const s = site as unknown as ThemeSiteViewModel;
          const locale = typeof s.locale === "string" ? s.locale : "zh-CN";
          const copy = getCircleCopy(locale);
          const content = renderCircleContent(data as CirclePageData, locale);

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
      }),
    );
  },
});

export default friendCircleSsrPlugin;
