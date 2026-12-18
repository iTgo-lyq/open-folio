import { notFound } from "next/navigation";
import SharedTrailPage from "@/components/shared-trail-page";
import { AppError } from "@/server/errors";
import { ShareLinks } from "@/server/share-links";

export { metadata } from "../../share/page";
export const dynamic = "force-dynamic";

export default async function Page({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const target = await new ShareLinks()
    .read((await params).id)
    .catch((error) => {
      if (error instanceof AppError && error.status === 404) notFound();
      throw error;
    });
  return <SharedTrailPage initialTarget={target} />;
}
