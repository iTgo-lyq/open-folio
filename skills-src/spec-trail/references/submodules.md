# Git Submodule Collaborative Delivery

Runtime workflow when `cli status` reports submodules enabled (setup & CI: [setup.md](setup.md)).

- **Branching & upstream base**: `cli change handoff` initializes managed submodules (skipping `ignore`), creates local `change/<id>` branches, and installs `pre-push` guards. Unmodified submodules need no remote branch or PR. Under a parent Change or dedicated Topic branch, run `cli change handoff --ensure-submodule-base <path>` before opening a submodule PR targeting `change/<parent>` / `topic/<id>`.
- **PR registration**: Open and register the main repo Draft PR **first** (`cli change register-pr --url <main-pr>`), then register each modified submodule Draft PR via `--submodule <path>` (`cli topic register-pr --submodule` for Topic batch PRs). Cross-link main and submodule PR descriptions.
- **Archive & merge order** (main PR opens first, merges last): `cli change archive` validates modified submodules, passes through already-`MERGED` submodule PRs whose gitlink matches/contains `mergeCommit`, and marks remaining `OPEN` submodule + main PRs Ready. After archiving (no unarchive needed for mechanical gitlink sync):
  1. Merge all registered submodule PRs.
  2. Run `cli change sync-submodules --push` in the `change/<id>` worktree to update gitlinks to each `mergeCommit`.
  3. Merge the main PR.
- **Unarchive & cleanup**: `cli change stage --to execute|discuss` blocks if any submodule PR is already `MERGED` (finish syncing & merging and open a new Change, or revert in the submodule first); otherwise reverts main + `OPEN` submodule PRs to Draft. After `cli status` flips to `merged`, confirm with the user before deleting worktrees and submodule `change/<id>` branches.
