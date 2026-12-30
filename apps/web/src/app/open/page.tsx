import type { Metadata } from "next";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import WorkbenchLinkPage from "@/components/workbench-link-page";
import { AppError } from "@/server/errors";
import { parseSessionCookieHeader } from "@/server/personal-http";
import { repositories } from "@/server/repositories";
import {
  parseWorkbenchLinkTarget,
  resolveWorkbenchLinkTarget,
} from "@/server/workbench-links";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "打开工作台 · OpenFolio",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

function singleParam(value: string | string[] | undefined): string | undefined {
  if (typeof value === "string") return value;
  return undefined;
}

export default async function Page({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const sp = await searchParams;

  // Reject duplicated query keys to prevent parameter confusion
  for (const key of [
    "repository",
    "kind",
    "trail",
    "integrationBranch",
    "tdoc",
  ]) {
    if (Array.isArray(sp[key])) {
      return (
        <WorkbenchLinkPage
          initialState={{
            status: "invalid",
            message: "工作台链接存在重复参数，请向分享者确认链接。",
          }}
        />
      );
    }
  }

  let target;
  try {
    target = parseWorkbenchLinkTarget({
      repository: singleParam(sp.repository),
      kind: singleParam(sp.kind),
      trail: singleParam(sp.trail),
      integrationBranch: singleParam(sp.integrationBranch),
      tdoc: singleParam(sp.tdoc),
    });
  } catch (error) {
    return (
      <WorkbenchLinkPage
        initialState={{
          status: "invalid",
          message:
            error instanceof AppError
              ? error.message
              : "工作台链接参数不完整或格式不合法。",
        }}
      />
    );
  }

  const repos = repositories();
  const rawCookie = (await headers()).get("cookie");
  const cookie = parseSessionCookieHeader(rawCookie);
  const resolved = await resolveWorkbenchLinkTarget(repos, cookie, target);

  if (resolved.status === "resolved") {
    redirect(resolved.url);
  }

  return (
    <WorkbenchLinkPage
      source={{ kind: "query", target }}
      initialState={resolved}
    />
  );
}
