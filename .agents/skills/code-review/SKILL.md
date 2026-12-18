---
name: code-review
description: Post-development white-box code review and multi-domain parallel review orchestration. Load before committing or requesting human acceptance for substantive logic, contract, data, security, or cross-module changes to dispatch independent clean-context reviewers auditing architectural craft, design drift, and universal engineering invariants.
---

# White-Box Code Review

Before committing or requesting human acceptance, audit the actual diff and affected call paths from a fresh, isolated context for architectural craft, design fidelity, and cross-language engineering invariants, coordinating in parallel with matching domain review skills.

## 1. Trigger Boundaries & Isolation

- **Scope**: Run independent white-box review before commit or merge for any substantive change to logic, contracts, data models, auth/security boundaries, or cross-module behavior (exempt: tiny copy-only tweaks, pure mechanical formatting, and throwaway exploratory Spikes).
- **No inline self-review**: The implementing agent must never review inline; always use an isolated independent subagent (fresh on `initial`). If an isolated subagent cannot be started, stop and report that review did not run rather than falling back inline.
- **Cadence during acceptance tweaks & rework**: Do not re-dispatch the full reviewer suite on every minor acceptance tweak—(1) **skip review** for copy tweaks, minor styling adjustments, trivial parameters, or obvious single-point fixes that do not touch architecture boundaries, shared contracts, data models, auth/security, or core state flows; (2) for substantive rework confined to one domain, **dispatch only the affected reviewer(s) on the rework diff**; (3) during multi-turn interactive polish with the user, avoid reviewing every intermediate step—if accumulated edits become substantive, run **one consolidated catch-up review** across affected domains once settled, before commit or archival.

## 2. Multi-Domain Parallel Dispatch

- **Discover companion domain review skills**: Based on the languages and domains touched by the diff, scan installed environment and repo skills for matching specialized review skills (e.g., `frontend-development` for React/UI, or repo-specific Go / Java / Python / SQL / security review skills). **Attach only skills directly relevant to the diff**—never pull unrelated skills into context.
- **Dispatch in parallel**: Launch the **general white-box reviewer** (following [references/review-guide.md](references/review-guide.md)) alongside any matching **domain-specific reviewer(s)** in parallel (and optionally concurrently with `blackbox-acceptance`), so each reviewer focuses on its own lens and returns findings independently.
- **Minimal dispatch prompt** (pass only mode, intent, doc/spec paths, and diff scope—**never include implementer justifications or expected verdicts**):

```text
Execute an independent white-box code review strictly following <code-review skill dir>/references/review-guide.md.
Review mode: <initial | verification>
Context & scope: <one-sentence goal, relevant requirement.md / technical.md / Specs paths if present, diff or file scope>
```

## 3. Consolidation, Cross-Check & Convergence Gate

- **Triage critically, deduplicate, and resolve conflicts**: The primary agent consolidates findings across all reviewers and verifies each item independently—**never blindly accept suggestions to add extreme edge-case fallbacks, compatibility shims, retries, caches, or defensive branches**. Evaluate them against real requirements, shared contracts, and `tech-design`'s `preferences.md`, rejecting unsubstantiated over-defense (keeping it at most as a residual risk) rather than bloating the code. Conversely, **never hide behind "minimal diff" to dodge bounded structural cleanup on touched paths**—when structural bloat or decay is clear and locally bounded, refactor proactively rather than deferring passively (escalating only across wider module boundaries). Merge duplicates and apply fixes centrally; when reviewers disagree, favor **overall architectural clarity and sound boundaries over localized idioms**, and escalate fundamental architectural disagreements or scope expansion to human adjudication.
- **Cross-check with black-box acceptance**: Compare reviewers' `Verification Focus` items against live black-box acceptance checks, running targeted follow-up checks for any uncovered high-risk runtime paths.
- **Bounded re-verification (max 2 `No-Go` rounds)**:
  - Do not commit while any evidence-backed `P0`/`P1` finding remains unresolved (deferral, commentary, or unilateral downgrade does not close it; a recorded human risk decision does).
  - After fixes, run `verification` only on affected reviewer(s) (prefer continuing the original subagent when supported)—auditing only unresolved findings, fixes, and direct regressions.
  - Stop automated loops and request human adjudication after **2 consecutive `No-Go` rounds**.
- **SpecTrail handoff**: When the repo uses SpecTrail with an active Change Trail, consolidate white-box review outcomes into the unified entry `acceptance.md`—inline brief verdicts directly, or split lengthy/multi-reviewer findings into dedicated sub-files (e.g., `review.md`, `review-frontend.md`) with summary and relative links in `acceptance.md` (create no empty file when clean).
