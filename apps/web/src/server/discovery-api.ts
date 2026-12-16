import "server-only";
import { z } from "zod";
import { validBranchName } from "../lib/collaboration.ts";
import { discovery, type Discovery } from "./discovery.ts";
import { AppError } from "./errors.ts";
import {
  sessionCookie,
  requirePersonalOrigin,
  personalJson,
  personalError,
  readPersonalBody,
  renewPersonalResponse,
} from "./personal-http.ts";

export async function discoveryResponse(
  request: Request,
  id: string,
  kind: "discovery" | "check",
  service: Discovery = discovery(),
) {
  try {
    if (!z.string().uuid().safeParse(id).success) {
      throw new AppError("CONNECTION_NOT_FOUND", "连接不存在。", 404);
    }
    const cookie = sessionCookie(request);
    const selection = await service.sessions.get(cookie);
    if (kind === "discovery" && request.method === "GET") {
      return await renewPersonalResponse(
        request,
        personalJson({ discovery: await service.status(cookie, id) }),
        service.sessions,
        selection,
      );
    }
    requirePersonalOrigin(request);
    const body = await readPersonalBody(request);
    if (kind === "check") {
      const input = z
        .object({
          url: z.string().max(2048),
          integrationBranch: z.string().refine(validBranchName).optional(),
        })
        .strict()
        .safeParse(body);
      if (!input.success) {
        throw new AppError(
          "INVALID_PARAMETER",
          "请填写仓库 HTTPS 地址和有效的集成分支。",
          400,
        );
      }
      return await renewPersonalResponse(
        request,
        personalJson(
          await service.check(
            cookie,
            id,
            input.data.url,
            input.data.integrationBranch,
          ),
        ),
        service.sessions,
        selection,
      );
    }
    const input = z
      .object({ retry: z.boolean().optional() })
      .strict()
      .safeParse(body);
    if (!input.success) {
      throw new AppError("INVALID_PARAMETER", "发现参数不合法。", 400);
    }
    return await renewPersonalResponse(
      request,
      personalJson(
        { discovery: await service.start(cookie, id, input.data.retry) },
        202,
      ),
      service.sessions,
      selection,
    );
  } catch (e) {
    return personalError(e);
  }
}

export async function repositoryListResponse(
  request: Request,
  service: Discovery = discovery(),
) {
  try {
    const params = new URL(request.url).searchParams;
    const id = params.get("connectionId");
    if (!id || !z.string().uuid().safeParse(id).success) {
      throw new AppError("CONNECTION_REQUIRED", "请选择个人连接。", 400);
    }
    const cursor = params.get("cursor") ?? "0";
    if (!/^\d{1,6}$/.test(cursor)) {
      throw new AppError("INVALID_PARAMETER", "目录页码不合法。", 400);
    }
    const selection = await service.sessions.get(sessionCookie(request));
    return await renewPersonalResponse(
      request,
      personalJson(
        await service.list(sessionCookie(request), id, Number(cursor)),
      ),
      service.sessions,
      selection,
    );
  } catch (e) {
    return personalError(e);
  }
}
