"use client";
import { Button } from "@open-folio/ui/components/ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@open-folio/ui/components/ui/empty";
import { Skeleton } from "@open-folio/ui/components/ui/skeleton";
import { Toaster } from "@open-folio/ui/components/ui/toast";
import { TooltipProvider } from "@open-folio/ui/components/ui/tooltip";
import { AccountLogin } from "./account-login";
import { AccountSettings } from "./account-settings";
import { PersonalProvider, usePersonal } from "./personal-context";
import { PersonalHome } from "./personal-home";
import Prototypes from "./prototypes";
import { DocumentSheet } from "./reading-document";
import { Shell, type Module } from "./shell";
import Specs from "./specs";
import Trails from "./trails";
import { WorkspaceProvider, useWorkspace } from "./context";

function WorkspaceBody() {
  const personal = usePersonal();
  const { q, projectId } = useWorkspace();

  if (!personal.session) {
    if (personal.sessionError) {
      return (
        <main
          id="main"
          className="grid min-h-dvh place-items-center bg-window px-4 py-8 text-foreground [background-image:radial-gradient(1200px_600px_at_50%_-10%,var(--surface-subtle),transparent_70%)]"
        >
          <Empty className="max-w-md">
            <EmptyHeader>
              <EmptyTitle>暂时无法连接 OpenFolio 服务</EmptyTitle>
              <EmptyDescription>{personal.sessionError}</EmptyDescription>
            </EmptyHeader>
            <EmptyContent>
              <Button onClick={() => void personal.reloadSession()}>重试</Button>
            </EmptyContent>
          </Empty>
        </main>
      );
    }
    return (
      <main
        aria-label="正在加载"
        className="grid min-h-dvh place-items-center bg-window px-4 py-8 text-foreground [background-image:radial-gradient(1200px_600px_at_50%_-10%,var(--surface-subtle),transparent_70%)]"
      >
        <Skeleton className="h-[180px] w-[320px] rounded-2xl" />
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
    (q.m === "specs" || q.m === "trails" || q.m === "prototypes") &&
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
      {mod === "prototypes" && <Prototypes />}
      <DocumentSheet />
    </Shell>
  );
}

export default function Workspace() {
  return (
    <TooltipProvider>
      <Toaster>
        <PersonalProvider>
          <WorkspaceProvider>
            <WorkspaceBody />
          </WorkspaceProvider>
        </PersonalProvider>
      </Toaster>
    </TooltipProvider>
  );
}
