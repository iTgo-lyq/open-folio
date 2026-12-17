"use client";
import { useEffect, useRef, useState } from "react";
import {
  Copy,
  KeyRound,
  LogOut,
  Monitor,
  MoreHorizontal,
  Pencil,
  Plus,
  Unlink,
} from "lucide-react";
import {
  Alert,
  AlertAction,
  AlertDescription,
} from "@open-folio/ui/components/ui/alert";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@open-folio/ui/components/ui/alert-dialog";
import { Badge } from "@open-folio/ui/components/ui/badge";
import { Button } from "@open-folio/ui/components/ui/button";
import { DialogFooter } from "@open-folio/ui/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@open-folio/ui/components/ui/dropdown-menu";
import { Field, FieldLabel } from "@open-folio/ui/components/ui/field";
import { Input } from "@open-folio/ui/components/ui/input";
import { Skeleton } from "@open-folio/ui/components/ui/skeleton";
import { Spinner } from "@open-folio/ui/components/ui/spinner";
import type {
  ConnectionSummary,
  DeviceSummary,
  SessionSummary,
} from "@/server/personal-sessions";
import { api, ApiError } from "./api";
import { usePersonal } from "./personal-context";
import { useWorkspace } from "./context";
import { NamedAvatar } from "./named-avatar";
import { ConnectDialog, PersonalDialog } from "./personal-forms";

export function AccountSettings() {
  const p = usePersonal();
  return <SettingsBody key={`${p.session?.deviceSessionId}:${p.epoch}`} />;
}

function SettingsBody() {
  const p = usePersonal();
  const { notice, errorCode, error: readingError } = useWorkspace();
  const invalidToken = ["TOKEN_INVALID", "IDENTITY_CHANGED"].includes(
    errorCode ?? "",
  );
  const [adding, setAdding] = useState(false);
  const [confirming, setConfirming] = useState<
    "logout" | "all" | DeviceSummary | null
  >(null);
  const [deviceLoading, setDeviceLoading] = useState(true);
  const [deviceRetry, setDeviceRetry] = useState(0);
  const [editing, setEditing] = useState<ConnectionSummary | null>(null);
  const [label, setLabel] = useState("");
  const [removing, setRemoving] = useState<ConnectionSummary | null>(null);
  const [devices, setDevices] = useState<DeviceSummary[]>([]);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [manual, setManual] = useState("");

  const controller = useRef<AbortController | null>(null);
  const copyTrigger = useRef<HTMLElement | null>(null);
  const openingDialog = useRef(false);
  const menuTriggers = useRef(new Map<string, HTMLButtonElement>());

  const closeEditing = () => {
    setEditing(null);
    copyTrigger.current = null;
    setError("");
  };
  const closeRemoving = () => {
    setRemoving(null);
    setError("");
  };
  const closeConfirming = () => {
    setConfirming(null);
    setError("");
  };

  useEffect(() => {
    const c = new AbortController();
    controller.current = c;
    return () => {
      c.abort();
      controller.current = null;
    };
  }, []);

  useEffect(() => {
    setDeviceLoading(true);
    const c = new AbortController();
    void api<{ devices: DeviceSummary[] }>("/api/session/devices", {
      signal: c.signal,
    })
      .then((r) => {
        if (!c.signal.aborted) {
          setDevices(r.devices);
          setDeviceLoading(false);
        }
      })
      .catch((e) => {
        if (!c.signal.aborted) {
          setError(e.message);
          setDeviceLoading(false);
        }
      });
    return () => c.abort();
  }, [deviceRetry, p.session?.browserRevision]);

  const run = async (
    name: string,
    operation: (signal: AbortSignal) => Promise<void>,
  ) => {
    const signal = controller.current?.signal;
    if (!signal || signal.aborted || busy) return;
    setBusy(name);
    setError("");
    notice("");
    setManual("");
    try {
      await operation(signal);
    } catch (e) {
      if (!signal.aborted) {
        setError((e as Error).message);
        if (
          e instanceof ApiError &&
          [
            "SESSION_CHANGED",
            "SESSION_REQUIRED",
            "CONNECTION_NOT_FOUND",
          ].includes(e.code)
        ) {
          await p.reloadSession(undefined, true);
        }
      }
    } finally {
      if (!signal.aborted) setBusy("");
    }
  };

  const refresh = async (session: SessionSummary) =>
    p.reloadSession(
      undefined,
      session.deviceSessionId === p.session?.deviceSessionId &&
        session.selectionRevision === p.session?.selectionRevision,
    );

  const switchTo = (id: string) =>
    run(id, async (signal) => {
      await api("/api/session/switch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ connectionId: id }),
        signal,
      });
      if (!signal.aborted) await p.reloadSession();
    });

  const logout = (all = false) =>
    run("logout", async (signal) => {
      await api(all ? "/api/session/logout-all" : "/api/session", {
        method: all ? "POST" : "DELETE",
        signal,
      });
      if (!signal.aborted) await p.reloadSession();
    });

  const copy = () =>
    run("copy", async (signal) => {
      const r = await api<{ token: string }>("/api/session/token", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
        signal,
      });
      if (signal.aborted) return;
      try {
        await navigator.clipboard.writeText(r.token);
        if (!signal.aborted) notice("Token 已复制");
      } catch {
        if (!signal.aborted) setManual(r.token);
      }
    });

  const confirmAction = () => {
    if (confirming === "logout" || confirming === "all") {
      return logout(confirming === "all");
    }
    if (!confirming) return;
    const device = confirming;
    return run(device.id, async (signal) => {
      await api(`/api/session/devices/${device.id}`, {
        method: "DELETE",
        signal,
      });
      if (signal.aborted) return;
      setDevices((current) => current.filter((d) => d.id !== device.id));
      setConfirming(null);
      notice("设备已退出");
    });
  };

  const confirmTitle =
    confirming === "logout"
      ? "退出这台设备？"
      : confirming === "all"
        ? "退出全部设备？"
        : "退出设备？";
  const dialogError = (editing || removing || confirming) && error;

  return (
    <div className="min-h-0 flex-1 overflow-auto overscroll-contain pt-[var(--bar-h)] text-foreground">
      <div className="mx-auto max-w-[680px] px-10 pt-4.5 pb-24 max-[760px]:px-5 max-[760px]:pt-4 max-[760px]:pb-[calc(96px+env(safe-area-inset-bottom))] max-[360px]:px-4">
        <header className="mt-2.5 mb-5.5 flex items-end gap-4">
          <h1 className="type-page-title m-0 text-foreground">账号与 Token</h1>
        </header>

        {p.connectionError && (
          <Alert variant="destructive" className="mb-4">
            <AlertDescription>{p.connectionError}</AlertDescription>
          </Alert>
        )}
        {p.restoringConnection && (
          <p role="status" className="mb-3 text-[13px] text-foreground-secondary">
            正在恢复已有 Token…
          </p>
        )}
        {error && !dialogError && (
          <Alert variant="destructive" className="mb-4">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}

        <section
          aria-label="账号"
          className="flex items-center gap-3.5 rounded-2xl bg-surface-subtle px-4.5 py-4 shadow-[inset_0_0_0_0.5px_var(--border)] max-[760px]:flex-wrap max-[760px]:p-4"
        >
          <NamedAvatar name={p.session?.account?.username ?? "?"} size="xl" />
          <span className="flex min-w-0 flex-1 flex-col gap-0.5 break-words max-[760px]:basis-[calc(100%-60px)]">
            <strong className="text-base font-semibold">
              {p.session?.account?.username}
            </strong>
            <small className="text-[12.5px] text-muted-foreground">
              OpenFolio 账号
            </small>
          </span>
          <Button
            size="sm"
            variant="outline"
            disabled={!!busy}
            className="shrink-0 max-[760px]:ml-auto"
            onClick={() => setConfirming("logout")}
          >
            退出登录
          </Button>
        </section>

        <section className="mt-8.5" aria-labelledby="tokens-title">
          <div className="mb-2.5 flex items-end gap-4 max-[760px]:flex-wrap max-[760px]:gap-2.5">
            <div>
              <h2
                id="tokens-title"
                className="m-0 text-[15px] font-semibold text-foreground"
              >
                Token
              </h2>
              <p className="mt-1 mb-0 text-[13px] text-foreground-secondary">
                随账号保存。在任何浏览器登录后都可以直接选用，不需要再次输入。
              </p>
            </div>
            <Button
              size="sm"
              variant="outline"
              className="ml-auto shrink-0 max-[760px]:ml-0"
              onClick={() => setAdding(true)}
              disabled={!!busy}
            >
              <Plus data-icon="inline-start" aria-hidden="true" />
              添加 Token
            </Button>
          </div>

          {invalidToken && (
            <Alert variant="destructive" className="mb-4">
              <AlertDescription>
                {readingError || "当前 Token 已失效，请重新绑定。"}
              </AlertDescription>
              <AlertAction>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => setAdding(true)}
                >
                  重新绑定
                </Button>
              </AlertAction>
            </Alert>
          )}

          {p.session?.connections.length ? (
            <ul
              aria-label="已绑定 Token"
              className="m-0 list-none divide-y divide-border rounded-2xl p-0 shadow-[inset_0_0_0_0.5px_var(--input)]"
            >
              {p.session.connections.map((connection) => {
                const current = connection.id === p.connection?.id;
                const focusMenu = () => {
                  copyTrigger.current =
                    menuTriggers.current.get(connection.id) ?? null;
                };
                return (
                  <li
                    key={connection.id}
                    aria-label={connection.label}
                    className="flex items-center gap-3 py-3 pr-3 pl-4 max-[760px]:gap-2 max-[760px]:p-3"
                  >
                    <KeyRound
                      className="size-4.5 shrink-0 text-muted-foreground max-[760px]:hidden"
                      aria-hidden="true"
                    />
                    <span className="flex min-w-0 flex-1 flex-col gap-0.5 break-words">
                      <span className="flex flex-wrap items-center gap-2 font-medium">
                        {connection.label}
                        {current && <Badge variant="accent">当前使用</Badge>}
                        {current && invalidToken && (
                          <Badge variant="destructive">已失效</Badge>
                        )}
                      </span>
                      <small className="text-[12.5px] text-muted-foreground">
                        {connection.identity.instanceId} · @
                        {connection.identity.login}
                      </small>
                    </span>
                    {!current && (
                      <Button
                        size="sm"
                        variant="outline"
                        className="shrink-0"
                        disabled={!!busy}
                        aria-label={`使用${connection.label}`}
                        onClick={() => void switchTo(connection.id)}
                      >
                        {busy === connection.id && (
                          <Spinner data-icon="inline-start" />
                        )}
                        使用
                      </Button>
                    )}
                    <DropdownMenu>
                      <DropdownMenuTrigger
                        render={
                          <Button
                            ref={(el) => {
                              if (el)
                                menuTriggers.current.set(connection.id, el);
                              else menuTriggers.current.delete(connection.id);
                            }}
                            variant="ghost"
                            size="icon"
                            aria-label={`${connection.label} 的更多操作`}
                            disabled={!!busy}
                          />
                        }
                      >
                        <MoreHorizontal aria-hidden="true" />
                      </DropdownMenuTrigger>
                      <DropdownMenuContent
                        aria-label="Token 操作"
                        align="end"
                        finalFocus={() => {
                          if (openingDialog.current) {
                            openingDialog.current = false;
                            return false;
                          }
                          return true;
                        }}
                      >
                        <DropdownMenuGroup>
                          <DropdownMenuItem
                            onClick={() => {
                              focusMenu();
                              openingDialog.current = true;
                              setEditing(connection);
                              setLabel(connection.label);
                              setError("");
                            }}
                          >
                            <Pencil aria-hidden="true" />
                            重命名
                          </DropdownMenuItem>
                          <DropdownMenuItem
                            disabled={!current}
                            onClick={() => {
                              focusMenu();
                              void copy();
                            }}
                          >
                            <Copy aria-hidden="true" />
                            <span>
                              复制 Token
                              {!current && (
                                <small className="block text-xs text-muted-foreground">
                                  先设为当前使用
                                </small>
                              )}
                            </span>
                          </DropdownMenuItem>
                        </DropdownMenuGroup>
                        <DropdownMenuSeparator />
                        <DropdownMenuGroup>
                          <DropdownMenuItem
                            variant="destructive"
                            onClick={() => {
                              focusMenu();
                              openingDialog.current = true;
                              setRemoving(connection);
                              setError("");
                            }}
                          >
                            <Unlink aria-hidden="true" />
                            解绑
                          </DropdownMenuItem>
                        </DropdownMenuGroup>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </li>
                );
              })}
            </ul>
          ) : (
            <div className="flex items-center gap-3 rounded-2xl p-4 shadow-[inset_0_0_0_0.5px_var(--input)] max-[760px]:flex-wrap">
              <KeyRound
                className="size-5 shrink-0 text-muted-foreground"
                aria-hidden="true"
              />
              <span className="flex min-w-0 flex-1 flex-col gap-0.5 break-words">
                <strong className="text-[13.5px] font-semibold">
                  还没有绑定 Token
                </strong>
                <small className="text-[12.5px] text-muted-foreground">
                  添加一个 GitHub Token 后才能发现和阅读仓库。
                </small>
              </span>
              <Button size="sm" onClick={() => setAdding(true)}>
                添加 Token
              </Button>
            </div>
          )}
        </section>

        <section className="mt-8.5" aria-labelledby="devices-title">
          <div className="mb-2.5 flex items-end gap-4">
            <div>
              <h2
                id="devices-title"
                className="m-0 text-[15px] font-semibold text-foreground"
              >
                登录设备
              </h2>
              <p className="mt-1 mb-0 text-[13px] text-foreground-secondary">
                退出设备只结束登录，账号的 Token 会保留。
              </p>
            </div>
          </div>

          {deviceLoading ? (
            <div role="status" aria-label="正在读取登录设备">
              <Skeleton className="h-[70px] w-full rounded-2xl" />
            </div>
          ) : devices.length ? (
            <ul
              aria-label="登录设备"
              className="m-0 list-none divide-y divide-border rounded-2xl p-0 shadow-[inset_0_0_0_0.5px_var(--input)]"
            >
              {devices.map((device) => (
                <li
                  key={device.id}
                  className="flex items-center gap-3 py-3 pr-3 pl-4 max-[760px]:gap-2 max-[760px]:p-3"
                >
                  <Monitor
                    className="size-4.5 shrink-0 text-muted-foreground max-[760px]:hidden"
                    aria-hidden="true"
                  />
                  <span className="flex min-w-0 flex-1 flex-col gap-0.5 break-words">
                    <span className="flex flex-wrap items-center gap-2 font-medium">
                      {device.label}
                      {device.current && <Badge variant="secondary">此设备</Badge>}
                    </span>
                    <small className="text-[12.5px] text-muted-foreground">
                      最近使用：{new Date(device.lastSeenAt).toLocaleString()} ·{" "}
                      {new Date(device.createdAt).toLocaleDateString()} 登录
                    </small>
                  </span>
                  {!device.current && (
                    <Button
                      size="sm"
                      variant="outline"
                      className="shrink-0"
                      disabled={!!busy}
                      aria-label={`退出设备 ${device.id.slice(0, 8)}`}
                      onClick={() => {
                        setError("");
                        setConfirming(device);
                      }}
                    >
                      退出
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          ) : (
            <Button
              variant="outline"
              onClick={() => {
                setError("");
                setDeviceRetry((v) => v + 1);
              }}
            >
              重新读取登录设备
            </Button>
          )}

          <div className="mt-3.5 flex items-center gap-3.5 rounded-2xl px-4 py-3.5 shadow-[inset_0_0_0_0.5px_var(--input)] max-[760px]:flex-col max-[760px]:items-start">
            <span className="flex min-w-0 flex-1 flex-col gap-0.5 break-words">
              <strong className="text-[13.5px] font-medium">退出全部设备</strong>
              <small className="text-[12.5px] text-foreground-secondary">
                包括这台设备。之后需要重新输入账号和密码。
              </small>
            </span>
            <Button
              size="sm"
              variant="destructive"
              className="shrink-0"
              disabled={!!busy}
              onClick={() => {
                setError("");
                setConfirming("all");
              }}
            >
              退出全部设备
            </Button>
          </div>
        </section>
      </div>

      {adding && <ConnectDialog onClose={() => setAdding(false)} />}

      {editing && (
        <PersonalDialog
          title="重命名 Token"
          focusTarget={copyTrigger.current}
          onClose={closeEditing}
        >
          <form
            className="flex flex-col gap-4"
            onSubmit={(event) => {
              event.preventDefault();
              void run("rename", async (signal) => {
                const result = await api<{ session: SessionSummary }>(
                  `/api/connections/${editing.id}`,
                  {
                    method: "PATCH",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ label }),
                    signal,
                  },
                );
                if (signal.aborted) return;
                setEditing(null);
                await refresh(result.session);
                notice("已重命名");
              });
            }}
          >
            <Field
              data-invalid={!!error || undefined}
              data-disabled={!!busy || undefined}
            >
              <FieldLabel htmlFor="binding-label">名称</FieldLabel>
              <Input
                id="binding-label"
                autoFocus
                maxLength={100}
                required
                value={label}
                disabled={!!busy}
                aria-invalid={!!error}
                onChange={(event) => setLabel(event.target.value)}
              />
            </Field>
            {error && (
              <Alert variant="destructive">
                <AlertDescription>{error}</AlertDescription>
              </Alert>
            )}
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={closeEditing}
              >
                取消
              </Button>
              <Button type="submit" disabled={busy === "rename"}>
                {busy === "rename" && <Spinner data-icon="inline-start" />}
                保存
              </Button>
            </DialogFooter>
          </form>
        </PersonalDialog>
      )}

      <AlertDialog
        open={!!removing}
        onOpenChange={(open) => {
          if (!open) closeRemoving();
        }}
      >
        <AlertDialogContent
          finalFocus={() => {
            const target = copyTrigger.current;
            copyTrigger.current = null;
            return target ?? true;
          }}
        >
          <AlertDialogHeader>
            <AlertDialogTitle>解绑 Token？</AlertDialogTitle>
            <AlertDialogDescription>
              “{removing?.label ?? ""}”将从账号移除，所有设备停止使用此
              Token。之后可以重新添加。
            </AlertDialogDescription>
          </AlertDialogHeader>
          {error && (
            <Alert variant="destructive">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={busy === "unbind"}
              onClick={() => {
                if (!removing) return;
                const targetId = removing.id;
                void run("unbind", async (signal) => {
                  const result = await api<{ session: SessionSummary }>(
                    `/api/connections/${targetId}`,
                    { method: "DELETE", signal },
                  );
                  if (signal.aborted) return;
                  setRemoving(null);
                  await refresh(result.session);
                  notice("已解绑");
                });
              }}
            >
              {busy === "unbind" && <Spinner data-icon="inline-start" />}
              确认解绑
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {manual && (
        <PersonalDialog
          title="手动复制 Token"
          description="剪贴板不可用，请选中并复制。"
          focusTarget={copyTrigger.current}
          onClose={() => {
            setManual("");
            copyTrigger.current = null;
          }}
        >
          <Field>
            <FieldLabel htmlFor="manual-token">当前 Token</FieldLabel>
            <Input
              id="manual-token"
              value={manual}
              readOnly
              autoFocus
              autoComplete="off"
              spellCheck={false}
              onFocus={(event) => event.target.select()}
            />
          </Field>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                setManual("");
                copyTrigger.current = null;
              }}
            >
              完成
            </Button>
          </DialogFooter>
        </PersonalDialog>
      )}

      <AlertDialog
        open={!!confirming}
        onOpenChange={(open) => {
          if (!open) closeConfirming();
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{confirmTitle}</AlertDialogTitle>
            <AlertDialogDescription>
              {typeof confirming === "object" && confirming !== null
                ? `${confirming.label} 需要重新登录。`
                : confirming === "all"
                  ? "包括这台设备，其他浏览器也需要重新登录。"
                  : "账号的 Token 与其他设备不受影响。"}
              账号绑定的 Token 会保留。
            </AlertDialogDescription>
          </AlertDialogHeader>
          {error && (
            <Alert variant="destructive">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={!!busy}
              onClick={() => void confirmAction()}
            >
              {busy ? (
                <Spinner data-icon="inline-start" />
              ) : (
                <LogOut data-icon="inline-start" aria-hidden="true" />
              )}
              {confirming === "all"
                ? "全部退出"
                : confirming === "logout"
                  ? "退出登录"
                  : "退出"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
