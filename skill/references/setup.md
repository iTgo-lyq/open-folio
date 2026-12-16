# SpecTrail v2 Setup Guide

SpecTrail v2 uses **independent document repository mode only**. Requires Git, Node.js 20+, read/write access to code and doc repos, and a local platform CLI (e.g., authenticated `gh`) to read PR state.

## 1. Prepare Document Repo & `.spectrail/workflow.json`

1. Create an independent document repo with one long-lived branch (e.g., `main`).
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

## 2. Initialize Workspaces, Hooks & Trusted Archive CI

- Run `init` in each code clone to check out `.spectrail/docs/` and install hooks:
  - `pre-push`: parses all pushed refs first (`spike/*` and delete-only pushes skip doc sync); formal `change/*`/`topic/*` pushes require matching current workspace branch and a clean, pushed `.spectrail/docs/`; direct pushes to `integrationBranch`/`releaseBranch` require `[skip-spectrail]` in every new commit message.
  - `pre-commit`: validates staged `.spectrail/workflow.json` and blocks staging `.spectrail/docs/`.
- With `core.hooksPath` or a hook manager, chain the CLI checks in managed hooks and propagate non-zero exit codes.
- **Active Topic branch protection**: Do not auto-delete merged head branches for active dedicated `topic/*` branches (or protect `topic/*` from deletion) to avoid losing the integration branch mid-Topic.
- **Trusted Archive CI**: Trigger the code-repo PR gate on `pull_request: [opened, synchronize, reopened, ready_for_review]`; check out the doc repo into `.spectrail/docs/` under a trusted code checkout and run `ci check-pr --pr-url ... --head-branch ... --base-branch ...`, granting read-only private doc credentials only to the validator.
