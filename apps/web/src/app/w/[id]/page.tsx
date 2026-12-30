import type { Metadata } from "next";
import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { dirname } from "node:path";
import WorkbenchLinkPage from "@/components/workbench-link-page";
import { AppError } from "@/server/errors";
import { parseSessionCookieHeader } from "@/server/personal-http";
import { repositories } from "@/server/repositories";
import { ShareLinks } from "@/server/share-links";
import {
  resolveWorkbenchLinkTarget,
  toWorkbenchLinkTarget,
} from "@/server/workbench-links";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "打开工作台 · OpenFolio",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

export default async function Page({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const repos = repositories();
  let stored;
  try {
    stored = await new ShareLinks(dirname(repos.root)).readWorkbench(id);
  } catch (error) {
    if (error instanceof AppError && error.status === 404) notFound();
    throw error;
  }

  let target;
  try {
    target = toWorkbenchLinkTarget(stored);
  } catch {
    notFound();
  }

  const rawCookie = (await headers()).get("cookie");
  const cookie = parseSessionCookieHeader(rawCookie);
  const resolved = await resolveWorkbenchLinkTarget(repos, cookie, target);

  if (resolved.status === "resolved") {
    redirect(resolved.url);
  }

  return (
    <WorkbenchLinkPage
      source={{ kind: "short", shortId: id }}
      initialState={resolved}
    />
  );
}
