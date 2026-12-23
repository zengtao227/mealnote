import { NextResponse } from "next/server";
import { privateJson, requireUser } from "@/lib/server/request-access";
import { serverConfig } from "@/lib/server/runtime";

export async function GET(request: Request): Promise<NextResponse> {
  const config = serverConfig();
  if (config.mode === "demo") {
    return privateJson({ error: "本地演示没有账号登录。" }, 404);
  }
  const user = requireUser(request, config);
  return user instanceof NextResponse ? user : privateJson({ user });
}
