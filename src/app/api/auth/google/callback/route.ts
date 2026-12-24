import { NextResponse } from "next/server";
import { signInWithGoogle, type Login } from "@/lib/server/auth";
import { fetchGoogleIdentity, GOOGLE_COOKIE } from "@/lib/server/google-login";
import {
  COOKIE_ATTRIBUTES,
  privateJson,
  readCookie,
  setSessionCookie,
} from "@/lib/server/request-access";
import { serverConfig, sharedDatabase } from "@/lib/server/runtime";

export async function GET(request: Request): Promise<NextResponse> {
  const config = serverConfig();
  if (config.mode === "demo" || !config.google) {
    return privateJson({ error: "这里没有开通 Google 登录。" }, 404);
  }
  const backToPage = (path: string): NextResponse => {
    const response: NextResponse = NextResponse.redirect(`${config.origin}${path}`, 303);
    response.headers.set("Cache-Control", "private, no-store");
    return response;
  };

  const query: URLSearchParams = new URL(request.url).searchParams;
  const code: string | null = query.get("code");
  const state: string | undefined = readCookie(request, GOOGLE_COOKIE);
  // Without this match somebody else could finish their own sign-in in this browser. The cookie
  // stays: it may belong to a newer sign-in than the page that led here.
  if (!state || query.get("state") !== state) {
    return backToPage("/?signin=google-failed");
  }
  const finish = (path: string): NextResponse => {
    const response: NextResponse = backToPage(path);
    response.headers.append("Set-Cookie", `${GOOGLE_COOKIE}=; Max-Age=0; ${COOKIE_ATTRIBUTES}`);
    return response;
  };
  if (!code) {
    return finish("/?signin=google-failed");
  }

  let login: Login | undefined;
  try {
    const identity = await fetchGoogleIdentity(config, config.google, code, state);
    login = signInWithGoogle(sharedDatabase(config.databasePath), identity);
  } catch (error: unknown) {
    console.error("Google 登录失败：", error instanceof Error ? error.name : "unknown");
    return finish("/?signin=google-failed");
  }
  if (!login) {
    return finish("/?signin=use-code");
  }
  const response: NextResponse = finish("/");
  setSessionCookie(response, login.token);
  return response;
}
