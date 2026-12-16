# 共享 UI 组件库

`@open-folio/ui`（位于 `packages/ui`）维护 OpenFolio 的基础 React 组件、公共主题 token 与独立 Vite 组件预览，供 `apps/web` 通过 `workspace:*` 消费。

## 包契约与样式边界

- **组件与导出**：包入口导出基础交互与布局组件（`Button`、`IconButton`、`Badge`、`EmptyState`、`Card`、`Tabs`、`TabbedCard`、`BrandMark`、`Avatar`、`Input`、`Textarea`、`Field`、`Menu`、`Popover`、`Dialog`、`Sheet`、`Tooltip`、`SegmentedControl`、`Switch`、`Skeleton`），不持有工作台业务状态或数据请求逻辑。
- **主题与样式隔离**：公共样式经 `@open-folio/ui/styles.css` 在应用入口引入一次，使用 `of-ui-` 类名前缀与 `--of-*` CSS 变量（中性窗底、陶土强调、玻璃材质、浅/深主题 token）；业务组合样式留在 `apps/web` 的局部 CSS Modules 中，不依赖 Tailwind 运行时工具类。
- **构建与预览**：包直接导出 TypeScript 源码，由消费方（`apps/web` 通过 `transpilePackages: ["@open-folio/ui"]`）编译；`pnpm ui:dev` 启动独立组件预览，`pnpm ui:build` 校验包类型检查与 Vite 构建。
