# Specs 阅读与文档渲染

Specs 阅读从代码仓所选集成分支固定提交的 `workflow.json.specsPath` 目录呈现当前已实现能力树，与[OpenFolio 工作台](../spec.md)共用三栏阅读布局与快照隔离策略。

## 能力目录与渲染契约

- **动态 `specsPath` 能力树**：递归扫描 `<specsPath>/<capability-path>/spec.md`（与 [SpecTrail 契约](../../spec-trail/spec.md) 保持一致），目录中仅含 `spec.md` 的节点具备正文，中间目录仅作折叠命名空间；能力显示名取首个 H1 标题，目录折叠态按工作台与仓库隔离保存在浏览器本机。
- **Markdown 与媒体安全**：使用 GFM 渲染并跳过原生 HTML；移除合法 YAML Front-Matter 但保留行号偏移；仓库图片经文件头魔数校验（PNG/JPEG/GIF/WebP/AVIF），SVG 经 `saxes` 严格校验 UTF-8 XML 1.0 且根元素位于 SVG 命名空间（拒绝 DTD 与处理指令），响应附 `nosniff` 与沙箱 CSP；同时放开无凭据外部 `https://` 图片（拒绝 `http:`、`data:`、`javascript:`、`blob:` 及含 `username`/`password` URL）在工作台与匿名分享页经浏览器直连加载（强制内联 `<img>` 与 Lightbox 均带 `referrerPolicy="no-referrer"`，不经服务端代理），支持 Lightbox 缩放查看并在加载失败时呈现行内降级提示。
- **Mermaid 流程图沙箱**：`language-mermaid` 围栏块在严格 CSP 沙箱 `<iframe>`（`/diagram-renderer`，`sandbox="allow-scripts"`，静态分发内置 `mermaid` 与 `/mermaid-renderer.js`）中渲染为静态图后以图片展示，支持 `elk` 布局、`neo` 风格、浅/深陶土主题随动、流程图 V 形开口箭头、Lightbox 放大与源码折叠查看；渲染失败降级展示源码。`/diagram-renderer/library` 读取 `node_modules/mermaid/dist/mermaid.min.js` 时须标注 `/* turbopackIgnore: true */` 避免打包器将路径改写为模块编号。

## 跨文档链接与反链

- **相对与跨仓链接**：代码仓 Specs 内相对链接限定解析在 `specsPath` 范围内；文档仓 Trail 内的 Markdown 链接支持指向同提交 Trail 附属文档/图片，亦支持以相对路径或 `<specsPath>/...` 直链打开代码仓对应 Spec；附加文档抽屉（`DocumentSheet`）按 `da` 查询参数滚动定位目标章节锚点。
- **相关 Trails 反链**：索引阶段扫描 Trail Markdown 链接与显式 `<specsPath>/.../spec.md` 路径引用，在 Spec 文末按创建时间倒序展示最新 5 项关联 Trail（Topic / Change / Spike），点击直达对应 Trail 详情。
