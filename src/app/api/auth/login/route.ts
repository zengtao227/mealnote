import type { NextResponse } from "next/server";
import { z } from "zod";
import { readJsonBody } from "@/lib/http/read-json-body";
import { LoginFailureLimit, redeemLoginCode } from "@/lib/server/auth";
import { privateJson, rejectCrossSite, setSessionCookie } from "@/lib/server/request-access";
import { serverConfig, sharedDatabase } from "@/lib/server/runtime";

const loginRequestSchema = z.object({ code: z.string().max(40) }).strict();
const failureLimit: LoginFailureLimit = new LoginFailureLimit();

/**
 * Set by the reverse proxy, which overwrites whatever the client sent (deploy/Caddyfile.snippet).
 * Used for counting only. Requests without it share one count.
 */
function loginSource(request: Request): string {
  return request.headers.get("x-real-ip") ?? "unknown";
}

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
  const source: string = loginSource(request);
  if (failureLimit.isBlocked(source)) {
    return privateJson({ error: "尝试次数过多，请 10 分钟后再试。" }, 429);
  }
  const login = redeemLoginCode(sharedDatabase(config.databasePath), code);
  if (!login) {
    failureLimit.recordFailure(source);
    return privateJson({ error: "登录码无效或已过期，请向管理员要一个新的。" }, 401);
  }
  const response: NextResponse = privateJson({ user: login.user });
  setSessionCookie(response, login.token);
  return response;
}
