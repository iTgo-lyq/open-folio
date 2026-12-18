import { sharedPrototypesResponse } from "@/server/share-api";

export const dynamic = "force-dynamic";

type Context = { params: Promise<{ segments: string[] }> };

export async function GET(request: Request, { params }: Context) {
  return sharedPrototypesResponse(request, (await params).segments);
}

export async function HEAD(request: Request, { params }: Context) {
  return sharedPrototypesResponse(request, (await params).segments);
}
