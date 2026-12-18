# OpenFolio 工作台

OpenFolio 是基于中心 Git 已推送记录的只读工程知识工作台（Next.js App Router + React 19 + Node.js 24，位于 `apps/web`，消费 [共享 UI 组件库](../ui-kit/spec.md)）。工作台不写入任何工程流程状态，聚焦 [Specs 阅读](./specs-reading/spec.md)、[Trails 统一追踪](./trails-tracking/spec.md) 与按需原型预览：默认一级导航为 3 槽（`我的仓库`、`Specs`、`Trails`），当独立文档仓根目录存在 `prototypes.json` 时自动启用第 4 槽 **「原型」**（覆盖桌面展开侧栏、收起态浮动胶囊与移动端底栏）。

## 个人访问、凭据与权限边界

- **账号与会话**：用户自设账号（1–64 字符、去首尾空白后 NFKC 小写唯一、禁控制字符）与密码（8–128 字符，异步 scrypt `N=2^17, r=8, p=1` 加随机盐与等时比较，含每进程并发 2 / 排队 8 与连续 5 次失败暂缓 5 分钟限流）。浏览器仅持有随机 32 字节 `openfolio-v2-account` HttpOnly / SameSite=Lax（HTTPS 或多级反向代理 `X-Forwarded-Proto` 首段为 `https` 下 `Secure`）Cookie，设备会话 30 天闲置、90 天绝对期限；写操作与主动复制 Token 均强制同源 Origin 检查及 `X-OpenFolio-Revision` 版本核对。
- **多 Token 加密工作台**：单账号最多 32 条 Token 绑定与 32 台设备，持久化于 `OPENFOLIO_DATA_DIR/personal/state.json`（默认 `~/.local/share/open-folio-v2`，`schemaVersion: 2`，目录 `0700`、密钥与状态 `0600`）。Token 经独立 32 字节 `credential-key` 以 AES-256-GCM 加密（AAD 绑定 `[2, accountId, workspaceId, providerId, instanceId]`），经 `identity-key` 计算 HMAC-SHA256 匹配索引；密钥缺失或解密失败拒绝覆盖原数据。
- **仓库授权隔离**：所有仓库 API 每次检查当前设备会话与工作台归属，远端仓库身份与读取权限按「工作台 × 稳定仓库键」在进程内存复用 5 分钟并合并并发检查。代码仓与独立文档仓均使用当前工作台同一 Token 分别校验权限；文档仓失权时读取侧仅剥离文档仓内容（降级提示），不阻断仍获授权的代码 Specs 阅读；低权限调用方触发共享刷新时保留已有有效共享文档仓数据与 PR 元信息（`docStatus: "preserved-denied"`），绝不覆盖污染高权限用户视图。

## 平台适配、v2 发现与快照采集

- **平台适配层（`apps/web/src/server/providers/`）**：`RepositoryProvider` 封装认证、仓库枚举、`.spectrail/workflow.json` 探测、Git 传输与 `resolvePullRequests`。公开版默认提供 GitHub.com 适配与按账号共享的限流冷却（`GitHubCooldown`）；调用 GitHub `matching-refs` 时必须逐段编码分支名（`branch.split("/").map(encodeURIComponent).join("/")`），保留含 `/` 分支路径斜杠。
- **纯 SpecTrail v2 发现**：仅识别集成分支（默认 `develop`，支持 HTTPS 地址与自定义集成分支手动检查，持久化 `manualRepos` 与限流中断时的 `pending` 队列）下的 `.spectrail/workflow.json`（`schemaVersion: 2`，且 `integrationBranch !== releaseBranch`），不兼容旧版 v1 配置或数据目录。
- **共享 bare Git 采集、双仓解耦与不可变快照**：按仓库与集成分支键 `sourceKey = hash([repoKey, integrationBranch])` 在 `OPENFOLIO_DATA_DIR/repositories-v3/<sourceKey>/` 跨工作台共享单一实例，包含代码仓浅拉取 bare 缓存（`repo.git`，`--depth=1`）、文档仓 bare 缓存（`docs.git`）、按 SHA 去重的 `blobs/`、`trail-history.json` 与最多保留 3 份的不可变 `snapshots/<id>.json`（叠加每仓库上限 3 份的进程内热快照缓存；无数据库，单实例 `writer.lock` 防多进程写冲突）。代码仓与文档仓按各自 commit 独立复用已有扫描产物与磁盘 `blobs/`，仅对变化侧执行 Git 扫描。Git 执行严格隔离宿主凭据与配置（`protocol.allow=never` 白名单、`http.followRedirects=false`、临时 `GIT_CONFIG_*` 鉴权头、不 checkout、忽略符号链接与子模块）。共享刷新通过工作台级 `credentialLease` 串行队列执行，调用方私有认证/限流错误不写入共享错误表且不跨用户透传；后台刷新按 `(repoKey, integrationBranch)` 去重，按活跃 1 分钟 / 空闲 5 分钟自动扫描，并按 `RefreshOutcome.docStatus` 在候选工作台绑定间自动故障切换。
- **路径鉴权 bare-Git 静态文件代理与原型工作台**：
  - 提供 `GET|HEAD /api/repositories/[key]/trail-files/[ctx]/[snapshot]/[trailScope]/[...filePath]`，将 UTF-8 base64url 编码的连接/仓库上下文 `[ctx]`（上限 1024 字节）、快照 ID 与 `~` 编码的合法 Trail 根范围 `[trailScope]` 嵌入 URL 路径段而非 query string，确保 HTML 内部相对路径资源（ES Module `./*.js`、`./*.css`、`../assets/*`、`fetch('./data.json')`）原生继承鉴权与快照版本。
  - 每次请求严格校验设备会话、代码仓与文档仓读权限（失权直接返回 `403`，不降级）；通过纯只读无 `mkdtemp` 流式 `readBareBlob` 直读共享 `docs.git`（不读写 `docs.git/config`、强制 `--literal-pathspecs` 与 `core.hooksPath=/dev/null`、逐段拒绝 `/` 与 `..` 穿越、仅放行 `100644`/`100755` 普通 blob、单文件上限 `25 MB`），按扩展名返回准确 MIME 与单一 `X-Frame-Options: SAMEORIGIN` + `Content-Security-Policy: frame-ancestors 'self'`（`apps/web/next.config.ts` 全局 `DENY` 规则仅豁免 `trail-files` 路径）。
  - 刷新时解析文档仓根目录 `prototypes.json`（`schemaVersion: 2`，互斥分组/叶子递归树，深度 ≤ 16、节点 ≤ 500、全树 ID 唯一；每个视口支持单字符串或 `{ light, dark }` 成对双链接，Trail 相对路径可附带 `?query`/`#hash` 后缀）并校验目标 Trail 与 blob 存在性，结果挂于 `Snapshot.prototypes`（含 `trailPrototypes` 反向索引与按主题细粒度 `viewportErrors`；无文档仓权限时随 `withoutDocuments` 一并脱敏清除）。「原型」页按 `useTheme()` 实时随系统浅/深色切换对应目标（覆盖分组网格缩略图、叶子预览与新标签页打开链接）；选中分组展示直接子原型多状态总览网格（HTML 采用前端 `ResizeObserver` CSS 缩放 `inert` mini `<iframe>`，不做服务端截图），选中叶子时将 PC / iPad（`820px`）/ 手机（`390px`）视口切换与「查看来源 Trail」收至顶部工具栏（窄屏折叠为图标按钮）；叶子 HTML 采用 `<Reader layout="bleed" readingControls={false}>` 全幅无边框铺满渲染（PC 满幅、iPad/手机居中全高设备框），去掉局部刷新按钮并随顶栏工作台手动刷新同步重载，右下角提供磨砂悬浮「在新标签页打开」按钮；失效 `?p=<id>` 深链显式展示恢复空态。
- **统一 Trail 与原型匿名只读分享及 Agent 文本入口**：
  - 登录工作台 Trail 详情顶栏（`ShareManager`）与「原型」页顶栏（`PrototypeShareManager`，覆盖分组与叶子视图）均提供「分享」弹层，通过鉴权同源接口 `POST /api/share-links`（校验设备会话、同源 Origin、`X-OpenFolio-Revision`、代码仓与文档仓读权及目标存在性）原子持久化不可变内容哈希短链至 `OPENFOLIO_DATA_DIR/share-links/<shortId>.json`（按 `kind` 判别 `topic|change|spike` 与 `prototypes`，仅存规范目标与跨快照稳定阅读定位 `tdoc`/`anchor`/`raw` 或 `p`/`vp`，不存凭据与正文）：Trail 分享返回网页短链 `/s/<shortId>` 与 Agent 文本短链 `/s/<shortId>/agent`（离线 CLI 亦支持无状态长链 `/share?...` 与 `/share/agent?...`）；原型分享仅返回网页短链 `/s/<shortId>`（`/s/<shortId>/agent` 命中原型短链返回 `404 SHARE_AGENT_UNSUPPORTED`）。
  - 匿名只读接口均遍历已绑定未停追工作台凭据并校验代码仓与文档仓双仓读权（无文档仓权限自动故障切换至其他候选工作台，全部失权统一返回 `404/403 SHARE_UNAVAILABLE`），固定快照资源淘汰返回 `409 SHARE_VERSION_CHANGED`，静态文件代理按扩展名返回准确 MIME、`X-Frame-Options: SAMEORIGIN` 与沙箱 CSP（`apps/web/next.config.ts` 全局 `DENY` 仅豁免 `trail-files`、`shared-trails/trail-files` 与 `shared-prototypes/trail-files`；超限错误不透传内部仓库路径），其余公开分享响应固定 `no-store`、`nosniff`、`no-referrer`、`noindex, nofollow` 与 `X-Frame-Options: DENY`：
    - **Trail 分享（`GET|HEAD /api/shared-trails/...`）**：严格单 Trail 白名单投影（含轻量关联摘要，绝不泄露其他 Trail、仓库目录、账号或 Token）；Agent 文本入口（`/share/agent` 与 `/s/<shortId>/agent`，短链禁止覆盖目标参数）返回 `text/plain; charset=utf-8` Markdown（含元信息、状态 JSON、PR 信息、第一层材料目录、512 KiB 阈值内全文或分篇链接、相对链接改写与外部 `https://` 图片原样保留）；网页分享页复用 `PublicShell` + `SharedProvider` + `TrailDetail` + `DocumentSheet`。
    - **原型分享（`GET|HEAD /api/shared-prototypes/...`）**：仅接受已持久化的 `shortId`（不提供按任意 `repository` 查询串枚举的无状态接口）；`index` 白名单投影整棵 `prototypes.json` 目录并剥离 `trailKey`/`trailTitle`/`trailArchived`/`trailPrototypes`/内部 `source.id` 与文档仓路径，将 Trail 叶子作用域映射为公开 `leafId`；`trail-files/[shortId]/[snapshot]/[leafId]/[...path]` 由服务端按 `leafId` 反查真实目录，拒绝 `change.json`/`topic.json`/`spike.json` 与 `*.md`/`*.markdown`（返回非鉴权 `403 SHARE_FILE_FORBIDDEN`），图片型叶子仅放行视口配置内精确路径；网页分享页（`/s/<shortId>`）通过 `PublicShell` + `SharedPrototypesProvider` 复用 `Prototypes`（初始定位至短链保存的 `p`/`vp`，允许切换整棵原型树、视口与明暗双链接，隐藏「查看来源 Trail」与「分享」入口）。

## 生产服务托管与运维约束

- **单实例常驻托管（`scripts/service.mjs`、`scripts/lib/service-config.mjs`）**：通过根命令 `pnpm service:start|stop|restart|status|logs` 直接托管 `next start` 生产进程，仅暴露 `OPENFOLIO_HOST`（默认 `::`）、`OPENFOLIO_PORT`（默认 `11117`）与 `OPENFOLIO_DATA_DIR`（默认 `~/.local/share/open-folio-v2`）并在启动时 fail-fast 校验。
- **双槽无中断构建与健康探活**：生产构建在交替槽位 `.next-service-a` / `.next-service-b` 执行，`next.config.ts` 仅对受管服务槽位指向独立的 gitignored `tsconfig.service-<slot>.json`，防止构建失败中断在线服务或改写 `apps/web/tsconfig.json`；`restart --no-build` 沿用当前活跃槽位。启动前预检端口占用，启动后执行双栈（`[::1]` 与 `127.0.0.1`）`GET /api/session` 探活，日志尾读限制在最后 256 KiB。

## 已知运行约束与坑点

- Next.js 16 `next dev` 通过反向代理域名访问时会拦截 `/_next/*` 开发资源导致客户端无法水合；跨域名验收须使用 `next start` 生产模式或在本地配置 `allowedDevOrigins`。
- `apps/web/src/ambient.d.ts` 声明 `*.css` / `*.module.css` 模块类型，确保 CI 冷检出在未生成 `next-env.d.ts` 时 `pnpm typecheck` 通过。
- `PersonalProvider` 导出的 `connection` 对象须经细粒度 `useMemo` 保持引用稳定，避免 30 秒会话轮询或偏好更新触发 `WorkspaceProvider` 重复清空快照与重载。
