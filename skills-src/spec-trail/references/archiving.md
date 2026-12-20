# Archiving & Specs Sync Guide

Read this reference before archiving any Change, editing code-repo Specs (`<specsPath>/`), or handling post-archive PR rework.

## 1. Code-Repo Specs (`<specsPath>/`) Sync

Complete code-repo Specs sync before running `cli change archive`:

- **Capability tree & fixed `spec.md` entry**: Maintain `<specsPath>/<capability-path>/spec.md` at any depth (lowercase kebab-case). **Every capability node MUST use `spec.md` as its sole entry filename (never substitute arbitrary names like `architecture.md`)**; only dirs with `spec.md` are capabilities—intermediate dirs are pure namespaces with no placeholder files. Supporting reference docs, contract examples, or images may live alongside and MUST be linked from `spec.md` via repo-relative links. Parents cover shared behavior/boundaries, children cover specifics; place core technical designs under the capability they constrain (dedicated path for cross-cutting designs), never split mechanically by page, layer, or source dir. Update links on move/rename.
- **Present-tense high-density truth**: Derive from final accepted implementation, merging added/changed/removed behaviors and durable constraints by capability; record only active cross-module contracts, business rules, persistence models, concurrency/auth/security invariants, and real pitfalls.
- **Never write**: Code walkthroughs, local refactors, perf tuning, bug fixes merely restoring behavior, delta changelogs, review logs, task statuses, or future plans.
- **Prune stale facts & catch conflicts**: Re-read existing Specs first, **delete or rewrite superseded semantics and merge duplicates**; cross-check API/data/shared contract docs and **halt archival** on any conflict or mismatch with implementation. Skip sync with a brief reason when no durable contract or behavior changed—never pad filler.
- **Format & direct-edit boundary**: First H1 is the capability display name; use repo-relative links for cross-Spec refs and images. Edit Specs directly only to fix inaccurate descriptions or backfill existing behavior; behavior changes require a Change. New projects generate initial Specs when their first Change archives.

## 2. Archive Execution, PR Merge & Post-Archive Rework

- **Pre-archive readiness**: Confirm acceptance passed, Specs synced (if applicable), code branch is clean and pushed, PR URL is registered, all direct child Changes are `merged`/`cancelled`, all `dependsOn` prerequisites are `merged`, and no active linked Spikes remain.
- **Archive before merge & post-merge cleanup**: Run `cli change archive` to move the Trail into `archive/changes/YYYY-MM-DD-<id>/` (`status: "archived"`), publish the doc repo, and mark the PR Ready for review (triggering the `ready_for_review` archive CI gate). Once the PR merges, `cli status` flips status to `merged` and prompts stale worktree/branch cleanup; after verifying clean state and getting user confirmation, unbind the workspace if bound, remove the worktree/branch, and fast-forward the primary workspace as needed.
- **Post-archive PR review changes**: Non-behavioral tweaks (and mechanical submodule gitlink syncs via `cli change sync-submodules --push` when `submodules.enabled` is true; see [submodules.md](submodules.md)) only need re-verification and push. Any substantive behavior change requires unarchiving via `cli change stage --to execute|discuss` (automatically reverts the main PR and all `OPEN` submodule PRs to Draft—blocked if any submodule PR is already `MERGED`—and moves the Trail back to `changes/<id>/`), followed by re-acceptance, Specs sync, and re-archive.
