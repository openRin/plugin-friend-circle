import type { SupportedLocale } from "@openrin/contracts/lite";
import type { AssertExactFlatKeys } from "@openrin/i18n";
import { registerServerErrors } from "@openrin/i18n/errors";

const ERRORS_EN = {
  "friendCircle.invalidPayload": "Invalid friend circle payload",
  "friendCircle.invalidUrl": "URL must be a valid public http/https address",
  "friendCircle.sourceNotFound": "Feed source not found",
  "friendCircle.duplicateFeed": "A source with this feed URL already exists in this channel",
  "friendCircle.invalidId": "Invalid ID",
  "friendCircle.channelNotFound": "Channel not found",
  "friendCircle.duplicateChannel": "A channel with this slug or route path already exists",
  "friendCircle.reservedRoute": "This route path is reserved by OpenRin",
  "friendCircle.cannotDeleteLastChannel": "Cannot delete the last remaining channel",
} as const;

export type FriendCircleServerErrorKey = keyof typeof ERRORS_EN;

const ERRORS_ZH_CN = {
  "friendCircle.invalidPayload": "友链朋友圈参数无效",
  "friendCircle.invalidUrl": "URL 必须是有效的公网 http/https 地址",
  "friendCircle.sourceNotFound": "未找到该订阅源",
  "friendCircle.duplicateFeed": "该频道下已存在相同的订阅地址",
  "friendCircle.invalidId": "无效的 ID",
  "friendCircle.channelNotFound": "未找到该频道",
  "friendCircle.duplicateChannel": "该频道标识或路由路径已存在",
  "friendCircle.reservedRoute": "该路径为系统保留路由，不可占用",
  "friendCircle.cannotDeleteLastChannel": "无法删除最后一个频道",
} as const;

const ERRORS_ZH_TW = {
  "friendCircle.invalidPayload": "友鏈朋友圈參數無效",
  "friendCircle.invalidUrl": "URL 必須是有效的公網 http/https 網址",
  "friendCircle.sourceNotFound": "找不到該訂閱源",
  "friendCircle.duplicateFeed": "該頻道下已存在相同的訂閱網址",
  "friendCircle.invalidId": "無效的 ID",
  "friendCircle.channelNotFound": "找不到該頻道",
  "friendCircle.duplicateChannel": "該頻道識別或路由路徑已存在",
  "friendCircle.reservedRoute": "該路徑為系統保留路由，不可佔用",
  "friendCircle.cannotDeleteLastChannel": "無法刪除最後一個頻道",
} as const;

const ERRORS_JA = {
  "friendCircle.invalidPayload": "リンクサークルのパラメータが無効です",
  "friendCircle.invalidUrl": "URL は有効な公開 http/https アドレスである必要があります",
  "friendCircle.sourceNotFound": "購読ソースが見つかりません",
  "friendCircle.duplicateFeed": "このチャンネルには同じフィード URL が既に登録されています",
  "friendCircle.invalidId": "無効な ID です",
  "friendCircle.channelNotFound": "チャンネルが見つかりません",
  "friendCircle.duplicateChannel": "同じスラッグまたはルートパスが既に存在します",
  "friendCircle.reservedRoute": "このルートパスはシステム予約済みのため使用できません",
  "friendCircle.cannotDeleteLastChannel": "最後のチャンネルは削除できません",
} as const;

type _AssertZhCn = AssertExactFlatKeys<typeof ERRORS_EN, typeof ERRORS_ZH_CN>;
type _AssertZhTw = AssertExactFlatKeys<typeof ERRORS_EN, typeof ERRORS_ZH_TW>;
type _AssertJa = AssertExactFlatKeys<typeof ERRORS_EN, typeof ERRORS_JA>;
export type _FriendCircleErrorParity = [_AssertZhCn, _AssertZhTw, _AssertJa];

declare module "@openrin/i18n" {
  interface ServerErrorKeyRegistry extends Record<FriendCircleServerErrorKey, true> {}
}

export const FRIEND_CIRCLE_SERVER_ERRORS: Record<
  SupportedLocale,
  Record<FriendCircleServerErrorKey, string>
> = {
  en: ERRORS_EN,
  "zh-CN": ERRORS_ZH_CN,
  "zh-TW": ERRORS_ZH_TW,
  ja: ERRORS_JA,
};

let registered = false;

export function registerFriendCircleServerErrors(): void {
  if (registered) return;
  registered = true;
  registerServerErrors("en", ERRORS_EN);
  registerServerErrors("zh-CN", ERRORS_ZH_CN);
  registerServerErrors("zh-TW", ERRORS_ZH_TW);
  registerServerErrors("ja", ERRORS_JA);
}
