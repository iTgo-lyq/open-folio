import { SpecTrailError } from "@open-folio/core";
import type { CliRuntime, CommandOutput } from "../../context.js";
import { changeArchive, changeCancel } from "./archive-cancel.js";
import { changeCreate } from "./create.js";
import { changeHandoff, changeStage } from "./handoff-stage.js";
import { changeRegisterPr } from "./register-pr.js";
import { changeRename } from "./rename.js";
import { changeSyncSubmodules } from "./sync-submodules.js";
import { changeUpdate } from "./update.js";

export async function runChange(
  subcommand: string | undefined,
  argv: string[],
  runtime: CliRuntime,
): Promise<CommandOutput> {
  switch (subcommand) {
    case "create":
      return changeCreate(argv, runtime);
    case "update":
      return changeUpdate(argv, runtime);
    case "rename":
      return changeRename(argv, runtime);
    case "handoff":
      return changeHandoff(argv, runtime);
    case "stage":
      return changeStage(argv, runtime);
    case "register-pr":
      return changeRegisterPr(argv, runtime);
    case "archive":
      return changeArchive(argv, runtime);
    case "sync-submodules":
      return changeSyncSubmodules(argv, runtime);
    case "cancel":
      return changeCancel(argv, runtime);
    default:
      throw new SpecTrailError({
        code: "INVALID_ARGS",
        message: subcommand
          ? `未知 change 子命令：${subcommand}`
          : "缺少 change 子命令（支持：create | update | rename | handoff | stage | register-pr | archive | sync-submodules | cancel）。",
      });
  }
}
