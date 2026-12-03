import { repository } from "./core/repository.mjs";
import { define } from "./define.mjs";
import { codeRepositoryPlatform } from "./core/git-platforms.mjs";
import { repositoryKey } from "./core/repository-key.mjs";

const safeUrl = (value) => {
  const url = new URL(value);
  if (
    url.username ||
    url.password ||
    (url.protocol !== "https:" &&
      !(
        url.protocol === "http:" &&
        ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)
      ))
  )
    throw new Error("地址须为无凭据的 HTTPS 或本机 HTTP。");
  return url;
};

function repositoryUrl(origin) {
  const ssh = /^(?:git@|ssh:\/\/git@)(github\.com)[:/]([^?#]+)$/.exec(origin);
  const url = safeUrl(ssh ? "https://" + ssh[1] + "/" + ssh[2] : origin);
  const path = url.pathname.replace(/\.git\/?$/, "").replace(/\/$/, "");
  if (
    url.protocol !== "https:" ||
    url.hostname !== "github.com" ||
    url.port ||
    url.search ||
    url.hash ||
    !/^\/[\w.-]+\/[\w.-]+$/.test(path)
  )
    throw new Error("origin 不是受支持的 GitHub 仓库地址。");
  return "https://github.com" + path;
}

export function validateShareTarget({ change, document, preview }) {
  if (
    !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(change ?? "") ||
    change.length > 200 ||
    (document && preview)
  )
    throw new Error(
      "指定一个合法 --change，并最多选择 --document 或 --preview 之一。",
    );
  if (
    document &&
    (document.startsWith("/") ||
      document.includes("\\") ||
      document.split("/").some((s) => !s || s === "." || s === ".."))
  )
    throw new Error("文档须为 Change 内的相对路径。");
}

function workbenchBase(repo) {
  const link = safeUrl(repo.config.openfolioUrl);
  if (link.search || link.hash)
    throw Error("openfolioUrl 须为不含查询参数或片段的服务地址。");
  return link;
}

export async function getWorkbenchLinks(repo, targets, documentRevision) {
  if (!repo.config.openfolioUrl || !targets.length) return [];
  const source = codeRepositoryPlatform(repo);
  if (!source?.platform.repositoryIdentity) return [];
  const { repositoryId, fullName } = await source.platform.repositoryIdentity(repo);
  if (typeof repositoryId !== "string" || !repositoryId || typeof fullName !== "string" || !fullName)
    return [];
  const providerId = source.platform.id;
  const instanceId = source.instance;
  const key = repositoryKey({ providerId, instanceId, repositoryId });
  const base = workbenchBase(repo);
  base.pathname = base.pathname.replace(/\/+$/, "") + "/";
  return targets.map(({ change, document, preview }) => {
    const link = new URL(base);
    link.search = new URLSearchParams({
      repo: key,
      provider: providerId,
      instance: instanceId,
      repositoryId,
      fullName,
      integrationBranch: repo.config.integrationBranch,
      m: "changes",
      c: change,
      ...(documentRevision ? { documentRevision } : {}),
      ct: document ? "documents" : preview ? "prototypes" : "overview",
      ...(document ? { document } : {}),
      ...(preview ? { preview } : {}),
    }).toString();
    return { change, ...(document ? { document } : {}), ...(preview ? { preview } : {}), url: link.href };
  });
}

/** @param {{repo?: string, change?: string, document?: string, preview?: string}} options */
export async function getShareLink({ repo: cwd = ".", change, document, preview } = {}) {
  const target = { change, document, preview };
  validateShareTarget(target);
  const repo = repository(cwd);
  if (!repo.config.openfolioUrl)
    throw Error("尚未配置 workflow.openfolioUrl，请提供仓库材料链接。");
  if (repo.config.changeStorage) {
    const [link] = await getWorkbenchLinks(repo, [target]);
    if (!link) throw Error("当前平台没有可用的 OpenFolio 仓库身份，请提供仓库材料链接。");
    return { url: link.url };
  }
  const link = workbenchBase(repo);
  const remote = repositoryUrl(repo.git(["remote", "get-url", "origin"]));
  link.pathname = `${link.pathname.replace(/\/+$/, "")}/share`;
  link.search = new URLSearchParams({
    repository: remote,
    change,
    integrationBranch: repo.config.integrationBranch,
    ct: document ? "documents" : preview ? "previews" : "overview",
    ...(document ? { document } : {}),
    ...(preview ? { preview } : {}),
  }).toString();
  return { url: link.href };
}

export const commands = {
  link: define(async (values) => ({ output: await getShareLink(values) }), {
    summary: "Build an OpenFolio link to a Change overview, document or prototype from workflow.openfolioUrl",
    required: ["change"],
    optional: ["document", "preview", "repo"],
    help: {
      document: { value: "path", text: "Document path inside the Change directory, e.g. technical.md" },
      preview: { value: "id", text: "Prototype entry id" },
    },
    notes: ["Choose at most one of --document and --preview; omit both for the overview."],
    example: "--change example --document technical.md",
  }),
};
