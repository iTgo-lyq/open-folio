import "server-only";
import { z } from "zod";
import {
  SUGGESTED_INTEGRATION_BRANCH,
  canonicalGitHubRepository,
  validBranchName,
} from "../../lib/collaboration.ts";
import type { PullRequestInfo } from "../../lib/model.ts";
import {
  SecretHandle,
  ProviderError,
  assertProviderContext,
  type BranchCompareResult,
  type BranchHeadResult,
  type CompareCommitInfo,
  type CompareFileEntry,
  type ProviderContext,
  type RepositoryIdentity,
  type RepositorySelector,
  type RepositoryProvider,
  type ProbeResult,
  type ProviderIdentity,
} from "./types.ts";
import { GitHubCooldown, type CooldownOptions } from "./github-cooldown.ts";

const api = "https://api.github.com";
export const githubApiVersion = "2022-11-28";
const affiliation = "owner,collaborator,organization_member";
const firstPage = `${api}/user/repos?affiliation=${affiliation}&per_page=100&page=1`;

const name = z
  .string()
  .min(1)
  .max(100)
  .regex(/^[A-Za-z0-9_.-]+$/)
  .refine((v) => ![".", ".."].includes(v));

const fullName = z
  .string()
  .max(202)
  .refine(
    (v) =>
      v.split("/").length === 2 &&
      v.split("/").every((p) => name.safeParse(p).success),
  );

const id = z.number().int().positive().safe().transform(String);
const sha = z.string().regex(/^[a-f0-9]{40,64}$/);

const repoSchema = z.object({
  id,
  full_name: fullName,
  name,
  default_branch: z.string().min(1).max(255).nullable().optional(),
  archived: z.boolean().optional(),
});

const commitSchema = z.object({
  sha,
  commit: z.object({ tree: z.object({ sha }) }),
});

const treeSchema = z.object({
  truncated: z.boolean(),
  tree: z.array(
    z.object({ path: z.string(), mode: z.string(), type: z.string(), sha }),
  ),
});

const GRAPHQL_PR_BATCH_SIZE = 50;
const PR_READ_DENIED_MESSAGE = "PR 信息不可读，请检查 Pull requests: read 权限。";

const graphqlPullSchema = z.object({
  number: z.number().int().positive().safe(),
  title: z.string().max(1000),
  url: z.string(),
  state: z.enum(["OPEN", "CLOSED", "MERGED"]),
  isDraft: z.boolean().optional(),
  baseRefName: z.string().min(1).max(255),
  headRefName: z.string().min(1).max(255),
  mergedAt: z.string().nullable().optional(),
  updatedAt: z.string().optional(),
  additions: z.number().int().nonnegative(),
  deletions: z.number().int().nonnegative(),
  changedFiles: z.number().int().nonnegative(),
});

const graphqlErrorSchema = z.object({
  type: z.string().optional(),
  message: z.string(),
  path: z.array(z.union([z.string(), z.number()])).optional(),
});

const graphqlResponseSchema = z.object({
  data: z
    .object({
      repository: z.record(z.string(), z.unknown()).nullable().optional(),
    })
    .nullable()
    .optional(),
  errors: z.array(graphqlErrorSchema).optional(),
});

const compareCommitSchema = z.object({
  sha,
  parents: z.array(z.object({ sha: z.string() })).optional(),
  commit: z.object({
    author: z
      .object({
        name: z.string().nullable().optional(),
        email: z.string().nullable().optional(),
        date: z.string().nullable().optional(),
      })
      .nullable()
      .optional(),
  }),
});

const compareFileSchema = z.object({
  filename: z.string(),
  previous_filename: z.string().optional(),
  status: z.enum(["added", "modified", "removed", "renamed", "copied", "changed"]),
  sha: z.string().regex(/^[a-f0-9]{40,64}$/),
  patch: z.string().optional(),
});

const compareResponseSchema = z.object({
  status: z.enum(["identical", "ahead", "behind", "diverged"]),
  total_commits: z.number().int().nonnegative().optional(),
  commits: z.array(compareCommitSchema).default([]),
  files: z.array(compareFileSchema).optional(),
});

const dataError = () =>
  new ProviderError(
    "PROVIDER_DATA_INVALID",
    "GitHub 返回的数据不完整，请重试。",
  );

function parsed<T>(
  schema: z.ZodType<T, z.ZodTypeDef, unknown>,
  value: unknown,
): T {
  const result = schema.safeParse(value);
  if (!result.success) throw dataError();
  return result.data;
}

function normalize(value: unknown): RepositoryIdentity {
  const r = parsed(repoSchema, value);
  return {
    providerId: "github",
    instanceId: "github.com",
    repositoryId: r.id,
    fullName: r.full_name,
    displayName: r.name,
    webUrl: `https://github.com/${r.full_name}`,
    cloneUrl: `https://github.com/${r.full_name}.git`,
    defaultBranch: r.default_branch ?? null,
    archived: r.archived ?? false,
  };
}

export function githubRepositoryName(input: string): string {
  try {
    const u = new URL(input);
    if (
      u.protocol !== "https:" ||
      u.hostname !== "github.com" ||
      u.port ||
      u.username ||
      u.password ||
      u.search ||
      u.hash
    ) {
      throw new Error();
    }
    return parsed(
      fullName,
      u.pathname
        .replace(/^\//, "")
        .replace(/\/$/, "")
        .replace(/\.git$/, ""),
    );
  } catch {
    throw new ProviderError(
      "INVALID_REPOSITORY_URL",
      "请输入 GitHub.com 的 HTTPS 仓库地址。",
      400,
    );
  }
}

export function parseGitHubPullUrl(
  input: string,
): { fullName: string; number: number; canonicalUrl: string } | null {
  try {
    const u = new URL(input);
    if (u.protocol !== "https:" || u.hostname.toLowerCase() !== "github.com") {
      return null;
    }
    const m = /^\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)\/pull\/([1-9]\d*)(?:\/.*)?$/.exec(
      u.pathname,
    );
    if (!m) return null;
    const number = Number(m[2]);
    if (!Number.isSafeInteger(number) || number <= 0 || number > 2_147_483_647) {
      return null;
    }
    return {
      fullName: m[1],
      number,
      canonicalUrl: `https://github.com/${m[1]}/pull/${number}`,
    };
  } catch {
    return null;
  }
}

function pageNumber(input: string): number {
  try {
    const url = new URL(input);
    if (
      url.origin !== api ||
      url.username ||
      url.password ||
      url.hash ||
      url.pathname !== "/user/repos"
    ) {
      throw new Error();
    }
    const entries = [...url.searchParams.entries()];
    if (
      entries.length !== 3 ||
      new Set(entries.map(([k]) => k)).size !== 3 ||
      url.searchParams.get("affiliation") !== affiliation ||
      url.searchParams.get("per_page") !== "100"
    ) {
      throw new Error();
    }
    const value = url.searchParams.get("page") || "";
    if (!/^[1-9]\d{0,6}$/.test(value)) throw new Error();
    return Number(value);
  } catch {
    throw new ProviderError(
      "INVALID_CONTINUATION",
      "GitHub 分页信息不合法，请重新发现仓库。",
      502,
    );
  }
}

function toGraphqlPullRequestInfo(
  raw: z.infer<typeof graphqlPullSchema>,
  originalUrl: string,
): PullRequestInfo {
  const url = raw.url || originalUrl;
  const state =
    raw.state === "MERGED" || Boolean(raw.mergedAt)
      ? "merged"
      : raw.state === "CLOSED"
        ? "closed"
        : raw.isDraft
          ? "draft"
          : "open";
  return {
    url,
    diffUrl: `${url.replace(/\/+$/, "")}/files`,
    // GitHub enforces X-Frame-Options: deny and CSP frame-ancestors 'none'.
    number: raw.number,
    title: raw.title,
    state,
    baseBranch: raw.baseRefName,
    headBranch: raw.headRefName,
    mergedAt: raw.mergedAt ?? undefined,
    updatedAt: raw.updatedAt,
    additions: raw.additions,
    deletions: raw.deletions,
    changedFiles: raw.changedFiles,
  };
}

function isGraphqlPermissionError(
  err: z.infer<typeof graphqlErrorSchema>,
): boolean {
  return err.type === "FORBIDDEN" || err.type === "INSUFFICIENT_SCOPES";
}

export class GitHubProvider implements RepositoryProvider {
  readonly id = "github";
  #fetch: typeof fetch;
  #cooldown: GitHubCooldown;

  constructor(fetcher: typeof fetch = fetch, cooldown: CooldownOptions = {}) {
    this.#fetch = fetcher;
    this.#cooldown = new GitHubCooldown(cooldown);
  }

  parseRepositoryUrl(input: string, options?: { gitRemote?: boolean }) {
    if (options?.gitRemote) {
      const url = canonicalGitHubRepository(input);
      if (url) return { fullName: githubRepositoryName(url) };
    }
    return { fullName: githubRepositoryName(input) };
  }

  describeConnection() {
    return {
      id: this.id,
      name: "GitHub",
      instance: "github.com",
      tokenUrl:
        "https://github.com/settings/personal-access-tokens/new?name=OpenFolio&contents=read&pull_requests=read",
      permissions: ["Metadata: Read", "Contents: Read", "Pull requests: Read"],
    };
  }

  async #request(
    path: string,
    ctx: Pick<ProviderContext, "secret" | "signal"> & {
      identity?: ProviderIdentity;
    },
    purpose = "read",
    options?: {
      method?: "GET" | "POST";
      body?: string;
      accept?: string;
      ifNoneMatch?: string;
      responseMode?: "json" | "text";
      allowNotFound?: boolean;
    },
  ): Promise<{
    value: unknown;
    headers: Headers;
    notModified?: boolean;
    notFound?: boolean;
  }> {
    const { secret, signal, identity } = ctx;
    const url = new URL(path, api);
    if (url.origin !== api || url.username || url.password || url.hash) {
      throw dataError();
    }
    this.#cooldown.check(identity);
    let response: Response;
    const method = options?.method ?? "GET";
    try {
      response = await secret.use((token) =>
        this.#fetch(url, {
          method,
          ...(options?.body !== undefined ? { body: options.body } : {}),
          redirect: "error",
          cache: "no-store",
          signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]),
          headers: {
            Accept: options?.accept ?? "application/vnd.github+json",
            Authorization: `Bearer ${token}`,
            "X-GitHub-Api-Version": githubApiVersion,
            "User-Agent": "OpenFolio",
            ...(options?.ifNoneMatch ? { "If-None-Match": options.ifNoneMatch } : {}),
            ...(method === "POST" ? { "Content-Type": "application/json" } : {}),
          },
        }),
      );
    } catch {
      throw new ProviderError(
        signal.aborted ? "OPERATION_CANCELLED" : "PROVIDER_UNAVAILABLE",
        signal.aborted ? "操作已取消。" : "暂时无法连接 GitHub，请重试。",
      );
    }
    if (response.status === 304) {
      await response.body?.cancel().catch(() => {});
      return { value: null, headers: response.headers, notModified: true };
    }
    if (options?.allowNotFound && response.status === 404) {
      await response.body?.cancel().catch(() => {});
      return { value: null, headers: response.headers, notFound: true };
    }
    if (!response.ok) {
      await this.#cooldown.reject(response, identity);
      if (response.status === 401) {
        throw new ProviderError(
          "TOKEN_INVALID",
          "GitHub 连接已失效，请更新 token。",
          401,
        );
      }
      if ([403, 404].includes(response.status)) {
        throw new ProviderError(
          purpose === "pulls"
            ? "PR_READ_DENIED"
            : purpose === "list"
              ? "DISCOVERY_DENIED"
              : "READ_DENIED",
          purpose === "pulls"
            ? PR_READ_DENIED_MESSAGE
            : purpose === "list"
              ? "无法发现仓库，请检查 token 范围和组织授权。"
              : "当前连接无法读取此仓库，请检查仓库与 Contents 读取权限。",
          403,
        );
      }
      if (response.status === 409) {
        throw new ProviderError("EMPTY_REPOSITORY", "仓库尚无提交。", 409);
      }
      throw new ProviderError(
        "PROVIDER_UNAVAILABLE",
        "GitHub 请求未完成，请重试。",
      );
    }
    const reader = response.body?.getReader();
    if (!reader) throw dataError();
    const chunks: Uint8Array[] = [];
    let length = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        length += value.length;
        if (length > 8 * 1024 * 1024) throw dataError();
        chunks.push(value);
      }
      const text = Buffer.concat(chunks).toString("utf8");
      return {
        value:
          options?.responseMode === "text"
            ? text
            : (JSON.parse(text) as unknown),
        headers: response.headers,
      };
    } catch {
      throw dataError();
    } finally {
      await reader.cancel().catch(() => {});
    }
  }

  #context(ctx: ProviderContext, repo?: RepositoryIdentity) {
    assertProviderContext(ctx, this.id, "github.com");
    if (
      repo &&
      (repo.providerId !== this.id ||
        repo.instanceId !== "github.com" ||
        !fullName.safeParse(repo.fullName).success)
    ) {
      throw dataError();
    }
  }

  async authenticate(
    secret: SecretHandle,
    signal: AbortSignal,
    identity?: ProviderIdentity,
  ): Promise<ProviderIdentity> {
    if (identity) this.#context({ secret, signal, identity });
    const { value } = await this.#request("/user", {
      secret,
      signal,
      identity,
    });
    const u = parsed(
      z.object({
        id,
        login: name,
        name: z.string().max(500).nullable().optional(),
      }),
      value,
    );
    return {
      providerId: this.id,
      instanceId: "github.com",
      subjectId: u.id,
      login: u.login,
      displayName: u.name || u.login,
    };
  }

  async listRepositories(ctx: ProviderContext, cursor: string | null) {
    this.#context(ctx);
    const page = cursor || firstPage;
    const number = pageNumber(page);
    const { value, headers } = await this.#request(page, ctx, "list");
    if (!Array.isArray(value) || value.length > 100) throw dataError();
    const nextLinks = [
      ...(headers.get("link") || "").matchAll(/<([^>]+)>;\s*rel="next"/g),
    ];
    if (nextLinks.length > 1) throw dataError();
    const nextCursor = nextLinks[0]?.[1] ?? null;
    if (nextCursor && pageNumber(nextCursor) !== number + 1) {
      throw new ProviderError(
        "INVALID_CONTINUATION",
        "GitHub 分页顺序异常，请重新发现仓库。",
        502,
      );
    }
    return { items: value.map(normalize), nextCursor };
  }

  async resolveRepository(
    ctx: ProviderContext,
    selector: RepositorySelector,
  ): Promise<RepositoryIdentity> {
    this.#context(ctx);
    const path = parsed(fullName, selector.fullName);
    try {
      const r = normalize((await this.#request(`/repos/${path}`, ctx)).value);
      if (!selector.repositoryId || r.repositoryId === selector.repositoryId) {
        return r;
      }
    } catch (e) {
      if (
        !(e instanceof ProviderError) ||
        !["READ_DENIED", "PROVIDER_UNAVAILABLE"].includes(e.code) ||
        !selector.repositoryId
      ) {
        throw e;
      }
    }
    if (selector.repositoryId) {
      let cursor: string | null = null;
      let pages = 0;
      do {
        if (++pages > 1000) {
          throw new ProviderError(
            "DISCOVERY_LIMIT",
            "仓库定位超过本次检查上限，请从仓库目录重新选择。",
            503,
          );
        }
        const page = await this.listRepositories(ctx, cursor);
        const found = page.items.find(
          (r) => r.repositoryId === selector.repositoryId,
        );
        if (found) return found;
        cursor = page.nextCursor;
      } while (cursor);
    }
    throw new ProviderError(
      "READ_DENIED",
      "当前连接无法找到或读取此仓库。",
      403,
    );
  }

  async #branch(
    ctx: ProviderContext,
    repo: RepositoryIdentity,
    branch: string,
  ) {
    this.#context(ctx, repo);
    if (!validBranchName(branch)) {
      throw new ProviderError("INVALID_PARAMETER", "集成分支名称不合法。", 400);
    }
    try {
      const refs = parsed(
        z.array(
          z.object({
            ref: z.string(),
            object: z.object({
              type: z.string(),
              sha: z.string().regex(/^[a-f0-9]{40}$/),
            }),
          }),
        ),
        (
          await this.#request(
            `/repos/${repo.fullName}/git/matching-refs/heads/${branch
              .split("/")
              .map(encodeURIComponent)
              .join("/")}`,
            ctx,
          )
        ).value,
      );
      const exact = refs.filter((ref) => ref.ref === `refs/heads/${branch}`);
      if (exact.length > 1 || exact.some((ref) => ref.object.type !== "commit")) {
        throw dataError();
      }
      return exact[0]?.object.sha ?? null;
    } catch (e) {
      if (e instanceof ProviderError && e.code === "EMPTY_REPOSITORY") {
        return null;
      }
      throw e;
    }
  }

  async assertRead(
    ctx: ProviderContext,
    repo: RepositoryIdentity,
    branch = SUGGESTED_INTEGRATION_BRANCH,
  ) {
    await this.#branch(ctx, repo, branch);
  }

  async probeWorkflow(
    ctx: ProviderContext,
    repo: RepositoryIdentity,
    integrationBranch: string,
  ): Promise<ProbeResult> {
    this.#context(ctx, repo);
    const current = await this.resolveRepository(ctx, repo);
    const commit = await this.#branch(ctx, current, integrationBranch);
    if (!commit) return { kind: "branch-missing" };
    const root = parsed(
      commitSchema,
      (await this.#request(`/repos/${current.fullName}/commits/${commit}`, ctx))
        .value,
    );
    if (root.sha !== commit) throw dataError();
    let tree = root.commit.tree.sha;
    for (const [index, part] of [".spectrail", "workflow.json"].entries()) {
      const result = parsed(
        treeSchema,
        (
          await this.#request(
            `/repos/${current.fullName}/git/trees/${tree}`,
            ctx,
          )
        ).value,
      );
      if (result.truncated) throw dataError();
      const matches = result.tree.filter((entry) => entry.path === part);
      if (!matches.length) return { kind: "missing", commit: root.sha };
      if (matches.length !== 1) throw dataError();
      const entry = matches[0];
      if (index < 1) {
        if (entry.type !== "tree" || entry.mode !== "040000") {
          return { kind: "unavailable", reason: "WORKFLOW_INVALID" };
        }
        tree = entry.sha;
      } else {
        if (
          entry.type !== "blob" ||
          !["100644", "100755"].includes(entry.mode)
        ) {
          return { kind: "unavailable", reason: "WORKFLOW_INVALID" };
        }
        const blob = parsed(
          z.object({
            encoding: z.literal("base64"),
            size: z
              .number()
              .int()
              .nonnegative()
              .max(256 * 1024),
            content: z.string().max(360 * 1024),
          }),
          (
            await this.#request(
              `/repos/${current.fullName}/git/blobs/${entry.sha}`,
              ctx,
            )
          ).value,
        );
        if (!/^[A-Za-z0-9+/=\r\n]*$/.test(blob.content)) throw dataError();
        const bytes = Buffer.from(blob.content, "base64");
        if (bytes.length !== blob.size) throw dataError();
        return { kind: "file", commit: root.sha, bytes };
      }
    }
    throw dataError();
  }

  async resolvePullRequests(
    ctx: ProviderContext,
    repo: RepositoryIdentity,
    urls: string[],
  ): Promise<Map<string, PullRequestInfo>> {
    this.#context(ctx, repo);
    const result = new Map<string, PullRequestInfo>();
    const uniqueUrls = [...new Set(urls.filter(Boolean))];
    if (!uniqueUrls.length) return result;

    const byRepo = new Map<
      string,
      {
        fullName: string;
        byNumberUrls: Map<number, { url: string; canonicalUrl: string }[]>;
      }
    >();
    for (const url of uniqueUrls) {
      const match = parseGitHubPullUrl(url);
      if (!match) {
        result.set(url, {
          url,
          diffUrl: url,
          state: "unknown",
        });
        continue;
      }
      const key = match.fullName.toLowerCase();
      let bucket = byRepo.get(key);
      if (!bucket) {
        bucket = { fullName: match.fullName, byNumberUrls: new Map() };
        byRepo.set(key, bucket);
      }
      const list = bucket.byNumberUrls.get(match.number) ?? [];
      list.push({ url, canonicalUrl: match.canonicalUrl });
      bucket.byNumberUrls.set(match.number, list);
    }

    for (const bucket of byRepo.values()) {
      const { byNumberUrls } = bucket;
      const numbers = [...byNumberUrls.keys()];
      if (!numbers.length) continue;

      const [owner, repoName] = bucket.fullName.split("/");
      const setUnknownForNumber = (num: number, error?: string) => {
        for (const item of byNumberUrls.get(num) ?? []) {
          result.set(item.url, {
            url: item.url,
            diffUrl: `${item.canonicalUrl}/files`,
            number: num,
            state: "unknown",
            ...(error ? { error } : {}),
          });
        }
      };

      for (let offset = 0; offset < numbers.length; offset += GRAPHQL_PR_BATCH_SIZE) {
        const batch = numbers.slice(offset, offset + GRAPHQL_PR_BATCH_SIZE);
        const selection = batch
          .map(
            (num, i) =>
              `p${i}: pullRequest(number: ${num}) { number title url state isDraft baseRefName headRefName mergedAt updatedAt additions deletions changedFiles }`,
          )
          .join("\n");
        const query = `query($owner: String!, $name: String!) {\n  repository(owner: $owner, name: $name) {\n${selection}\n  }\n}`;

        try {
          const { value, headers } = await this.#request(
            "/graphql",
            ctx,
            "pulls",
            {
              method: "POST",
              body: JSON.stringify({
                query,
                variables: { owner, name: repoName },
              }),
            },
          );
          const body = parsed(graphqlResponseSchema, value);
          const errors = body.errors ?? [];
          if (errors.some((e) => e.type === "RATE_LIMITED")) {
            this.#cooldown.recordLimit(headers, ctx.identity);
          }

          const repoData = body.data?.repository;
          if (!repoData) {
            const message = errors.some(isGraphqlPermissionError)
              ? PR_READ_DENIED_MESSAGE
              : "PR 状态暂时无法获取";
            for (const num of batch) setUnknownForNumber(num, message);
            continue;
          }

          const hasTopLevelPermissionError = errors.some(
            (e) =>
              isGraphqlPermissionError(e) && (!e.path || e.path.length === 0),
          );

          for (let i = 0; i < batch.length; i++) {
            const num = batch[i]!;
            const alias = `p${i}`;
            const parsedItem = graphqlPullSchema.safeParse(repoData[alias]);
            if (parsedItem.success) {
              for (const item of byNumberUrls.get(num) ?? []) {
                result.set(
                  item.url,
                  toGraphqlPullRequestInfo(parsedItem.data, item.url),
                );
              }
              continue;
            }
            const aliasErrors = errors.filter(
              (e) => e.path?.[0] === "repository" && e.path?.[1] === alias,
            );
            const aliasDenied =
              hasTopLevelPermissionError ||
              aliasErrors.some(isGraphqlPermissionError);
            const aliasTransientFailure = aliasErrors.some(
              (e) => e.type !== "NOT_FOUND" && !isGraphqlPermissionError(e),
            );
            setUnknownForNumber(
              num,
              aliasDenied
                ? PR_READ_DENIED_MESSAGE
                : aliasTransientFailure
                  ? "PR 状态暂时无法获取"
                  : undefined,
            );
          }
        } catch (e) {
          if (
            e instanceof ProviderError &&
            ["TOKEN_INVALID", "RATE_LIMITED", "OPERATION_CANCELLED"].includes(
              e.code,
            )
          ) {
            throw e;
          }
          const message =
            e instanceof ProviderError ? e.message : "PR 状态暂时无法获取";
          for (const num of batch) setUnknownForNumber(num, message);
        }
      }
    }
    return result;
  }

  async gitTransport(ctx: ProviderContext, repo: RepositoryIdentity) {
    this.#context(ctx, repo);
    const url = `https://github.com/${parsed(fullName, repo.fullName)}.git`;
    if (repo.cloneUrl !== url) throw dataError();
    return {
      url,
      username: ctx.gitUsername ?? ctx.identity.login,
      secret: ctx.secret,
    };
  }

  async checkBranchHead(
    ctx: ProviderContext,
    repo: RepositoryIdentity,
    branch: string,
    ifNoneMatch?: string,
  ): Promise<BranchHeadResult> {
    this.#context(ctx, repo);
    if (!validBranchName(branch)) {
      throw new ProviderError("INVALID_PARAMETER", "集成分支名称不合法。", 400);
    }
    const encodedBranch = branch.split("/").map(encodeURIComponent).join("/");
    const res = await this.#request(
      `/repos/${repo.fullName}/commits/${encodedBranch}`,
      ctx,
      "read",
      {
        accept: "application/vnd.github.sha",
        ifNoneMatch,
        responseMode: "text",
      },
    );
    const etag = res.headers.get("etag") ?? undefined;
    if (res.notModified) {
      const kept = etag ?? ifNoneMatch;
      return { status: "not-modified", ...(kept ? { etag: kept } : {}) };
    }
    const commit = typeof res.value === "string" ? res.value.trim() : "";
    if (!/^[a-f0-9]{40,64}$/.test(commit)) {
      throw dataError();
    }
    return { status: "ok", commit, ...(etag ? { etag } : {}) };
  }

  async compareBranch(
    ctx: ProviderContext,
    repo: RepositoryIdentity,
    baseCommit: string,
    branch: string,
    ifNoneMatch?: string,
  ): Promise<BranchCompareResult> {
    this.#context(ctx, repo);
    if (!/^[a-f0-9]{40,64}$/.test(baseCommit) || !validBranchName(branch)) {
      return { status: "fallback", reason: "unsupported" };
    }
    const encodedBranch = branch.split("/").map(encodeURIComponent).join("/");
    const res = await this.#request(
      `/repos/${repo.fullName}/compare/${encodeURIComponent(baseCommit)}...${encodedBranch}`,
      ctx,
      "read",
      {
        ifNoneMatch,
        allowNotFound: true,
      },
    );
    const etag = res.headers.get("etag") ?? undefined;
    if (res.notModified) {
      return {
        status: "identical",
        commit: baseCommit,
        ...(etag || ifNoneMatch ? { etag: etag ?? ifNoneMatch } : {}),
      };
    }
    if (res.notFound) {
      // Could be force-pushed GC'd baseCommit or private repo denial; fallback runs checkWorkspace.
      return { status: "fallback", reason: "not-found" };
    }
    const body = parsed(compareResponseSchema, res.value);
    if (body.status === "identical") {
      return {
        status: "identical",
        commit: baseCommit,
        ...(etag ? { etag } : {}),
      };
    }
    if (body.status !== "ahead") {
      return {
        status: "fallback",
        reason: body.status === "diverged" ? "diverged" : "behind",
      };
    }
    const commits: CompareCommitInfo[] = body.commits.map((c) => ({
      sha: c.sha,
      isMerge: (c.parents?.length ?? 1) > 1,
      authorName: c.commit.author?.name ?? "Unknown",
      authorEmail: c.commit.author?.email ?? "",
      authorDate: c.commit.author?.date ?? "",
    }));
    const headCommit = commits[commits.length - 1]?.sha;
    if (!headCommit) {
      return { status: "fallback", reason: "unsupported" };
    }
    const files: CompareFileEntry[] = (body.files ?? []).map((f) => ({
      filename: f.filename,
      ...(f.previous_filename ? { previousFilename: f.previous_filename } : {}),
      status: f.status,
      sha: f.sha,
      ...(f.patch !== undefined ? { patch: f.patch } : {}),
    }));
    const truncated =
      files.length >= 250 ||
      commits.length >= 250 ||
      (body.total_commits !== undefined && body.total_commits !== commits.length);
    return {
      status: "ahead",
      commit: headCommit,
      truncated,
      commits,
      files,
    };
  }
}
