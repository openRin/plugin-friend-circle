# 友链朋友圈

`@openrin/plugin-friend-circle`（仓库 `openRin/plugin-friend-circle`）是 OpenRin 官方独立插件，支持多频道 RSS 2.0 / Atom / JSON Feed 1.1 聚合、独立公开路由与布局、JSON Feed `_openrin_product` 产品卡片协议、内容审核与永久屏蔽墓碑机制、来源置顶以及 `/circle/random` 随机逛邻居跳转。

## 核心亮点

- **多频道与独立路由**：除默认 `/circle` 频道外，可在后台新建任意单段公开频道（自动避开系统保留路径），独立配置标题、展示布局（文章时间线 / 产品卡片网格 1–3 列 / 紧凑列表）及可选 `HTMLRewriter` 净化自定义卡片模板。
- **产品卡片协议（`_openrin_product`）**：原生解析 JSON Feed 1.1 扩展字段 `tagline`、`version`、`icon` 与多平台下载按钮（`ios` / `android` / `macos` / `windows` / `linux` / `web` / `github` / `direct`），采用真实矢量平台图标；普通 RSS/Atom 订阅源自动优雅降级。
- **先审后发与屏蔽墓碑**：每个订阅源支持独立配置入库策略（自动通过 / 先审后发）与置顶排序；屏蔽条目保留 `blocked` 墓碑（单源上限 200 条），后续重新同步与容量清理均不会重新放行。
- **零查询 404 防护与解耦插槽**：频道路由映射与 Showcase 挂载列表同步写入 `site_settings` 公开键（`friend_circle.routes` / `friend_circle.showcase_channels`），未知路径直接 0 次 D1 查询返回 `null`；通过 `showcase:after-content` 插槽按需嵌入，不耦合 `plugin-showcase`。
- **Workers Free Tier 友好与安全防护**：基于队列（`friend-circle:fetch-feed`）与 Cron 分散拉取（8 秒超时；完整读取与 JSON Feed 上限 512 KiB，超大 RSS/Atom 支持流式前缀早停解析，凑齐 20 条或达 4 MiB 即取消连接，需按最新在前排序），严格校验 `http:` / `https:` 链接并拦截私网 IP 与重定向 SSRF。
- **四语言与 AI 生态集成**：内置 `en` / `zh-CN` / `zh-TW` / `ja` 四语言界面，并向 MCP 服务注册 `list_friend_circle` 与 `moderate_friend_circle_items` 工具。

## 界面预览

![友链朋友圈 /circle 公开时间线，支持按订阅源筛选与随机逛邻居](/screenshots/plugin-friend-circle-public.webp)

![友链朋友圈产品墙频道 /radar，解析 JSON Feed 1.1 _openrin_product 扩展并展示多平台图标按钮](/screenshots/plugin-friend-circle-products.webp)

![友链朋友圈后台订阅源管理、频道切换与审核屏蔽入口](/screenshots/plugin-friend-circle-admin.webp)

## 安装与快速配置

1. 在站点部署环境变量 `RIN_PLUGINS` 中加入本插件：

```bash
RIN_PLUGINS="openRin/plugin-friend-circle#main"
```

2. 重新部署后进入管理后台 **友链朋友圈**（`/admin/circle`）：
   - 在顶部选择或点击 **新建频道** 配置公开路径、布局 preset 与可选自定义卡片模板；
   - 在 **订阅源** 标签页添加 RSS/Atom/JSON Feed 或从友链导入，可按源设置 **先审后发** 与 **置顶**，并通过 **同步策略** 弹窗配置自动同步模式（按间隔 / 每天固定整点 / 关闭，复用站点时区并基于全局 Worker Cron 门控执行）；
   - 在 **内容审核与屏蔽** 标签页批量或单条通过、屏蔽与恢复条目；
   - 点击 **复制 JSON 接口** 可将公开 CORS JSON API 提供给外部应用或小组件消费。

## R2 静态镜像支持

- **静态预渲染路径（`mirrorPaths`）**：覆盖全部已启用频道的 `/:slug` 与 `/:slug/page/2..N`（单频道单语种最多 20 页，自动适配多语言前缀）。
- **动态路由声明（`workerRoutes`）**：默认 `/circle/random` 与各频道 `/:slug/random` 由 Worker 实时返回 `302` 跳转（`Cache-Control: no-store`），`/api/v1/friend-circle/random` 作为兜底接口。
- **渐进增强交互岛（`circle`）**：零 Vue 原生 TS 交互岛（无 `innerHTML`），支持文章/产品/紧凑三种布局的筛选分页与 `showcase:after-content` 嵌入插槽懒加载；自定义模板频道回退至服务端安全渲染导航。

<details>
<summary>开发者参考（数据表、API、产品协议与 MCP）</summary>

### JSON Feed 1.1 `_openrin_product` 扩展

```json
{
  "id": "app-demo",
  "url": "https://example.com/apps/demo",
  "title": "Demo App",
  "summary": "Fast cross-platform utility",
  "_openrin_product": {
    "tagline": "Fast cross-platform utility",
    "version": "v2.4.0",
    "icon": "https://example.com/icon.png",
    "platforms": [
      { "os": "ios", "label": "App Store", "url": "https://apps.apple.com/..." },
      { "os": "windows", "label": "Windows", "url": "https://example.com/demo.exe" }
    ]
  }
}
```

### 数据库表与迁移

- `0001_init_friend_circle`：创建 `friend_circle_sources` 与 `friend_circle_items`。
- `0002_channels_and_moderation`：新增 `friend_circle_channels`（预置默认频道 `id = 1, slug = 'circle', route_path = '/circle'`），幂等扩展 `friend_circle_sources`（`channel_id`, `moderation_mode`, `pinned`, `UNIQUE (channel_id, feed_url)`）与 `friend_circle_items`（`status`, `meta_json`）。

### 公开只读 HTTP API（支持 CORS）

| 方法与路径 | 说明 |
| --- | --- |
| `GET /api/v1/friend-circle/channels` | 返回全部已启用公开频道列表。 |
| `GET /api/v1/friend-circle/channels/:slug/items` | 返回指定频道已通过条目（按 `pinned DESC, published_at DESC` 排序，含 `meta`）。 |
| `GET /api/v1/friend-circle/items` | 兼容默认 `circle` 频道，支持可选 `?channel=<slug>`。 |
| `GET /api/v1/friend-circle/random` | 返回 `302` 随机跳转，空列表回退至频道首页。 |

### 管理端 HTTP API（需 `site:manage`）

- 频道：`GET /channels`、`POST /channels`、`PATCH/PUT /channels/:id`、`DELETE /channels/:id`（不允许删除最后一个频道）。
- 订阅源：`GET /sources`、`POST /sources`、`PATCH/PUT /sources/:id`、`DELETE /sources/:id`、`POST /sources/:id/sync`、`POST /sync-all`、`POST /import-from-friends`。
- 同步策略：`GET /sync-schedule`、`PATCH/PUT /sync-schedule`（配置 `interval` / `daily` / `off`，写入私有键 `friend_circle.sync_schedule`）。
- 内容审核：`GET /items`、`PATCH /items/:id/status`、`POST /items/batch-status`。

### MCP 工具

- `list_friend_circle`（只读）：`{ channelId?, channelSlug?, page?, pageSize?, sourceId? }`
- `moderate_friend_circle_items`（写入）：`{ ids: number[], status: "approved" | "pending" | "blocked" }`

</details>
