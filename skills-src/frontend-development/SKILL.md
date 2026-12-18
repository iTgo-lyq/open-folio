---
name: frontend-development
description: React and TypeScript frontend implementation, prototyping, DESIGN.md design-system maintenance, and independent frontend code review. Load when building, prototyping, or modifying frontend pages, components, styles, state, data flows, or component-library consumption; defaults to the shadcn ecosystem.
---

# Frontend Development

Governs React + TypeScript engineering discipline, visual consistency anchored in the repository's `DESIGN.md` and shared component library, and independent pre-commit frontend code review.

## 1. Design System and Component Library Boundaries

- **Check sources of truth before writing UI**: Inspect the repository's `DESIGN.md` (when present), `components.json`, and shared component library exports and semantic tokens (e.g., `packages/ui` or `@/components/ui`). Prefer direct reuse of existing components and variants.
- **Keep library and business layers distinct**: Place generic primitives, tokens, UI hooks, and domain-agnostic UI utilities in the shared component library; keep compositions tied to business terminology, data structures, or workflows in the business app. Do not rebuild existing shared primitives in app code.
- **Preserve the visual contract**: Do not alter a shared component's default appearance, behavior, or public API for a single business use case—prefer app-side composition or an explicit reusable variant. Do not invent synonymous colors, states, or visual rules, and do not use `className` to override a shared component's visual semantics (`className` is for layout placement, sizing, and spacing only).
- **Companion skill and ecosystem boundaries**:
  - **0→1 visual identity or major visual redesign**: Collaborate with `frontend-design` (when installed) to establish aesthetic direction, then capture it in `DESIGN.md`.
  - **Initializing, scanning, updating, or validating `DESIGN.md`**: Read [references/design-md.md](references/design-md.md) completely.
  - **Authoring/upgrading shadcn primitives, editing `components.json` / presets, or mapping `DESIGN.md` into tokens and `cva` variants**: Read the `shadcn` skill completely. Strictly follow the project's configured `base` (Base UI `render`/`nativeButton`/`items` vs. Radix `asChild`) and icon library—never mix the two APIs.
  - **External UI blocks and ecosystem references (e.g., `shadcnuikit` MCP / registries)**: Actively consult mature ecosystem blocks for layout structure, styling craft, and interaction patterns, but anchor final implementation in repository constraints (`DESIGN.md`, shared component library, semantic tokens, and target framework/architecture boundaries) rather than pasting external styles or framework assumptions verbatim.

## 2. React / TypeScript Engineering Discipline

- **Single source of truth and state ownership**: Separate server data (Query / RSC / cache layer), URL router state, cross-module client domain state, and component-local/subtree/form/transient UI state. Give every runtime value and async interaction one owner. Compute derived values during render—never mirror them in writable state or sync copies with `useEffect`. Run side effects triggered by a user action directly inside that action's event handler.
- **Container, domain, and view separation**: Keep presentational components focused on rendering and local interaction; place domain orchestration, state machines, and external integrations (APIs, notifications, analytics, event buses, browser extensions) behind domain hooks, services, or gateways. Every wrapper component and custom hook must own one cohesive responsibility—remove pass-through shells.
- **Composition over boolean prop proliferation**: Express mutually exclusive modes or structurally distinct forms through explicit variants or compound components instead of stacking boolean switches (`isX` / `hasY` / `mode`). Prefer composing `children` over nested render props.
- **Deterministic async and multi-step transitions**: Give multi-phase async flows (pending / loading / success / error / cancel / retry) one owner. Define guarded or race-prone transitions explicitly via a state machine or transition table rather than scattering rules across effects and callbacks.
- **Forbid invented fallback semantics**: Do not add magic defaults, fake enum members, placeholder copy, empty object/array fallbacks, broad `default` branches, or unchecked casts merely to satisfy TypeScript or hide uncertain contracts. Unless it is explicit product behavior, fail closed, expose the error clearly, and fix the upstream contract.
- **Continuous refactoring and debugging discipline**: When current work exposes unclear responsibilities, duplicated paths, or broken boundaries, refactor the affected call path instead of preserving known-bad structure merely to minimize the diff (keep unrelated cleanup separate). Remove failed patches promptly and address root causes; verify non-trivial layout/interaction bugs or repeated fix failures directly in a real browser (covering empty, loading, error, narrow-viewport, and dark-mode states).

## 3. Independent Frontend Code Review Gate

For any substantive change to frontend logic, state flow, component public APIs, design-system conventions, or cross-module UI, **dispatch a fresh, empty-context subagent before commit or merge** using [references/code-review.md](references/code-review.md) (the primary/implementing agent must never self-review inline; trivial copy-only edits, single-line mechanical fixes, and throwaway exploratory prototypes/Spikes are exempt—prototypes prioritize `DESIGN.md` alignment and layout/interaction validation over production architecture hardening):

```text
Execute an independent frontend code review strictly following <frontend-development skill dir>/references/code-review.md.
Review mode: <initial | verification>
Context & scope: <one-sentence target behavior, affected user actions/modules, Change path or no-Change note, diff/file scope>
```

- Pass only the review mode, context, diff scope, and raw artifacts—never pass the primary agent's justifications or expected conclusions.
- After fixes, run bounded `verification` review (max 2 `No-Go` rounds; escalate if unresolved or scope expands), preferring to continue the original reviewer subagent when supported.
- During iterative acceptance polish, skip re-dispatch for minor copy/style tweaks; if multiple rounds accumulate substantive frontend logic, state-flow, or public API changes, run one consolidated incremental review on the accumulated diff once settled, before commit or archival.
