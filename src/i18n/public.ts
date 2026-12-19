import { registerTranslations } from "@openrin/i18n";

const PUBLIC_EN = {
  nav: {
    friendCircle: "Friend Circle",
  },
  circle: {
    title: "Friend Circle",
    subtitle: "Latest updates from neighbor blogs",
    statsSources: "{count} sources",
    statsPosts: "{count} posts",
    randomNeighbor: "Random Neighbor",
    allSources: "All",
    emptyTitle: "No updates yet",
    emptyDesc: "Posts will appear here once neighbor feeds have been synced.",
    prevPage: "Previous",
    nextPage: "Next",
    pageInfo: "Page {page} / {totalPages}",
  },
} as const;

const PUBLIC_ZH_CN = {
  nav: {
    friendCircle: "友链朋友圈",
  },
  circle: {
    title: "友链朋友圈",
    subtitle: "来自邻居博客的最新动态",
    statsSources: "{count} 个订阅源",
    statsPosts: "{count} 篇动态",
    randomNeighbor: "随机逛邻居",
    allSources: "全部",
    emptyTitle: "暂无动态",
    emptyDesc: "订阅源同步完成后，邻居们的最新文章将汇聚于此。",
    prevPage: "上一页",
    nextPage: "下一页",
    pageInfo: "第 {page} / {totalPages} 页",
  },
} as const;

const PUBLIC_ZH_TW = {
  nav: {
    friendCircle: "友鏈朋友圈",
  },
  circle: {
    title: "友鏈朋友圈",
    subtitle: "來自鄰居部落格的最新動態",
    statsSources: "{count} 個訂閱源",
    statsPosts: "{count} 篇動態",
    randomNeighbor: "隨機逛鄰居",
    allSources: "全部",
    emptyTitle: "尚無動態",
    emptyDesc: "訂閱源同步完成後，鄰居們的最新文章將匯聚於此。",
    prevPage: "上一頁",
    nextPage: "下一頁",
    pageInfo: "第 {page} / {totalPages} 頁",
  },
} as const;

const PUBLIC_JA = {
  nav: {
    friendCircle: "リンクサークル",
  },
  circle: {
    title: "リンクサークル",
    subtitle: "仲間のブログの最新更新",
    statsSources: "{count} ソース",
    statsPosts: "{count} 件の記事",
    randomNeighbor: "ランダム訪問",
    allSources: "すべて",
    emptyTitle: "まだ更新がありません",
    emptyDesc: "フィードを同期すると最新記事がここに表示されます。",
    prevPage: "前へ",
    nextPage: "次へ",
    pageInfo: "{page} / {totalPages} ページ",
  },
} as const;

let registered = false;

export function registerFriendCirclePublicI18n(): void {
  if (registered) return;
  registered = true;
  registerTranslations("en", PUBLIC_EN);
  registerTranslations("zh-CN", PUBLIC_ZH_CN);
  registerTranslations("zh-TW", PUBLIC_ZH_TW);
  registerTranslations("ja", PUBLIC_JA);
}

export function getCircleCopy(locale: string) {
  switch (locale) {
    case "en":
      return PUBLIC_EN.circle;
    case "zh-TW":
      return PUBLIC_ZH_TW.circle;
    case "ja":
      return PUBLIC_JA.circle;
    default:
      return PUBLIC_ZH_CN.circle;
  }
}

export function getCircleNavLabel(locale: string): string {
  switch (locale) {
    case "en":
      return PUBLIC_EN.nav.friendCircle;
    case "zh-TW":
      return PUBLIC_ZH_TW.nav.friendCircle;
    case "ja":
      return PUBLIC_JA.nav.friendCircle;
    default:
      return PUBLIC_ZH_CN.nav.friendCircle;
  }
}
