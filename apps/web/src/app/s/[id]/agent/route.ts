import { sharedResponse } from "@/server/share-api";

export const dynamic = "force-dynamic";

type Context = { params: Promise<{ id: string }> };

export async function GET(request: Request, { params }: Context) {
  return sharedResponse(request, ["agent", (await params).id]);
}

export async function HEAD(request: Request, { params }: Context) {
  return sharedResponse(request, ["agent", (await params).id]);
}
