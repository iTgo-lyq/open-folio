import { SpecTrailError, isValidId, type Urgency } from "@open-folio/core";
import { inferBranchEntity } from "../../context.js";

export const VALID_URGENCY = new Set<Urgency>(["urgent", "high", "normal", "low"]);

export function resolveChangeId(parsedId: string | undefined, branch: string | null): string {
  if (parsedId) return parsedId.trim();
  const ent = inferBranchEntity(branch);
  if (ent?.kind === "change") return ent.id;
  throw new SpecTrailError({
    code: "INVALID_ARGS",
    message: "在非 change/<id> 工作区运行时，必须显式传入 `--id <id>`。",
  });
}

export function parseCommaIds(raw: string, flagName: string): string[] {
  if (!raw.trim()) return [];
  const items = raw
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of items) {
    if (!isValidId(item)) {
      throw new SpecTrailError({ code: "INVALID_ARGS", message: `${flagName} 包含非法 id "${item}"。` });
    }
    if (!seen.has(item)) {
      seen.add(item);
      out.push(item);
    }
  }
  return out;
}

export function parseTypesJson(raw: string): string[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new SpecTrailError({
      code: "INVALID_ARGS",
      message: `--types 必须为合法 JSON 字符串数组，例如 '["新功能","安全"]'。`,
    });
  }
  if (!Array.isArray(parsed) || !parsed.every((v) => typeof v === "string" && v.trim().length > 0)) {
    throw new SpecTrailError({
      code: "INVALID_ARGS",
      message: "--types 必须为非空字符串数组。",
    });
  }
  return [...new Set(parsed.map((v) => v.trim()))];
}
