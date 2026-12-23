import type { NextResponse } from "next/server";
import { z } from "zod";
import { readJsonBody } from "@/lib/http/read-json-body";
import { redeemLoginCode, SourceLimit } from "@/lib/server/auth";
import { privateJson, rejectCrossSite, requestSource, setSessionCookie } from "@/lib/server/request-access";
import { serverConfig, sharedDatabase } from "@/lib/server/runtime";

const loginRequestSchema = z.object({ code: z.string().max(40) }).strict();
const failureLimit: SourceLimit = new SourceLimit(10, 300, 10 * 60 * 1000);

export async function POST(request: Request): Promise<NextResponse> {
  const config = serverConfig();
  if (config.mode === "demo") {
    return privateJson({ error: "本地演示没有账号登录。" }, 404);
  }
  const crossSite: NextResponse | undefined = rejectCrossSite(request, config);
  if (crossSite) {
    return crossSite;
  }

  let code: string;
  try {
    code = loginRequestSchema.parse(await readJsonBody(request, 1000)).code;
  } catch {
    return privateJson({ error: "登录请求格式不正确。" }, 400);
  }
  const source: string = requestSource(request);
  if (failureLimit.isBlocked(source)) {
    return privateJson({ error: "尝试次数过多，请 10 分钟后再试。" }, 429);
  }
  const login = redeemLoginCode(sharedDatabase(config.databasePath), code);
  if (!login) {
    failureLimit.record(source);
    return privateJson({ error: "登录码无效或已过期，请重新获取一个。" }, 401);
  }
  const response: NextResponse = privateJson({ user: login.user });
  setSessionCookie(response, login.token);
  return response;
}
