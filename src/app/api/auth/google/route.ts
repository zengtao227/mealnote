import { randomBytes } from "node:crypto";
import { NextResponse } from "next/server";
import { GOOGLE_COOKIE, googleSignInUrl } from "@/lib/server/google-login";
import { COOKIE_ATTRIBUTES, privateJson } from "@/lib/server/request-access";
import { serverConfig } from "@/lib/server/runtime";

export function GET(): NextResponse {
  const config = serverConfig();
  if (config.mode === "demo" || !config.google) {
    return privateJson({ error: "这里没有开通 Google 登录。" }, 404);
  }
  const state: string = randomBytes(32).toString("base64url");
  const response: NextResponse = NextResponse.redirect(
    googleSignInUrl(config, config.google.clientId, state),
    303,
  );
  response.headers.set("Cache-Control", "private, no-store");
  // Lax, not Strict: the browser must send it when Google leads back here.
  response.headers.append("Set-Cookie", `${GOOGLE_COOKIE}=${state}; Max-Age=600; ${COOKIE_ATTRIBUTES}`);
  return response;
}
