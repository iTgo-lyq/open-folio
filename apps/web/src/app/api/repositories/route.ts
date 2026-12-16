import { repositoryListResponse } from "@/server/discovery-api";
export const dynamic = "force-dynamic";
export const GET = (request: Request) => repositoryListResponse(request);
