import { defineAdminPlugin } from "@openrin/plugin-kernel/admin";
import { Rss } from "lucide-vue-next";
import { loadFriendCircleAdminLocale } from "./i18n/admin-async.ts";
import { FRIEND_CIRCLE_PLUGIN_ID } from "./lib/types.ts";

const NAV_LABELS: Readonly<Record<string, string>> = {
  en: "Friend Circle",
  "zh-CN": "友链朋友圈",
  "zh-TW": "友鏈朋友圈",
  ja: "リンクサークル",
};

export const friendCircleAdminPlugin = defineAdminPlugin({
  id: FRIEND_CIRCLE_PLUGIN_ID,
  inject: ["admin"],
  apply(ctx) {
    const admin = ctx.require("admin");
    for (const [locale, label] of Object.entries(NAV_LABELS)) {
      ctx.onDispose(admin.addMessages(locale, { friendCircle: { nav: label } }));
    }
    ctx.onDispose(admin.addLocaleLoader(loadFriendCircleAdminLocale));
    ctx.onDispose(
      admin.addRoute({
        path: "/circle",
        name: "friend-circle",
        component: () => import("./admin/FriendCirclePage.vue"),
        meta: {
          titleKey: "friendCircle.nav",
          permission: "site:manage",
          skeleton: "list",
          featureId: FRIEND_CIRCLE_PLUGIN_ID,
        },
      }),
    );
    ctx.onDispose(
      admin.addNavItem({
        id: "friend-circle",
        labelKey: "friendCircle.nav",
        to: "/circle",
        icon: Rss,
        section: "content",
        order: 42,
        permission: "site:manage",
        featureId: FRIEND_CIRCLE_PLUGIN_ID,
      }),
    );
  },
});

export default friendCircleAdminPlugin;
