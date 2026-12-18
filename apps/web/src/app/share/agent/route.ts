import { sharedResponse } from "@/server/share-api";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  return sharedResponse(request, ["agent"]);
}

export async function HEAD(request: Request) {
  return sharedResponse(request, ["agent"]);
}
