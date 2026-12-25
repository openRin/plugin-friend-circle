import { registerTranslations } from "@openrin/i18n";

const PUBLIC_NAV_EN = {
  nav: {
    friendCircle: "Friend Circle",
  },
} as const;

const CIRCLE_COPY_EN = {
  title: "Friend Circle",
  subtitle: "Latest updates from neighbor blogs",
  statsSources: "{count} sources",
  statsPosts: "{count} items",
  randomNeighbor: "Random Neighbor",
  allSources: "All",
  emptyTitle: "No updates yet",
  emptyDesc: "Items will appear here once subscribed feeds have been synced.",
  prevPage: "Previous",
  nextPage: "Next",
  pageInfo: "Page {page} / {totalPages}",
  pinnedBadge: "Pinned",
  openDetail: "Details",
  viewAll: "View all",
} as const;

const PUBLIC_NAV_ZH_CN = {
  nav: {
    friendCircle: "友链朋友圈",
  },
} as const;

const CIRCLE_COPY_ZH_CN = {
  title: "友链朋友圈",
  subtitle: "来自邻居博客的最新动态",
  statsSources: "{count} 个订阅源",
  statsPosts: "{count} 条内容",
  randomNeighbor: "随机逛邻居",
  allSources: "全部",
  emptyTitle: "暂无动态",
  emptyDesc: "订阅源同步完成后，最新内容将汇聚于此。",
  prevPage: "上一页",
  nextPage: "下一页",
  pageInfo: "第 {page} / {totalPages} 页",
  pinnedBadge: "置顶",
  openDetail: "详情",
  viewAll: "查看全部",
} as const;

const PUBLIC_NAV_ZH_TW = {
  nav: {
    friendCircle: "友鏈朋友圈",
  },
} as const;

const CIRCLE_COPY_ZH_TW = {
  title: "友鏈朋友圈",
  subtitle: "來自鄰居部落格的最新動態",
  statsSources: "{count} 個訂閱源",
  statsPosts: "{count} 條內容",
  randomNeighbor: "隨機逛鄰居",
  allSources: "全部",
  emptyTitle: "尚無動態",
  emptyDesc: "訂閱源同步完成後，最新內容將匯聚於此。",
  prevPage: "上一頁",
  nextPage: "下一頁",
  pageInfo: "第 {page} / {totalPages} 頁",
  pinnedBadge: "置頂",
  openDetail: "詳情",
  viewAll: "查看全部",
} as const;

const PUBLIC_NAV_JA = {
  nav: {
    friendCircle: "リンクサークル",
  },
} as const;

const CIRCLE_COPY_JA = {
  title: "リンクサークル",
  subtitle: "仲間のブログの最新更新",
  statsSources: "{count} ソース",
  statsPosts: "{count} 件",
  randomNeighbor: "ランダム訪問",
  allSources: "すべて",
  emptyTitle: "まだ更新がありません",
  emptyDesc: "フィードを同期すると最新コンテンツがここに表示されます。",
  prevPage: "前へ",
  nextPage: "次へ",
  pageInfo: "{page} / {totalPages} ページ",
  pinnedBadge: "固定",
  openDetail: "詳細",
  viewAll: "すべて見る",
} as const;

let registered = false;

export function registerFriendCirclePublicI18n(): void {
  if (registered) return;
  registered = true;
  registerTranslations("en", PUBLIC_NAV_EN);
  registerTranslations("zh-CN", PUBLIC_NAV_ZH_CN);
  registerTranslations("zh-TW", PUBLIC_NAV_ZH_TW);
  registerTranslations("ja", PUBLIC_NAV_JA);
}

export function getCircleCopy(locale: string) {
  switch (locale) {
    case "en":
      return CIRCLE_COPY_EN;
    case "zh-TW":
      return CIRCLE_COPY_ZH_TW;
    case "ja":
      return CIRCLE_COPY_JA;
    default:
      return CIRCLE_COPY_ZH_CN;
  }
}

export function getCircleNavLabel(locale: string): string {
  switch (locale) {
    case "en":
      return PUBLIC_NAV_EN.nav.friendCircle;
    case "zh-TW":
      return PUBLIC_NAV_ZH_TW.nav.friendCircle;
    case "ja":
      return PUBLIC_NAV_JA.nav.friendCircle;
    default:
      return PUBLIC_NAV_ZH_CN.nav.friendCircle;
  }
}
