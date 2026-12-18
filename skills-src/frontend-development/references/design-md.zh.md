# DESIGN.md 建档与维护规范

仓库内 `DESIGN.md`（位于仓库根或前端子包根）是产品视觉与交互一致性的活真源：`AGENTS.md` 管如何研发，`DESIGN.md` 管产品长什么样。本规范对齐社区 [`google-labs-code/design.md`](https://github.com/google-labs-code/design.md) 标准，并与 `shadcn` 的 `DESIGN.md` 设计系统工作流无缝衔接。

## 1. 格式与真源约定

- **YAML Token 是规范真值，正文解释“为什么与用在哪里”**：严禁正文表述与 Token 数值矛盾；不要把单次任务说明或过程日志写入 `DESIGN.md`。
- **Token 嵌入方式**：采用顶部 YAML frontmatter（或按节嵌入的 ```` ```yaml ```` 块）；整份文档内**每个顶层键全局只能定义一次**，重复定义属格式错误。
- **标准顶层 Schema**：

```yaml
---
version: alpha
name: <项目名>
description: <一句话定位与视觉气质>
colors:
  primary: "#1A1C1E"
  on-primary: "#FFFFFF"
  light: # 需双主题时按 light / dark 分组，跨模式角色留在顶层
    canvas: "#FAF9F6"
    surface: "#FFFFFF"
    ink: "#1A1C1E"
  dark:
    canvas: "#111214"
    surface: "#181A1D"
    ink: "#EDEDEF"
typography:
  display:
    fontFamily: "Public Sans, system-ui, sans-serif"
    fontSize: "2.25rem"
    fontWeight: 600
    lineHeight: 1.15
    letterSpacing: "-0.02em"
  body:
    fontFamily: "Public Sans, system-ui, sans-serif"
    fontSize: "0.9375rem"
    fontWeight: 400
    lineHeight: 1.6
rounded:
  sm: "4px"
  md: "8px"
  lg: "12px"
  full: "9999px"
spacing:
  xs: "4px"
  sm: "8px"
  md: "16px"
  lg: "24px"
components:
  button-primary:
    backgroundColor: "{colors.primary}"
    textColor: "{colors.on-primary}"
    rounded: "{rounded.md}"
    height: "36px"
    padding: "0 14px"
  button-primary-hover:
    backgroundColor: "#2C2F33"
---
```

- **Token 约束**：
  - 允许的顶层 Token 组：`colors`、`typography`、`rounded`、`spacing`、`motion`（可选）、`components`（不要自造冲突顶层键）；
  - `components` 可通过 `{colors.primary}`、`{rounded.md}`、`{typography.body}` 引用基础 Token；基础 Token 之间不互相引用；组件状态用同级键表达（如 `button-primary-hover`）；
  - 保留项目既有颜色格式（默认推荐 Hex；若项目源码本身以 `oklch()` / `hsl()` 为真源则保持一致）；`typography` 仅写实际存在的属性（`fontFamily`、`fontSize`、`fontWeight`、`lineHeight`、`letterSpacing`）；`components` 子属性限定使用标准键（`backgroundColor`、`textColor`、`typography`、`rounded`、`padding`、`size`、`height`、`width`）；
  - 外部源码引用用行内代码 `` `@path/to/file.ext` ``（路径始终相对 `DESIGN.md` 所在目录解析，不用前导 `/`）。

## 2. 标准正文小节（按序选用，空节省略）

不相关的章节直接省略，绝不为凑齐结构编造未落地的规则；**保留以下英文标准标题或等价规范小节名**，避免同名标题重复：

1. `## Overview`：产品受众、界面气质、默认信息密度（宽松 / 均衡 / 紧凑）与核心视觉北极星。
2. `## Colors`：色彩角色分工、语义映射与亮暗色策略；说明主色与状态色使用克制边界。
3. `## Typography`：字体族（含商用字体的开源替代字体）、字阶规格与各自用途。
4. `## Layout`：间距基准、容器宽度、栅格/分栏规律与响应式折叠策略。
5. `## Elevation & Depth`：明确是扁平细线分层还是阴影层级，并给出具体阴影值或细线规则。
6. `## Shapes`：圆角梯阶对应哪些组件，以及**控件统一基准高度**（按钮、输入框、选择器、标签栏等同步高度，便于 `shadcn` 对齐）。
7. `## Motion & Micro-interaction`（可选）：仅在定义了明确动效时长、缓动或禁用策略时保留。
8. `## Voice & Content Strategy`（可选）：界面按钮、报错与空态的文案口径。
9. `## Components`：核心组件配方（按钮、表单输入、卡片、反馈、遮罩等）及其 hover / focus / active / error / disabled 状态与焦环（ring 或 outline）规范；可直接用 `` `@packages/ui/...` `` 指向真实源码。
10. `## Do's and Don'ts`（**高优先级**）：列出经确认的硬红线（`Do` / `Don't` 开头并写明具体值，如禁用哪些圆角/阴影/装饰件、主按钮数量上限等）；`shadcn` 与日常开发优先精读本节。
11. `## Known Gaps`（推荐）：显式列出尚未定义的暗色配对、未覆盖状态或缺失组件，防止后续 Agent 自行脑补虚构规范。

## 3. 三种生命周期维护流程

### A. 0→1 新建（Seed 模式，尚无现成样式代码）
1. 先结合业务与 `frontend-design`（若已安装）收敛视觉方向；
2. 写入精简版 `DESIGN.md`：只写已确认的方向、核心色板、字体、几何与 `Do's and Don'ts`，顶部注明这是待落地的方向种子，**不凭空虚构几十个未使用的 Token**；
3. 交由 `shadcn` skill 将 `DESIGN.md` 映射到项目 CSS 变量与组件 `cva` 变体；首批主题与核心组件落地后，立即用真实落地值回填 `DESIGN.md` 完成转正。

### B. 存量项目建档（Scan 模式，已有代码但缺 `DESIGN.md`）
1. 按优先级扫描源码提取**真实在用**的资产：① CSS 变量 / Tailwind `@theme` 样式文件；② `components.json` 与共享组件库源码；③ 全局布局/排版样式；④ 必要时结合浏览器实测计算样式补齐缺失值；
2. 仅沉淀真实复用中的 Token 与组件配方，绝不编造未使用变量；
3. 无法从代码直接推导的定性信息（气质描述、视觉北极星、明确不想像的反面参考、`Do's and Don'ts`），分不超过 1–2 轮简短询问用户确认后定稿。

### C. 日常迭代与防漂移（Refresh / Merge 模式）
- **严禁静默覆盖**：仓库已有 `DESIGN.md` 时，任何大范围重写前必须先向用户展示现况并确认策略（`增量合并 / 局部刷新 / 改版重写`）。
- **同步回写触发条件**：仅当本次改动涉及以下共享层变更时，在同一提交或 Change 内同步更新 `DESIGN.md`：
  - 新增、删除或调整共享语义 Token、亮暗色映射、字体/字阶、圆角/阴影/控件基准高度；
  - 改动共享组件公开视觉变体、焦环或交互状态契约；
  - 经用户确认新增或修订长期视觉红线（`Do's and Don'ts`），或补齐原 `Known Gaps`。
  - *普通业务页面仅消费既有 Token 与组件时，不修改 `DESIGN.md`。*
- **格式与回归校验**：变更 `DESIGN.md` 后，可按需运行官方校验工具检查 Schema、断链引用与 WCAG 对比度：
  ```bash
  npx @google/design.md lint DESIGN.md
  npx @google/design.md diff <old-DESIGN.md> DESIGN.md
  ```
