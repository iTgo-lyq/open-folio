import { devicesResponse } from "@/server/credential-api";
export const dynamic = "force-dynamic";
export async function DELETE(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  return devicesResponse(request, id);
}
