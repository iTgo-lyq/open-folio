import { cliLinksResponse } from "../../../../server/cli-links.ts";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  return cliLinksResponse(request);
}
