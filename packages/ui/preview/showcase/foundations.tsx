import {
  BookOpen,
  Compass,
  FlaskConical,
  GitBranch,
  GitPullRequest,
  House,
  KeyRound,
  RefreshCw,
} from "lucide-react";
import { Separator } from "@open-folio/ui/components/ui/separator";
import { ColorPair } from "./color-pair";

const COLOR_PAIRS = [
  { name: "Working surface / Primary ink", background: "background", foreground: "foreground" },
  { name: "Working surface / Secondary ink", background: "background", foreground: "foreground-secondary" },
  { name: "Working surface / Muted ink", background: "background", foreground: "muted-foreground" },
  { name: "Window canvas / Primary ink", background: "window", foreground: "foreground" },
  { name: "Primary CTA / On primary", background: "primary", foreground: "primary-foreground" },
  { name: "Primary soft / Primary text", background: "primary-soft", foreground: "primary-text" },
  { name: "Success soft / Success", background: "success-soft", foreground: "success" },
  { name: "Warning soft / Warning", background: "warning-soft", foreground: "warning" },
  { name: "Destructive soft / Destructive", background: "destructive-soft", foreground: "destructive" },
  { name: "Tooltip / On tooltip", background: "tooltip", foreground: "tooltip-foreground" },
  { name: "Subtle surface / Primary ink", background: "surface-subtle", foreground: "foreground" },
  { name: "Muted track / Secondary ink", background: "muted", foreground: "foreground-secondary" },
] as const;

const PALETTE_SWATCHES = [
  { name: "Window", token: "--window" },
  { name: "Background", token: "--background" },
  { name: "Subtle", token: "--surface-subtle" },
  { name: "Muted", token: "--muted" },
  { name: "Control", token: "--control-bg" },
  { name: "Border", token: "--border" },
  { name: "Input", token: "--input" },
  { name: "Ring", token: "--ring" },
  { name: "Primary", token: "--primary" },
  { name: "Primary Hover", token: "--primary-hover" },
  { name: "Success", token: "--success" },
  { name: "Warning", token: "--warning" },
  { name: "Destructive", token: "--destructive" },
] as const;

const TYPE_SPECIMENS = [
  { token: "type-doc-h1", spec: "30px / 1.3 / 700 / -0.02em", use: "Spec H1 与 Trail 详情标题", sample: "共享 UI 组件库契约与样式边界" },
  { token: "type-page-title", spec: "26px / 1.25 / 680 / -0.015em", use: "目录页首标题", sample: "我的仓库 · Trails" },
  { token: "type-section", spec: "19.5px / 1.45 / 650", use: "正文章节与关联区标题", sample: "相关 Trails 与交付记录" },
  { token: "type-card-title", spec: "15px / 1.45 / 650", use: "卡片、抽屉与分组标题", sample: "重构 OpenFolio 前端底座" },
  { token: "type-prose", spec: "15.5px / 1.85 / 400 / 0.005em", use: "长文 Markdown 阅读正文", sample: "以中心 Git 已推送记录为真源，阅读 Specs 与研发过程档案。" },
  { token: "type-body", spec: "13.5px / 1.6 / 400", use: "默认工作台列表与表单文字", sample: "4 个可阅读仓库 · 由 Token「工作项目」发现" },
  { token: "type-caption", spec: "12px / 1.5 / 400", use: "元数据、时间戳与辅助说明", sample: "develop · 4a3b015 · 上次更新 10:24" },
  { token: "type-mono", spec: "12px / 1.6 / 400 / Mono", use: "分支名、提交哈希与路径", sample: "change/frontend-shadcn-foundation" },
] as const;

const SPACING_STEPS = [
  { name: "xs", value: "4px", width: "w-1", role: "图标与徽章内边距" },
  { name: "sm", value: "8px", width: "w-2", role: "按钮与同类元素间距" },
  { name: "md", value: "12px", width: "w-3", role: "工具栏与卡片内块间距" },
  { name: "lg", value: "16px", width: "w-4", role: "表单字段组与区域间距" },
  { name: "xl", value: "24px", width: "w-6", role: "页面区块分隔" },
  { name: "2xl", value: "36px", width: "w-9", role: "大段阅读留白" },
] as const;

const RADIUS_STEPS = [
  { token: "rounded-sm", px: "6px", use: "Badge、Tooltip、行内代码、筛选 Chip" },
  { token: "rounded-lg", px: "8px", use: "Button、Input、Tabs、侧栏导航项" },
  { token: "rounded-xl", px: "12px", use: "Card、Popover、Menu、看板列、Alert" },
  { token: "rounded-2xl", px: "14px", use: "主内容圆角工作面、设置分组列表" },
  { token: "rounded-3xl", px: "16px", use: "Dialog、Sheet、登录卡片" },
  { token: "rounded-4xl", px: "9999px", use: "悬浮玻璃胶囊、Switch、圆形头像" },
] as const;

export function FoundationsSection() {
  return (
    <section id="foundations" className="flex flex-col gap-10">
      <div className="flex flex-col gap-1.5">
        <h2 className="type-page-title text-foreground">Foundations</h2>
        <p className="type-body text-foreground-secondary">
          全部 Token 源自 <code className="type-mono rounded-sm bg-muted px-1.5 py-0.5">DESIGN.md</code>（提取自 <code className="type-mono rounded-sm bg-muted px-1.5 py-0.5">open-folio-v1</code>），由 <code className="type-mono rounded-sm bg-muted px-1.5 py-0.5">.dark</code> 驱动明暗切换。
        </p>
      </div>

      {/* Color Roles */}
      <div className="flex flex-col gap-4">
        <h3 className="type-section text-foreground">色彩角色与实时 WCAG 对比度</h3>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          {COLOR_PAIRS.map((pair) => (
            <ColorPair
              key={pair.name}
              name={pair.name}
              background={pair.background}
              foreground={pair.foreground}
            />
          ))}
        </div>
      </div>

      {/* Palette */}
      <div className="flex flex-col gap-4">
        <h3 className="type-section text-foreground">核心色板</h3>
        <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4 lg:grid-cols-7">
          {PALETTE_SWATCHES.map((swatch) => (
            <div
              key={swatch.token}
              className="flex flex-col overflow-hidden rounded-lg bg-card shadow-xs"
            >
              <div
                className="h-12 w-full border-b-[0.5px] border-border"
                style={{ backgroundColor: `var(${swatch.token})` }}
              />
              <div className="flex flex-col px-2.5 py-2">
                <span className="truncate text-xs font-medium text-foreground">
                  {swatch.name}
                </span>
                <span className="truncate font-mono text-[10.5px] text-muted-foreground">
                  {swatch.token}
                </span>
              </div>
            </div>
          ))}
        </div>
      </div>

      <Separator />

      {/* Typography */}
      <div className="flex flex-col gap-4">
        <h3 className="type-section text-foreground">排版阶梯</h3>
        <div className="overflow-x-auto rounded-xl bg-card shadow-xs">
          <table className="w-full border-collapse text-left">
            <thead>
              <tr className="border-b-[0.5px] border-border bg-surface-subtle text-xs text-foreground-secondary">
                <th className="px-3.5 py-2.5 font-medium">Token</th>
                <th className="px-3.5 py-2.5 font-medium">规格</th>
                <th className="px-3.5 py-2.5 font-medium">用途</th>
                <th className="px-3.5 py-2.5 font-medium">示例</th>
              </tr>
            </thead>
            <tbody>
              {TYPE_SPECIMENS.map((row) => (
                <tr
                  key={row.token}
                  className="border-b-[0.5px] border-border last:border-b-0"
                >
                  <td className="px-3.5 py-3 font-mono text-xs text-primary-text">
                    {row.token}
                  </td>
                  <td className="px-3.5 py-3 font-mono text-xs whitespace-nowrap text-muted-foreground">
                    {row.spec}
                  </td>
                  <td className="px-3.5 py-3 text-xs whitespace-nowrap text-foreground-secondary">
                    {row.use}
                  </td>
                  <td className="max-w-md px-3.5 py-3">
                    <span className={`${row.token} block truncate text-foreground`}>
                      {row.sample}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="max-w-[740px] rounded-xl bg-surface-subtle p-5 shadow-[inset_0_0_0_0.5px_var(--border)]">
          <p className="type-prose text-foreground">
            OpenFolio 以中心仓库已推送记录为唯一依据，将能力说明{" "}
            <code className="type-mono rounded-sm bg-muted px-1.5 py-0.5">
              docs/project/specs
            </code>{" "}
            与研发档案{" "}
            <a
              href="#recipes"
              className="text-primary-text underline decoration-primary-line underline-offset-3"
            >
              Trails（Topic · Change · Spike）
            </a>{" "}
            组织在同一套克制的阅读节奏里，让设计决策、讨论记录与最终实现始终可回溯。
          </p>
        </div>
      </div>

      <Separator />

      {/* Spacing & Radius */}
      <div className="grid gap-8 lg:grid-cols-2">
        <div className="flex flex-col gap-4">
          <h3 className="type-section text-foreground">间距阶梯</h3>
          <div className="flex flex-col divide-y divide-border rounded-xl bg-card p-4 shadow-xs">
            {SPACING_STEPS.map((step) => (
              <div
                key={step.name}
                className="flex items-center gap-4 py-2.5 first:pt-0 last:pb-0"
              >
                <span className="w-10 font-mono text-xs text-primary-text">
                  {step.name}
                </span>
                <span className="w-10 font-mono text-xs text-muted-foreground">
                  {step.value}
                </span>
                <span className={`${step.width} h-3 rounded-xs bg-primary`} />
                <span className="ml-auto text-xs text-foreground-secondary">
                  {step.role}
                </span>
              </div>
            ))}
          </div>
        </div>

        <div className="flex flex-col gap-4">
          <h3 className="type-section text-foreground">圆角阶梯</h3>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            {RADIUS_STEPS.map((step) => (
              <div
                key={step.token}
                className="flex flex-col gap-2 rounded-xl bg-surface-subtle p-3 shadow-[inset_0_0_0_0.5px_var(--border)]"
              >
                <div
                  className={`${step.token} h-10 w-full bg-card shadow-xs`}
                />
                <div className="flex flex-col gap-0.5">
                  <span className="font-mono text-xs font-medium text-foreground">
                    {step.token} · {step.px}
                  </span>
                  <span className="text-[11.5px] leading-snug text-muted-foreground">
                    {step.use}
                  </span>
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Elevation & Glass + Icons */}
      <div className="grid gap-8 lg:grid-cols-2">
        <div className="flex flex-col gap-4">
          <h3 className="type-section text-foreground">层级与玻璃材质</h3>
          <div className="grid grid-cols-2 gap-4 rounded-xl bg-window p-5">
            <div className="flex flex-col gap-1 rounded-lg bg-card p-3.5 shadow-xs">
              <span className="text-xs font-medium">shadow-xs</span>
              <span className="text-[11px] text-muted-foreground">
                轮廓按钮、激活分段、看板卡片
              </span>
            </div>
            <div className="flex flex-col gap-1 rounded-xl bg-card p-3.5 shadow-surface">
              <span className="text-xs font-medium">shadow-surface</span>
              <span className="text-[11px] text-muted-foreground">
                主内容圆角工作面、登录卡片
              </span>
            </div>
            <div className="of-glass flex flex-col gap-1 rounded-xl p-3.5">
              <span className="text-xs font-medium">of-glass + shadow-pop</span>
              <span className="text-[11px] text-muted-foreground">
                菜单、弹层、Toast 浮层
              </span>
            </div>
            <div className="of-glass-capsule flex flex-col gap-1 rounded-4xl px-4 py-3.5">
              <span className="text-xs font-medium">of-glass-capsule</span>
              <span className="text-[11px] text-muted-foreground">
                窄轨悬浮胶囊与移动底栏
              </span>
            </div>
          </div>
        </div>

        <div className="flex flex-col gap-4">
          <h3 className="type-section text-foreground">图标规范（Lucide）</h3>
          <div className="flex flex-col gap-4 rounded-xl bg-card p-5 shadow-xs">
            <div className="flex flex-wrap items-center gap-4 text-foreground">
              <House className="size-4" />
              <BookOpen className="size-4" />
              <GitPullRequest className="size-4" />
              <Compass className="size-4" />
              <FlaskConical className="size-4" />
              <GitBranch className="size-4" />
              <KeyRound className="size-4" />
              <RefreshCw className="size-4" />
              <span className="ml-auto font-mono text-xs text-muted-foreground">
                16px · foreground
              </span>
            </div>
            <Separator />
            <div className="flex flex-wrap items-center gap-4 text-muted-foreground">
              <House className="size-3.5" />
              <BookOpen className="size-3.5" />
              <GitPullRequest className="size-3.5" />
              <Compass className="size-3.5" />
              <FlaskConical className="size-3.5" />
              <GitBranch className="size-3.5" />
              <KeyRound className="size-3.5" />
              <RefreshCw className="size-3.5" />
              <span className="ml-auto font-mono text-xs text-muted-foreground">
                14px · muted-foreground
              </span>
            </div>
            <p className="type-caption text-foreground-secondary">
              动效曲线：<code className="type-mono">cubic-bezier(0.2, 0.8, 0.2, 1)</code> · 交互 120ms / 浮层 160ms / 抽屉 240ms / 侧栏 260ms。
            </p>
          </div>
        </div>
      </div>
    </section>
  );
}
