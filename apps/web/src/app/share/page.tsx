import type { Metadata } from "next";
import SharedTrailPage from "@/components/shared-trail-page";

export const metadata: Metadata = {
  title: "Trail 分享 · OpenFolio",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

export default function Page() {
  return <SharedTrailPage />;
}
