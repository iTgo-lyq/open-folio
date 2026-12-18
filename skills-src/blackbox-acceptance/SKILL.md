---
name: blackbox-acceptance
description: Post-development black-box self-acceptance and Oat UI HTML acceptance reporting. Load after coding to dispatch an independent clean-context subagent that verifies key flows in a real environment and produces an evidence-backed acceptance.html report for human review.
---

# Black-Box Acceptance

After coding, dispatch a fresh, empty-context independent subagent to verify key flows, usability, and UI craft in a real runnable environment, producing a clean, evidence-backed **`acceptance.html`** report so humans can accept changes from runtime proof without auditing code.

## 1. Dispatching the Independent Acceptance Subagent

- **Independent parallel dispatch**: For `initial`, spawn a fresh, empty-context independent subagent following [references/acceptance-guide.md](references/acceptance-guide.md) to execute live checks and produce `acceptance.html` (may run in parallel with white-box `code-review`).
- **Minimal clean dispatch prompt** (pass only mode, intent, requirement/Spec paths, change scope, and output path—**never include implementer justifications or claims like "already tested and working"**):

```text
Execute an independent black-box acceptance run and produce acceptance.html strictly following <blackbox-acceptance skill dir>/references/acceptance-guide.md.
Acceptance mode: <initial | re-verify>
Context & scope: <one-sentence goal, relevant requirement.md / Specs paths if present, changed scope & affected flows, acceptance.html output path>
```

## 2. Fixing Defects & Mandatory Re-Verification

- The acceptance subagent emits only verification evidence, media captures, and reports without modifying production code; the primary agent fixes any reported functional, UX, or UI defects at their root cause.
- **Mandatory post-change re-verification**: Whenever code changes again after verification, run `re-verify` scoped to affected items and refresh `acceptance.html`—never hand off a stale report or weaken criteria. Prefer continuing the original acceptance subagent when supported.
- If the subagent proposes persisting a high-business-value regression case from a real production bug or escaped defect, ask the user for confirmation before committing it.

## 3. Output Path & SpecTrail Handoff

- **With SpecTrail**: Place `acceptance.html` and sibling `assets/` in the Change Trail directory (or repo-configured path), and have the primary agent record a **brief verdict, headline counts/open risks, and a relative link to `./acceptance.html`** in the unified entry `acceptance.md` (alongside white-box review or other track summaries)—do not duplicate full evidence into Markdown.
- **Without SpecTrail**: Write `acceptance.html` and sibling `assets/` to the user- or project-designated path.
- **Chat handoff**: Reply with a concise verdict, items needing human review, and a clickable link to `acceptance.html`.
