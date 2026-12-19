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

## 4. Optional: Multica Issue Sync (`.spectrail/docs/multica.json`)

When `.spectrail/docs/multica.json` is present and the local `multica` CLI is authenticated, SpecTrail automatically syncs `Topic`, `Change`, and `Spike` lifecycles, cross-project parent/child and `dependsOn` links, managed summary descriptions (`## SpecTrail` … `*Managed by SpecTrail*`), PR links, and `acceptance.html` attachments during publish and terminal checkpoints—with zero extra CLI commands. Sync failures warn without blocking delivery; omit `multica.json` to skip silently.

1. **Create the binding property** (workspace admin):

```bash
multica property create --name "SpecTrail" --type text
```

2. **Create a standalone Change workflow and board labels** (`topic`, `change`, `spike` **must** use distinct project IDs; inline `new_status` entries in `workflow create` keep the built-in `Default` workflow untouched; `multica workflow create` auto-adds `todo`/`done`/`cancelled` when omitted; leave the initial status `discuss` without an auto-agent handoff to prevent unintended agent runs on creation):

Save Change workflow steps in board order (`change-workflow.json`, 4 custom statuses):

```json
[
  { "new_status": { "name": "Discuss", "category": "backlog", "color": "#64748b", "icon": "dotted" } },
  { "new_status": { "name": "Execute", "category": "started", "color": "#6366f1", "icon": "half" } },
  { "new_status": { "name": "Accept", "category": "started", "color": "#f59e0b", "icon": "three_quarters" } },
  { "new_status": { "name": "Pending Merge", "category": "started", "color": "#10b981", "icon": "three_quarters" } },
  { "status_key": "done" },
  { "status_key": "cancelled" }
]
```

Create and bind the workflow, then add descriptions:

```bash
multica workflow create --name "SpecTrail Change" --steps-file change-workflow.json
multica project workflow set <CHANGE_PROJECT_ID> "SpecTrail Change"

multica issue-status update discuss       --name "Discuss"       --description "Clarifying requirements or design; waiting for human input."
multica issue-status update execute       --name "Execute"       --description "Active implementation and self-testing stage."
multica issue-status update accept        --name "Accept"        --description "Self-checks/review or waiting for human acceptance."
multica issue-status update pending_merge --name "Pending Merge" --description "Archived and accepted; PR is marked Ready waiting to merge."
```

Create the 2 native board labels (`substage: "agent"` and paused `execute` without `agent`, avoiding extra workflow columns):

```bash
multica label create --name "Agent Working"    --color "#8b5cf6" --description "Agent is actively driving this Change"
multica label create --name "Possibly Blocked" --color "#ef4444" --description "In execution with no active agent; possibly blocked or awaiting input"
```

`Topic` and `Spike` projects use built-in statuses by default (`in_progress` / `done` / `cancelled`) and can override keys via `statusMap`.

3. **Create and publish `.spectrail/docs/multica.json`**:

```json
{
  "schemaVersion": 2,
  "serverUrl": "https://multica.example.com",
  "workspaceId": "<WORKSPACE_UUID>",
  "workspaceSlug": "my-workspace",
  "bindingProperty": "SpecTrail",
  "projects": {
    "topic":  { "projectId": "<TOPIC_PROJECT_UUID>",  "summaryDocs": ["overview.md"] },
    "change": {
      "projectId": "<CHANGE_PROJECT_UUID>",
      "summaryDocs": ["summary.md", "requirement.md"],
      "agentLabelId": "<AGENT_WORKING_LABEL_UUID>",
      "blockedLabelId": "<BLOCKED_LABEL_UUID>"
    },
    "spike":  { "projectId": "<SPIKE_PROJECT_UUID>",  "summaryDocs": ["notes.md"] }
  }
}
```

Publish and validate via `node .agents/skills/spec-trail/cli.mjs doc publish --scope multica -m "docs: configure multica sync"`. Optional fields: `webUrl` (if UI origin differs from `serverUrl`), `profile` (local `multica --profile`), and per-project `statusMap` overrides.

4. **Enable board card properties (recommended)**: In each project's Multica board **Display** menu, toggle on the `SpecTrail` custom property (plus **Labels** and **Pull Requests**) so Trail IDs, agent/blocked chips, and linked PRs appear directly on cards.
