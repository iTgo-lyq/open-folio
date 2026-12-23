---
name: spec-trail
description: Engineering workflow governing Topics (long-lived initiatives), Changes (discuss -> execute <-> accept -> archive), bounded Spikes, and long-lived Specs. Required reading for any requirement change or current-state check.
---

# SpecTrail

## Workflow Skeleton

### Repositories & Core Objects

- **Topic**: Long-lived thematic grouping with a **mandatory archival milestone**; enable a dedicated integration branch (`topic/<id>`) only when multiple Changes must converge before batched integration.
- **Change**: Formal delivery unit. Split into **parent/child Changes** (acyclic; parent owns architecture & split, children run independent discussion & delivery) only when overall direction is set, details cannot be settled upfront, and clear parts can proceed first—do not split solely for large scope.
- **Spike**: User-approved exploration branch (`spike/<id>`) for UI prototypes or broad experimental edits; **never merge directly into any integration, Topic, or parent Change branch**. Explore freely per user direction and capture conclusions; **when turning findings into a Change, treat Spike code as reference only—never copy or cherry-pick it verbatim, and re-evaluate the production design**.
- **Code-Repo Specs**: `<specsPath>/<capability-path>/spec.md` (via `specsPath` in `.spectrail/workflow.json`). Dirs containing `spec.md` are capability nodes (first H1 is the display name), intermediate dirs are namespaces, and supporting docs/images are linked from `spec.md`. Holds current cross-module contracts, business rules, and real pitfalls.
- **Trail**: Process archive per Topic/Change/Spike holding working materials (requirements/tech/plan, execution notes, research, prototype screenshots, etc.) for seamless handoff.

### Workspaces & Core Rules

- **Multica runtime hard ban**: If this session's system/platform prompt injects Multica workflow collaboration guidance, **strictly forbid** running the SpecTrail development workflow or modifying code/doc repos; allow read-only Q&A only (route dev work through a Multica relay to a native local coding agent; see [references/multica-relay.md](references/multica-relay.md)).
- **Primary workspace on integration branch**: Keep primary workspace on `integrationBranch` (e.g., `develop`) for read-only checks, safe fast-forwards, and pre-handoff docs; **never develop directly on integration or release branches**.
- **Isolated worktrees**: Run Changes (`cli change handoff`) and Spikes (`cli spike start`) in sibling worktrees `<project>-worktrees/<change|spike>-<id>` (prefer binding tools, e.g., Claude Code `EnterWorktree`, Codex `codex_app__attach_worktree`; reuse primary `.env`/`.env.local` if missing). Each worktree owns `.spectrail/docs/`; after handoff, read/write there and publish via `cli doc publish`. Creating or handing off requires no confirmation.
- **Sync & deduplicate first**: Sync the doc repo and inspect code-repo Specs and active items first (use `cli status --recent` for recent merges). Ask to reuse or attach if covered by an existing Change or `Topic`; when recent work repeatedly improves/fixes the same module, proactively ask to create a `Topic` (background + long-term goal) and link related Changes (including archived ones).
- **Single source of truth & boundaries**: Store workflow state only in `*.json`—no status tables, checklists, or Q&A logs in Markdown. Scale prose to complexity, omit empty sections, no placeholder files. Do not edit production code in `discuss`. `dependsOn` records delivery prerequisites only (parallel dev & partial acceptance allowed, but all prerequisites must be `merged` before `archive`).
- **Subagent dispatch & external agent priority**: Across the iteration workflow, whenever any skill recommends dispatching an independent subagent (e.g., design review, code review, black-box acceptance), **prioritize any external domain agent recommended or specified by the user**.
- **Closure & approval red lines**: Clean up branch/worktree per `cli status` once a `Spike` archives (settled/dropped) or a Change PR merges. Archive a `Topic` once its milestone is met and no active/pending-merge children remain (clean up its branch if dedicated). `archive/` is read-only by default (CLI updates only for `merged` status, `topic` back-linking, and unarchive rework). Opening a PR ≠ merging; recommending/silence ≠ approval. Merging PRs, releasing, cancelling (`delete`/`keep`), and deleting branches/worktrees (verify no unpushed code/doc changes or active processes first; after confirmation, if the session is bound to that worktree, unbind back to the primary workspace first—e.g., Claude Code `ExitWorktree` or Codex `codex_app__remove_attachment` with `attachment_type: "worktree"`) all require explicit user confirmation.

### Routing & Recursive Branch Convergence

- **No-Change path**: Pure Q&A, read-only research, reviews, localized mechanical fixes altering no behavior, contracts, persisted data, permissions, or external state, and direct corrections to inaccurate Spec descriptions. Direct pushes to `integrationBranch` (or exempt PRs) require explicit user approval and `[skip-spectrail]` in every new commit message (**never add autonomously**).
- **Proactively offer a Spike**: Ask to branch a Spike worktree first when sketching UI prototypes / visual previews, doing broad experimental edits to validate a path, or exploring an unsettled design.
- **Recursive PR target**: Change PR targets resolve as `parent Change branch -> (dedicated Topic branch, if enabled) -> integrationBranch (e.g., develop)`. Open a release PR from `integrationBranch` to `releaseBranch` (e.g., `master`) only when explicitly requested. Modified managed submodules follow the same Change loop: open and register the main PR first (cross-linked with submodule PRs), merge submodule PRs first after archive, run `cli change sync-submodules --push`, then merge the main PR.

### Change 4-Stage Loop

```text
discuss (requirement / technical / plan) -> execute <-> accept -> archive
```

1. **Discuss (`discuss`)**: Once clear iteration intent emerges, run `cli change create`, write a brief `requirement.md` outline, and publish without waiting for full clarification; adjust via `update` / `rename` / `cancel` if direction shifts. No preset question cap—verify checkable facts first, then ask substantive trade-offs (spawn a `Spike` if needed).
2. **Execute (`execute`)**: Implement in the isolated worktree (`change/<id>`) per plan keeping commits runnable; once comparable commits exist, open a Draft PR early and **immediately register its URL** in the doc repo.
3. **Accept (`accept`)**: Before requesting human acceptance, complete self-checks (may dispatch independent subagents in parallel), proactively combining companion skills in the environment or repo (e.g., acceptance, domain code review, live-env/E2E skills), and consolidate conclusions and evidence into the unified acceptance entry doc before handing off to the user (who may explicitly waive). On issues or rejection, loop back to `execute`/`discuss`, update the plan/docs as needed, and re-verify affected items.
4. **Archive (`archive`)**: After acceptance, Specs sync, and target-branch conflict check pass, **archive before merging the PR** (moves Trail to `archive/changes/`, publishes doc repo, and auto-marks PR Ready; `cli status` later flips status to `merged` and prompts worktree/branch cleanup). Treat heavy merge conflicts or significant upstream module/design drift as rework—never just resolve and merge.
- **`substage` (`Agent Working`)**: **Mandatory** before any heavy autonomous work on an active Change—including **dispatching subagents or heterogeneous/third-party agents**, drafting technical design/plan, sustained coding/testing, or running review/acceptance loops—run `cli change stage --substage agent` **first**; **always** clear via `--substage none` before handing back to wait for user input (auto-pushes; auto-clears on stage change). Skip only for quick Q&A or lightweight chat turns.

## Trail Material Conventions

Filenames below are defaults only; **follow repo/skill conventions (e.g., Feishu, Wiki) without duplicating content**. Wherever details live, **leave a clear trace or link in the Trail directory** so anyone can locate full context. Keep primary reading materials at the Trail's **top level**—subdirectories (`assets/`, `proto/`, etc.) are for referenced attachments and static resources only, not primary documents:

- **Change Trail**: `change.json` (CLI-managed); default `summary.md` (One-Screen Decision Summary, overwritten with the latest settled version at key checkpoints), `requirement.md` (goals, scope, acceptance bounds), `technical.md` (core design, trade-offs, risks), `plan.md` (steps or child split); consolidate self-check and acceptance outcomes under `acceptance.md` as the default unified entry (actual scope, verification evidence, code review conclusions, open items—split lengthy tracks into dedicated sub-files and keep only summaries with relative links in the entry); optional `research.md` and `assets/` (screenshots/attachments).
- **Topic Trail**: `topic.json` (CLI-managed); optional `overview.md` (goals, roadmap, milestone progress) and `assets/`.
- **Spike Trail**: `spike.json` (CLI-managed); optional `notes.md` (exploration notes & conclusions) and `assets/` (prototype screenshots).

## One-Screen Decision Summary

Assume the user will not read full docs. **At every trigger, do BOTH simultaneously: (1) output the full summary in chat, and (2) overwrite `summary.md` in the Change Trail.**

- **Style**: **Plain language first, length second.** Use short, scannable bullets (one point per bullet—no walls of prose, jargon packing, nested parentheticals, or code walkthroughs) so the user can decide at a glance, then keep it within roughly one screen.
- **When**: Output a One-Screen Decision Summary (1) **mid-way** when long clarification stretches context, (2) **when requirement clarification ends, before technical design and planning**, awaiting user confirmation on shared understanding, and (3) **once design and plan are settled** (deltas and core technical design; no need to wait for confirmation if nothing blocks). Attach share/PR links when available.
- **Four fixed sections**:
  - **Core Mechanism**: Reused/added mechanisms and changed boundaries;
  - **Key Trade-offs & Non-Goals**: Rejected alternatives or omitted compatibility, and why;
  - **Risks, Irreversible Impact & Recovery**: Data model, external contract, security/permission, or deployment risks and rollback/recovery paths;
  - **Decisions Needed / Key Assumptions**: Items needing sign-off, or current default assumptions (one line if none block).

## Archiving & Specs Sync

Before archiving a Change, updating code-repo Specs (`<specsPath>/`), or handling merge conflicts / post-archive PR rework, read [references/archiving.md](references/archiving.md).

## CLI Usage

`cli` refers to `node .agents/skills/spec-trail/cli.mjs` run with `cwd` set to the **target repo workspace** (never invoke another directory's copy).

Never guess doc-repo paths or hand-edit state JSON:

- **Start & check state**: Run `cli status` when starting, switching sessions, or checking state, then read the code-repo Specs and Trail dir it points to. All commands except `version`, `--help`, `plugin`, `media`, `share`, and offline gates auto-sync the remote doc repo first (offline/auth failures degrade `status` with a warning and abort writes); on sync conflicts or remote edits to the target Trail (which abort writes), inspect and resolve before continuing. When `cli status` reports an unconfigured or upstream-ahead SpecTrail plugin, ask the user explicitly (never auto-probe hosts) before running `cli plugin install|disable|ignore-upstream`.
- **Primary doc repo blocked**: If the primary workspace's doc repo cannot fast-forward, **pause the task, ask whether the user wants to handle sync first, and wait for their reply**. Start repairs only with their approval. Resume the task once `cli status` confirms fast-forward sync is available again.
- **State & frequent checkpoints**: Run `register-pr` right after opening a Draft PR or Topic batch PR; run `cli doc publish` promptly after finalizing discussions, stage changes, PR registration, or archiving.

Top-level `cli --help` output (check subcommand flags via `cli <command> [subcommand] --help`):

```text
Usage: cli <command> [subcommand] [options]

Guidance & Inspection:
  status [id]          Locate .spectrail/docs & code-repo Specs; check sync state & active items
  init                 Clone/sync latest .spectrail/docs & install hooks

State & Git/PR:
  topic    create | update | register-pr | archive | cancel
  change   create | update | rename | handoff | stage | register-pr | archive | sync-submodules | cancel
  spike    start | update | archive
  doc      publish
  media    upload | update | list | info
  share    link

Other:
  plugin   status | install | disable | ignore-upstream
  version              Print SpecTrail version
  --help               Show this help
```
