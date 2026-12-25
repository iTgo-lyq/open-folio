import { syncNotifyResponse } from "../../../../server/sync-notify.ts";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  return syncNotifyResponse(request);
}
