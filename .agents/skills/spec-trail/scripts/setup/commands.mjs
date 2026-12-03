// setup group, documented in references/setup/setup.md. Each command loads its
// script on demand, so a broken script never stops the readiness check itself.
import { define } from "../define.mjs";

export const commands = {
  init: define(async (values) => (await import("../documents.mjs")).setupDocuments(values), {
    summary: "Initialize the configured independent document checkout and local hooks",
    optional: ["repo"],
  }),
  "post-checkout": define(async (values) => (await import("../documents.mjs")).checkoutDocuments(values), {
    summary: "Initialize or fast-forward documents after checkout or worktree add",
    required: ["commit", "kind"],
    optional: ["repo"],
    help: {
      commit: { value: "sha", text: "New HEAD that Git passes as $2" },
      kind: { value: "0|1", text: "Checkout kind that Git passes as $3; 1 is a branch checkout" },
    },
    example: '--commit "$2" --kind "$3"',
  }),
  "pre-push": define(async (values) => (await import("../documents.mjs")).checkDocumentPush(values), {
    summary: "Verify that the document commits for the code refs on stdin are published",
    optional: ["repo"],
  }),
  migrate: define(async (values) => (await import("./migrate.mjs")).runMigrate(values), {
    summary: "Export same-repository Changes with their Git history into a document checkout and commit locally",
    required: ["to"],
    optional: ["ref", "repo"],
    help: {
      to: { value: "path", text: "Clean checkout of the configured document branch" },
      ref: { value: "branch", text: "Same-repository branch to export (default: current branch)" },
    },
    example: "--to ../project-changes",
  }),
  check: define(async (values) => (await import("./check-setup.mjs")).runSetupCheck(values), {
    summary: "Read-only readiness check of workflow, branches, validator resources and hook entry; exit 1 when not ready",
    optional: ["repo"],
  }),
  "preview-routing": define(async (values) => (await import("./preview-routing.mjs")).runPreviewRouting(values), {
    summary: "Read-only preview of Change routing from a baseline, registered worktrees and given work branches (no network)",
    optional: ["baseline", "repo"],
    multiple: ["work-branch"],
    help: {
      baseline: { value: "branch", text: "Baseline branch (default: integration branch)" },
      "work-branch": { value: "branch", text: "Work branch to include" },
    },
    example: "--work-branch change/example",
  }),
  "pre-commit": define(async (values) => (await import("./pre-commit.mjs")).runPreCommit(values), {
    summary: "Validate staged SpecTrail state files in the index Git commits (honors GIT_INDEX_FILE); exit 1 rejects the commit",
    optional: ["repo"],
    notes: ["Hooks redirect stdout to /dev/null; rejection diagnostics go to stderr."],
    example: "--repo .",
  }),
  "check-pr": define(async (values) => (await import("./check-pr.mjs")).runCheckPullRequest(values), {
    summary: "Require valid completed archives for a pull request (archive CI)",
    optional: ["event", "repo", "integration-branch", "documents-repo", "documents-revision"],
    help: {
      event: { value: "file", text: "Code platform PR event JSON (GitHub defaults to GITHUB_EVENT_PATH)" },
      "integration-branch": { value: "branch", text: "Trusted code integration branch for independent documents" },
      "documents-repo": { value: "path", text: "Authorized independent document checkout" },
      "documents-revision": { value: "sha", text: "Exact fetched commit of the configured document branch" },
    },
    example: '--event "$GITHUB_EVENT_PATH"',
  }),
};
