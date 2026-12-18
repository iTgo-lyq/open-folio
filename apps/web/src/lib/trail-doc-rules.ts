export type TrailDocRule = {
  file: string;
  label?: string;
};

export const MAX_TRAIL_DOC_RULES_PER_REPO = 50;
export const MAX_TRAIL_DOC_REPOS = 1000;
export const MAX_TRAIL_DOC_FILENAME_LENGTH = 255;
export const MAX_TRAIL_DOC_LABEL_LENGTH = 60;

export const DEFAULT_TRAIL_DOC_RULES: readonly TrailDocRule[] = [
  { file: "summary.md", label: "决策摘要" },
  { file: "acceptance.html", label: "验收报告" },
  { file: "acceptance.md", label: "验收结论" },
];

const CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/;

export function isValidTrailDocFilename(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > MAX_TRAIL_DOC_FILENAME_LENGTH) return false;
  if (CONTROL_CHAR_RE.test(trimmed)) return false;
  if (trimmed.includes("/") || trimmed.includes("\\")) return false;
  if (trimmed === "." || trimmed === "..") return false;
  return true;
}

export type ValidateTrailDocRulesResult =
  | { ok: true; rules: TrailDocRule[] }
  | { ok: false; error: string; rowIndex?: number; field?: "file" | "label" };

export function validateTrailDocRules(
  rows: readonly { file: string; label?: string }[],
): ValidateTrailDocRulesResult {
  if (rows.length > MAX_TRAIL_DOC_RULES_PER_REPO) {
    return {
      ok: false,
      error: `单个仓库最多配置 ${MAX_TRAIL_DOC_RULES_PER_REPO} 条高优文件规则。`,
    };
  }
  const seen = new Set<string>();
  const normalized: TrailDocRule[] = [];
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    const file = row.file.trim();
    if (!file) {
      return {
        ok: false,
        error: `第 ${i + 1} 行文件名不能为空。`,
        rowIndex: i,
        field: "file",
      };
    }
    if (file.length > MAX_TRAIL_DOC_FILENAME_LENGTH) {
      return {
        ok: false,
        error: `第 ${i + 1} 行文件名长度不能超过 ${MAX_TRAIL_DOC_FILENAME_LENGTH} 个字符。`,
        rowIndex: i,
        field: "file",
      };
    }
    if (!isValidTrailDocFilename(file)) {
      return {
        ok: false,
        error: `第 ${i + 1} 行文件名「${file}」无效：仅支持第一层文件名，不能包含路径分隔符、.. 或控制字符。`,
        rowIndex: i,
        field: "file",
      };
    }
    if (seen.has(file)) {
      return {
        ok: false,
        error: `存在重复的文件名「${file}」，请去重后再保存。`,
        rowIndex: i,
        field: "file",
      };
    }
    seen.add(file);

    const rawLabel = row.label ?? "";
    const label = rawLabel.trim();
    if (label.length > MAX_TRAIL_DOC_LABEL_LENGTH) {
      return {
        ok: false,
        error: `第 ${i + 1} 行显示名称长度不能超过 ${MAX_TRAIL_DOC_LABEL_LENGTH} 个字符。`,
        rowIndex: i,
        field: "label",
      };
    }
    if (label && CONTROL_CHAR_RE.test(label)) {
      return {
        ok: false,
        error: `第 ${i + 1} 行显示名称不能包含控制字符。`,
        rowIndex: i,
        field: "label",
      };
    }
    normalized.push(label ? { file, label } : { file });
  }
  return { ok: true, rules: normalized };
}

export function resolveTrailDocRules(
  byRepo: Record<string, TrailDocRule[]> | undefined,
  repoKey: string | undefined,
): { rules: readonly TrailDocRule[]; isCustom: boolean } {
  if (repoKey && byRepo && Object.prototype.hasOwnProperty.call(byRepo, repoKey)) {
    return { rules: byRepo[repoKey], isCustom: true };
  }
  return { rules: DEFAULT_TRAIL_DOC_RULES, isCustom: false };
}

export function orderTrailDocuments<T extends { relPath: string }>(
  entries: readonly T[],
  rules: readonly TrailDocRule[],
): T[] {
  const priority = new Map<string, number>();
  for (let i = 0; i < rules.length; i++) {
    priority.set(rules[i].file, i);
  }
  return [...entries].sort((a, b) => {
    const ia = priority.get(a.relPath);
    const ib = priority.get(b.relPath);
    if (ia !== undefined && ib !== undefined) return ia - ib;
    if (ia !== undefined) return -1;
    if (ib !== undefined) return 1;
    return a.relPath.localeCompare(b.relPath);
  });
}

export function trailDocLabel(
  relPath: string,
  rules: readonly TrailDocRule[],
): { label: string; isMapped: boolean } {
  const match = rules.find((r) => r.file === relPath);
  if (match?.label) {
    return { label: match.label, isMapped: true };
  }
  return { label: relPath, isMapped: false };
}
