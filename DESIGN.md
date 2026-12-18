---
version: alpha
name: OpenFolio
description: Quiet, warm-stone engineering workbench for reading Specs and tracking SpecTrail delivery workflows, anchored by crisp white working surfaces, terracotta accents, hairline structure, and frosted glass overlays.
colors:
  primary: "#A8502C"
  primary-hover: "#94451F"
  on-primary: "#FFFFFF"
  light:
    window: "#F1F1EE"
    surface: "#FFFFFF"
    surface-subtle: "#F8F8F6"
    surface-muted: "#EFEFEC"
    surface-raised: "#FFFFFF"
    popover: "#FFFFFF"
    control: "#FFFFFF"
    control-hover: "#F8F8F6"
    ink: "#1D1D1B"
    ink-secondary: "#55554F"
    ink-muted: "#85857E"
    ink-subtle: "#B4B4AD"
    primary: "#A8502C"
    primary-hover: "#94451F"
    primary-text: "#94451F"
    on-primary: "#FFFFFF"
    success: "#1C6F4A"
    warning: "#9A5C06"
    destructive: "#C4372C"
    tooltip: "#1F1F1D"
    on-tooltip: "#F4F4F2"
  dark:
    window: "#131313"
    surface: "#1C1C1E"
    surface-subtle: "#19191B"
    surface-muted: "#2A2A2D"
    surface-raised: "#2C2C2F"
    popover: "#232326"
    control: "#2A2A2D"
    control-hover: "#343437"
    ink: "#ECECEA"
    ink-secondary: "#ABABA5"
    ink-muted: "#8A8A84"
    ink-subtle: "#5C5C58"
    primary: "#E8926B"
    primary-hover: "#F1A886"
    primary-text: "#F1A886"
    on-primary: "#23130B"
    success: "#5CCB94"
    warning: "#E7AD4C"
    destructive: "#FF7B6E"
    tooltip: "#3A3A3E"
    on-tooltip: "#F4F4F2"
typography:
  doc-h1:
    fontFamily: "-apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Segoe UI', 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', 'Noto Sans CJK SC', 'Helvetica Neue', Roboto, sans-serif"
    fontSize: "1.875rem"
    fontWeight: 700
    lineHeight: 1.3
    letterSpacing: "-0.02em"
  page-title:
    fontFamily: "-apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Segoe UI', 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', 'Noto Sans CJK SC', 'Helvetica Neue', Roboto, sans-serif"
    fontSize: "1.625rem"
    fontWeight: 680
    lineHeight: 1.25
    letterSpacing: "-0.015em"
  section:
    fontFamily: "-apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Segoe UI', 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', 'Noto Sans CJK SC', 'Helvetica Neue', Roboto, sans-serif"
    fontSize: "1.21875rem"
    fontWeight: 650
    lineHeight: 1.45
  card-title:
    fontFamily: "-apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Segoe UI', 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', 'Noto Sans CJK SC', 'Helvetica Neue', Roboto, sans-serif"
    fontSize: "0.9375rem"
    fontWeight: 650
    lineHeight: 1.45
  prose:
    fontFamily: "-apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Segoe UI', 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', 'Noto Sans CJK SC', 'Helvetica Neue', Roboto, sans-serif"
    fontSize: "0.96875rem"
    fontWeight: 400
    lineHeight: 1.85
    letterSpacing: "0.005em"
  body:
    fontFamily: "-apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Segoe UI', 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', 'Noto Sans CJK SC', 'Helvetica Neue', Roboto, sans-serif"
    fontSize: "0.84375rem"
    fontWeight: 400
    lineHeight: 1.6
  caption:
    fontFamily: "-apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Segoe UI', 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', 'Noto Sans CJK SC', 'Helvetica Neue', Roboto, sans-serif"
    fontSize: "0.75rem"
    fontWeight: 400
    lineHeight: 1.5
  mono:
    fontFamily: "'SF Mono', ui-monospace, Menlo, Consolas, 'Liberation Mono', monospace"
    fontSize: "0.75rem"
    fontWeight: 400
    lineHeight: 1.6
rounded:
  sm: "6px"
  md: "8px"
  lg: "12px"
  xl: "14px"
  2xl: "16px"
  full: "9999px"
spacing:
  xs: "4px"
  sm: "8px"
  md: "12px"
  lg: "16px"
  xl: "24px"
  2xl: "36px"
motion:
  fast: "120ms"
  base: "160ms"
  sheet: "240ms"
  shell: "260ms"
  ease: "cubic-bezier(0.2, 0.8, 0.2, 1)"
components:
  button-primary:
    backgroundColor: "{colors.light.primary}"
    textColor: "{colors.light.on-primary}"
    rounded: "{rounded.md}"
    height: "32px"
    padding: "0 12px"
  button-primary-hover:
    backgroundColor: "{colors.light.primary-hover}"
  button-outline:
    backgroundColor: "{colors.light.control}"
    textColor: "{colors.light.ink}"
    rounded: "{rounded.md}"
    height: "32px"
    padding: "0 12px"
  button-outline-hover:
    backgroundColor: "{colors.light.control-hover}"
  input:
    backgroundColor: "{colors.light.surface}"
    textColor: "{colors.light.ink}"
    rounded: "{rounded.md}"
    height: "32px"
    padding: "0 10px"
  card:
    backgroundColor: "{colors.light.surface}"
    textColor: "{colors.light.ink}"
    rounded: "{rounded.lg}"
    padding: "16px"
  badge:
    backgroundColor: "{colors.light.surface-muted}"
    textColor: "{colors.light.ink-secondary}"
    rounded: "{rounded.sm}"
    height: "20px"
    padding: "0 7px"
---

# OpenFolio Design System

## Overview

OpenFolio is a read-only engineering knowledge and delivery-tracking workbench for teams using SpecTrail. Its visual voice is **calm, editorial, and macOS-native**: a warm-stone window shell holds navigation while a crisp white rounded document surface keeps technical prose, capability trees, and delivery trails front and center.

- **Audience**: Engineers, tech leads, and reviewers reading Specs, Topics, Changes, and Spikes in Chinese and English.
- **Default density**: **Compact-balanced** (`base-nova` geometry: 32px default controls, 28px toolbar actions, generous breathing room around prose).
- **Creative north star**: **Frameless clarity over heavy chrome** — `0.5px` hairline boundaries, soft tinted feedback callouts, terracotta reserved strictly for primary intent and active reading markers, and frosted glass reserved exclusively for floating layers (collapsed rail capsule, floating toolbar, menus, popovers, and reading sheets).

## Colors

All color tokens live in `@packages/ui/src/styles/globals.css` and switch via the `.dark` class on `<html>` (with `@custom-variant dark (&:is(.dark *))`).

### Semantic Roles

| Role | Light (`:root`) | Dark (`.dark`) | CSS Variable | Usage |
| --- | --- | --- | --- | --- |
| Window canvas | `#F1F1EE` | `#131313` (≤760px: `#000000`) | `--window`, `--sidebar` | App shell backdrop behind sidebar and rounded main surface |
| Working surface | `#FFFFFF` | `#1C1C1E` (≤760px: `#000000`) | `--background`, `--card` | Primary reading surface, directory canvas, kanban cards |
| Subtle surface | `#F8F8F6` | `#19191B` (≤760px: `#0E0E0F`) | `--surface-subtle` | Kanban columns, code blocks, table headers, onboarding panels |
| Muted surface | `#EFEFEC` | `#2A2A2D` (≤760px: `#1F1F21`) | `--muted`, `--secondary` | Tab/segmented tracks, neutral badges |
| Raised surface | `#FFFFFF` | `#2C2C2F` (≤760px: `#1C1C1E`) | `--surface-raised` | Active tab/toggle pill, active capsule item |
| Control surface | `#FFFFFF` / `#F8F8F6` | `#2A2A2D` / `#343437` | `--control-bg`, `--control-hover` | Outline buttons and secondary interactive controls |
| Primary ink | `#1D1D1B` | `#ECECEA` | `--foreground` | Headings, body copy, active navigation |
| Secondary ink | `#55554F` | `#ABABA5` | `--foreground-secondary` | Descriptions, inactive navigation, table labels |
| Muted ink | `#85857E` | `#8A8A84` | `--muted-foreground` | Metadata, timestamps, placeholders, decorative icons |
| Subtle ink | `#B4B4AD` | `#5C5C58` | `--foreground-subtle` | Breadcrumb separators, disabled punctuation |
| Terracotta primary | `#A8502C` / `#FFFFFF` | `#E8926B` / `#23130B` | `--primary`, `--primary-foreground` | Primary CTAs, active stage dots, focus rings, active TOC rule |
| Terracotta text & hover | `#94451F` | `#F1A886` | `--primary-hover`, `--primary-text` | Primary hover fill, prose links, active ghost press |
| Terracotta tint & line | `rgba(168,80,44,0.10)` / `0.34` | `rgba(232,146,107,0.15)` / `0.40` | `--primary-soft`, `--primary-line` | Accent badges, active filter states, prose link underline & blockquote rule |
| Interactive washes | `rgba(30,30,24,0.045)` / `0.065` / `0.085` | `rgba(255,255,255,0.05)` / `0.075` / `0.09` | `--accent`, `--fill-selected`, `--fill-press` | Row hover, selected nav/chip fill, menu highlight |
| Hairline borders | `rgba(30,30,24,0.085)` / `0.14` | `rgba(255,255,255,0.075)` / `0.13` | `--border`, `--input` | `0.5px` structural rules and form input outlines |
| Success | `#1C6F4A` / `rgba(28,111,74,0.10)` | `#5CCB94` / `rgba(92,203,148,0.13)` | `--success`, `--success-soft` | Merged/settled badges, synced indicator dot, positive callouts |
| Warning | `#9A5C06` / `rgba(204,133,18,0.13)` | `#E7AD4C` / `rgba(231,173,76,0.14)` | `--warning`, `--warning-soft` | Pending-merge badges, diagnostics, rate-limit notices |
| Destructive | `#C4372C` / `rgba(196,55,44,0.09)` | `#FF7B6E` / `rgba(255,123,110,0.13)` | `--destructive`, `--destructive-soft` | Error alerts, invalid fields, destructive buttons & menu items |
| Frosted glass | `rgba(250,250,248,0.60)` + `blur(24px) saturate(1.8)` | `rgba(42,42,46,0.62)` + `blur(24px) saturate(1.8)` | `--glass`, `--glass-strong`, `--bar-glass`, `--sheet-glass` | Floating rail capsule, sticky toolbar, menus, popovers, sheets, toasts |

### Restraint Rules

- **Dark mobile OLED floor**: At `@media (max-width: 760px)` in `.dark`, window and surface drop to pure `#000000` so the mobile reading viewport blends seamlessly into system chrome.
- **Deterministic avatar tints**: Avatars derive a single `--avatar-hue` from `hueOf(name)` (`@packages/ui/src/lib/avatar-hue.ts`) and keep saturation muted (`26%–30%` light, `11%–13%` dark) in CSS so `.dark` switches reactively without raw hex overrides.

## Typography

OpenFolio uses native system sans-serif (`--font-sans`, optimized for `SF Pro Text` + `PingFang SC` / `Noto Sans CJK SC`) and system monospace (`--font-mono`) with zero external webfont latency.

All typography roles are exposed as `@utility type-*` classes in `@packages/ui/src/styles/globals.css` (never custom `--text-*` theme keys, which collide with Tailwind color utilities in `cn()`):

| Utility | Spec (size / line-height / weight / tracking) | Role |
| --- | --- | --- |
| `type-doc-h1` | `30px` (mobile `27px`) / `1.3` / `700` / `-0.02em` | Markdown Spec H1 & Trail detail title |
| `type-page-title` | `26px` (mobile `24px`) / `1.25` / `680` / `-0.015em` | Directory page headings (`我的仓库`, `Trails`, `账号与 Token`) |
| `type-section` | `19.5px` / `1.45` / `650` | Prose H2, detail section headings, related Trails |
| `type-card-title` | `15px` / `1.45` / `650` | Card titles, sheet headers, settings group titles |
| `type-prose` | `15.5px` (large `17.5px`) / `1.85` / `400` / `0.005em` | Long-form Markdown reading prose (responsive max measure `820px` / `920px` ≥1440px / `1080px` ≥1720px) |
| `type-body` | `13.5px` / `1.6` / `400` | Default workbench UI text, list rows, forms |
| `type-caption` | `12px` / `1.5` / `400` | Metadata, badges, secondary labels, helper copy |
| `type-mono` | `12px` / `1.6` / `400` (`--font-mono`) | Commit hashes, branch names, file paths, IDs, code |

## Layout

- **Shell grid**: Desktop `grid-template-columns: 244px minmax(0, 1fr)` (tablet `232px`), collapsing smoothly (`260ms`) to `72px` narrow rail holding a centered floating glass capsule (`26px` radius). Main surface sits inset `8px 8px 8px 0` with `14px` radius (`rounded-2xl`) and `--shadow-surface`.
- **Floating glass toolbar**: `52px` height (`--bar-h: 52px`, `50px` on mobile) pinned over the top edge of the main surface with `0.5px` bottom hairline and `backdrop-filter: blur(24px) saturate(1.8)`. Every scrollable page reserves `pt-[var(--bar-h)]` so headings never collide with the toolbar.
- **Content max-widths**:
  - Account settings: `680px`
  - Long-form reading article (`prose`): `820px`, scaling to `920px` (`≥1440px`) and `1080px` (`≥1720px`)
  - Wide gallery/embed (`wide`): `1280px`, scaling to `1440px` (`≥1720px`)
  - Full-bleed HTML (`bleed`): `100%` edge-to-edge below the floating toolbar with zero outer padding/border and a bottom-right frosted floating open-in-new-tab pill
  - Personal repositories home: `960px`, scaling to `1080px` (`≥1600px`)
  - Trails directory & Kanban: `1280px`, scaling to `1480px` (`≥1600px`)
- **Three-pane Reader**: Left directory pane `236px` (collapses `<1024px` into toolbar breadcrumb popover), center scrolling article, right TOC `208px` (collapses `<1280px` into toolbar sheet trigger).
- **Mobile (`≤760px`)**: Sidebar hides; main surface expands full-bleed (`margin: 0`, `rounded-none`, no shadow); floating bottom glass pill navigation sits above `env(safe-area-inset-bottom)`.

## Elevation & Depth

OpenFolio is **hairline-first with restrained, atmospheric elevation** — never heavy flat `1px` gray boxes or uniform drop shadows. Elevation tokens live in `:root` / `.dark` as `--elevation-*` and map to `@theme inline` `--shadow-*`:

| Tier | Token | Usage |
| --- | --- | --- |
| Flat | none | Window canvas, frameless directory rows, soft-tinted callouts |
| Hairline | `0.5px solid var(--border)` / `inset 0 0 0 0.5px var(--border)` | Table headers, list dividers, reading pane dividers, code blocks, settings groups |
| Control (`shadow-xs`) | `0 0 0 0.5px rgba(0,0,0,0.08), 0 1px 2px rgba(0,0,0,0.05)` | Outline buttons, active tab/toggle pills, Kanban cards at rest |
| Surface (`shadow-surface`) | `0 0 0 0.5px rgba(0,0,0,0.06), 0 1px 2px rgba(0,0,0,0.03), 0 12px 32px -20px rgba(0,0,0,0.16)` | Main rounded workbench surface, login card, standalone cards |
| Floating (`shadow-pop`) | `0 0 0 0.5px rgba(0,0,0,0.08), 0 6px 14px -4px rgba(0,0,0,0.08), 0 22px 48px -16px rgba(0,0,0,0.22)` | Popovers, dropdown menus, dialogs, sheets, hovered Kanban cards |
| Capsule (`shadow-capsule`) | Multi-layer inner glass highlight + ambient shadow | Collapsed sidebar floating pill & mobile bottom navigation capsule |

## Shapes

- **Pinned radius ladder** (mapped directly in `@theme inline`):
  - `rounded-sm` (`6px`): Badges, tooltips, inline code, compact filter chips
  - `rounded-md` / `rounded-lg` (`8px`): Buttons, inputs, tabs, toggle groups, menu items, sidebar nav items
  - `rounded-xl` (`12px`): Cards, popovers, dropdown menus, Kanban columns, alerts/callouts, repository rows
  - `rounded-2xl` (`14px`): Main workbench surface, settings grouped lists
  - `rounded-3xl` (`16px`): Dialogs, side sheets, onboarding cards, login card
  - `rounded-4xl` (`9999px`): Floating nav capsules, switches, circular avatars
- **Unified control heights** (all interactive controls move together):
  - `default`: **`32px` (`h-8`)** — `Button`, `Input`, `ToggleGroup`, `TabsList`, icon buttons (`size-8`)
  - `sm`: **`28px` (`h-7`)** — toolbar compact actions, small `ToggleGroup`, small icon buttons (`size-7`)
  - `lg`: **`36px` (`h-9`)** — primary form submits (`AccountLogin`)

## Motion & Micro-interaction

- **Timing curve**: `cubic-bezier(0.2, 0.8, 0.2, 1)` (`--ease-of`).
- **Durations**: `120ms` hover/background transitions, `140ms–180ms` popover/dialog/toast entrance, `240ms` sheet slide, `260ms` sidebar collapse grid transition.
- **Reduced motion**: `@media (prefers-reduced-motion: reduce)` collapses all animations/transitions to `0.01ms` and disables smooth scroll.
- **Focus visibility**: Action controls use `2px solid var(--ring)` with `2px` offset; form fields (`Input`, `Textarea`) use an inset `1px var(--ring)` border plus `3px var(--primary-soft)` halo (and `--destructive` / `--destructive-soft` when `aria-invalid="true"`).

## Voice & Content Strategy

- Write concise, direct Chinese UI copy (with English technical proper nouns such as `Specs`, `Trails`, `Topic`, `Change`, `Spike`, `Token`, `PR`).
- Action labels use active verbs matching the outcome (`保存` → `已重命名`, `添加 Token`, `重新检查`).
- Empty states and errors explain what happened and offer one clear next step — never apologize or show vague placeholders.

## Components

All shared primitives live in `@packages/ui/src/components/ui/` (built on shadcn `base-nova` / `@base-ui/react`) and are verified in `@packages/ui/preview/`:

- **Actions**: `Button` (`default` terracotta primary, `outline` raised neutral, `secondary`, `ghost`, `destructive`, `link`; loading composes `<Spinner data-icon="inline-start" />` + `disabled`), `Badge` (`default`, `secondary`, `outline`, `destructive`, `accent`, `success`, `warning`), `Toggle` & `ToggleGroup` (Base UI array value API, segmented-track styling).
- **Inputs**: `FieldGroup` + `Field` (`data-invalid` / `data-disabled`) + `FieldLabel` + `FieldDescription` + `FieldError`, `Input`, `Textarea`, `Switch`.
- **Layout & Navigation**: `Card` (`CardHeader`/`CardTitle`/`CardDescription`/`CardAction`/`CardContent`/`CardFooter`), `Tabs` (`default` pill track & `line` terracotta underline), `Separator` (`0.5px`), `Collapsible`.
- **Feedback**: `Alert` (`default`, `warning`, `success`, `destructive` soft borderless callouts), `Toast` / `Toaster` (Base UI native toast manager with frosted glass toast pill), `Empty` (`EmptyHeader`/`EmptyMedia`/`EmptyTitle`/`EmptyDescription`/`EmptyContent`), `Spinner`, `Skeleton`.
- **Overlays**: `Dialog` (solid surface + blurred scrim), `AlertDialog` (destructive confirmations), `Sheet` (frosted glass drawer; collapses to bottom sheet on `≤760px`), `Popover` & `DropdownMenu` (frosted glass surfaces with `DropdownMenuGroup` wrapping items), `Tooltip` (high-contrast dark bubble with root `TooltipProvider`).
- **Brand & Data**: `BrandMark` (`@packages/ui/src/components/brand-mark.tsx`), `Avatar` + `AvatarFallback` with `avatarHueStyle` (`@packages/ui/src/lib/avatar-hue.ts`).

## Do's and Don'ts

- **Do** reserve terracotta (`bg-primary`) for at most one primary CTA per group, active reading/stage markers, and focus rings.
- **Do** keep directory lists frameless with `0.5px` hairlines and subtle `hover:bg-accent` rounded rows (`10px–12px`) rather than wrapping every section in thick bordered boxes.
- **Do** use soft-tinted borderless `Alert` callouts (`variant="warning" | "destructive" | "success"`) for inline status banners and diagnostics.
- **Do** pair `Field` `data-invalid` with control `aria-invalid`, compose button loading with `<Spinner data-icon="inline-start" />` + `disabled`, and wrap menu items inside `DropdownMenuGroup`.
- **Do** use Base UI `render` (plus `nativeButton={false}` on non-button elements) and chained `render` for combined triggers (`Tooltip` + `DropdownMenuTrigger` / `PopoverTrigger`).
- **Don't** use raw Tailwind palette classes (`bg-blue-500`, `text-gray-600`), consumer `dark:` color overrides, `space-x-*`/`space-y-*`, or manual `z-*` overrides on overlays.
- **Don't** override shared component colors, typography, or borders via consumer `className` (`className` is strictly for layout, sizing, and spacing).
- **Don't** add `text-transform: uppercase` eyebrow headers, `999px` bordered filter pills, or `1px solid` nested gray-header cards on Trails or directory pages.
- **Don't** mismatch adjacent control heights (never pair a 36px input beside a 28px/30px button in the same row) or forget `pt-[var(--bar-h)]` beneath the floating toolbar.

## Known Gaps

- **`--muted-foreground` contrast on light surface**: `#85857E` on `#FFFFFF` measures ~3.7:1 (passes AA Large / UI icon contrast, below 4.5:1 for small body text). Restrict `text-muted-foreground` strictly to secondary metadata, placeholders, and decorative icons; use `text-foreground-secondary` (`#55554F`, ~7.4:1) for readable body descriptions.
- **Uninstalled shadcn primitives**: `Select`, `Combobox`, `Table`, `Command`, `Calendar`, and chat primitives are intentionally omitted until a real OpenFolio feature requires them (`pnpm dlx shadcn@latest add <name>`).
- **Sandboxed Mermaid iframe palette**: `@apps/web/public/mermaid-renderer.js` runs inside a strict-CSP `sandbox="allow-scripts"` iframe without host DOM access, so its light/dark warm-terracotta palette mirrors `DESIGN.md` independently and must be kept in sync manually when core brand colors change.
