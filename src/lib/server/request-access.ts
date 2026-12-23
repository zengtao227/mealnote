import type { DatabaseSync } from "node:sqlite";
import { NextResponse } from "next/server";
import { ACCOUNT_HEADER } from "@/lib/http/account-header";
import { findSessionUser, SESSION_LIFETIME_SECONDS, type User } from "@/lib/server/auth";
import type { ServerConfig } from "@/lib/server/config";
import { serverConfig, sharedDatabase } from "@/lib/server/runtime";

const SESSION_COOKIE: string = "__Host-mealnote_session";
export const COOKIE_ATTRIBUTES: string = "Path=/; HttpOnly; Secure; SameSite=Lax";

export type CloudConfig = Extract<ServerConfig, { mode: "cloud" }>;

/** For every response that depends on who is asking. */
export function privateJson(body: unknown, status: number = 200): NextResponse {
  return NextResponse.json(body, {
    status,
    headers: { "Cache-Control": "private, no-store" },
  });
}

/**
 * Set by the reverse proxy, which overwrites whatever the client sent (deploy/Caddyfile.snippet).
 * Used for counting only. Requests without it share one count.
 */
export function requestSource(request: Request): string {
  return request.headers.get("x-real-ip") ?? "unknown";
}

export function readCookie(request: Request, name: string): string | undefined {
  const prefix: string = `${name}=`;
  return request.headers
    .get("cookie")
    ?.split(";")
    .map((part: string) => part.trim())
    .find((part: string) => part.startsWith(prefix))
    ?.slice(prefix.length);
}

export function sessionToken(request: Request): string | undefined {
  return readCookie(request, SESSION_COOKIE);
}

export function setSessionCookie(response: NextResponse, token: string): void {
  response.headers.append(
    "Set-Cookie",
    `${SESSION_COOKIE}=${token}; Max-Age=${SESSION_LIFETIME_SECONDS}; ${COOKIE_ATTRIBUTES}`,
  );
}

export function clearSessionCookie(response: NextResponse): void {
  response.headers.append("Set-Cookie", `${SESSION_COOKIE}=; Max-Age=0; ${COOKIE_ATTRIBUTES}`);
}

/**
 * Compares with the configured site address only. Host and X-Forwarded-* come from the client and
 * must not decide what "same site" means. A missing or "null" Origin is refused.
 */
export function rejectCrossSite(request: Request, config: CloudConfig): NextResponse | undefined {
  return request.headers.get("origin") === config.origin
    ? undefined
    : privateJson({ error: "请求来源不正确。", code: "wrong-origin" }, 403);
}

export function requireUser(request: Request, config: CloudConfig): User | NextResponse {
  return (
    findSessionUser(sharedDatabase(config.databasePath), sessionToken(request)) ??
    privateJson({ error: "登录已失效，请重新登录。", code: "signed-out" }, 401)
  );
}

/**
 * Another tab may have signed in as someone else, which swaps the cookie under an open page.
 * The header only refuses such a request; who the user is always comes from the session.
 */
export function rejectChangedAccount(request: Request, user: User): NextResponse | undefined {
  return request.headers.get(ACCOUNT_HEADER) === user.id
    ? undefined
    : privateJson({ error: "登录账号已切换。", code: "account-changed", user }, 409);
}

/** The session user, provided the page also shows that account. */
function requireShownUser(request: Request, config: CloudConfig): User | NextResponse {
  const user: User | NextResponse = requireUser(request, config);
  return user instanceof NextResponse ? user : rejectChangedAccount(request, user) ?? user;
}

/** Gate for routes on stored meals. The owner comes from the session and from nowhere else. */
export function openAccount(
  request: Request,
): { database: DatabaseSync; ownerId: string } | NextResponse {
  const config: ServerConfig = serverConfig();
  if (config.mode === "demo") {
    return privateJson({ error: "本地演示的记录只保存在浏览器里。" }, 404);
  }
  // Browsers send no Origin with a same-site GET, and reading changes nothing.
  const crossSite: NextResponse | undefined =
    request.method === "GET" ? undefined : rejectCrossSite(request, config);
  if (crossSite) {
    return crossSite;
  }
  const user: User | NextResponse = requireShownUser(request, config);
  return user instanceof NextResponse
    ? user
    : { database: sharedDatabase(config.databasePath), ownerId: user.id };
}

export interface WriteAccess {
  mode: ServerConfig["mode"];
  denied?: NextResponse;
}

/** Gate for POST routes that exist in both modes. The demo has no accounts and stays open. */
export function checkWriteAccess(request: Request): WriteAccess {
  const config: ServerConfig = serverConfig();
  if (config.mode === "demo") {
    return { mode: config.mode };
  }
  const crossSite: NextResponse | undefined = rejectCrossSite(request, config);
  if (crossSite) {
    return { mode: config.mode, denied: crossSite };
  }
  const user: User | NextResponse = requireShownUser(request, config);
  return { mode: config.mode, denied: user instanceof NextResponse ? user : undefined };
}
