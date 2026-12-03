// Shared, filesystem-independent source rules for the CLI, hook and workbench.
export const validBranchName = (value) =>
  typeof value === "string" &&
  value.length > 0 &&
  value !== "@" &&
  value !== "HEAD" &&
  !value.startsWith("-") &&
  !value.startsWith("refs/") &&
  !value.startsWith("origin/") &&
  !/[\s\x00-\x1f\x7f~^:?*\[\\]|\.\.|@\{|\/\/|^\/|\/$|\.$/.test(value) &&
  value
    .split("/")
    .every((part) => !part.startsWith(".") && !part.endsWith(".lock"));

// Validate the address as data. The platform still selects trusted instances and identities.
export function validRepositoryAddress(value) {
  if (typeof value !== "string" || !value || value.length > 2048) return false;
  const address = value.replace(/^git@([a-z0-9.-]+):/i, "ssh://git@$1/");
  const match = /^(?:https:\/\/|ssh:\/\/git@)([a-z0-9.-]+(?::[0-9]+)?)\/([\w./~-]+)$/i.exec(address);
  if (!match) return false;
  const parts = match[2].replace(/\/$/, "").split("/");
  if (parts.length < 2 || parts.some((part) => !part || part === "." || part === "..")) return false;
  return URL.canParse(address);
}

export function canonicalGitHubRepository(value) {
  if (typeof value !== "string") return null;
  const match = /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([\w-]+)\/([\w.-]+?)\/?$/i.exec(value);
  if (!match) return null;
  const name = match[2].replace(/\.git$/i, "");
  if (!name || name === "." || name === "..") return null;
  return `https://github.com/${match[1].toLowerCase()}/${name.toLowerCase()}`;
}

export function workflowRoutingIssues(value) {
  const errors = [];
  if (!value || typeof value !== "object" || Array.isArray(value)) return errors;
  if (value.schemaVersion !== 3)
    errors.push("/schemaVersion: only workflow version 3 is supported; complete SpecTrail Setup");
  if (!validBranchName(value.integrationBranch))
    errors.push("/integrationBranch: a valid local branch name is required");
  if (!validBranchName(value.releaseBranch))
    errors.push("/releaseBranch: a valid local branch name is required");
  if (value.releaseBranch === value.integrationBranch)
    errors.push("/integrationBranch: integration and release branches must be distinct");
  return errors;
}

export function changeLocation(path, external = false) {
  const match = (external
    ? /^(changes|archive)\/([^/]+)\/change\.json$/
    : /^docs\/project\/(changes|archive)\/([^/]+)\/change\.json$/).exec(path);
  if (!match) return null;
  const archived = match[1] === "archive";
  const date = archived ? match[2].slice(0, 10) : null;
  const id = archived ? match[2].slice(11) : match[2];
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id)) return null;
  if (
    archived &&
    (!/^\d{4}-\d{2}-\d{2}-/.test(match[2]) ||
      !Number.isFinite(Date.parse(`${date}T00:00:00Z`)) ||
      new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) !== date)
  )
    return null;
  return { id, archived, directory: path.slice(0, -12) };
}

export function closedRecord(state, directory) {
  const steps = ["verification", "acceptance", "specs", "archive"];
  return (
    !!state &&
    state.status === "completed" &&
    state.stage === "close" &&
    !state.waitingFor &&
    state.closure?.verification?.result === "passed" &&
    state.closure?.acceptance?.result === "accepted" &&
    ["synced", "not_needed"].includes(state.closure?.specs?.result) &&
    state.closure?.archive?.result === "done" &&
    state.closure.archive.path === directory &&
    steps.every(
      (key, i) =>
        Number.isFinite(Date.parse(state.closure[key]?.at)) &&
        (!i ||
          Date.parse(state.closure[key].at) >=
            Date.parse(state.closure[steps[i - 1]].at)),
    ) &&
    !!state.tasks &&
    Object.values(state.tasks).every((task) => task?.status === "done")
  );
}

export function cancelledArchive(state) {
  return state?.status === "cancelled" &&
    Number.isFinite(Date.parse(state.cancellation?.at)) &&
    typeof state.cancellation?.reason === "string" &&
    !!state.cancellation.reason.trim() &&
    !state.waitingFor && !state.closure?.archive;
}

export function matchesCancellation(marker, record) {
  return marker?.status === "cancelled" && record?.archived && cancelledArchive(record.state) &&
    record.state.id === marker.id && record.state.branch === marker.branch &&
    record.state.parent === marker.parent &&
    record.state.cancellation.at === marker.cancellation?.at &&
    record.state.cancellation.reason === marker.cancellation?.reason;
}

/** Resolve ownership, never infer a parent from a branch name. */
export function parentBranch(child, parent, integrationBranch, releaseBranch) {
  if (!child?.parent) return integrationBranch;
  if (!parent || parent.id !== child.parent || parent.id === child.id ||
      parent.size !== 'xlarge' || parent.parent || child.size === 'xlarge' ||
      !parent.children?.includes(child.id) || !validBranchName(parent.branch) ||
      [integrationBranch, releaseBranch, child.branch].includes(parent.branch))
    throw Error(`Child ${child.id}: invalid parent relationship or parent not handed off`);
  return parent.branch;
}

/** A parent archive takes precedence even while the child's source still exists. */
export function parentArchive(records, child, parent) {
  const own = records.filter(row => row.id === child.id);
  if (!own.some(row => row.archived)) return null;
  const record = own[0];
  if (own.length !== 1 || record.error || record.state?.id !== child.id ||
      record.state?.branch !== child.branch || record.state?.parent !== parent.id ||
      !parent.children?.includes(child.id) || !closedRecord(record.state, record.directory))
    throw Error(`Child ${child.id}: invalid archive on parent branch`);
  return record;
}

/** A declared target is still planning until a matching source actually exists. */
export function planningRecord(state) {
  return state?.status === 'active' && ['requirement', 'technical'].includes(state.stage) &&
    state.tasks && typeof state.tasks === 'object' && !Array.isArray(state.tasks) &&
    Object.values(state.tasks).every(task => task?.status === 'todo') &&
    state.closure && Object.keys(state.closure).length === 0;
}

/** Inspect only the selected Change; unrelated/inherited records do not own it. */
export function sourceOwnership(records, id, branch) {
  const own = records.filter(row => row.id === id);
  if (!own.length) return 'unclaimed';
  if (own.length !== 1 || own[0].error || own[0].state?.id !== id ||
      !validBranchName(own[0].state?.branch) ||
      !['active', 'completed', 'cancelled'].includes(own[0].state?.status)) return 'invalid';
  const record = own[0];
  if (record.state.branch !== branch) return 'unclaimed';
  if (record.state.status === "cancelled")
    return record.archived && cancelledArchive(record.state) ? "owned" : "invalid";
  if (record.archived && !closedRecord(record.state, record.directory)) return 'invalid';
  return 'owned';
}

/** Ref availability is supplied by the caller: this rule never performs I/O. */
export function resolvePlanningRoute(route, state, ownership, integrationBranch) {
  if (route.kind !== 'target' || route.errors.length || ownership !== 'unclaimed' ||
      !planningRecord(state)) return route;
  return {...route, kind: 'planning', ownerBranch: route.branch, branch: integrationBranch};
}

/** @typedef {{ id: string, entryPath: string, branch: string|null, kind: 'planning'|'target'|'archive'|'invalid', parent?: string, ownerBranch?: string, errors: string[] }} ChangeRoute */
/**
 * Read only identity/ownership from live entries; their other fields may be stale.
 * @param {{path: string, state: any, error?: string}[]} entries
 * @param {string} integrationBranch
 * @param {string} [releaseBranch]
 * @param {boolean} [external]
 * @returns {ChangeRoute[]}
 */
export function routeCatalog(
  entries,
  integrationBranch,
  releaseBranch,
  external = false,
) {
  const groups = new Map();
  for (const entry of entries) {
    const location = changeLocation(entry.path, external);
    if (!location) continue;
    const group = groups.get(location.id) ?? [];
    group.push({ ...entry, ...location });
    groups.set(location.id, group);
  }
  return [...groups.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([id, group]) => {
      const entry = group[0],
        state = entry.state;
      const errors =
        group.length === 1
          ? []
          : [
              "The collaboration branch contains duplicate live/archive entries for this id",
            ];
      if (entry.error) errors.push(entry.error);
      if (state?.id !== id)
        errors.push("The directory id does not match change.json.id");
      if (!validBranchName(state?.branch))
        errors.push("Invalid change.json.branch");
      /** @type {ChangeRoute['kind']} */
      const kind = entry.archived
        ? "archive"
        : state?.branch === integrationBranch
          ? "planning"
          : "target";
      if (entry.archived && !closedRecord(state, entry.directory) &&
          !((external || state?.branch === integrationBranch) && cancelledArchive(state)))
        errors.push(
          "The collaboration archive does not contain a valid completed or cancelled record",
        );
      if (external && entry.archived && state?.status === "completed" && !state.closure?.archive?.codeCommit)
        errors.push("The document archive does not pin a code commit");
      if (!entry.archived && releaseBranch && releaseBranch === state?.branch)
        errors.push("A live Change cannot be owned by the release branch");
      if (!entry.archived && state?.branch === integrationBranch && state.status === "cancelled")
        errors.push("A cancelled Change owned by the collaboration branch must be archived");
      return {
        id,
        entryPath: entry.path,
        ...(state?.parent ? {parent: state.parent} : {}),
        branch: errors.length
          ? null
          : kind === "archive" && !external
            ? integrationBranch
            : state.branch,
        kind: errors.length ? "invalid" : kind,
        errors,
      };
    });
}
