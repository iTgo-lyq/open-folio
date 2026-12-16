import { connectionsResponse } from "@/server/connection-api";
export const dynamic = "force-dynamic";
export const POST = (request: Request) => connectionsResponse(request);
