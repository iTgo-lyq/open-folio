# @open-folio/ui

OpenFolio 共享设计系统与标准 UI 组件库，基于 **Tailwind CSS v4**、**shadcn `base-nova`（`@base-ui/react`）** 与 **Lucide** 图标构建，视觉真源维护在仓库根目录 [DESIGN.md](../../DESIGN.md)。

## 使用方式

消费方在全局样式入口引入主题样式并声明 Tailwind 扫描范围：

```css
@import "@open-folio/ui/styles.css";
@source "../";
```

组件按 shadcn Monorepo 子路径导入（或从 `@open-folio/ui` 根入口导入）：

```tsx
import { Button } from "@open-folio/ui/components/ui/button";
import { Badge } from "@open-folio/ui/components/ui/badge";
import { Spinner } from "@open-folio/ui/components/ui/spinner";

<Button disabled={saving} onClick={save}>
  {saving && <Spinner data-icon="inline-start" />}
  保存
</Button>
<Badge variant="success">已合入</Badge>
```

- 明暗主题通过 `<html class="dark">` 驱动，语义 Token 与排版阶梯（`type-doc-h1`、`type-page-title`、`type-section`、`type-card-title`、`type-prose`、`type-body`、`type-caption`、`type-mono`）统一定义在 `src/styles/globals.css`。
- Base UI 组合约定：自定义触发器使用 `render` 属性（非原生按钮补充 `nativeButton={false}`）；`ToggleGroup` 使用数组值 `value={[...]}`；加载态使用 `Spinner` + `disabled`。

## 新增组件

```bash
pnpm dlx shadcn@latest info -c packages/ui --json
pnpm dlx shadcn@latest add <component> -c packages/ui
```

安装后按 `DESIGN.md` 核对圆角、发丝线、毛玻璃与语义 Token，并同步更新 `src/index.ts` 与 `preview/` Showcase。

## Design System Showcase 与校验

- `pnpm ui:dev`：在 `http://127.0.0.1:10683` 启动设计系统展示台（Foundations、实时 WCAG 对比度、全量组件状态矩阵、Do & Don't 与工作台配方）。
- `pnpm ui:build`：执行 `tsc --noEmit && vite build` 校验类型与预览产物（`dist/` 不入 Git）。
- `node .agents/skills/shadcn/scripts/showcase-coverage.mjs packages/ui/src/components/ui packages/ui/preview`：校验 Showcase 覆盖全部已安装组件。
