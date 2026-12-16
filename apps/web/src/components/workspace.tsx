"use client";
import { Button, EmptyState, Skeleton } from "@open-folio/ui";
import { AccountLogin } from "./account-login";
import { AccountSettings } from "./account-settings";
import { PersonalProvider, usePersonal } from "./personal-context";
import { PersonalHome } from "./personal-home";
import { DocumentSheet } from "./reading-document";
import { Shell, type Module } from "./shell";
import Specs from "./specs";
import Trails from "./trails";
import { WorkspaceProvider, useWorkspace } from "./context";
import styles from "./personal.module.css";

function WorkspaceBody() {
  const personal = usePersonal();
  const { q, projectId } = useWorkspace();

  if (!personal.session) {
    if (personal.sessionError) {
      return (
        <main className={styles.auth} id="main">
          <EmptyState
            title="暂时无法连接 OpenFolio 服务"
            action={
              <Button
                variant="primary"
                onClick={() => void personal.reloadSession()}
              >
                重试
              </Button>
            }
          >
            <p>{personal.sessionError}</p>
          </EmptyState>
        </main>
      );
    }
    return (
      <main className={styles.auth} aria-label="正在加载">
        <Skeleton style={{ width: 320, height: 180 }} />
      </main>
    );
  }

  if (!personal.session.authenticated) {
    return <AccountLogin />;
  }

  let mod: Module = "home";
  if (q.m === "connections") {
    mod = "connections";
  } else if (
    (q.m === "specs" || q.m === "trails") &&
    projectId &&
    personal.connection
  ) {
    mod = q.m;
  }

  return (
    <Shell module={mod}>
      {mod === "home" && <PersonalHome />}
      {mod === "connections" && <AccountSettings />}
      {mod === "specs" && <Specs />}
      {mod === "trails" && <Trails />}
      <DocumentSheet />
    </Shell>
  );
}

export default function Workspace() {
  return (
    <PersonalProvider>
      <WorkspaceProvider>
        <WorkspaceBody />
      </WorkspaceProvider>
    </PersonalProvider>
  );
}
