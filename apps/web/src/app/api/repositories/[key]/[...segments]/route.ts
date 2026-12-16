import { repositoryResponse } from "@/server/repository-api";
export const dynamic = "force-dynamic";
async function handle(
  request: Request,
  context: { params: Promise<{ key: string; segments: string[] }> },
) {
  const { key, segments } = await context.params;
  return repositoryResponse(request, key, segments);
}
export const GET = handle;
export const HEAD = handle;
export const POST = handle;
