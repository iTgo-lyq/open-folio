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

## 5. Optional: Multica Pure-Agent Relay (`acpx`)

To chat with a local native coding agent (loaded with your repo's `AGENTS.md`, `.agents/skills/`, and local plugins) directly from Multica Issues or Chats—without Multica's empty managed workspace—configure a lightweight **Relay Agent** backed by `acpx`:

1. **Install and configure `acpx`** (Node.js 20+). Make `acpx` (`0.27+`) available on the Relay's `PATH`. Add `.acpxrc.json` to the directory configured as the Relay's `cwd`. Define custom ACP agent commands in `agents` as needed.

   ```json
   {
     "defaultPermissions": "approve-all",
     "ttl": 1800,
     "agents": {
       "antigravity": { "command": "agy acp --dangerously-skip-permissions" }
     }
   }
   ```

   `ttl` is the queue owner's idle timeout in seconds. The Relay uses the project value, then `~/.acpx/config.json`, then 1800 (30 minutes). Set `0` to keep the owner alive while idle. Running owners keep the TTL they started with. The Relay always passes `--approve-all` when submitting prompts. Session data is stored under the user's `~/.acpx/`.

2. **Create a lightweight Relay Agent in Multica**:
   - **Recommended best practice (Minimal DSH + `medium` thinking + native `AGENTS.md`)**:
     - Use a minimal **DSH (`dsh`)** runtime with a fast lightweight model and **`medium` thinking** (`thinking_level: medium`). In `~/.dsh/profiles/multica/cordis.patch.yml`, disable unused heavy plugins (`subagent`, `agent-team`, `ptc-runtime`, `workflow-ptc`, `plan-mode`, `tool-todo`, `goal`, `web`, `jobs`, `tool-fs-search`, `session-title-llm`, etc.) and set `bash-sandbox.config` to `timeoutMs: 960000` (16 min, covering `relay.mjs`'s default 900s / 15 min short-wait window) and `maxTimeoutMs: 1200000` (20 min; DSH defaults `maxTimeoutMs` to `600000` and clamps `timeoutMs` against it).
     - Inject `multica-relay.md` natively as `AGENTS.md` via an isolated `DSH_AGENTS_HOME` symlink (zero first-turn file-read overhead, live updates, and avoids scanning unrelated `~/.agents/skills/`):

```bash
mkdir -p ~/.dsh/relay-agents-home
ln -sf /abs/path/to/repo/.agents/skills/spec-trail/references/multica-relay.md ~/.dsh/relay-agents-home/AGENTS.md
```

     - Set the Relay Agent's custom env to `{"DSH_AGENTS_HOME": "/abs/home/.dsh/relay-agents-home"}`, so its Multica **Instructions** stay to just 3 lines:

```markdown
- `cwd`: `/abs/path/to/repo`
- `agent`: `antigravity`
- `relay_id`: `neon`
```

   - **Other runtimes (non-DSH)**: If your runtime does not support `DSH_AGENTS_HOME`, prepend one pointer line to the 3 lines above:
     `Read and strictly follow /abs/path/to/repo/.agents/skills/spec-trail/references/multica-relay.md at session start (re-read only if context is missing).`
     *(Note: Relying solely on a platform instruction pointer is noticeably less reliable with lightweight models—they may ignore the file-read instruction on simple questions and answer directly. Prefer native `AGENTS.md` injection whenever your runtime supports it.)*

3. **Multiple engines / roles in one Issue (optional)**:
   - Create separate Relay Agents with distinct `relay_id` values (e.g., `neon` with `antigravity`, `codex` with `codex`) and any custom platform instructions you want. Pulling multiple relays into the same Issue isolates their sessions (`issue-<id>-<relay_id>`) automatically; avoid having two relays edit the same Git worktree concurrently.
