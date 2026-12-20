# 共享 UI 组件库

`@open-folio/ui`（位于 `packages/ui`）维护 OpenFolio 的设计系统主题 Token、基于 shadcn `base-nova`（`@base-ui/react`）与 Tailwind CSS v4 的标准基础组件，以及独立 Vite 设计系统展示台（Design System Showcase），供 `apps/web` 与 `apps/site` 通过 `workspace:*` 消费。

## 包契约与样式边界

- **设计真源与主题 Token**：仓库根目录 [`DESIGN.md`](../../../DESIGN.md) 为视觉语言唯一真源（暖石窗底、纯白圆角主工作面、陶土主强调、0.5px 发丝线、毛玻璃浮层与移动深色纯黑底面）。`packages/ui/src/styles/globals.css`（导出为 `@open-folio/ui/styles.css`）集中声明全部语义 CSS 变量、`:root` / `.dark` 映射、`@theme inline`、`@utility type-*` 排版阶梯与 `.of-glass*` / `.of-scrim` / `.of-avatar-*` 视觉基元。
- **组件与导出**：包采用 shadcn Monorepo 规范（`packages/ui/components.json` 与 `apps/web/components.json` 同配置 `style: "base-nova"`、`tailwind` v4、`lucide` 图标与 `@open-folio/ui/*` 路径别名），通过 `@open-folio/ui/components/ui/*`、`@open-folio/ui/components/brand-mark`、`@open-folio/ui/lib/*` 及包根入口导出标准组件与工具（`Alert`、`AlertDialog`、`Avatar`、`Badge`、`Button`、`Card`、`Collapsible`、`Dialog`、`DropdownMenu`、`Empty`、`Field`、`Input`、`Label`、`Popover`、`Separator`、`Sheet`、`Skeleton`、`Spinner`、`Switch`、`Tabs`、`Textarea`、`Toast`、`Toggle`、`ToggleGroup`、`Tooltip`、`BrandMark`、`cn`、`avatar-hue`），不持有业务状态或数据请求逻辑。
- **消费与扩展方式**：`apps/web/src/app/globals.css` 通过 `@import "@open-folio/ui/styles.css"` 与 `@source "../"` 统一接入主题并仅保留 `.of-prose`（Markdown 正文排版）与 `.of-lightbox`（大图覆盖层）局部规则；`apps/site/src/index.css` 通过 `@import "@open-folio/ui/styles.css"` 与 `@source "./"` 接入同一主题并仅保留对外落地页局部样式；新增标准组件通过 `pnpm dlx shadcn@latest add <component> -c packages/ui` 安装并按 `DESIGN.md` 适配语义 Token。
- **构建与 Design System Showcase**：包直接导出 TypeScript 源码，由消费方（`apps/web` 通过 `transpilePackages: ["@open-folio/ui"]`，`apps/site` 通过 Vite 源码编译）编译；`pnpm ui:dev` 启动完整 Design System Showcase（覆盖 Foundations、全部已安装组件状态矩阵、Do & Don't 与工作台配方，并支持实时浅/深色切换与 WCAG 对比度检测），`pnpm ui:build` 校验包类型检查与 Vite 构建。
