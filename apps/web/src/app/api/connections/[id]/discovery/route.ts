import { discoveryResponse } from "@/server/discovery-api";
export const dynamic = "force-dynamic";
export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  return discoveryResponse(request, id, "discovery");
}
export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  return discoveryResponse(request, id, "discovery");
}
