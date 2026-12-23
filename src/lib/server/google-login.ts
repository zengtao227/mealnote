import { createHash } from "node:crypto";
import { z } from "zod";
import { normalizeEmail } from "@/lib/server/auth";
import type { CloudConfig } from "@/lib/server/request-access";

export const GOOGLE_COOKIE: string = "__Host-mealnote_google";

const tokenResponseSchema = z.object({ id_token: z.string() });
const claimsSchema = z.object({
  iss: z.enum(["https://accounts.google.com", "accounts.google.com"]),
  aud: z.string(),
  exp: z.number(),
  nonce: z.string(),
  sub: z.string().min(1).max(255),
  email: z.string().optional(),
  email_verified: z.boolean().optional(),
  hd: z.string().optional(),
});

/** The random value lives in the browser's cookie; Google returns it as `state` and signs this. */
export function nonceFor(state: string): string {
  return createHash("sha256").update(state).digest("base64url");
}

// From the configured address: behind the proxy, request.url names the internal port.
function redirectUri(config: CloudConfig): string {
  return `${config.origin}/api/auth/google/callback`;
}

export function googleSignInUrl(config: CloudConfig, clientId: string, state: string): string {
  return `https://accounts.google.com/o/oauth2/v2/auth?${new URLSearchParams({
    client_id: clientId,
    response_type: "code",
    scope: "openid email",
    redirect_uri: redirectUri(config),
    state,
    nonce: nonceFor(state),
    prompt: "select_account",
  })}`;
}

/**
 * The token comes straight from Google over HTTPS, authenticated with our client secret, so Google's
 * guide does not ask for a signature check. It must never be accepted from the browser instead.
 */
export async function fetchGoogleIdentity(
  config: CloudConfig,
  google: NonNullable<CloudConfig["google"]>,
  code: string,
  state: string,
): Promise<{ subject: string; email: string | undefined }> {
  const response: Response = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code,
      client_id: google.clientId,
      client_secret: google.clientSecret,
      redirect_uri: redirectUri(config),
    }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) {
    throw new Error(`Google answered ${response.status}`);
  }
  const { id_token } = tokenResponseSchema.parse(await response.json());
  const claims = claimsSchema.parse(
    JSON.parse(Buffer.from(id_token.split(".")[1] ?? "", "base64url").toString("utf8")),
  );
  if (
    claims.aud !== google.clientId ||
    claims.nonce !== nonceFor(state) ||
    claims.exp * 1000 <= Date.now()
  ) {
    throw new Error("Google token is not for this sign-in");
  }
  // For any other address Google only says that it was once verified; the mailbox may have moved.
  const email: string | undefined = normalizeEmail(claims.email ?? "");
  const vouched: boolean =
    claims.email_verified === true && (Boolean(claims.hd) || email?.endsWith("@gmail.com") === true);
  return { subject: claims.sub, email: vouched ? email : undefined };
}
