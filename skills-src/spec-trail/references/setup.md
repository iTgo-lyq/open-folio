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

3. Add `.spectrail/docs/` to `.gitignore` to keep process Trails separate from Git-tracked `<specsPath>/` (system Specs), and add `.agents/skills/spec-trail/cli.mjs linguist-generated=true` to `.gitattributes` so PR diffs fold CLI updates by default. Also recommended: add a root `.ignore` (`!/.spectrail/docs/`, `/.spectrail/docs/.git/`, `/.spectrail/docs/archive/`) in the code repo and a root `.ignore` (`archive/`) in the doc repo so IDEs, `rg`/`fd`, and AI search tools index active Trails while skipping archived history and the nested `.git/` from both workspace-root and `.spectrail/docs/` searches.
4. Record in project agent instructions (e.g., `AGENTS.md`) that engineering follows the `spec-trail` skill and process Trails live in `.spectrail/docs/`. Optional companion skills (`requirement-clarify`, `tech-design`, `frontend-development`, `code-review`, `blackbox-acceptance`) ship in the same `iTgo-lyq/open-folio` repo (install all via `npx skills add iTgo-lyq/open-folio --skill '*' --agent universal claude-code --copy -y`, or `--agent codex`).

## 2. Initialize Workspaces & Local Git Hooks

- Run `init` in each code clone to check out `.spectrail/docs/` and install hooks (with `submodules.enabled: true`, it also installs `pre-push` hooks on locally initialized managed submodules without initializing uninitialized ones):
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

When `.spectrail/docs/multica.json` is present and the local `multica` CLI is authenticated, SpecTrail automatically syncs `Topic`, `Change`, and `Spike` lifecycles, `Change.urgency` ↔ native `priority` (`urgent`/`high`/`medium`/`low`/`none`; silent write-back from Multica on normal write/publish checkpoints, real-time conflict check with `--force` override on `cli change update --urgency`), cross-project parent/child and `dependsOn` links, managed summary descriptions (`## SpecTrail` … `*Managed by SpecTrail*`), PR links, and `acceptance.html` / `acceptance.md` attachments during publish and terminal checkpoints. Omit `multica.json` to skip silently; once enabled, any Multica config or CLI/API failure fails closed and writes `.spectrail/multica-sync-failed.json` in the primary workspace, blocking subsequent CLI actions until the environment is fixed and `cli multica verify` passes.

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

4. **Enable board card properties (recommended)**: In each project's Multica board **Display** menu, toggle on the `SpecTrail` custom property plus **Priority**, **Labels**, and **Pull Requests** so Trail IDs, priorities, agent/blocked chips, and linked PRs appear directly on cards.

## 5. Optional: Multica Pure-Agent Relay (`acpx`)

To chat with a local native coding agent (loaded with your repo's `AGENTS.md`, `.agents/skills/`, and local plugins) directly from Multica Issues or Chats—without Multica's empty managed workspace—configure a lightweight **Relay Agent** backed by `acpx`:

1. **Configure acpx per project** (Node.js 20+, `acpx` 0.27+ on the relay's PATH). Put model routing in `.acpxrc.json` at the relay's `cwd`. Remove those definitions from `~/.acpx/config.json`. acpx merges both agent maps, with project entries winning by name. Keep machine-specific files out of Git.

   Persistent sessions using one adapter with different environments need distinct launch commands. Aliases and session names alone cannot separate them. This Unix example uses `env` to include a literal `RELAY_ID` matching each relay's `relay_id` in the full argv. Substitute real paths and keep credentials out of argv.

   ```json
   {
     "ttl": 1800,
     "agents": {
       "primary": {
         "argv": ["env", "RELAY_ID=primary", "codex-acp"],
         "env": { "CODEX_HOME": "/abs/home/.codex" }
       },
       "review": {
         "argv": ["env", "RELAY_ID=review", "codex-acp"],
         "env": { "CODEX_HOME": "/abs/home/.codex-review" }
       }
     }
   }
   ```

   Test from the project root with one temporary name. Expect the same `acpxRecordId` twice per agent and distinct records across agents. Finish active work before changing argv, as old sessions may no longer resolve.

   ```sh
   name="relay-check-$$"
   for agent in primary review; do
     for pass in 1 2; do
       acpx --cwd "$PWD" --format json "$agent" sessions ensure --name "$name"
     done
   done
   for agent in primary review; do
     acpx --cwd "$PWD" "$agent" sessions close "$name"
   done
   ```

   `ttl` is the queue owner's idle timeout in seconds. The Relay uses the project value, then `~/.acpx/config.json`, then 1800 (30 minutes). Set `0` to keep the owner alive while idle. Running owners keep the TTL they started with. The Relay always passes `--approve-all` when submitting prompts. Session data is stored under the user's `~/.acpx/`.

2. **Optional: start the clean-host Relay Broker** (recommended for DSH/Codex relays or when coding agents need host `*TOKEN*`/`*KEY*`/`*SECRET*`/`*PASSWORD*` env vars):
   - Out of the box (no daemon needed), `relay.mjs` automatically strips Multica task env (`MULTICA_*` except `MULTICA_CA_BUNDLE`, `multica-task-*` temp/config dirs, `DSH_*`, Claude/Codex/Cursor nesting markers, and Git overrides) and runs `acpx` in the target repo `--cwd`.
   - However, DSH and Codex relays scrub credential-named host env vars (`/KEY|PASSWORD|SECRET|TOKEN/i`) before relay shell tools run. To preserve 100% unmodified native host env across all repos, engines, and concurrent sessions, run the single user-level broker once in a **clean host terminal** (never inside a Multica task; `relay.mjs` auto-detects `~/.acpx/relay-broker.sock`):

```bash
# Background start (idempotent; also supports `broker status` and `broker stop`)
node /abs/path/to/repo/.agents/skills/spec-trail/scripts/relay.mjs broker start

# Foreground mode for supervisord / launchd / systemd --user
node /abs/path/to/repo/.agents/skills/spec-trail/scripts/relay.mjs broker run
```

3. **Create a lightweight Relay Agent in Multica**:
   - **Recommended best practice (Minimal DSH + `medium` thinking + native `AGENTS.md`)**:
     - Use a minimal **DSH (`dsh`)** runtime with a fast lightweight model and **`medium` thinking** (`thinking_level: medium`). In `~/.dsh/profiles/multica/cordis.patch.yml`, disable unused heavy plugins (`subagent`, `agent-team`, `ptc-runtime`, `workflow-ptc`, `plan-mode`, `tool-todo`, `goal`, `web`, `jobs`, `tool-fs-search`, `session-title-llm`, etc.) and set `bash-sandbox.config` to `timeoutMs: 960000` (16 min, covering `relay.mjs`'s default 900s / 15 min short-wait window) and `maxTimeoutMs: 1200000` (20 min; DSH defaults `maxTimeoutMs` to `600000` and clamps `timeoutMs` against it).
     - Inject `multica-relay.md` natively as `AGENTS.md` via an isolated `DSH_AGENTS_HOME` symlink (zero first-turn file-read overhead, live updates, and avoids scanning unrelated `~/.agents/skills/`):

```bash
mkdir -p ~/.dsh/relay-agents-home
ln -sf /abs/path/to/repo/.agents/skills/spec-trail/references/multica-relay.md ~/.dsh/relay-agents-home/AGENTS.md
```

     - Set `{"DSH_AGENTS_HOME": "/abs/home/.dsh/relay-agents-home"}` on the relay. Without native injection, also instruct it to read and follow `/abs/path/to/repo/.agents/skills/spec-trail/references/multica-relay.md` at session start.

   On every runtime, include the role boundary in Multica **Instructions** so the platform's generic coding workflow respects it. Replace the parameters with your own.

```markdown
You are a relay only. This role takes precedence over the generic coding workflow.
Quick-create: create one issue from the supplied input and exit. Keep the original request and links verbatim in the body.
Issue and Chat: follow the Multica Pure-Agent Relay Guide. Forward requests via relay.mjs send. Poll existing work on wakeup. Handle only the guide's platform and session operations directly.
Never investigate or implement tasks, open task links, inspect repositories or host configuration, start the host relay broker yourself, or search for credentials.
If forwarding fails, report the safe error summary (and if a host relay broker error occurs, remind the user to start or restart the broker manually in a clean host terminal) and stop. Do not retry, take over, or change issue status on your own.

- `cwd`: `/abs/path/to/repo`
- `agent`: `primary`
- `relay_id`: `primary`
```

4. **Multiple engines / roles in one Issue (optional)**:
   - Create separate Relay Agents with distinct `relay_id` values (e.g., `neon` with `antigravity`, `codex` with `codex`) and any custom platform instructions you want. Pulling multiple relays into the same Issue isolates their sessions (`issue-<id>-<relay_id>`) automatically; avoid having two relays edit the same Git worktree concurrently.

## 6. Optional: Git Submodule Collaborative Delivery

1. **Enable in superproject `.spectrail/workflow.json`**:

```json
"submodules": {
  "enabled": true,
  "ignore": ["third_party/restricted-creds"],
  "branches": { "packages/special": "main" }
}
```

   - `ignore` excludes non-delivery or restricted-credential submodules from both PR gates and `workspace-guard` unstaged cleanliness checks (staged gitlink changes are still blocked).
   - `branches` overrides each submodule's target integration branch (fallback: `.gitmodules` `branch` -> `workflow.integrationBranch`).

2. **Superproject CI**:
   - `cli ci check-pr` runs purely offline using a 3-dot gitlink diff (`fetch-depth: 0` with `base` and `head` refs fetched; no submodule checkout needed) to verify modified managed submodules are registered in `change.json.submodulePrs`.
   - Pair it with a host-repo online check verifying each modified gitlink commit is already merged into that submodule's remote target branch without regressing history.

3. **Submodule repo protection & CI**:
   - Enable branch protection / Rulesets on each managed submodule's integration branch (block direct push, force-push, and deletion; keep `delete_branch_on_merge: false` if using dedicated `topic/*` branches)—local `pre-push` hooks only guard against mistakes.
   - Run regular build/test CI on submodule PRs; do **not** run `cli ci check-pr` inside submodules.
   - If using Multica, connect managed submodule repos so linked submodule PRs resolve on Change Issues.
