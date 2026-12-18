---
name: tech-design
description: Required before coding any logic change (produces technical.md and plan.md); also load when the user rejects or dislikes specific implementation choices to evaluate recording reusable technical preferences.
---

# Tech Design & Implementation Planning

Before coding any logic change, follow **Produce Design & Plan -> Joint Independent Agent Review**: establish a sound technical design and implementation plan that solve the root problem, then dispatch an independent subagent to review both strictly per [references/design-review.md](references/design-review.md).

## Part 1: Authoring Technical Design & Plan

### 1.1 Core Principles

- **Default autonomy & preference alignment**: Assume the user delegates technical details to you by default; read this skill's built-in [references/preferences.md](references/preferences.md) before designing to align with concrete implementation preferences, decide routine details yourself, and interrupt the user only on major trade-offs or when independent review triggers `Human review required`.
- **Reuse first, avoid overengineering**: Prioritize solving the root problem and long-term architectural health; reuse existing modules and data paths instead of adding speculative abstractions or unsubstantiated complexity.
- **Look at the upper system, not just local fixes**: Never analyze problems solely inside a local scope—step back to see the upper system flow as a whole. **Never pile up defensive, compensating, or edge-case logic to make a local piece "airtight"; eliminating a problem via upstream system design is always superior to patching it locally.**
- **Translate choices into concrete costs**: Decide routine local implementation details per repo conventions; when a technical trade-off needs user sign-off, translate it into concrete impacts on UX, migration, operational cost, security boundaries, or feasibility—never ask the user to pick blindly from framework, algorithm, or library names.
- **Default to the bold option on breaking upgrades**: Breaking changes to data models, shared contracts, or persisted structures require user sign-off, and **accepting incompatibility directly is a valid choice**. Default your recommendation to the cleanest bold option (rebuild or one-off migration) and never add compatibility layers, dual-read/write shims, or defensive auto-migrations for hypothetical needs.

### 1.2 Converging the Design (`technical.md`)

Grounded in the confirmed `requirement.md` (or settled goal) and current codebase, converge the design and capture it in `technical.md` as needed (at the project or workflow's designated doc path; for very small single-path changes already sufficiently covered by `requirement.md`, a standalone `technical.md` may be omitted).

Scale depth to complexity, omit empty sections, and do not turn it into a task list, yet **make it concrete enough that a new agent taking over mid-flight can implement it without drifting**; specify key contracts explicitly (interface signatures, data schemas, field names/types, state transitions, error semantics, and boundary invariants) instead of vague prose, covering five core areas:

- **End-to-end mechanism & flow**: Clarify key data flow, control flow, state transitions, and side-effect boundaries; prefer concise type/schema diffs over walls of prose when structures shift noticeably. Check hot-path and growth-bound cost—avoid unbounded full scans, repeated fetching/recomputing of immutable terminal history, or unbounded fan-out (never micro-optimize small constant-size work).
- **Shared contracts, data models & incompatibility handling**: Specify added, modified, or removed interfaces, persisted schemas, config sources, and environment/deployment differences; record the user-approved strategy for breaking upgrades and legacy data.
- **Failure paths, concurrency & recovery**: Prefer explicit failure over silent fallbacks; define error handling, idempotency, concurrency/locking boundaries, auth/security invariants, and rollback or recovery paths for irreversible external state.
- **Key trade-offs & external prerequisites**: Record rejected alternatives with rationales; for unsettled external prerequisites, document interface, owner, status, completion signal, and blocking impact.
- **Verification strategy**: Map core behaviors, failure bounds, contract checks, and key risks to concrete automated tests or live environment checks, confirming required data and environments are actually available.

**Visual diagrams & HTML escalation for complex designs**:
- Whenever the user engages in deep technical design debate, or the change is large or spans many modules, `technical.md` **must include diagrams** (e.g., Mermaid or other diagramming guidelines for flow, architecture, or state diagrams) to clarify module boundaries and end-to-end flows. When complex interactions, multi-option comparisons, or system-wide flows still exceed Markdown's clarity, **escalate to a standalone HTML document** as needed and link it from `technical.md`.

**Backtracking & exploration brake**:
- If deeper design reveals the requirement cannot be met at reasonable cost or must alter user-visible behavior or acceptance criteria, pause immediately and realign requirements with the user—never silently shift scope.
- If end-to-end feasibility cannot be guaranteed, multiple approaches cannot be ranked on paper, or critical performance/quality must be benchmarked live, brake early and ask whether to verify key nodes in an isolated workspace first.

### 1.3 Implementation Plan & Vertical Slicing (`plan.md`)

Produce an executable `plan.md` alongside the technical design as needed (at the project or workflow's designated doc path; very small single-task changes may omit a standalone `plan.md`), referencing confirmed requirements and design with delivery goals, tasks, and end-to-end verification, to be reviewed jointly with the design (no mechanical file-by-file instructions):

- **Vertical-slice granularity**: Each task delivers an **independently verifiable user scenario or concrete technical outcome** (including required implementation, tests, and docs) in one focused implement-verify-commit loop with a cleanly reviewable diff—do not size mechanically by hours, file count, or LOC. **Never split mechanically by technical layer (frontend / API / DB) or carve file edits, unit tests, or docs into standalone filler tasks that cannot be verified on their own.** Split further with explicit dependencies when a task spans multiple separately shippable outcomes or verification boundaries; keep required error handling and tests merged into their owning scenario.
- **Ordering & dependencies**: Validate high-risk assumptions and lock shared schemas/contracts first; limit prerequisite refactors strictly to what downstream tasks require, keeping the repo runnable after every intermediate task. Execute sequentially in numeric task order (`T1 -> T2 -> T3`) by default; only when parallelism or custom ordering is needed, provide a single "Task / Prerequisites" table covering all tasks (including serial constraints from shared files, contracts, or resources), parallelizing only across non-overlapping boundaries.
- **Mid-execution evolution & blockers**: Never overwrite verified records of completed tasks—append new rework tasks linked to the original task; unstarted tasks may adjust based on new evidence. On hitting an unforeseen substantive technical gap or contract conflict, stop affected work immediately and surface evidence and options to the user rather than coding on unconfirmed assumptions.

## Part 2: Independent Agent Design & Plan Review

**Whenever code logic changes—even if the change is very small—run a joint independent review of the design and plan before writing code** (never skip it even when `technical.md` or `plan.md` is omitted):

1. **Dispatch independent reviewer**: Spawn a fresh, empty-context independent subagent, **passing only the guide path, a one-sentence requirement summary, and design paths via the minimal template below** (never include author justifications or expected conclusions) so the reviewer reads the guide, preferences, docs, and code directly:

```text
Run an independent review of the technical design and plan strictly following <tech-design skill dir>/references/design-review.md.
Requirement: <one-sentence summary of the requirement>
Design & plan paths: <path to technical.md> (and plan.md; or a few-line summary if omitted for a tiny change)
```
2. **Closure & re-review (max 3 rounds)**: Revise the design and plan to address substantive review findings. Localized detail tweaks close directly; **if review leads to a fundamental architectural change, dispatch a fresh empty-context independent subagent again after revising, up to 3 rounds max** (escalate to human review if still unresolved after 3 rounds). Once closed with **`Human review not needed`**, **proceed straight to coding without pausing for user confirmation**; pause only when review concludes **`Human review required`**, presenting the core risks, disagreements, and options in chat until the user explicitly confirms.

## Part 3: Recording Technical Preferences

Whenever the user rejects, rewrites, or expresses dislike for specific implementation details, evaluate recording the preference directly in this skill's built-in [references/preferences.md](references/preferences.md) (rather than scattering it inside a single task doc):

1. **What qualifies**:
   - **Record**: **Concrete engineering/implementation detail preferences** reusable across tasks (e.g., ENV exposure policy, config parsing, error-handling style, dependency choices, tooling/style bias).
   - **Skip**: One-off exceptions, abstract design philosophy (belongs in `SKILL.md`), or rules scoped only to a specific business module (belong in project Specs or `AGENTS.md`).
2. **Confirm & update**: Distill reusable preferences into 1–2 actionable lines and ask whether to save them as durable preferences (write directly if already requested); when updating [references/preferences.md](references/preferences.md), group by topic, **merge or supersede conflicting old entries**, and keep the file concise.
