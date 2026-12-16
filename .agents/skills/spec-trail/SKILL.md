---
name: spec-trail
description: Engineering workflow governing Topics (long-lived initiatives), Changes (discuss -> execute <-> accept -> archive), bounded Spikes, and long-lived Specs. Required reading for any requirement change or current-state check.
---

# SpecTrail

## Workflow Skeleton

### Repositories & Core Objects

- **Topic**: Long-lived thematic grouping with a **mandatory archival milestone**; enable a dedicated integration branch (`topic/<id>`) only when multiple Changes must converge before batched integration.
- **Change**: Formal delivery unit. During discussion, if scope is too large for one cycle, propose splitting into **parent/child Changes** (acyclic only; parent owns architecture & split, children run independent lifecycles and delivery).
- **Spike**: User-approved exploration branch (`spike/<id>`) for UI prototypes or broad experimental edits; **never merge directly into any integration, Topic, or parent Change branch**. Explore freely per user direction and capture conclusions; **when turning findings into a Change, treat Spike code as reference only—never copy or cherry-pick it verbatim, and re-evaluate the production design**.
- **Code-Repo Specs**: `<specsPath>/<capability-path>/spec.md` (via `specsPath` in `.spectrail/workflow.json`); holds active cross-module contracts, business rules, and real historical pitfalls; prune or rewrite stale entries on sync.
- **Trail**: Process archive per Topic/Change/Spike holding working materials (requirements/tech/plan, execution notes, research, prototype screenshots, etc.) for seamless handoff.

### Workspaces & Core Rules

- **Primary workspace on integration branch**: Keep primary workspace on `integrationBranch` (e.g., `develop`) for read-only checks, safe fast-forwards, and pre-handoff docs; **never develop directly on integration or release branches**.
- **Isolated worktrees**: Run Changes (`cli change handoff`) and Spikes (`cli spike start`) in sibling worktrees `<project>-worktrees/<change|spike>-<id>` (prefer workspace-binding tools; reuse primary `.env`/`.env.local` if missing). Each worktree owns `.spectrail/docs/`; after handoff, read/write there and publish via `cli doc publish`.
- **Sync & deduplicate first**: Sync the doc repo and inspect code-repo Specs and active items first (use `cli status --recent` for recent merges). Ask to reuse or attach if covered by an existing Change or `Topic`; when recent work repeatedly improves/fixes the same module, proactively ask to create a `Topic` (background + long-term goal) and link related Changes (including archived ones).
- **Single source of truth & boundaries**: Store workflow state only in `*.json`—no status tables, checklists, or Q&A logs in Markdown. Scale prose to complexity, omit empty sections, no placeholder files. Do not edit production code in `discuss`. `dependsOn` records delivery prerequisites only (parallel dev & partial acceptance allowed, but all prerequisites must be `merged` before `archive`).
- **Closure & approval red lines**: Always archive every `Spike` (settled or dropped) and clean up its branch/worktree. Archive a `Topic` once its milestone is met and no active/pending-merge children remain (clean up its branch if dedicated). `archive/` is read-only by default (CLI updates only for `merged` status, `topic` back-linking, and unarchive rework). Opening a PR ≠ merging; recommending/silence ≠ approval. Merging PRs, releasing, cancelling (`delete`/`keep`), and deleting branches/worktrees (verify no unpushed changes or active processes first) all require explicit user confirmation.

### Routing & Recursive Branch Convergence

- **No-Change path**: Pure Q&A, read-only research, reviews, localized mechanical fixes altering no behavior, contracts, persisted data, permissions, or external state, and direct corrections to inaccurate Spec descriptions. Direct pushes to `integrationBranch` (or exempt PRs) require explicit user approval and `[skip-spectrail]` in every new commit message (**never add autonomously**).
- **Proactively offer a Spike**: Ask to branch a Spike worktree first when sketching UI prototypes / visual previews, doing broad experimental edits to validate a path, or exploring an unsettled design.
- **Recursive PR target**: Change PR targets resolve as `parent Change branch -> (dedicated Topic branch, if enabled) -> integrationBranch (e.g., develop)`. Open a release PR from `integrationBranch` to `releaseBranch` (e.g., `master`) only when explicitly requested.

### Change 4-Stage Loop

```text
discuss (requirement / technical / plan) -> execute <-> accept -> archive
```

1. **Discuss (`discuss`)**: No preset question cap—verify checkable facts first, then ask substantive trade-offs to refine requirements and technical design; write an implementation plan once direction is clear and approved. Continuously output a **One-Screen Decision Summary** in chat. Spawn `Spike`s here when needed.
2. **Execute (`execute`)**: Implement in the isolated worktree (`change/<id>`) per plan keeping commits runnable; once comparable commits exist, open a Draft PR early and **immediately register its URL** in the doc repo.
3. **Accept (`accept`)**: Run independent implementation review and verification by default, then await human acceptance (user may explicitly waive). On rejection or rework, loop back to `execute`/`discuss`, appending to the plan and updating docs as needed.
4. **Archive (`archive`)**: After acceptance and Specs sync pass, **archive before merging the PR** (move to `archive/changes/`, publish doc repo, auto-mark PR Ready); `cli status` later flips status to `merged` once merged. Non-behavioral post-archive review tweaks only need re-verification and push; behavioral changes must unarchive back to `execute`/`discuss` (auto-returns PR to Draft).

## Trail Material Conventions

Filenames below are defaults only; **follow repo/skill conventions (e.g., Feishu, Wiki) without duplicating content**. Wherever details live, **leave a clear trace or link in the Trail directory** so anyone can locate full context:

- **Change Trail**: `change.json` (CLI-managed); default `requirement.md` (goals, scope, acceptance bounds), `technical.md` (core design, trade-offs, risks), `plan.md` (steps or child split); optional `execution.md` (actual scope, verification commands/results, open items), `review.md` (review issues & re-verification), `research.md`, and `assets/`.
- **Topic Trail**: `topic.json` (CLI-managed); optional `overview.md` (goals, roadmap, milestone progress) and `assets/`.
- **Spike Trail**: `spike.json` (CLI-managed); optional `notes.md` (exploration notes & conclusions) and `assets/` (prototype screenshots).

## One-Screen Decision Summary

Assume the user will not read full docs—**the in-chat One-Screen Decision Summary is the primary human checkpoint** (do not repeat atop docs; omit empty items; state outcomes without code walkthroughs):

- **When**: Output in chat on substantive trade-offs, core design shifts, and before entering `execute` (even with no open questions); later turns add deltas only. Keep brief and attach share/PR links when available.
- **Four fixed sections**:
  - **Core Mechanism**: Reused/added mechanisms and changed boundaries;
  - **Key Trade-offs & Non-Goals**: Rejected alternatives or omitted compatibility, and why;
  - **Risks, Irreversible Impact & Recovery**: Data model, external contract, security/permission, or deployment risks and rollback/recovery paths;
  - **Decisions Needed / Key Assumptions**: Items needing sign-off, or current default assumptions (one line if none block).

## Archiving & Specs Sync

Complete code-repo Specs (`<specsPath>/`) sync before archiving a Change:

- **Capability tree**: Maintain `<specsPath>/<capability-path>/spec.md` at any depth (lowercase kebab-case); **only dirs with `spec.md` are capabilities—intermediate dirs are namespaces, no placeholders**. Parents cover shared behavior/boundaries, children cover specifics; place core technical designs under the capability they constrain (dedicated path for cross-cutting designs), never split mechanically by page, layer, or source dir. Update links on move/rename.
- **Present-tense truth**: Derive from final accepted implementation, merging added/changed/removed behaviors and durable constraints by capability; record only active cross-module contracts, business rules, persistence models, concurrency/auth/security invariants, and real pitfalls.
- **Never write**: Code walkthroughs, local refactors, perf tuning, bug fixes merely restoring behavior, delta changelogs, review logs, task statuses, or future plans.
- **Prune stale facts & catch conflicts**: Re-read existing Specs first, **delete or rewrite superseded semantics and merge duplicates**; cross-check API/data/shared contract docs and **halt archival** on any conflict or mismatch with implementation. Skip sync with a brief reason when no durable contract or behavior changed—never pad filler.
- **Format & direct edits**: First H1 is the capability display name; use repo-relative links for cross-Spec refs and images. Edit Specs directly only to fix inaccurate descriptions or backfill existing behavior; behavior changes require a Change. New projects generate initial Specs when their first Change archives.

## CLI Usage

`cli` refers to `node .agents/skills/spec-trail/cli.mjs` run with `cwd` set to the **target repo workspace** (never invoke another directory's copy).

Never guess doc-repo paths or hand-edit state JSON:

- **Start & check state**: Run `cli status` when starting, switching sessions, or checking state, then read the code-repo Specs and Trail dir it points to. All commands except `version`, `--help`, and offline gates auto-sync the remote doc repo first (offline/auth failures degrade `status` with a warning and abort writes); on sync conflicts or remote edits to the target Trail (which abort writes), inspect and resolve before continuing.
- **State & frequent checkpoints**: Run `register-pr` right after opening a Draft PR or Topic batch PR; run `cli doc publish` promptly after finalizing discussions, stage changes, PR registration, or archiving.

Top-level `cli --help` output (check subcommand flags via `cli <command> [subcommand] --help`):

```text
Usage: cli <command> [subcommand] [options]

Guidance & Inspection:
  status [id]          Locate .spectrail/docs & code-repo Specs; check sync state & active items
  init                 Clone/sync latest .spectrail/docs & install hooks

State & Git/PR:
  topic    create | update | register-pr | archive | cancel
  change   create | update | handoff | stage | register-pr | archive | cancel
  spike    start | update | archive
  doc      publish

Other:
  version              Print SpecTrail version
  --help               Show this help
```
