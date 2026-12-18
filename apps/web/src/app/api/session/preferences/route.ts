import { preferencesResponse } from "@/server/preferences-api";
export const dynamic = "force-dynamic";
export const PATCH = (request: Request) => preferencesResponse(request);
export const PUT = (request: Request) => preferencesResponse(request);
