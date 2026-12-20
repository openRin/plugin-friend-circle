# 友链朋友圈

`@openrin/plugin-friend-circle`（仓库 `openRin/plugin-friend-circle`）是 OpenRin 官方独立插件，用于聚合邻居博客的 RSS 2.0、Atom 与 JSON Feed 1.0/1.1 动态，提供适配站点主题的 `/circle` 时间线与 `/circle/random` 随机逛邻居跳转。

## 核心亮点

- **零依赖原生解析**：无需引入体积庞大的 XML 库，原生支持 RSS 2.0、Atom 与 JSON Feed 1.0/1.1，自动解码 CDATA 与 HTML 实体、剥离危险标签并限制单源摘要长度。
- **Workers Free Tier 友好**：基于队列（`friend-circle:fetch-feed`）与 Cron 调度分散拉取，单次任务仅处理一个订阅源，单源最多保留 30 条记录，严格控制内存与请求超时（8 秒 / 512 KiB）。
- **SSRF 与链接安全防护**：严格校验 `http:` / `https:` 协议，拒绝 `localhost`、`.local` 及私网 IP 地址（含重定向跳转拦截）。
- **双语与 AI 生态集成**：内置 `en` / `zh-CN` / `zh-TW` / `ja` 四语言界面，并向已启用的 MCP 服务注册 `list_friend_circle` 工具。

## 界面预览

![友链朋友圈 /circle 公开时间线，支持按订阅源筛选与随机逛邻居](/screenshots/plugin-friend-circle-public.webp)

![友链朋友圈后台订阅源管理与同步状态列表](/screenshots/plugin-friend-circle-admin.webp)

## 安装与快速配置

1. 在站点部署环境变量 `RIN_PLUGINS` 中加入本插件：

```bash
RIN_PLUGINS="openRin/plugin-friend-circle#main"
```

2. 重新部署后进入管理后台 **友链朋友圈**（`/admin/circle`）：
   - 点击 **添加订阅源** 填入邻居站点的名称、站点地址与 Feed 地址（支持添加后立即同步）；
   - 点击列表右侧的同步图标可立即刷新单个源，点击 **全部同步** 可将所有已启用的订阅源加入队列。
3. 前台导航栏将自动出现 **友链朋友圈** 入口（`/circle`），支持按订阅源筛选与分页浏览。

## 随机逛邻居与友链导入

- **随机逛邻居（`/circle/random`）**：前台时间线右上角提供 **随机逛邻居** 胶囊按钮。访问 `/circle/random` 时，服务端会从已启用订阅源的近期文章池中随机选取一条并返回 HTTP `302` 跳转（`Cache-Control: no-store`）；若暂无已同步文章，则回退至 `/circle`。在 R2 静态镜像尚未放行 `workerRoutes` 的过渡环境下，也可直接使用 `/api/v1/friend-circle/random` 作为即时随机跳转地址。
- **从友链导入**：在后台点击 **从友链导入**，插件会安全读取 `friends` 表中已通过的友链（若未启用友链插件则会优雅提示）。当友链未填写 `rss_url` 时，会按有限探测预算尝试发现 `/rss.xml`、`/feed.xml`、`/atom.xml`、`/feed.json`。

## R2 静态镜像支持

- **静态预渲染路径（`mirrorPaths`）**：`/circle` 与 `/circle/page/2..N`（按已启用订阅源文章总数计算，单语种最多预渲染 20 页，并自动适配多语言前缀）均支持 R2 静态镜像输出。
- **动态路由声明（`workerRoutes`）**：清单声明 `"workerRoutes": ["/circle/random"]`，确保随机逛邻居始终由 Worker 实时返回 `302` 跳转，不会被静态缓存吞没；同时提供 `/api/v1/friend-circle/random` 作为等效兜底接口。
- **渐进增强交互岛（`circle`）**：`/circle` 挂载零 Vue 原生 TS 交互岛（`friend-circle:circle`，空闲时机水合），拦截源筛选标签与分页链接点击，通过 `/api/v1/friend-circle/items` 实时更新列表与地址栏历史记录；网络异常时自动回退至常规链接跳转。
- **增量缓存作用域**：管理端订阅源增删改及同步操作会发出 `X-Rin-Cache-Scope: plugin:friend-circle`，便于 `r2-mirror` 仅增量刷新朋友圈相关镜像页。

<details>
<summary>开发者参考（清单、数据表、API 与 MCP）</summary>

### 插件清单

| 字段 | 值 |
| --- | --- |
| `manifestVersion` | `2` |
| `id` | `friend-circle` |
| `kind` | `plugin` |
| `author` | `openRin` |
| `defaultEnabled` | `true` |
| `workerRoutes` | `["/circle/random"]` |
| `islands` | `{ "circle": "./src/island.ts" }` |
| `serverCapabilities.routes` | `["/v1/admin/friend-circle", "/v1/friend-circle"]` |
| `serverCapabilities.publicReadRoutes` | `["/v1/friend-circle"]` |
| `serverCapabilities.services` | `["db", "router", "queue", "cron", "mcp"]` |

### 数据库表与迁移（`0001_init_friend_circle`）

- `friend_circle_sources`：保存订阅源元数据、启用状态、最近同步状态（`pending` / `ok` / `error`）、错误信息与文章计数。
- `friend_circle_items`：保存聚合后的文章条目，通过 `UNIQUE (source_id, guid)` 去重，单次拉取最多解析 20 条、单源最多保留 30 条，并建立 `(published_at DESC)` 与 `(source_id, published_at DESC)` 索引。

### 公开只读 HTTP API

挂载于 `/api/v1/friend-circle`，无需鉴权（用于 R2 静态镜像实时筛选、分页与随机跳转）：

| 方法与路径 | 说明 |
| --- | --- |
| `GET /items` | 分页返回已启用订阅源的文章与源列表（`page`、`pageSize` 最大 50、可选 `source`），响应带 `Cache-Control: public, max-age=60, s-maxage=120`。 |
| `GET /random` | 从近期文章池随机返回 HTTP `302`（`Cache-Control: no-store`），空列表时回退至 `/circle`。 |

### 管理端 HTTP API

所有接口均挂载于 `/api/v1/admin/friend-circle`，要求 `site:manage` 权限：

| 方法与路径 | 说明 |
| --- | --- |
| `GET /sources` | 分页与关键词搜索订阅源（`page`、`pageSize`、`q`）。 |
| `POST /sources` | 创建订阅源；传 `syncNow: true` 且队列可用时自动入队同步。 |
| `PUT /sources/:id` | 更新订阅源配置或启用状态。 |
| `DELETE /sources/:id` | 删除订阅源及其缓存的全部文章记录。 |
| `POST /sources/:id/sync` | 同步单个订阅源（有队列时入队，否则执行安全内联拉取）。 |
| `POST /sync-all` | 将所有已启用的订阅源批量加入队列。 |
| `POST /import-from-friends` | 从 `friends` 表导入已通过的友链并自动探测 Feed 地址。 |

### 队列、定时任务与 MCP 工具

- **Queue**：任务名 `friend-circle:fetch-feed`，载荷 `{ sourceId: number }`。
- **Cron**：任务 ID `friend-circle:scheduled-sync`，每次最多批量入队 50 个已启用订阅源（不使用 `waitUntil`）。
- **MCP Tool**：`list_friend_circle`（只读），参数 `{ page?, pageSize?, sourceId? }`。

</details>
