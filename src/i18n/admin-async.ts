import type { TranslationSections } from "@openrin/i18n/async";
import type {} from "./index.ts";

export async function loadFriendCircleAdminLocale(locale: string): Promise<TranslationSections> {
  switch (locale) {
    case "zh-TW":
      return (await import("./dictionaries/zh-TW.ts")).friendCircleAdmin;
    case "en":
      return (await import("./dictionaries/en.ts")).friendCircleAdmin;
    case "ja":
      return (await import("./dictionaries/ja.ts")).friendCircleAdmin;
    default:
      return (await import("./dictionaries/zh-CN.ts")).friendCircleAdmin;
  }
}
