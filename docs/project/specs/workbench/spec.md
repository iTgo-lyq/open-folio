# OpenFolio 工作台

OpenFolio 是基于中心 Git 已推送记录的只读工程知识工作台（Next.js App Router + React 19 + Node.js 24，位于 `apps/web`，消费 [共享 UI 组件库](../ui-kit/spec.md)）。工作台不写入任何工程流程状态，聚焦 [Specs 阅读](./specs-reading/spec.md) 与 [Trails 统一追踪](./trails-tracking/spec.md)，仓库内一级导航收敛为 3 槽：`我的仓库`、`Specs`、`Trails`。

## 个人访问、凭据与权限边界

- **账号与会话**：用户自设账号（1–64 字符、去首尾空白后 NFKC 小写唯一、禁控制字符）与密码（8–128 字符，异步 scrypt `N=2^17, r=8, p=1` 加随机盐与等时比较，含每进程并发 2 / 排队 8 与连续 5 次失败暂缓 5 分钟限流）。浏览器仅持有随机 32 字节 `openfolio-v2-account` HttpOnly / SameSite=Lax（HTTPS 下 Secure）Cookie，设备会话 30 天闲置、90 天绝对期限；写操作与主动复制 Token 均强制同源 Origin 检查及 `X-OpenFolio-Revision` 版本核对。
- **多 Token 加密工作台**：单账号最多 32 条 Token 绑定与 32 台设备，持久化于 `OPENFOLIO_DATA_DIR/personal/state.json`（默认 `~/.local/share/open-folio-v2`，`schemaVersion: 2`，目录 `0700`、密钥与状态 `0600`）。Token 经独立 32 字节 `credential-key` 以 AES-256-GCM 加密（AAD 绑定 `[2, accountId, workspaceId, providerId, instanceId]`），经 `identity-key` 计算 HMAC-SHA256 匹配索引；密钥缺失或解密失败拒绝覆盖原数据。
- **仓库授权隔离**：所有仓库 API 每次检查当前设备会话与工作台归属，远端仓库身份与读取权限按「工作台 × 稳定仓库键」在进程内存复用 5 分钟并合并并发检查。代码仓与独立文档仓均使用当前工作台同一 Token 分别校验权限；文档仓失权时仅剥离文档仓内容（降级提示），不阻断仍获授权的代码 Specs 阅读。

## 平台适配、v2 发现与快照采集

- **平台适配层（`apps/web/src/server/providers/`）**：`RepositoryProvider` 封装认证、仓库枚举、`.spectrail/workflow.json` 探测、Git 传输与 `resolvePullRequests`。公开版默认提供 GitHub.com 适配与按账号共享的限流冷却（`GitHubCooldown`）；调用 GitHub `matching-refs` 时必须逐段编码分支名（`branch.split("/").map(encodeURIComponent).join("/")`），保留含 `/` 分支路径斜杠。
- **纯 SpecTrail v2 发现**：仅识别集成分支（默认 `develop`，支持 HTTPS 地址与自定义集成分支手动检查，持久化 `manualRepos` 与限流中断时的 `pending` 队列）下的 `.spectrail/workflow.json`（`schemaVersion: 2`，且 `integrationBranch !== releaseBranch`），不兼容旧版 v1 配置或数据目录。
- **bare Git 采集与不可变快照**：在 `OPENFOLIO_DATA_DIR/repositories-v2/<workspaceId>/<sourceKey>/` 维护独立 bare Git 缓存、按 SHA 去重的 `blobs/` 与最多保留 3 份的不可变 `snapshots/<id>.json`（无数据库，单实例写锁防并发覆盖）。Git 执行严格隔离宿主凭据与配置（`protocol.allow=never` 白名单、`http.followRedirects=false`、临时 `GIT_CONFIG_*` 鉴权头、不 checkout、忽略符号链接与子模块）。共享刷新通过工作台级 `credentialLease` 执行，不继承单个 HTTP 请求的中断信号；后台刷新按活跃 1 分钟 / 空闲 5 分钟自动扫描已接入仓库。

## 已知运行约束与坑点

- Next.js 16 `next dev` 通过反向代理域名访问时会拦截 `/_next/*` 开发资源导致客户端无法水合；跨域名验收须使用 `next start` 生产模式或在本地配置 `allowedDevOrigins`。
- `apps/web/src/ambient.d.ts` 声明 `*.css` / `*.module.css` 模块类型，确保 CI 冷检出在未生成 `next-env.d.ts` 时 `pnpm typecheck` 通过。
- `PersonalProvider` 导出的 `connection` 对象须经细粒度 `useMemo` 保持引用稳定，避免 30 秒会话轮询或偏好更新触发 `WorkspaceProvider` 重复清空快照与重载。
