"use client";

import { useEffect, useRef, useState } from "react";
import { ArrowDown, ArrowUp, Plus, RotateCcw, Trash2 } from "lucide-react";
import { Alert, AlertDescription } from "@open-folio/ui/components/ui/alert";
import { Badge } from "@open-folio/ui/components/ui/badge";
import { Button } from "@open-folio/ui/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@open-folio/ui/components/ui/dialog";
import { Input } from "@open-folio/ui/components/ui/input";
import { Spinner } from "@open-folio/ui/components/ui/spinner";
import {
  MAX_TRAIL_DOC_FILENAME_LENGTH,
  MAX_TRAIL_DOC_LABEL_LENGTH,
  MAX_TRAIL_DOC_RULES_PER_REPO,
  validateTrailDocRules,
  type TrailDocRule,
} from "@/lib/trail-doc-rules";
import { ApiError } from "./api";
import { useWorkspace } from "./context";
import { usePersonal } from "./personal-context";

type DraftRow = {
  id: number;
  file: string;
  label: string;
};

export function TrailDocRulesDialog({
  repoKey,
  repoName,
  rules,
  isCustom,
  onClose,
}: {
  repoKey: string;
  repoName: string;
  rules: readonly TrailDocRule[];
  isCustom: boolean;
  onClose: () => void;
}) {
  const personal = usePersonal();
  const { notice } = useWorkspace();
  const nextId = useRef(rules.length + 1);
  const pendingFocusId = useRef<number | null>(null);
  const mounted = useRef(true);

  const [rows, setRows] = useState<DraftRow[]>(() =>
    rules.map((r, idx) => ({
      id: idx + 1,
      file: r.file,
      label: r.label ?? "",
    })),
  );
  const [busy, setBusy] = useState<"save" | "reset" | null>(null);
  const [error, setError] = useState("");
  const [errorTarget, setErrorTarget] = useState<{
    rowIndex: number;
    field: "file" | "label";
  } | null>(null);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const clearError = () => {
    if (error) setError("");
    if (errorTarget !== null) setErrorTarget(null);
  };

  const updateRow = (id: number, field: "file" | "label", value: string) => {
    clearError();
    setRows((prev) =>
      prev.map((row) => (row.id === id ? { ...row, [field]: value } : row)),
    );
  };

  const moveRow = (index: number, delta: -1 | 1) => {
    const target = index + delta;
    if (target < 0 || target >= rows.length) return;
    clearError();
    setRows((prev) => {
      const next = [...prev];
      const [item] = next.splice(index, 1);
      next.splice(target, 0, item);
      return next;
    });
  };

  const removeRow = (id: number) => {
    clearError();
    setRows((prev) => prev.filter((row) => row.id !== id));
  };

  const addRow = () => {
    if (rows.length >= MAX_TRAIL_DOC_RULES_PER_REPO) return;
    clearError();
    const id = nextId.current++;
    pendingFocusId.current = id;
    setRows((prev) => [...prev, { id, file: "", label: "" }]);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    const checked = validateTrailDocRules(rows);
    if (!checked.ok) {
      setError(checked.error);
      setErrorTarget(
        checked.rowIndex !== undefined && checked.field
          ? { rowIndex: checked.rowIndex, field: checked.field }
          : null,
      );
      return;
    }
    setBusy("save");
    setError("");
    setErrorTarget(null);
    try {
      const saved = await personal.updatePreferences({
        trailDocRules: { [repoKey]: checked.rules },
      });
      if (!mounted.current) return;
      if (!saved) {
        setError("当前未连接到工作台，无法保存配置，请刷新后重试。");
        return;
      }
      notice("已保存文档排序配置");
      onClose();
    } catch (err) {
      const message =
        err instanceof Error ? err.message : "保存文档排序配置失败，请重试。";
      const workspaceSwitched =
        err instanceof ApiError && err.code === "WORKSPACE_CHANGED";
      if (!mounted.current || workspaceSwitched) {
        notice(message);
        if (mounted.current) onClose();
        return;
      }
      setError(message);
    } finally {
      if (mounted.current) setBusy(null);
    }
  };

  const handleReset = async () => {
    if (busy || !isCustom) return;
    setBusy("reset");
    setError("");
    setErrorTarget(null);
    try {
      const saved = await personal.updatePreferences({
        trailDocRules: { [repoKey]: null },
      });
      if (!mounted.current) return;
      if (!saved) {
        setError("当前未连接到工作台，无法恢复默认配置，请刷新后重试。");
        return;
      }
      notice("已恢复默认文档排序");
      onClose();
    } catch (err) {
      const message =
        err instanceof Error ? err.message : "恢复默认配置失败，请重试。";
      const workspaceSwitched =
        err instanceof ApiError && err.code === "WORKSPACE_CHANGED";
      if (!mounted.current || workspaceSwitched) {
        notice(message);
        if (mounted.current) onClose();
        return;
      }
      setError(message);
    } finally {
      if (mounted.current) setBusy(null);
    }
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <DialogContent className="w-[min(560px,calc(100vw-2rem))]">
        <DialogHeader>
          <DialogTitle>文档排序与名称</DialogTitle>
          <DialogDescription>
            针对仓库「{repoName}
            」配置高优置顶文件与可选显示名称；未列出的文件统一按原始文件名排序。
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSave} className="flex flex-col gap-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Badge variant={isCustom ? "accent" : "secondary"}>
                {isCustom ? "当前仓库已自定义" : "使用内置默认规则"}
              </Badge>
              <span className="text-xs text-muted-foreground tabular-nums">
                {rows.length} / {MAX_TRAIL_DOC_RULES_PER_REPO}
              </span>
            </div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={busy !== null || rows.length >= MAX_TRAIL_DOC_RULES_PER_REPO}
              onClick={addRow}
            >
              <Plus data-icon="inline-start" aria-hidden="true" />
              添加规则
            </Button>
          </div>

          {error && (
            <Alert variant="destructive">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}

          {rows.length === 0 ? (
            <div className="rounded-xl bg-surface-subtle px-4 py-5 text-center text-[13px] text-foreground-secondary shadow-[inset_0_0_0_0.5px_var(--border)]">
              当前无高优置顶文件；保存后全部文档将按原始文件名排序并显示原文件名。
            </div>
          ) : (
            <div className="flex flex-col gap-2">
              <div className="grid grid-cols-[18px_minmax(0,1.2fr)_minmax(0,1fr)_100px] items-center gap-2 px-1 text-xs font-medium text-muted-foreground max-[540px]:hidden">
                <span className="text-center">#</span>
                <span>文件名</span>
                <span>显示名称（可选）</span>
                <span className="text-right">操作</span>
              </div>
              <div className="flex max-h-[min(46dvh,320px)] flex-col gap-2 overflow-auto pr-0.5">
                {rows.map((row, idx) => (
                  <div
                    key={row.id}
                    className="grid grid-cols-[18px_minmax(0,1.2fr)_minmax(0,1fr)_100px] items-center gap-2 rounded-xl bg-surface-subtle p-1.5 shadow-[inset_0_0_0_0.5px_var(--border)] max-[540px]:grid-cols-[18px_minmax(0,1fr)] max-[540px]:p-2.5"
                  >
                    <span className="text-center text-xs text-muted-foreground tabular-nums">
                      {idx + 1}
                    </span>
                    <Input
                      ref={(el) => {
                        if (el && pendingFocusId.current === row.id) {
                          pendingFocusId.current = null;
                          el.focus();
                        }
                      }}
                      value={row.file}
                      maxLength={MAX_TRAIL_DOC_FILENAME_LENGTH}
                      disabled={busy !== null}
                      placeholder="例如 summary.md"
                      aria-label={`第 ${idx + 1} 行文件名`}
                      aria-invalid={
                        (errorTarget?.rowIndex === idx &&
                          errorTarget.field === "file") ||
                        undefined
                      }
                      className="font-mono"
                      onChange={(e) => updateRow(row.id, "file", e.target.value)}
                    />
                    <Input
                      value={row.label}
                      maxLength={MAX_TRAIL_DOC_LABEL_LENGTH}
                      disabled={busy !== null}
                      placeholder="显示名称（留空用原名）"
                      aria-label={`第 ${idx + 1} 行显示名称`}
                      aria-invalid={
                        (errorTarget?.rowIndex === idx &&
                          errorTarget.field === "label") ||
                        undefined
                      }
                      className="max-[540px]:col-start-2"
                      onChange={(e) =>
                        updateRow(row.id, "label", e.target.value)
                      }
                    />
                    <div className="flex items-center justify-end gap-0.5 max-[540px]:col-span-2">
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        disabled={busy !== null || idx === 0}
                        aria-label={`上移第 ${idx + 1} 行`}
                        onClick={() => moveRow(idx, -1)}
                      >
                        <ArrowUp aria-hidden="true" />
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        disabled={busy !== null || idx === rows.length - 1}
                        aria-label={`下移第 ${idx + 1} 行`}
                        onClick={() => moveRow(idx, 1)}
                      >
                        <ArrowDown aria-hidden="true" />
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        disabled={busy !== null}
                        aria-label={`删除第 ${idx + 1} 行`}
                        onClick={() => removeRow(row.id)}
                      >
                        <Trash2 aria-hidden="true" />
                      </Button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          <DialogFooter className="sm:items-center sm:justify-between">
            {isCustom ? (
              <Button
                type="button"
                variant="ghost"
                disabled={busy !== null}
                onClick={() => void handleReset()}
              >
                {busy === "reset" ? (
                  <Spinner data-icon="inline-start" />
                ) : (
                  <RotateCcw data-icon="inline-start" aria-hidden="true" />
                )}
                恢复默认
              </Button>
            ) : (
              <span className="hidden sm:block" aria-hidden="true" />
            )}
            <div className="flex flex-col-reverse gap-2 sm:flex-row">
              <Button
                type="button"
                variant="outline"
                disabled={busy !== null}
                onClick={onClose}
              >
                取消
              </Button>
              <Button type="submit" disabled={busy !== null}>
                {busy === "save" && <Spinner data-icon="inline-start" />}
                保存
              </Button>
            </div>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
