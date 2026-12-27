import { SpecTrailError } from "../errors.ts";
import type { EntityKind } from "../types.ts";
import { MulticaCliError, probeMulticaProject } from "./client.ts";
import { MULTICA_CONFIG_FILENAME, readMulticaConfig } from "./config.ts";
import { MULTICA_NO_SKIP_DIRECTIVE, clearMulticaSyncLocks } from "./lock.ts";

export interface MulticaVerifyResult {
  verified: true;
  unlocked: boolean;
  /** POSIX paths relative to `displayBaseDir`/`repoRoot`. */
  removedLocks: string[];
  checkedProjects: Array<{ kind: EntityKind; projectId: string }>;
  serverUrl: string;
  workspaceId: string;
}

/**
 * Validates `.spectrail/docs/multica.json` and runs live read-only `multica project get` probes
 * against every configured project. Only clears Multica sync lock files when all checks pass.
 */
export function verifyMulticaEnvironment(
  repoRoot: string,
  docDir: string,
  displayBaseDir?: string,
): MulticaVerifyResult {
  const cfgRes = readMulticaConfig(docDir);
  if (!cfgRes.exists) {
    throw new SpecTrailError({
      code: "CONFIG_ERROR",
      exitCode: 1,
      retryable: false,
      message: [
        `未找到 \`.spectrail/docs/${MULTICA_CONFIG_FILENAME}\`，无法通过 \`cli multica verify\` 验证 Multica 环境（既有锁文件保持生效）。`,
        `- ${MULTICA_NO_SKIP_DIRECTIVE}`,
      ].join("\n"),
    });
  }
  if ("error" in cfgRes) {
    throw new SpecTrailError({
      code: "CONFIG_ERROR",
      exitCode: 1,
      retryable: false,
      message: [
        `Multica 配置校验失败（锁文件保持生效）：${cfgRes.error}`,
        `- ${MULTICA_NO_SKIP_DIRECTIVE}`,
      ].join("\n"),
    });
  }

  const config = cfgRes.config;
  const checkedProjects: Array<{ kind: EntityKind; projectId: string }> = [];
  for (const kind of ["topic", "change", "spike"] as const) {
    const entityCfg = config.projects[kind];
    if (!entityCfg) continue;
    try {
      probeMulticaProject(config, entityCfg.projectId, repoRoot);
    } catch (err: unknown) {
      const notInstalled = err instanceof MulticaCliError && err.notInstalled;
      const msg = err instanceof Error ? err.message : String(err);
      throw new SpecTrailError({
        code: notInstalled ? "CONFIG_ERROR" : "PLATFORM_ERROR",
        exitCode: 1,
        retryable: !notInstalled,
        message: [
          `Multica 实时探测失败（projects.${kind}.projectId=${entityCfg.projectId}，锁文件保持生效）：${msg}`,
          `- ${MULTICA_NO_SKIP_DIRECTIVE}`,
        ].join("\n"),
      });
    }
    checkedProjects.push({ kind, projectId: entityCfg.projectId });
  }

  const removedLocks = clearMulticaSyncLocks(repoRoot, displayBaseDir ?? repoRoot);
  return {
    verified: true,
    unlocked: removedLocks.length > 0,
    removedLocks,
    checkedProjects,
    serverUrl: config.serverUrl,
    workspaceId: config.workspaceId,
  };
}
