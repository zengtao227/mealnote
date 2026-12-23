import type { NextResponse } from "next/server";
import { endSession, findSessionUser } from "@/lib/server/auth";
import {
  clearSessionCookie,
  privateJson,
  rejectChangedAccount,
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
  const database = sharedDatabase(config.databasePath);
  const token: string | undefined = sessionToken(request);
  const user = findSessionUser(database, token);
  const changedAccount: NextResponse | undefined = user && rejectChangedAccount(request, user);
  if (changedAccount) {
    return changedAccount;
  }
  endSession(database, token);
  const response: NextResponse = privateJson({ ok: true });
  clearSessionCookie(response);
  return response;
}
