import { buildArticleCard, buildCompactRow, buildProductCard, el } from "./island-cards.ts";
import {
  DEFAULT_CHANNEL_ROUTE_PATH,
  DEFAULT_CHANNEL_SLUG,
  type FriendCircleChannelLayout,
  type FriendCircleItemDTO,
} from "./lib/types.ts";

export interface CircleIslandProps {
  page?: number;
  pageSize?: number;
  sourceId?: number | null;
  channelSlug?: string;
  routePath?: string;
  layout?: FriendCircleChannelLayout;
  columns?: 1 | 2 | 3;
  embedded?: boolean;
}

interface ItemsResponse {
  items: FriendCircleItemDTO[];
  total: number;
  page: number;
  pageSize: number;
}

const fmtTpl = (tpl: string, vars: Record<string, string | number>) =>
  tpl.replace(/\{(\w+)\}/g, (_, k: string) => String(vars[k] ?? ""));
const parsePosInt = (raw: string | null | undefined) => {
  const n = Number(raw);
  return raw && Number.isSafeInteger(n) && n > 0 ? n : null;
};
const isPlainLeftClick = (e: MouseEvent) =>
  !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey && e.button === 0;

function buildHref(
  prefix: string,
  routePath: string,
  page: number,
  sourceId: number | null,
): string {
  const base = routePath.startsWith("/") ? routePath : `/${routePath}`;
  const p = Number.isSafeInteger(page) && page > 1 ? page : 1;
  if (sourceId && Number.isInteger(sourceId) && sourceId > 0) {
    const qs = new URLSearchParams({ source: String(sourceId) });
    if (p > 1) qs.set("page", String(p));
    return `${prefix}${base}?${qs.toString()}`;
  }
  return p > 1 ? `${prefix}${base}/page/${p}` : `${prefix}${base}`;
}

export async function mountCircleIsland(
  root: HTMLElement,
  props: CircleIslandProps,
): Promise<void> {
  const container =
    root.closest<HTMLElement>("[data-fc-root]") ??
    document.querySelector<HTMLElement>("[data-fc-root]");
  if (!container) return;
  const ds = container.dataset;
  if (ds.fcCustomTemplate === "true") return;
  const listEl = container.querySelector<HTMLElement>("[data-fc-list]");
  if (!listEl) return;

  const paginationEl = container.querySelector<HTMLElement>("[data-fc-pagination]");
  const filtersEl = container.querySelector<HTMLElement>("[data-fc-filters]");
  const embedded = Boolean(props.embedded || ds.fcSlotChannel);
  const channelSlug =
    props.channelSlug || ds.fcChannelSlug || ds.fcSlotChannel || DEFAULT_CHANNEL_SLUG;
  const routePath = props.routePath || ds.fcRoutePath || DEFAULT_CHANNEL_ROUTE_PATH;
  const layout: FriendCircleChannelLayout =
    props.layout ||
    (ds.fcLayout === "product" || ds.fcLayout === "compact" ? ds.fcLayout : "article");
  const columns = props.columns || (ds.fcColumns === "2" ? 2 : ds.fcColumns === "3" ? 3 : 1);
  const prefix = ds.fcLocalePrefix ?? "";
  const pageSize = Math.min(50, Math.max(1, props.pageSize ?? parsePosInt(ds.fcPageSize) ?? 20));
  const pinnedLabel = ds.fcPinnedLabel ?? "Pinned";
  const detailLabel = ds.fcDetailLabel ?? "Details";
  let currentPage = parsePosInt(ds.fcPage) ?? props.page ?? 1;
  let currentSource = parsePosInt(ds.fcSource) ?? props.sourceId ?? null;
  let controller: AbortController | null = null;

  const renderList = (items: FriendCircleItemDTO[]) => {
    if (items.length === 0) {
      const box = el("div", "rin-surface rin-circle-empty", undefined, {
        variant: "bordered",
        padding: "lg",
      });
      const col = el("div", "rin-column", undefined, { gap: "2", align: "center" });
      col.appendChild(
        el("span", "rin-text", ds.fcEmptyTitle ?? "No updates yet", {
          size: "md",
          weight: "medium",
        }),
      );
      col.appendChild(el("span", "rin-text", ds.fcEmptyDesc ?? "", { size: "sm", tone: "muted" }));
      box.appendChild(col);
      listEl.replaceChildren(box);
      return;
    }
    if (layout === "compact") {
      const wrap = el("div", "rin-surface rin-circle-compact-list", undefined, {
        variant: "bordered",
        padding: "none",
      });
      for (const item of items) wrap.appendChild(buildCompactRow(item, pinnedLabel));
      listEl.replaceChildren(wrap);
      return;
    }
    if (layout === "product") {
      const grid = el("div", "rin-circle-grid", undefined, {
        layout: "product",
        columns: String(columns),
      });
      for (const item of items) grid.appendChild(buildProductCard(item, pinnedLabel, detailLabel));
      listEl.replaceChildren(grid);
      return;
    }
    const col = el("div", "rin-column rin-circle-list", undefined, { gap: "3" });
    for (const item of items) col.appendChild(buildArticleCard(item, pinnedLabel));
    listEl.replaceChildren(col);
  };

  const renderPagination = (page: number, total: number, sourceId: number | null) => {
    if (!paginationEl || embedded) return;
    const totalPages = Math.max(1, Math.ceil(total / pageSize));
    if (totalPages <= 1) {
      paginationEl.hidden = true;
      paginationEl.replaceChildren();
      return;
    }
    paginationEl.hidden = false;
    const bar = el("div", "rin-circle-pagination-bar");
    if (page > 1) {
      const prev = el(
        "a",
        "rin-circle-page-link rin-circle-page-prev",
        ds.fcPrevLabel ?? "Previous",
        { fcPage: String(page - 1) },
      );
      prev.href = buildHref(prefix, routePath, page - 1, sourceId);
      prev.rel = "prev";
      bar.appendChild(prev);
    }
    bar.appendChild(
      el(
        "span",
        "rin-text rin-circle-page-info",
        fmtTpl(ds.fcPageInfo ?? "Page {page} / {totalPages}", { page, totalPages }),
        { size: "xs", tone: "muted" },
      ),
    );
    if (page < totalPages) {
      const next = el("a", "rin-circle-page-link rin-circle-page-next", ds.fcNextLabel ?? "Next", {
        fcPage: String(page + 1),
      });
      next.href = buildHref(prefix, routePath, page + 1, sourceId);
      next.rel = "next";
      bar.appendChild(next);
    }
    paginationEl.replaceChildren(bar);
  };

  const syncActiveChip = (sourceId: number | null) => {
    if (!filtersEl) return;
    for (const chip of filtersEl.querySelectorAll<HTMLAnchorElement>("a[data-fc-source-id]")) {
      if (parsePosInt(chip.dataset.fcSourceId) === sourceId) chip.dataset.active = "true";
      else delete chip.dataset.active;
    }
  };

  const navigate = async (
    page: number,
    sourceId: number | null,
    mode: "push" | "replace" | "none",
    fallback?: string,
  ) => {
    controller?.abort();
    const active = new AbortController();
    controller = active;
    ds.fcLoading = "true";
    const qs = new URLSearchParams({ page: String(page), pageSize: String(pageSize) });
    if (sourceId) qs.set("sourceId", String(sourceId));
    try {
      const res = await fetch(
        `/api/v1/friend-circle/channels/${encodeURIComponent(channelSlug)}/items?${qs.toString()}`,
        { signal: active.signal },
      );
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as ItemsResponse;
      if (active.signal.aborted) return;
      currentPage = data.page;
      currentSource = sourceId;
      ds.fcPage = String(data.page);
      ds.fcSource = sourceId ? String(sourceId) : "";
      ds.fcTotal = String(data.total);
      syncActiveChip(sourceId);
      renderList(data.items);
      renderPagination(data.page, data.total, sourceId);
      if (!embedded) {
        const href = buildHref(prefix, routePath, data.page, sourceId);
        if (mode === "push") window.history.pushState({ page: data.page, sourceId }, "", href);
        else if (mode === "replace")
          window.history.replaceState({ page: data.page, sourceId }, "", href);
      }
    } catch (err) {
      if (!active.signal.aborted && fallback && err instanceof Error)
        window.location.assign(fallback);
    } finally {
      if (controller === active) delete ds.fcLoading;
    }
  };

  if (embedded) {
    void navigate(1, null, "none");
    return;
  }

  filtersEl?.addEventListener("click", (e) => {
    const link = (e.target as HTMLElement | null)?.closest<HTMLAnchorElement>(
      "a[data-fc-source-id]",
    );
    if (!link || !isPlainLeftClick(e)) return;
    e.preventDefault();
    void navigate(1, parsePosInt(link.dataset.fcSourceId), "push", link.href);
  });
  paginationEl?.addEventListener("click", (e) => {
    const link = (e.target as HTMLElement | null)?.closest<HTMLAnchorElement>("a[data-fc-page]");
    if (!link || !isPlainLeftClick(e)) return;
    const nextPage = parsePosInt(link.dataset.fcPage);
    if (!nextPage) return;
    e.preventDefault();
    void navigate(nextPage, currentSource, "push", link.href);
    container.scrollIntoView({ behavior: "smooth", block: "start" });
  });
  window.addEventListener("popstate", () => {
    const sp = new URLSearchParams(window.location.search);
    const pm = /\/page\/([1-9]\d*)$/.exec(window.location.pathname);
    const nextPage = parsePosInt(pm?.[1]) ?? parsePosInt(sp.get("page")) ?? 1;
    const nextSource = parsePosInt(sp.get("source"));
    if (nextPage !== currentPage || nextSource !== currentSource)
      void navigate(nextPage, nextSource, "none");
  });

  const sp = new URLSearchParams(window.location.search);
  const urlSource = parsePosInt(sp.get("source"));
  const urlPage = parsePosInt(sp.get("page"));
  if (urlSource !== currentSource || (urlPage !== null && urlPage !== currentPage)) {
    void navigate(urlPage ?? 1, urlSource, "replace");
  }
}

export const mount = mountCircleIsland;
export default mountCircleIsland;
