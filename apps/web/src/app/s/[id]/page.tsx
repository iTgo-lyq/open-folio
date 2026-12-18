import { cache } from "react";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import SharedPrototypesPage from "@/components/shared-prototypes-page";
import SharedTrailPage from "@/components/shared-trail-page";
import { isPrototypeShareTarget } from "@/lib/share-link";
import { AppError } from "@/server/errors";
import { ShareLinks } from "@/server/share-links";

export const dynamic = "force-dynamic";

const readShareLink = cache(async (id: string) => {
  try {
    return await new ShareLinks().read(id);
  } catch (error) {
    if (error instanceof AppError && error.status === 404) return null;
    throw error;
  }
});

export async function generateMetadata({
  params,
}: {
  params: Promise<{ id: string }>;
}): Promise<Metadata> {
  const target = await readShareLink((await params).id);
  return {
    title:
      target && isPrototypeShareTarget(target)
        ? "原型分享 · OpenFolio"
        : "Trail 分享 · OpenFolio",
    robots: { index: false, follow: false },
    referrer: "no-referrer",
  };
}

export default async function Page({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const target = await readShareLink((await params).id);
  if (!target) notFound();
  if (isPrototypeShareTarget(target)) {
    return <SharedPrototypesPage initialTarget={target} />;
  }
  return <SharedTrailPage initialTarget={target} />;
}
