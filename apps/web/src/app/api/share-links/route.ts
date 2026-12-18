import { createShareLinkResponse } from "@/server/share-api";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  return createShareLinkResponse(request);
}
