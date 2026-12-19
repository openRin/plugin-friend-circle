import type { FriendCircleItemDTO } from "./lib/types.ts";
import { sanitizeHttpUrl } from "./lib/url-guard.ts";

export interface CircleIslandProps { page?: number; pageSize?: number; sourceId?: number | null; }
interface ItemsResponse { items: FriendCircleItemDTO[]; total: number; page: number; pageSize: number; }

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
  data?: Record<string, string>,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  if (data) for (const [k, v] of Object.entries(data)) node.dataset[k] = v;
  return node;
}

const fmtDate = (iso: string) => (Number.isNaN(Date.parse(iso)) ? iso.slice(0, 10) : new Date(iso).toISOString().slice(0, 10));
const fmtTpl = (tpl: string, vars: Record<string, string | number>) => tpl.replace(/\{(\w+)\}/g, (_, k: string) => String(vars[k] ?? ""));
const parsePosInt = (raw: string | null | undefined) => { const n = Number(raw); return raw && Number.isSafeInteger(n) && n > 0 ? n : null; };
const isPlainLeftClick = (e: MouseEvent) => !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey && e.button === 0;

function makeExtLink(href: string, className: string): HTMLAnchorElement {
  const a = el("a", className);
  a.href = href;
  a.target = "_blank";
  a.rel = "noopener noreferrer";
  return a;
}

function buildHref(prefix: string, page: number, sourceId: number | null): string {
  const p = Number.isSafeInteger(page) && page > 1 ? page : 1;
  if (sourceId && Number.isInteger(sourceId) && sourceId > 0) {
    const qs = new URLSearchParams({ source: String(sourceId) });
    if (p > 1) qs.set("page", String(p));
    return `${prefix}/circle?${qs.toString()}`;
  }
  return p > 1 ? `${prefix}/circle/page/${p}` : `${prefix}/circle`;
}

function buildCard(item: FriendCircleItemDTO): HTMLElement {
  const safeLink = sanitizeHttpUrl(item.link) ?? "#";
  const safeSite = sanitizeHttpUrl(item.sourceSiteUrl) ?? safeLink;
  const safeAvatar = item.sourceAvatarUrl ? sanitizeHttpUrl(item.sourceAvatarUrl) : null;
  const article = el("article", "rin-surface rin-circle-card", undefined, { variant: "bordered", padding: "md" });
  const body = el("div", "rin-column", undefined, { gap: "2" });
  const meta = el("div", "rin-row rin-circle-card-meta", undefined, { align: "center", justify: "between", gap: "3" });
  const sourceLink = makeExtLink(safeSite, "rin-circle-source");
  const avatar = el("span", "rin-avatar", undefined, { size: "sm" });
  if (safeAvatar) {
    const img = el("img", "rin-image", undefined, { size: "xs" });
    img.src = safeAvatar;
    img.alt = item.sourceName;
    img.loading = "lazy";
    avatar.appendChild(img);
  } else {
    avatar.setAttribute("aria-hidden", "true");
    avatar.textContent = (item.sourceName.trim().slice(0, 1) || "?").toUpperCase();
  }
  sourceLink.appendChild(avatar);
  sourceLink.appendChild(el("span", "rin-circle-source-name", item.sourceName));
  const time = el("time", "rin-circle-date", fmtDate(item.publishedAt));
  time.dateTime = item.publishedAt;
  meta.appendChild(sourceLink);
  meta.appendChild(time);
  body.appendChild(meta);

  const titleLink = makeExtLink(safeLink, "rin-circle-title-link");
  titleLink.appendChild(el("span", "rin-circle-title", item.title));
  const ext = el("span", "rin-circle-ext-icon", "↗");
  ext.setAttribute("aria-hidden", "true");
  titleLink.appendChild(ext);
  body.appendChild(titleLink);
  if (item.summary) body.appendChild(el("p", "rin-circle-summary", item.summary));
  article.appendChild(body);
  return article;
}

export async function mountCircleIsland(root: HTMLElement, props: CircleIslandProps): Promise<void> {
  const container =
    root.closest<HTMLElement>("[data-fc-root]") ?? document.querySelector<HTMLElement>("[data-fc-root]");
  if (!container) return;
  const listEl = container.querySelector<HTMLElement>("[data-fc-list]");
  if (!listEl) return;
  const paginationEl = container.querySelector<HTMLElement>("[data-fc-pagination]");
  const filtersEl = container.querySelector<HTMLElement>("[data-fc-filters]");

  const ds = container.dataset;
  const prefix = ds.fcLocalePrefix ?? "";
  const pageSize = Math.min(50, Math.max(1, props.pageSize ?? parsePosInt(ds.fcPageSize) ?? 20));
  let currentPage = parsePosInt(ds.fcPage) ?? props.page ?? 1;
  let currentSource = parsePosInt(ds.fcSource) ?? props.sourceId ?? null;
  let controller: AbortController | null = null;

  const syncActiveChip = (sourceId: number | null) => {
    if (!filtersEl) return;
    for (const chip of filtersEl.querySelectorAll<HTMLAnchorElement>("a[data-fc-source-id]")) {
      if (parsePosInt(chip.dataset.fcSourceId) === sourceId) chip.dataset.active = "true";
      else delete chip.dataset.active;
    }
  };

  const renderList = (items: FriendCircleItemDTO[]) => {
    if (items.length === 0) {
      const box = el("div", "rin-surface rin-circle-empty", undefined, { variant: "bordered", padding: "lg" });
      const col = el("div", "rin-column", undefined, { gap: "2", align: "center" });
      col.appendChild(el("span", "rin-text", ds.fcEmptyTitle ?? "No updates yet", { size: "md", weight: "medium" }));
      col.appendChild(el("span", "rin-text", ds.fcEmptyDesc ?? "", { size: "sm", tone: "muted" }));
      box.appendChild(col);
      listEl.replaceChildren(box);
      return;
    }
    const col = el("div", "rin-column rin-circle-list", undefined, { gap: "3" });
    for (const item of items) col.appendChild(buildCard(item));
    listEl.replaceChildren(col);
  };

  const renderPagination = (page: number, total: number, sourceId: number | null) => {
    if (!paginationEl) return;
    const totalPages = Math.max(1, Math.ceil(total / pageSize));
    if (totalPages <= 1) {
      paginationEl.hidden = true;
      paginationEl.replaceChildren();
      return;
    }
    paginationEl.hidden = false;
    const row = el("div", "rin-circle-pagination-bar");
    if (page > 1) {
      const prev = el("a", "rin-circle-page-link rin-circle-page-prev", ds.fcPrevLabel ?? "Previous", {
        fcPage: String(page - 1),
      });
      prev.href = buildHref(prefix, page - 1, sourceId);
      prev.rel = "prev";
      row.appendChild(prev);
    }
    const infoText = fmtTpl(ds.fcPageInfo ?? "Page {page} / {totalPages}", { page, totalPages });
    row.appendChild(el("span", "rin-text rin-circle-page-info", infoText, { size: "xs", tone: "muted" }));
    if (page < totalPages) {
      const next = el("a", "rin-circle-page-link rin-circle-page-next", ds.fcNextLabel ?? "Next", {
        fcPage: String(page + 1),
      });
      next.href = buildHref(prefix, page + 1, sourceId);
      next.rel = "next";
      row.appendChild(next);
    }
    paginationEl.replaceChildren(row);
  };

  const navigate = async (page: number, sourceId: number | null, mode: "push" | "replace" | "none", fallback?: string) => {
    controller?.abort();
    const active = new AbortController();
    controller = active;
    ds.fcLoading = "true";
    const qs = new URLSearchParams({ page: String(page), pageSize: String(pageSize) });
    if (sourceId) qs.set("source", String(sourceId));
    try {
      const res = await fetch(`/api/v1/friend-circle/items?${qs.toString()}`, { signal: active.signal });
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
      const href = buildHref(prefix, data.page, sourceId);
      if (mode === "push") window.history.pushState({ page: data.page, sourceId }, "", href);
      else if (mode === "replace") window.history.replaceState({ page: data.page, sourceId }, "", href);
    } catch (err) {
      if (!active.signal.aborted && fallback && err instanceof Error) window.location.assign(fallback);
    } finally {
      if (controller === active) delete ds.fcLoading;
    }
  };

  filtersEl?.addEventListener("click", (event) => {
    const link = (event.target as HTMLElement | null)?.closest<HTMLAnchorElement>("a[data-fc-source-id]");
    if (!link || !isPlainLeftClick(event)) return;
    event.preventDefault();
    void navigate(1, parsePosInt(link.dataset.fcSourceId), "push", link.href);
  });

  paginationEl?.addEventListener("click", (event) => {
    const link = (event.target as HTMLElement | null)?.closest<HTMLAnchorElement>("a[data-fc-page]");
    if (!link || !isPlainLeftClick(event)) return;
    const nextPage = parsePosInt(link.dataset.fcPage);
    if (!nextPage) return;
    event.preventDefault();
    void navigate(nextPage, currentSource, "push", link.href);
    container.scrollIntoView({ behavior: "smooth", block: "start" });
  });

  window.addEventListener("popstate", () => {
    const sp = new URLSearchParams(window.location.search);
    const pm = /\/circle\/page\/([1-9]\d*)$/.exec(window.location.pathname);
    const nextPage = parsePosInt(pm?.[1]) ?? parsePosInt(sp.get("page")) ?? 1;
    const nextSource = parsePosInt(sp.get("source"));
    if (nextPage !== currentPage || nextSource !== currentSource) void navigate(nextPage, nextSource, "none");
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
