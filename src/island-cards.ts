import { Download, Globe } from "lucide";
import { PLATFORM_VECTOR_PATHS, type ProductPlatformOs } from "./lib/platform-icons.ts";
import { sanitizeAvatarUrl, sanitizeHttpUrl } from "./lib/sanitize-url.ts";
import type { FriendCircleItemDTO } from "./lib/types.ts";

export function el<K extends keyof HTMLElementTagNameMap>(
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

const fmtDate = (iso: string) =>
  Number.isNaN(Date.parse(iso)) ? iso.slice(0, 10) : new Date(iso).toISOString().slice(0, 10);

function makeExtLink(href: string, className: string): HTMLAnchorElement {
  const a = el("a", className);
  a.href = href;
  a.target = "_blank";
  a.rel = "noopener noreferrer";
  return a;
}

function makeSvgEl(tag: string, attrs: Record<string, string>): SVGElement {
  const node = document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  return node;
}

function makePlatformIcon(os: ProductPlatformOs, size = 13): SVGElement {
  const vec = PLATFORM_VECTOR_PATHS[os];
  if (vec) {
    const svg = makeSvgEl("svg", {
      class: "rin-circle-platform-svg",
      viewBox: vec.viewBox,
      width: String(size),
      height: String(size),
      fill: "currentColor",
      "aria-hidden": "true",
    });
    svg.appendChild(makeSvgEl("path", { d: vec.d }));
    return svg;
  }
  const nodes = os === "web" ? Globe : Download;
  const svg = makeSvgEl("svg", {
    class: "rin-circle-platform-svg",
    viewBox: "0 0 24 24",
    width: String(size),
    height: String(size),
    fill: "none",
    stroke: "currentColor",
    "stroke-width": "2",
    "stroke-linecap": "round",
    "stroke-linejoin": "round",
    "aria-hidden": "true",
  });
  for (const [tag, attrs] of nodes) {
    const stringAttrs: Record<string, string> = {};
    for (const [k, v] of Object.entries(attrs)) if (v !== undefined) stringAttrs[k] = String(v);
    svg.appendChild(makeSvgEl(tag, stringAttrs));
  }
  return svg;
}

function makeAvatar(src: string | null, name: string, size: "sm" | "md" = "sm"): HTMLElement {
  const avatar = el("span", "rin-avatar", undefined, { size });
  if (src) {
    const img = el("img", "rin-image", undefined, { size: size === "md" ? "sm" : "xs" });
    img.src = src;
    img.alt = name;
    img.loading = "lazy";
    avatar.appendChild(img);
  } else {
    avatar.setAttribute("aria-hidden", "true");
    avatar.textContent = (name.trim().slice(0, 1) || "?").toUpperCase();
  }
  return avatar;
}

const makePinnedBadge = (label: string) => el("span", "rin-circle-pinned-badge", label);

export function buildArticleCard(item: FriendCircleItemDTO, pinnedLabel: string): HTMLElement {
  const safeLink = sanitizeHttpUrl(item.link) ?? "#";
  const safeSite = sanitizeHttpUrl(item.sourceSiteUrl) ?? safeLink;
  const safeAvatar = item.sourceAvatarUrl ? sanitizeAvatarUrl(item.sourceAvatarUrl) : null;
  const article = el("article", "rin-surface rin-circle-card", undefined, {
    variant: "bordered",
    padding: "md",
  });
  const body = el("div", "rin-column", undefined, { gap: "2" });
  const meta = el("div", "rin-row rin-circle-card-meta", undefined, {
    align: "center",
    justify: "between",
    gap: "3",
  });
  const sourceLink = makeExtLink(safeSite, "rin-circle-source");
  sourceLink.appendChild(makeAvatar(safeAvatar, item.sourceName, "sm"));
  sourceLink.appendChild(el("span", "rin-circle-source-name", item.sourceName));
  if (item.sourcePinned) sourceLink.appendChild(makePinnedBadge(pinnedLabel));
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

export function buildProductCard(
  item: FriendCircleItemDTO,
  pinnedLabel: string,
  detailLabel: string,
): HTMLElement {
  const safeLink = sanitizeHttpUrl(item.link) ?? "#";
  const safeSite = sanitizeHttpUrl(item.sourceSiteUrl) ?? safeLink;
  const rawIcon = item.meta?.icon || item.sourceAvatarUrl;
  const safeIcon = rawIcon ? sanitizeAvatarUrl(rawIcon) : null;
  const article = el("article", "rin-surface rin-circle-card rin-circle-product-card", undefined, {
    variant: "bordered",
    padding: "md",
  });
  const inner = el("div", "rin-column rin-circle-product-inner", undefined, { gap: "3" });
  const head = el("div", "rin-row rin-circle-product-head", undefined, {
    align: "start",
    gap: "3",
  });
  const iconWrap = makeExtLink(safeLink, "rin-circle-product-icon-wrap");
  if (safeIcon) {
    const img = el("img", "rin-circle-product-icon");
    img.src = safeIcon;
    img.alt = "";
    img.loading = "lazy";
    iconWrap.appendChild(img);
  } else {
    iconWrap.appendChild(makeAvatar(null, item.title, "md"));
  }
  const titleCol = el("div", "rin-column rin-circle-product-title-col", undefined, { gap: "1" });
  const titleRow = el("div", "rin-row rin-circle-product-title-row", undefined, {
    align: "center",
    gap: "2",
  });
  const titleLink = makeExtLink(safeLink, "rin-circle-product-title");
  titleLink.textContent = item.title;
  titleRow.appendChild(titleLink);
  if (item.meta?.version)
    titleRow.appendChild(el("span", "rin-circle-version-pill", item.meta.version));
  if (item.sourcePinned) titleRow.appendChild(makePinnedBadge(pinnedLabel));
  const submeta = el("div", "rin-row rin-circle-product-submeta", undefined, {
    align: "center",
    gap: "2",
  });
  const srcLink = makeExtLink(safeSite, "rin-circle-product-source");
  srcLink.textContent = item.sourceName;
  const dot = el("span", "rin-circle-dot", "·");
  dot.setAttribute("aria-hidden", "true");
  const time = el("time", "rin-circle-date", fmtDate(item.publishedAt));
  time.dateTime = item.publishedAt;
  submeta.appendChild(srcLink);
  submeta.appendChild(dot);
  submeta.appendChild(time);
  titleCol.appendChild(titleRow);
  titleCol.appendChild(submeta);
  head.appendChild(iconWrap);
  head.appendChild(titleCol);
  inner.appendChild(head);

  const tagline = item.meta?.tagline || item.summary;
  if (tagline) inner.appendChild(el("p", "rin-circle-product-tagline", tagline));

  const footer = el("div", "rin-row rin-circle-product-footer", undefined, {
    align: "center",
    justify: "between",
    gap: "2",
  });
  const platforms = (item.meta?.platforms ?? []).filter((p) => sanitizeHttpUrl(p.url) !== null);
  if (platforms.length > 0) {
    const group = el("div", "rin-circle-platforms");
    for (const p of platforms) {
      const pill = makeExtLink(sanitizeHttpUrl(p.url)!, "rin-circle-platform-pill");
      pill.dataset.os = p.os;
      pill.appendChild(makePlatformIcon(p.os, 13));
      pill.appendChild(el("span", undefined, p.label));
      group.appendChild(pill);
    }
    footer.appendChild(group);
  } else {
    footer.appendChild(el("span"));
  }
  const detailLink = makeExtLink(safeLink, "rin-circle-detail-link");
  detailLink.textContent = `${detailLabel} ↗`;
  footer.appendChild(detailLink);
  inner.appendChild(footer);
  article.appendChild(inner);
  return article;
}

export function buildCompactRow(item: FriendCircleItemDTO, pinnedLabel: string): HTMLElement {
  const safeLink = sanitizeHttpUrl(item.link) ?? "#";
  const safeAvatar = item.sourceAvatarUrl ? sanitizeAvatarUrl(item.sourceAvatarUrl) : null;
  const row = el("article", "rin-circle-compact-row");
  const main = makeExtLink(safeLink, "rin-circle-compact-main");
  main.appendChild(makeAvatar(safeAvatar, item.sourceName, "sm"));
  main.appendChild(el("span", "rin-circle-compact-title", item.title));
  if (item.meta?.version)
    main.appendChild(el("span", "rin-circle-version-pill", item.meta.version));
  if (item.sourcePinned) main.appendChild(makePinnedBadge(pinnedLabel));
  const meta = el("div", "rin-row rin-circle-compact-meta", undefined, {
    align: "center",
    gap: "2",
  });
  meta.appendChild(el("span", "rin-circle-compact-source", item.sourceName));
  const time = el("time", "rin-circle-date", fmtDate(item.publishedAt));
  time.dateTime = item.publishedAt;
  meta.appendChild(time);
  row.appendChild(main);
  row.appendChild(meta);
  return row;
}
