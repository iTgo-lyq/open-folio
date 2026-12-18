# SpecTrail Setup Guide

SpecTrail stores working Trails in an **independent document repository**. Requires Git, Node.js 20+, read/write access to code and doc repos, and a local platform CLI (e.g., authenticated `gh`) to read/update PR state.

## 1. Prepare Document Repo & `.spectrail/workflow.json`

1. Create an independent document repo with one long-lived branch (e.g., `main`, initialized with an initial commit).
2. Commit `.spectrail/workflow.json` to the code repo's integration branch:

```json
{
  "schemaVersion": 2,
  "integrationBranch": "develop",
  "releaseBranch": "master",
  "openfolioUrl": "https://folio.example.com",
  "specsPath": "docs/project/specs",
  "documentRepo": {
    "repository": "https://github.com/example/project-docs",
    "branch": "main"
  }
}
```

3. Add `.spectrail/docs/` to `.gitignore` to keep process Trails separate from Git-tracked `<specsPath>/` (system Specs), and add `.agents/skills/spec-trail/cli.mjs linguist-generated=true` to `.gitattributes` so PR diffs fold CLI updates by default.
4. Record in project agent instructions (e.g., `AGENTS.md`) that engineering follows the `spec-trail` skill and process Trails live in `.spectrail/docs/`.

## 2. Initialize Workspaces & Local Git Hooks

- Run `init` in each code clone to check out `.spectrail/docs/` and install hooks:
  - `pre-push`: parses all pushed refs first (`spike/*` and delete-only pushes skip doc sync); formal `change/*`/`topic/*` pushes require matching current workspace branch and a clean, pushed `.spectrail/docs/`; direct pushes to `integrationBranch`/`releaseBranch` require `[skip-spectrail]` in every new commit message.
  - `pre-commit`: validates staged `.spectrail/workflow.json` (and blocks deleting it) and blocks staging `.spectrail/docs/`.
- With `core.hooksPath` or a hook manager, chain the CLI checks in managed hooks and propagate non-zero exit codes.

## 3. Git Hosting (e.g., GitHub) Protection & Trusted Archive CI

- **Code repo merge settings**: Keep "Automatically delete head branches" (`delete_branch_on_merge`) **disabled** so active dedicated `topic/*` branches are never dropped mid-Topic.
- **Code repo branch protection / Rulesets**:
  - `releaseBranch` (e.g., `master`): block deletion and force-push; require the `SpecTrail archive` status check.
  - `integrationBranch` (e.g., `develop`): block deletion and force-push; require the `SpecTrail archive` status check. If allowing user-confirmed `[skip-spectrail]` direct pushes, grant repository-admin bypass on this rule (the local `pre-push` hook still requires `[skip-spectrail]` on every new commit).
  - `topic/*`: block deletion (grant admin bypass so branches can be cleaned up after `topic archive`).
- **Document repo branch protection / Ruleset** (`documentRepo.branch`, e.g., `main`): block deletion and force-push only—**do not require PRs**, because `cli doc publish` and `cli status` auto-merge push fast-forward commits directly.
- **Trusted Archive CI**: Configure the PR gate workflow (check name `SpecTrail archive`) on `pull_request: [opened, synchronize, reopened, edited, ready_for_review]`:
  - Reject fork PRs (`head.repo.id != repository.id`).
  - Check out trusted `base.sha` (`fetch-depth: 0`), fetch `base` and `head` refs into `origin/<branch>` (needed by offline `ci check-pr` diff/commit exemption checks) without checking out PR code, then clear fetch credentials.
  - Check out the document repo into `<trusted>/.spectrail/docs/` (granting read-only deploy key/token only to this validator if private) and run `node .agents/skills/spec-trail/cli.mjs ci check-pr --pr-url "$PR_URL" --head-branch "$HEAD_BRANCH" --base-branch "$BASE_BRANCH"` passing parameters via `env:`.
