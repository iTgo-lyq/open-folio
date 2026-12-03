import { changePullRequests, inspectExternalIntegration, integrationEvidence, sourcePullRequests } from "./integration-records.mjs";
import { deliveryTarget } from "./repository.mjs";
import { readPlatformPullRequests } from "./git-platforms.mjs";

const assert = (value, message) => { if (!value) throw Error(message); };

async function externalDelivery(repo, catalog, state, read) {
  const target = deliveryTarget(repo, catalog, state, { refresh: true });
  const { repositoryId, pullRequests } = await read(repo, target.branch);
  const related = sourcePullRequests(pullRequests, {repositoryId, integrationBranch:target.branch, branch:state.branch});
  const candidate = state.closure?.archive?.codeCommit;
  const matches = candidate ? related.filter((pr) => pr.head.commit === candidate) : [];
  let integration = await integrationEvidence(async (before, after) => {
    try { repo.git(['merge-base','--is-ancestor',before,after]); return true; }
    catch (error) { if (error.status === 1) return false; throw error; }
  }, target.commit, matches);
  if (integration.status === 'found') {
    const metadata = await inspectExternalIntegration(async args => repo.git(args), integration.commit,
      candidate, state.closure.archive.path);
    if (metadata.status !== 'found') integration = metadata;
  }
  const open = related.filter(pr => pr.state === 'open');
  return { target, integration, open };
}

export async function changeDelivery(repo, catalog, id, branch, read = readPlatformPullRequests) {
  const state = catalog.entries.find(row => row.id === id)?.state;
  if (catalog.documents) {
    assert(state?.branch === branch, 'The document Change does not own this code branch');
    return externalDelivery(repo, catalog, state, read);
  }
  const central = await read(repo,catalog.branch);
  const direct = changePullRequests(central.pullRequests,{repositoryId:central.repositoryId,integrationBranch:catalog.branch,id,branch});
  let target = {branch:catalog.branch, readBranch:catalog.branch, commit:catalog.commit, ref:catalog.ref};
  let targetRequests = central.pullRequests;
  let prs = direct;
  if (state?.parent) {
    const parent = catalog.entries.find(row => row.id === state.parent)?.state;
    // Historical children may already have shipped before the parent was handed off.
    if (!(parent?.branch === catalog.branch && direct.some(pr => pr.state === 'merged'))) {
      target = deliveryTarget(repo,catalog,state,{refresh:true});
      const collection = await read(repo,target.branch);
      assert(collection.repositoryId === central.repositoryId, 'Parent PR repository does not match');
      targetRequests = collection.pullRequests;
      const nested = changePullRequests(targetRequests,{repositoryId:central.repositoryId,integrationBranch:target.branch,id,branch});
      prs = [...direct.filter(pr => pr.state === 'merged'), ...nested];
      if (direct.some(pr => pr.state === 'merged') && !nested.some(pr => pr.state === 'merged')) {
        target = {branch:catalog.branch, readBranch:catalog.branch, commit:catalog.commit, ref:catalog.ref};
        targetRequests = central.pullRequests;
      }
    }
  }
  const integration = await integrationEvidence(async (before,after) => {
    try { repo.git(['merge-base','--is-ancestor',before,after]); return true; }
    catch (error) { if (error.status === 1) return false; throw error; }
  },target.commit,prs);
  const open = sourcePullRequests(targetRequests,{repositoryId:central.repositoryId,integrationBranch:target.branch,branch})
    .filter(pr => pr.state === 'open')
    .map(pr => ({number:pr.number}));
  return {target,integration,open};
}

export async function changeIntegration(repo, catalog, id, branch, read = readPlatformPullRequests) {
  return (await changeDelivery(repo,catalog,id,branch,read)).integration;
}
