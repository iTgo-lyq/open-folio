"use client";
import { useEffect, useRef, useState } from "react";
import { BrandMark } from "@open-folio/ui/components/brand-mark";
import { Alert, AlertDescription } from "@open-folio/ui/components/ui/alert";
import { Button } from "@open-folio/ui/components/ui/button";
import {
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
} from "@open-folio/ui/components/ui/field";
import { Input } from "@open-folio/ui/components/ui/input";
import { Spinner } from "@open-folio/ui/components/ui/spinner";
import { usePersonal } from "./personal-context";
import { api } from "./api";

export function AccountLogin() {
  const p = usePersonal();
  const [mode, setMode] = useState("login");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => controller.current?.abort(), []);
  const registering = mode === "register";

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (
      !username.trim() ||
      [...username.trim()].length > 64 ||
      /\p{Cc}/u.test(username.trim())
    ) {
      setError("账号为 1–64 个字符，不能包含控制字符。");
      return;
    }
    if ([...password].length < 8 || [...password].length > 128) {
      setError("密码为 8–128 个字符。");
      return;
    }
    if (registering && password !== confirm) {
      setError("两次密码不一致。");
      return;
    }
    const c = new AbortController();
    controller.current = c;
    setBusy(true);
    setError("");
    const value = password;
    setPassword("");
    setConfirm("");
    try {
      await api(registering ? "/api/accounts/register" : "/api/session", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username, password: value }),
        signal: c.signal,
      });
      if (!c.signal.aborted) await p.reloadSession();
    } catch (e) {
      if (!c.signal.aborted) setError((e as Error).message);
    } finally {
      if (!c.signal.aborted) setBusy(false);
    }
  };

  const displayError = error || p.sessionError;

  return (
    <main
      id="main"
      className="grid min-h-dvh place-items-center bg-window px-4 py-8 text-[13.5px] leading-normal text-foreground [background-image:radial-gradient(1200px_600px_at_50%_-10%,var(--surface-subtle),transparent_70%)]"
    >
      <section
        aria-labelledby="auth-title"
        className="w-[min(380px,100%)] rounded-3xl bg-background px-7.5 pt-7.5 pb-6 shadow-surface max-[360px]:p-6"
      >
        <BrandMark size={34} label="OpenFolio" />
        <h1
          id="auth-title"
          className="mt-4.5 mb-1.5 text-[21px] leading-[1.4] font-semibold tracking-[-0.015em] text-foreground"
        >
          {registering ? "创建 OpenFolio 账号" : "登录 OpenFolio"}
        </h1>
        <p className="mb-4 leading-[1.6] text-foreground-secondary">
          {registering
            ? "账号和密码由你自己设置，登录后再绑定 GitHub Token。"
            : "阅读你参与的项目：Specs 与 Trails（Topic · Change · Spike）。"}
        </p>
        <form onSubmit={submit} className="flex flex-col gap-4">
          <FieldGroup>
            <Field
              data-invalid={!!error || undefined}
              data-disabled={busy || undefined}
            >
              <FieldLabel htmlFor="account-username">账号</FieldLabel>
              <Input
                id="account-username"
                name="username"
                autoComplete="username"
                autoFocus
                value={username}
                required
                maxLength={128}
                disabled={busy}
                aria-invalid={!!error}
                aria-describedby={error ? "account-error" : undefined}
                onChange={(e) => setUsername(e.target.value)}
              />
            </Field>
            <Field
              data-invalid={!!error || undefined}
              data-disabled={busy || undefined}
            >
              <FieldLabel htmlFor="account-password">密码</FieldLabel>
              <Input
                id="account-password"
                name="password"
                type="password"
                autoComplete={registering ? "new-password" : "current-password"}
                value={password}
                required
                maxLength={256}
                disabled={busy}
                aria-invalid={!!error}
                aria-describedby={
                  error
                    ? "account-error"
                    : registering
                      ? "account-password-help"
                      : undefined
                }
                onChange={(e) => setPassword(e.target.value)}
              />
              {registering && (
                <FieldDescription id="account-password-help">
                  8–128 个字符。
                </FieldDescription>
              )}
            </Field>
            {registering && (
              <Field
                data-invalid={!!error || undefined}
                data-disabled={busy || undefined}
              >
                <FieldLabel htmlFor="account-confirm">确认密码</FieldLabel>
                <Input
                  id="account-confirm"
                  name="confirm"
                  type="password"
                  autoComplete="new-password"
                  value={confirm}
                  required
                  maxLength={256}
                  disabled={busy}
                  aria-invalid={!!error}
                  aria-describedby={error ? "account-error" : undefined}
                  onChange={(e) => setConfirm(e.target.value)}
                />
              </Field>
            )}
          </FieldGroup>
          {displayError && (
            <Alert id="account-error" variant="destructive">
              <AlertDescription>{displayError}</AlertDescription>
            </Alert>
          )}
          <Button type="submit" size="lg" disabled={busy} className="mt-1 w-full">
            {busy && <Spinner data-icon="inline-start" />}
            {registering ? "注册并登录" : "登录"}
          </Button>
        </form>
        <div className="mt-4 text-center text-[13px] text-muted-foreground">
          {registering ? "已有账号？" : "还没有账号？"}
          <Button
            type="button"
            variant="link"
            size="sm"
            disabled={busy}
            className="ml-1 h-auto px-0"
            onClick={() => {
              setMode(registering ? "login" : "register");
              setPassword("");
              setConfirm("");
              setError("");
            }}
          >
            {registering ? "登录" : "注册"}
          </Button>
        </div>
      </section>
    </main>
  );
}
