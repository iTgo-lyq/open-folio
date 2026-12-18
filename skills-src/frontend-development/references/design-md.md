# DESIGN.md Authoring and Maintenance Guide

A repository's `DESIGN.md` (at repo root or frontend package root) is the living source of truth for visual and interaction consistency: `AGENTS.md` defines how to engineer the repo; `DESIGN.md` defines how the product looks and feels. This guide aligns with the community [`google-labs-code/design.md`](https://github.com/google-labs-code/design.md) specification and integrates cleanly with the `shadcn` `DESIGN.md` design-system workflow.

## 1. Format and Source-of-Truth Rules

- **YAML tokens are normative; prose explains why and where**: Prose must never contradict token values. Keep one-off task notes and progress logs out of `DESIGN.md`.
- **Token placement**: Embed tokens in top-level YAML frontmatter (or interleaved ```` ```yaml ```` blocks within sections). Each top-level schema key may appear **at most once** across the entire file; duplicate keys are a format error.
- **Canonical top-level schema**:

```yaml
---
version: alpha
name: <project name>
description: <one-line positioning and visual character>
colors:
  primary: "#1A1C1E"
  on-primary: "#FFFFFF"
  light: # group mode-dependent roles under light / dark; keep mode-agnostic roles at top level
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

- **Token constraints**:
  - Allowed top-level token groups: `colors`, `typography`, `rounded`, `spacing`, `motion` (optional), and `components` (do not invent conflicting top-level keys).
  - `components` may reference primitive/composite tokens via `{colors.primary}`, `{rounded.md}`, or `{typography.body}`; primitives must not reference each other. Express component states as sibling keys (e.g., `button-primary-hover`).
  - Keep the project's canonical color notation (Hex by default; keep `oklch()` / `hsl()` when the project source uses them). Include only real properties in `typography` (`fontFamily`, `fontSize`, `fontWeight`, `lineHeight`, `letterSpacing`). Restrict `components` sub-properties to standard keys (`backgroundColor`, `textColor`, `typography`, `rounded`, `padding`, `size`, `height`, `width`).
  - Point to external source files using inline-code `` `@path/to/file.ext` `` syntax (always resolved relative to the directory containing `DESIGN.md`, with no leading `/`).

## 2. Canonical Body Sections (Ordered; Omit Unused)

Omit irrelevant sections instead of inventing unused rules. Keep canonical `##` headings and never duplicate a section heading:

1. `## Overview`: Target audience, visual mood, default density (comfortable / balanced / compact), and creative north star.
2. `## Colors`: Semantic color roles, light/dark strategy, and restraint rules for accents and status colors.
3. `## Typography`: Type families (including open-source substitutes for licensed fonts), type scale, and usage roles.
4. `## Layout`: Spacing base, container widths, grid/split rhythm, and responsive collapsing strategy.
5. `## Elevation & Depth`: State explicitly whether the system is flat/hairline-driven or shadow-layered, with exact values.
6. `## Shapes`: Radius scale mapped to component types, plus **unified control heights** (buttons, inputs, selects, tabs moving together so `shadcn` stays aligned).
7. `## Motion & Micro-interaction` (optional): Keep only when explicit durations, easings, or motion restrictions exist.
8. `## Voice & Content Strategy` (optional): Tone and phrasing conventions for controls, errors, and empty states.
9. `## Components`: Core component recipes (buttons, inputs, cards, feedback, overlays) with hover/focus/active/error/disabled states and focus-ring rules; reference real source via `` `@packages/ui/...` `` when helpful.
10. `## Do's and Don'ts` (**high priority**): Confirmed hard guardrails starting with `Do` / `Don't` and concrete values (forbidden radii/shadows/chrome, primary CTA limits, etc.); read in full by `shadcn` and everyday UI work.
11. `## Known Gaps` (recommended): Explicitly list undefined dark-mode pairs, unverified states, or missing components so agents do not hallucinate tokens.

## 3. Lifecycle Maintenance Workflows

### A. Greenfield Setup (Seed Mode — No Styling Code Yet)
1. Align on aesthetic direction with the user and `frontend-design` (when installed).
2. Write a compact seed `DESIGN.md` covering confirmed direction, core palette, typography, geometry, and `Do's and Don'ts`. Mark it at the top as a directional seed and **never fabricate dozens of unimplemented tokens**.
3. Hand off to the `shadcn` skill to map `DESIGN.md` into CSS variables and component `cva` variants; once initial tokens and core components land, backfill the exact shipped values into `DESIGN.md`.

### B. Existing Codebase Adoption (Scan Mode — Code Exists Without `DESIGN.md`)
1. Scan real assets in priority order: (1) CSS custom properties / Tailwind `@theme` stylesheets; (2) `components.json` and shared component library source; (3) global layout/typography styles; (4) live computed browser styles when source tokens are incomplete.
2. Document only tokens and component recipes genuinely in use—never invent unused tokens.
3. Ask the user in at most 1–2 concise rounds for qualitative choices code cannot reveal (mood, north star, explicit visual anti-references, `Do's and Don'ts`), then finalize.

### C. Everyday Evolution and Drift Prevention (Refresh / Merge Mode)
- **Never overwrite silently**: When `DESIGN.md` already exists, present the current file and diff before any broad rewrite, and confirm the strategy (`merge` / `refresh` / `overwrite`).
- **Sync triggers**: Update `DESIGN.md` in the same commit or Change **only** when modifying shared visual foundations:
  - Adding, removing, or changing shared semantic tokens, light/dark mappings, typography scale, radii, shadows, or baseline control heights;
  - Changing shared component public visual variants, focus styling, or interaction state contracts;
  - Confirming new durable `Do's and Don'ts` or closing items in `Known Gaps`.
  - *Ordinary business pages that merely consume existing tokens and components do not edit `DESIGN.md`.*
- **Validation**: After updating `DESIGN.md`, validate schema compliance, broken references, WCAG contrast, and version diffs with the official CLI when needed:
  ```bash
  npx @google/design.md lint DESIGN.md
  npx @google/design.md diff <old-DESIGN.md> DESIGN.md
  ```
