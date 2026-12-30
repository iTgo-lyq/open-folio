import { workbenchLinkResolveResponse } from "../../../../server/workbench-links.ts";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  return workbenchLinkResolveResponse(request);
}
