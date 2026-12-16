import { switchConnectionResponse } from "@/server/connection-api";
export const dynamic = "force-dynamic";
export const POST = (request: Request) => switchConnectionResponse(request);
