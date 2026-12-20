# Git Submodule Collaborative Delivery

Read this reference when `.spectrail/workflow.json` enables `submodules.enabled: true` (repos without this flag are unaffected).

## 1. Configuration & Managed Scope

- `.spectrail/workflow.json`:
  ```json
  "submodules": {
    "enabled": true,
    "ignore": ["third_party/restricted-creds"],
    "branches": { "packages/special": "main" }
  }
  ```
- `ignore` excludes non-delivery or restricted-credential submodules from both managed PR checks and `workspace-guard` unstaged cleanliness checks (staged gitlink changes are still blocked).
- A submodule's target branch mirrors the main Change's recursive target (`change/<parent>` / `topic/<id>`); when targeting `integrationBranch`, it resolves as `workflow.submodules.branches[path] ?? .gitmodules branch ?? workflow.integrationBranch`.

## 2. Handoff, Branching & PR Registration

- **`cli change handoff`**: Initializes only managed submodules (skips `ignore`, reuses primary `.git/modules/<name>` via `--reference` when present), aligns clean untouched submodules after empty-branch fast-forward, creates **local** `change/<id>` branches (never pre-pushed to remote), and installs the shared runtime-resolved `pre-push` hook (blocks direct pushes to submodule integration/release branches without `[skip-spectrail]` and blocks mismatched `change/*`/`topic/*` pushes).
- **Modified submodules**: Determined strictly via 3-dot gitlink diff (`origin/<targetBranch>...HEAD`), excluding unrelated updates merged from the target branch. Unmodified submodules need no remote branch or PR.
- **Upstream lazy creation**: Before opening a child Change or Topic-scoped submodule PR targeting `change/<parent>` / `topic/<id>`, run `cli change handoff --ensure-submodule-base <path>` to atomically create that submodule's remote base branch at the superproject's pinned gitlink SHA.
- **Registering PRs**: Register the main repo PR first (main PR opens first and merges last), then run `cli change register-pr --submodule <path> --url <url>` (or `cli topic register-pr --submodule <path> --url <url>`). URLs are normalized across HTTPS/SSH/SCP/relative `.gitmodules` entries and verified against the repo (preventing misregistering a submodule PR as the main PR). Cross-link main and submodule PR descriptions so reviewers see the full scope.

## 3. Archive, Post-Archive Merge & Unarchive

- **`accept` & `archive`**: All modified managed submodules must be clean, on `change/<id>`, pushed, aligned with the superproject gitlink, and registered in `change.json.submodulePrs` with matching head/base branches. Already-`MERGED` submodule PRs are allowed through `archive` only when the superproject gitlink matches/contains `mergeCommit` (otherwise manually update gitlink first). Archiving publishes the doc repo, then marks all `OPEN` submodule PRs and the main PR Ready.
- **Post-archive merge order** (no unarchive needed for mechanical gitlink sync):
  1. Merge all registered submodule PRs first.
  2. Run `cli change sync-submodules --push` in the `change/<id>` worktree to update only the registered gitlinks to each PR's exact `mergeCommit` (checks no regression against `origin/<targetBranch>`).
  3. Merge the main PR. `cli status` flips status to `merged` only after the main PR and all registered submodule PRs are `MERGED`, then prompts branch/worktree cleanup (including submodule `change/<id>` branches, with user confirmation).
- **Unarchive (`cli change stage --to execute|discuss`)**: Blocked if any registered submodule PR is already `MERGED` (either sync gitlinks, merge, and open a new Change, or revert in the submodule first). Otherwise reverts the main PR and all `OPEN` submodule PRs to Draft before restoring the Trail.
- **Platform protection**: Local hooks guard against mistakes; always enable branch protection on submodule integration branches to prevent direct pushes.
