import { registrationResponse } from "@/server/connection-api";
export const dynamic = "force-dynamic";
export const POST = (request: Request) => registrationResponse(request);
