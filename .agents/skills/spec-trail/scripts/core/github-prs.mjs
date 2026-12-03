import { execFileSync } from 'node:child_process';

const assert = (value, message) => { if (!value) throw Error(message); };
const sha = value => typeof value === 'string' && /^[a-f0-9]{40}(?:[a-f0-9]{24})?$/.test(value);
const repoId = value => Number.isSafeInteger(value) && value > 0;

const requestGitHub = (args, timeout = 30_000) => execFileSync('gh', args, {
  encoding:'utf8', stdio:['ignore','pipe','pipe'], timeout, maxBuffer:32 * 1024 * 1024,
});

function githubClient(repo, request) {
  const remote = repo.git(['config','--get','remote.origin.url']);
  const url = new URL(remote.replace(/^git@([^:]+):/, 'ssh://git@$1/'));
  assert(['https:','ssh:'].includes(url.protocol) && /^[a-z0-9.-]+$/i.test(url.hostname), 'PR verification requires a GitHub HTTPS or SSH origin');
  const name = url.pathname.replace(/^\//,'').replace(/\.git$/,'');
  assert(/^[\w.-]+\/[\w.-]+$/.test(name), 'Invalid GitHub repository path');
  const api = async path => {
    let text;
    try { text = await request(['api','--hostname',url.hostname,path]); }
    catch { throw Error('GitHub PR records unavailable; check gh installation, authentication, pull request read permission and network'); }
    return JSON.parse(text);
  };
  return { api, name };
}

async function repositoryIdentity({ api, name }) {
  const repository = await api(`repos/${name}`);
  assert(repoId(repository.id) && repository.full_name?.toLowerCase() === name.toLowerCase(), 'GitHub repository identity does not match origin');
  return { repositoryId: String(repository.id), fullName: repository.full_name };
}

/** Read only: gh owns the credentials. */
export async function githubRepositoryIdentity(repo, request = args => requestGitHub(args, 5_000)) {
  return repositoryIdentity(githubClient(repo, request));
}

/** Return a complete, normalized collection for one base branch.
 * @param {{git: (args: string[]) => string}} repo
 * @param {string} base
 * @param {(args: string[]) => string | Promise<string>} [request]
 */
export async function githubPullRequests(repo, base, request = requestGitHub) {
  const client = githubClient(repo, request);
  const { repositoryId } = await repositoryIdentity(client);
  const { api, name } = client;
  const pullRequests = [], seen = new Set();
  let bytes = 0;
  for (let page = 1; ; page++) {
    const params = new URLSearchParams({base,state:'all',sort:'created',direction:'desc',per_page:'100',page:String(page)});
    const rows = await api(`repos/${name}/pulls?${params}`);
    assert(Array.isArray(rows) && rows.length <= 100, 'Incomplete GitHub PR page');
    bytes += Buffer.byteLength(JSON.stringify(rows));
    assert(bytes <= 32 * 1024 * 1024, 'GitHub PR collection exceeds the read limit');
    for (const p of rows) {
      assert(Number.isSafeInteger(p.number) && p.number > 0 && !seen.has(p.number) &&
        ['open','closed'].includes(p.state) && (p.body === null || typeof p.body === 'string') &&
        (p.merged_at === null || (typeof p.merged_at === 'string' && Number.isFinite(Date.parse(p.merged_at)))) &&
        typeof p.head?.ref === 'string' && typeof p.base?.ref === 'string' &&
        sha(p.head.sha) && sha(p.base.sha) && repoId(p.base.repo?.id) &&
        (p.head.repo === null || repoId(p.head.repo?.id)) &&
        (p.merge_commit_sha === null || sha(p.merge_commit_sha)), 'Incomplete or inconsistent GitHub PR records');
      seen.add(p.number);
      pullRequests.push({number:p.number,state:p.merged_at ? 'merged' : p.state,
        ...(typeof p.draft === 'boolean' ? { draft: p.draft } : {}),
        ...(Object.hasOwn(p, 'auto_merge') ? { autoMerge: p.auto_merge !== null } : {}),
        base:{repositoryId:String(p.base.repo.id),branch:p.base.ref,commit:p.base.sha},
        head:{repositoryId:p.head.repo ? String(p.head.repo.id) : null,branch:p.head.ref,commit:p.head.sha},
        mergeCommit:p.merged_at ? p.merge_commit_sha : null});
    }
    if (rows.length < 100) break;
  }
  return { repositoryId, pullRequests };
}
