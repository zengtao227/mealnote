import type { NextResponse } from "next/server";
import { endSession } from "@/lib/server/auth";
import {
  clearSessionCookie,
  privateJson,
  rejectCrossSite,
  sessionToken,
} from "@/lib/server/request-access";
import { serverConfig, sharedDatabase } from "@/lib/server/runtime";

export async function POST(request: Request): Promise<NextResponse> {
  const config = serverConfig();
  if (config.mode === "demo") {
    return privateJson({ error: "本地演示没有账号登录。" }, 404);
  }
  const crossSite: NextResponse | undefined = rejectCrossSite(request, config);
  if (crossSite) {
    return crossSite;
  }
  endSession(sharedDatabase(config.databasePath), sessionToken(request));
  const response: NextResponse = privateJson({ ok: true });
  clearSessionCookie(response);
  return response;
}
