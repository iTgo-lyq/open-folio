import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { recordsAt, workflowAt } from '../core/repository.mjs';
import { openDocumentCheckout, sameDocumentSource, verifyDocumentTree } from '../core/document-storage.mjs';
import { externalArchive } from '../core/external-archive.mjs';
import { validateChange, validateWorkflow } from '../core/state-schema.mjs';
import { cancelledArchive, closedRecord, matchesCancellation, validBranchName, parentBranch } from '../core/routing.mjs';
import { changePullRequests, deliveryPullRequests, inspectExternalIntegration, integrationEvidence, sourcePullRequests } from '../core/integration-records.mjs';
import { codeRepositoryPlatform } from '../core/git-platforms.mjs';
import * as github from '../platforms/github.mjs';

const assert = (value, message) => { if (!value) throw Error(message); };
const sha = value => typeof value === 'string' && /^[a-f0-9]{40}(?:[a-f0-9]{24})?$/.test(value);

function archive(records, id) {
  const rows = records.filter(record => record.id === id), record = rows[0];
  assert(rows.length === 1 && !record.error && record.archived && record.state?.id === id &&
    !validateChange(record.state).length && closedRecord(record.state, record.directory),
  `Change ${id}: merge requires one valid completed archive with verification, acceptance and Specs recorded`);
  assert((record.state.previews ?? []).every(preview => preview.artifact.type !== 'git' ||
    preview.artifact.path === `${record.directory}/previews/${preview.id}`),
  `Change ${id}: Git prototypes must be fixed inside the archive subtree`);
  return record;
}

/** Read only the PR's fixed Git objects; never fetch, execute project code or change state. */
export async function checkPullRequest(git, event, readPullRequests = github.readPullRequests, openDocuments = undefined, integrationBranch = undefined,
  normalizeEvent = github.normalizePullRequestEvent) {
  const pr = normalizeEvent(event);
  const repositoryId = pr?.repositoryId;
  assert(pr && sha(pr.head?.sha) && sha(pr.base?.sha) &&
    validBranchName(pr.head?.ref) && validBranchName(pr.base?.ref), 'Invalid PR source or target');
  assert(typeof repositoryId === 'string' && repositoryId.trim() && repositoryId.length <= 256 &&
    pr.head.repositoryId === repositoryId && pr.base.repositoryId === repositoryId,
  'SpecTrail delivery requires a same-repository PR');
  assert(git(['rev-parse', 'HEAD']) === pr.head.sha, 'Check out the exact PR head SHA before validation');
  const config = JSON.parse(git(['show', `${pr.head.sha}:docs/project/workflow.json`]));
  const issues = validateWorkflow(config);
  assert(!issues.length, `Invalid workflow.json: ${issues.join('; ')}`);
  const baseWorkflow = workflowAt({git}, pr.base.sha);
  const trustedBranch = integrationBranch ?? (baseWorkflow?.changeStorage ? baseWorkflow.integrationBranch : config.integrationBranch);
  assert(validBranchName(trustedBranch), 'Invalid trusted integration branch');
  const centralTip = pr.base.ref === trustedBranch ? pr.base.sha :
    git(['rev-parse','--verify',`refs/remotes/origin/${trustedBranch}^{commit}`]);
  const trusted = workflowAt({git}, centralTip);
  if (baseWorkflow?.changeStorage)
    assert(baseWorkflow.integrationBranch === trustedBranch && sameDocumentSource(baseWorkflow.changeStorage, trusted?.changeStorage),
      'The PR base differs from the trusted document source');
  if (integrationBranch)
    assert(trusted?.changeStorage && trusted.integrationBranch === trustedBranch, 'Expected an independent document configuration on the trusted integration branch');
  assert(sameDocumentSource(config.changeStorage, trusted?.changeStorage), 'The PR changed the trusted document source');
  if (config.changeStorage) {
    assert(trusted?.integrationBranch === config.integrationBranch && trusted.releaseBranch === config.releaseBranch,
      'The PR changed the trusted code branch configuration');
    assert(typeof openDocuments === 'function', 'Provide an authorized document checkout and fixed revision');
    const documents = openDocuments(trusted.changeStorage);
    verifyDocumentTree(documents, documents.commit);
    return checkExternalPR({ git, pr, repositoryId, config: trusted, documents, centralTip }, readPullRequests);
  }
  const records = recordsAt({git}, pr.head.sha);
  const central = recordsAt({git}, centralTip);
  const collectionCache = new Map();
  const collection = async base => {
    if (!collectionCache.has(base)) collectionCache.set(base, readPullRequests({git},base));
    const result = await collectionCache.get(base);
    assert(result.repositoryId === repositoryId, 'PR collection repository does not match the event');
    return result.pullRequests;
  };
  const ancestor = async (before, after) => {
    try { git(['merge-base','--is-ancestor',before,after]); return true; }
    catch (error) { if (error.status === 1) return false; throw error; }
  };
  const evidence = async (state, parent, tip) => {
    const direct = await collection(config.integrationBranch);
    const legacy = parent?.branch === config.integrationBranch && changePullRequests(direct,{repositoryId,integrationBranch:config.integrationBranch,id:state.id,branch:state.branch}).some(pr => pr.state === 'merged');
    const target = state.parent && !legacy ? parentBranch(state,parent,config.integrationBranch,config.releaseBranch) : config.integrationBranch;
    const prs = [...direct, ...(target !== config.integrationBranch ? await collection(target) : [])];
    const unique = [...new Map(prs.map(pr => [pr.number,pr])).values()];
    return integrationEvidence(ancestor,tip,deliveryPullRequests(unique,{
      repositoryId,integrationBranch:config.integrationBranch,
      parentBranch:target,id:state.id,branch:state.branch}));
  };
  const registrations = central.filter(row => !row.archived && row.state?.branch === pr.head.ref && pr.head.ref !== config.integrationBranch);
  if (pr.base.ref !== config.releaseBranch && (pr.base.ref === config.integrationBranch || registrations.length)) {
    assert(registrations.length === 1, 'Change PR requires one uniquely registered source branch');
    const id = registrations[0].id;
    assert(pr.head.ref !== config.integrationBranch && pr.head.ref !== config.releaseBranch,
      'Change PR must come from its registered work branch');
    const record = archive(records, id);
    assert(record.state.branch === pr.head.ref, 'Archive ownership does not match the PR source branch');
    const registration = central.filter(row => row.id === id);
    assert(registration.length === 1 && !registration[0].error && !registration[0].archived &&
      registration[0].state?.id === id && registration[0].state.branch === pr.head.ref &&
      registration[0].state.parent === record.state.parent,
    'Register this Change source branch on the integration branch before merging');
    const before = recordsAt({git}, pr.base.sha);
    let target = config.integrationBranch;
    if (record.state.parent) {
      const parentRows = before.filter(row => row.id === record.state.parent);
      const parent = parentRows.length === 1 && !parentRows[0].error ? parentRows[0].state : null;
      const parentEntry = central.find(row => row.id === record.state.parent);
      assert(parent && !validateChange(parent).length && parent.status === 'active' &&
        !parentRows[0].archived && parentEntry?.state?.branch === parent.branch,
        'Child PR requires its active registered parent as target');
      target = parentBranch(record.state,parent,config.integrationBranch,config.releaseBranch);
    }
    assert(pr.base.ref === target, 'Change PR target does not match its parent or configured delivery branch');
    const expected = new Set([id]);
    if (record.state.size === 'xlarge') {
      for (const id of record.state.children ?? []) {
        const rows = records.filter(row => row.id === id), child = rows[0];
        assert(rows.length === 1 && !child.error && child.state?.parent === record.state.id, `Child ${id}: missing or invalid parent relationship`);
        if (child.archived && child.state.branch === config.integrationBranch &&
            cancelledArchive(child.state) && !validateChange(child.state).length) {
          const entry = central.find(row => row.path === child.path);
          assert(entry && matchesCancellation(entry.state, child) &&
            git(['rev-parse',`${centralTip}:${child.directory}`]) ===
            git(['rev-parse',`${pr.head.sha}:${child.directory}`]),
            `Child ${id}: publish the cancelled archive on the collaboration branch first`);
          continue;
        }
        if (!child.archived) {
          const entry = central.find(row => row.id === id);
          assert(entry?.state?.status === 'cancelled' && entry.state.branch === child.state.branch,
            `Child ${id}: invalid cancellation source`);
          const cancelled = recordsAt({git},`refs/remotes/origin/${child.state.branch}`,id);
          assert(cancelled.length === 1 && !cancelled[0].error && !validateChange(cancelled[0].state).length &&
            matchesCancellation(entry.state, cancelled[0]) && cancelled[0].state.parent === record.state.id,
            `Child ${id}: must be completed or cancelled`);
          continue;
        }
        archive(records,id);
        const integrated = await evidence(child.state,record.state,pr.head.sha);
        assert(integrated.status === 'found', `Child ${id}: requires verified parent PR integration`);
        expected.add(id);
      }
    }
    const existing = new Set(before.filter(row => row.archived).map(row => row.id));
    const added = records.filter(row => row.archived && !existing.has(row.id));
    const introduced = [...expected].filter(id => !existing.has(id));
    assert(added.length === introduced.length && added.every(row => introduced.includes(row.id)),
      'A Change PR must introduce exactly its own archive and completed children');
    for (const old of before.filter(row => row.archived))
      assert(git(['rev-parse',`${pr.base.sha}:${old.directory}`]) === git(['rev-parse',`${pr.head.sha}:${old.directory}`]),
        `Change ${old.id}: integrated archives are read-only`);
    return {kind:'change', changes:[...expected], source:pr.head.sha};
  }
  if (pr.base.ref !== config.releaseBranch) return {kind:'unrelated', changes:[], source:pr.head.sha};
  const archivedIds = new Set(records.filter(row => row.archived).map(row => row.id));
  const seen = new Set();
  for (const row of records) {
    assert(!seen.has(row.id) || !archivedIds.has(row.id), `Change ${row.id}: release requires one unique archive without a live record`);
    seen.add(row.id);
  }
  const before = recordsAt({git}, pr.base.sha);
  const existing = new Set(before.filter(row => row.archived).map(row => row.id));
  const added = records.filter(row => row.archived && !existing.has(row.id));
  // One diff: a release may only add new Change archive directories; everything else there is read-only.
  const allowed = added.map(row => `${row.directory.replace(/\/$/, '')}/`);
  for (const path of git(['diff', '--name-only', '--no-renames', '-z', pr.base.sha, pr.head.sha, '--', 'docs/project/archive/']).split('\0').filter(Boolean))
    assert(allowed.some(prefix => path.startsWith(prefix)), `${path}: released archives are read-only`);
  const includes = [];
  const integrationTip = git(['rev-parse', '--verify', `refs/remotes/origin/${config.integrationBranch}^{commit}`]);
  for (const row of added) {
    const {id, state, directory} = row;
    if (state?.branch === config.integrationBranch &&
        cancelledArchive(state) && !validateChange(state).length) {
      assert(!row.error && state.id === id,
        `Change ${id}: cancelled archive id does not match its directory`);
      assert(git(['rev-parse', `${pr.head.sha}:${directory}`]) ===
        git(['rev-parse', `${integrationTip}:${directory}`]),
      `Change ${id}: release candidate modified its cancelled archive`);
      continue;
    }
    const record = archive(records, id);
    includes.push(id);
    const parent = record.state.parent ? records.find(row => row.id === record.state.parent)?.state : null;
    const integration = await evidence(record.state,parent,integrationTip);
    assert(integration.status === 'found', `Change ${id}: release requires verified integration history`);
    assert(git(['merge-base', integration.commit, pr.head.sha]) === integration.commit,
      `Change ${id}: integrated delivery is not in the release candidate`);
    const delivered = archive(recordsAt({git}, integration.commit), id);
    assert(record.directory === delivered.directory &&
      git(['rev-parse', `${pr.head.sha}:${record.directory}`]) ===
      git(['rev-parse', `${integration.commit}:${record.directory}`]),
    `Change ${id}: release candidate modified its integrated archive`);
  }
  return {kind:'release', changes:includes, source:pr.head.sha};
}

async function checkExternalPR({ git, pr, repositoryId, config, documents, centralTip }, read) {
  const entries = recordsAt(documents, documents.commit);
  const cache = new Map();
  const targetOf = (state) => parentBranch(state,
    entries.find(row => row.id === state.parent)?.state, config.integrationBranch, config.releaseBranch);
  const ancestor = async (before, after) => {
    try { git(['merge-base','--is-ancestor',before,after]); return true; }
    catch (error) { if (error.status === 1) return false; throw error; }
  };
  const verifyMerged = async (record, tip, releaseRange) => {
    const state = record.state;
    const target = targetOf(state);
    if (!cache.has(target)) cache.set(target, read({git},target));
    const response = await cache.get(target);
    assert(response.repositoryId === repositoryId, 'PR repository does not match the event');
    const candidate = state.closure.archive.codeCommit;
    const pulls = sourcePullRequests(response.pullRequests, {repositoryId, integrationBranch:target, branch:state.branch})
      .filter(item => item.head.commit === candidate);
    if (releaseRange) {
      let introduced = false;
      for (const pull of pulls) {
        if (pull.state !== 'merged' || !pull.mergeCommit) continue;
        if (await ancestor(pull.mergeCommit, releaseRange.head) && !(await ancestor(pull.mergeCommit, releaseRange.base))) {
          introduced = true;
          break;
        }
      }
      if (!introduced) return null;
    }
    const archive = externalArchive(documents, record.id, entries, git);
    const evidence = await integrationEvidence(ancestor, tip, pulls);
    assert(evidence.status === 'found', `Change ${state.id}: required code PR integration is unverified`);
    const check = await inspectExternalIntegration(async args => git(args), evidence.commit, candidate, archive.directory);
    assert(check.status === 'found', `Change ${state.id}: code merge does not match its archived candidate`);
    return evidence.commit;
  };
  if (pr.base.ref === config.releaseBranch) {
    const includes = [];
    for (const row of entries.filter(row => row.archived && row.state?.status === 'completed')) {
      const candidate = row.state.closure?.archive?.codeCommit;
      if (!candidate || !(await ancestor(candidate, pr.head.sha))) continue;
      // An already published candidate adds a delivery only if its actual merge enters this release.
      const releaseRange = await ancestor(candidate, pr.base.sha) ? {base:pr.base.sha, head:pr.head.sha} : undefined;
      const merge = await verifyMerged(row, centralTip, releaseRange);
      if (!merge) continue;
      assert(await ancestor(merge, pr.head.sha), `Change ${row.id}: its merge is not in the release candidate`);
      includes.push(row.id);
    }
    return {kind:'release',changes:includes,source:pr.head.sha,documentCommit:documents.commit};
  }
  const registrations = entries.filter(row => row.state?.branch === pr.head.ref);
  const parentTarget = entries.some(row => !row.archived && row.state?.status === 'active' &&
    row.state.size === 'xlarge' && row.state.branch === pr.base.ref);
  if (!registrations.length && pr.base.ref !== config.integrationBranch && !parentTarget)
    return {kind:'unrelated',changes:[],source:pr.head.sha};
  assert(registrations.length === 1, 'Change PR requires one registered code source branch');
  const record = externalArchive(documents, registrations[0].id, entries, git);
  assert(pr.head.sha === record.state.closure.archive.codeCommit, 'PR HEAD differs from the archived code commit');
  assert(pr.base.ref === targetOf(record.state), 'PR target differs from the configured code target');
  if (record.state.parent) assert(entries.find(row => row.id === record.state.parent)?.state?.status === 'active',
    'Child PR requires an active parent');
  const includes = [record.id];
  for (const id of record.state.children ?? []) {
    const children = entries.filter(row => row.id === id);
    const child = children[0];
    assert(children.length === 1 && !child.error && child.state?.id === id &&
      child.state.parent === record.id && !validateChange(child.state).length, `Child ${id}: invalid or ambiguous relationship`);
    if (child.archived && cancelledArchive(child.state)) continue;
    await verifyMerged(child, pr.head.sha);
    includes.push(id);
  }
  return {kind:'change',changes:includes,source:pr.head.sha,documentCommit:documents.commit};
}

export async function runCheckPullRequest(values) {
  const eventPath = values.event ?? process.env.GITHUB_EVENT_PATH;
  assert(eventPath, 'Provide --event <PR event JSON> or GITHUB_EVENT_PATH');
  const git = args => execFileSync('git', ['-C', resolve(values.repo ?? "."), '--literal-pathspecs', ...args], {
    encoding:'utf8', stdio:['ignore','pipe','pipe'], maxBuffer:32 * 1024 * 1024,
  }).trimEnd();
  const documentsRequested = values['documents-repo'] || values['documents-revision'];
  const integrationBranch = values['integration-branch'];
  assert(!documentsRequested || integrationBranch, 'Provide --integration-branch from trusted configuration with independent documents');
  const source = codeRepositoryPlatform({git});
  assert(source || !documentsRequested, 'No registered Git platform accepts the code origin');
  const platform = source?.platform ?? github;
  const result = await checkPullRequest(git, JSON.parse(readFileSync(eventPath, 'utf8')), platform.readPullRequests,
    config => {
      const path = values['documents-repo'], commit = values['documents-revision'];
      assert(path && sha(commit), 'Provide --documents-repo and --documents-revision');
      const documents = openDocumentCheckout(resolve(values.repo ?? '.'), resolve(path), config);
      assert(documents.git(['rev-parse', documents.ref]) === commit,
        'Document revision does not match the fetched branch');
      return {...documents,commit};
    }, integrationBranch, platform.normalizePullRequestEvent);
  process.stderr.write('Prototype source verification: not executed by archive CI; private submodule objects require authorized local publication/preflight or OpenFolio reads.\n');
  return { output: result };
}
