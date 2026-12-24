import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { nonceFor } from "@/lib/server/google-login";

const ORIGIN: string = "https://meal.example";
const GOOGLE_COOKIE: string = "__Host-mealnote_google";

async function loadApp() {
  vi.resetModules();
  const [auth, runtime, login, email, start, callback] = await Promise.all([
    import("@/lib/server/auth"),
    import("@/lib/server/runtime"),
    import("@/app/api/auth/login/route"),
    import("@/app/api/auth/email/route"),
    import("@/app/api/auth/google/route"),
    import("@/app/api/auth/google/callback/route"),
  ]);
  return { auth, runtime, login, email, start, callback };
}

let directory: string;
let app: Awaited<ReturnType<typeof loadApp>>;
let outside: ReturnType<typeof vi.fn<typeof fetch>>;

function database() {
  return app.runtime.sharedDatabase(join(directory, "test.db"));
}

function post(path: string, body: unknown, source: string = "192.0.2.1", origin: string = ORIGIN) {
  return new Request(`${ORIGIN}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: origin, "X-Real-IP": source },
    body: JSON.stringify(body),
  });
}

function askCode(email: string, source?: string, origin?: string) {
  return app.email.POST(post("/api/auth/email", { email }, source, origin));
}

function sentMail(index: number = 0): { to: string[]; from: string; text: string } {
  return JSON.parse(String(outside.mock.calls[index][1]?.body));
}

beforeEach(async () => {
  directory = mkdtempSync(join(tmpdir(), "mealnote-email-"));
  vi.stubEnv("MEALNOTE_MODE", "cloud");
  vi.stubEnv("MEALNOTE_DB_PATH", join(directory, "test.db"));
  vi.stubEnv("MEALNOTE_ORIGIN", ORIGIN);
  vi.stubEnv("MEALNOTE_RESEND_API_KEY", "mail-key");
  vi.stubEnv("MEALNOTE_MAIL_FROM", "login@meal.example");
  vi.stubEnv("MEALNOTE_GOOGLE_CLIENT_ID", "client");
  vi.stubEnv("MEALNOTE_GOOGLE_CLIENT_SECRET", "google-secret");
  outside = vi.fn<typeof fetch>(async () => Response.json({ id: "sent" }));
  vi.stubGlobal("fetch", outside);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  app = await loadApp();
});

afterEach(() => {
  database().close();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  rmSync(directory, { recursive: true, force: true });
});

describe("sign-in by email", () => {
  it("mails a code that opens the account of that mailbox", async () => {
    const asked = await askCode("A.Lice@gmail.com");
    expect([asked.status, await asked.json()]).toEqual([200, { ok: true }]);
    expect(sentMail()).toMatchObject({
      to: ["alice@gmail.com"],
      from: "MealNote <login@meal.example>",
    });
    const code: string = /[2-9A-Z]{4}-[2-9A-Z]{4}/.exec(sentMail().text)?.[0] ?? "";
    const response = await app.login.POST(post("/api/auth/login", { code }));
    expect(await response.json()).toMatchObject({ user: { display_name: "alice" } });
  });

  it("answers known and unknown addresses alike", async () => {
    app.auth.signInWithGoogle(database(), { subject: "g", email: "known@gmail.com" });
    const [known, unknown] = [await askCode("known@gmail.com"), await askCode("new@gmail.com")];
    expect([known.status, await known.text()]).toEqual([unknown.status, await unknown.text()]);
  });

  it("sends nothing for a bad address or a foreign page", async () => {
    expect((await askCode("not an address")).status).toBe(400);
    expect((await askCode("a@example.com", undefined, "https://evil.example")).status).toBe(403);
    expect(outside).not.toHaveBeenCalled();
  });

  it("stops one source after 10 emails without stopping the others", async () => {
    for (let count: number = 0; count < 10; count += 1) {
      expect((await askCode(`user${count}@example.com`)).status).toBe(200);
    }
    expect((await askCode("one-more@example.com")).status).toBe(429);
    expect((await askCode("one-more@example.com", "192.0.2.2")).status).toBe(200);
    expect(outside).toHaveBeenCalledTimes(11);
  });

  it("never sends more than 50 a day, even at once from many sources", async () => {
    const answers = await Promise.all(
      Array.from({ length: 60 }, (_, index) => askCode(`user${index}@example.com`, `source-${index}`)),
    );
    expect(answers.filter((answer) => answer.status === 200)).toHaveLength(50);
    expect(outside).toHaveBeenCalledTimes(50);
  });

  it("does not count an email that the provider refused", async () => {
    outside.mockImplementation(async () => new Response("secret detail", { status: 422 }));
    for (let count: number = 0; count < 6; count += 1) {
      const response = await askCode("a@example.com");
      expect(response.status).toBe(503);
      expect(await response.text()).not.toContain("secret detail");
    }
    expect(database().prepare("SELECT count(*) AS n FROM login_codes").get()).toEqual({ n: 0 });
  });

  it.each([
    ["the answer was lost", () => Promise.reject(new TypeError("fetch failed"))],
    ["the provider had an error", async () => new Response("", { status: 500 })],
  ])("counts an email that may have been sent because %s, and its code works", async (_label, reply) => {
    outside.mockImplementation(reply);
    const answers: number[] = [];
    for (let count: number = 0; count < 6; count += 1) {
      answers.push((await askCode("a@example.com")).status);
    }
    expect(answers).toEqual([503, 503, 503, 503, 503, 429]);
    expect(outside).toHaveBeenCalledTimes(5);
    const code: string = /[2-9A-Z]{4}-[2-9A-Z]{4}/.exec(sentMail().text)?.[0] ?? "";
    expect((await app.login.POST(post("/api/auth/login", { code }))).status).toBe(200);
  });
});

describe("sign-in with Google", () => {
  function start(): { url: URL; cookie: string; state: string } {
    const response = app.start.GET();
    const cookie: string = response.headers.get("set-cookie") ?? "";
    expect(cookie).toMatch(/^__Host-mealnote_google=[\w-]{43}; Max-Age=600; Path=\/; HttpOnly; Secure; SameSite=Lax$/);
    const url: URL = new URL(response.headers.get("location") ?? "");
    return { url, cookie: cookie.split(";")[0], state: url.searchParams.get("state") ?? "" };
  }

  function googleAnswers(state: string, claims: object = {}): void {
    const payload: string = Buffer.from(
      JSON.stringify({
        iss: "https://accounts.google.com",
        aud: "client",
        exp: Date.now() / 1000 + 600,
        nonce: nonceFor(state),
        sub: "g-1",
        email: "alice@gmail.com",
        email_verified: true,
        ...claims,
      }),
    ).toString("base64url");
    outside.mockImplementation(async () => Response.json({ id_token: `header.${payload}.signature` }));
  }

  // The request arrives under the internal address, as it does behind the reverse proxy.
  async function comeBack(query: Record<string, string>, cookie?: string) {
    const response = await app.callback.GET(
      new Request(`http://127.0.0.1:8793/api/auth/google/callback?${new URLSearchParams(query)}`, {
        headers: cookie ? { Cookie: cookie } : {},
      }),
    );
    const cookies: string[] = response.headers.getSetCookie();
    return {
      location: response.headers.get("location"),
      signedIn: cookies.some((value) => value.startsWith("__Host-mealnote_session=")),
      cleared: cookies.some((value) => value.startsWith(`${GOOGLE_COOKIE}=; Max-Age=0`)),
    };
  }

  it("signs in and exchanges the code with the exact registered address", async () => {
    const { url, cookie, state } = start();
    expect(url.origin + url.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    expect(url.searchParams.get("scope")).toBe("openid email");
    expect(url.searchParams.get("nonce")).toBe(nonceFor(state));
    googleAnswers(state);
    expect(await comeBack({ code: "c", state }, cookie)).toEqual({
      location: `${ORIGIN}/`,
      signedIn: true,
      cleared: true,
    });
    expect(String(outside.mock.calls[0][0])).toBe("https://oauth2.googleapis.com/token");
    expect(Object.fromEntries(outside.mock.calls[0][1]?.body as URLSearchParams)).toMatchObject({
      code: "c",
      client_secret: "google-secret",
      redirect_uri: `${ORIGIN}/api/auth/google/callback`,
    });
    expect(app.auth.listUsers(database())).toMatchObject([{ email: "alice@gmail.com" }]);
  });

  it("does not talk to Google without this browser's own state", async () => {
    const { cookie, state } = start();
    const attempts = [
      await comeBack({ code: "c", state }),
      await comeBack({ code: "c", state: "other" }, cookie),
      await comeBack({ code: "c" }, cookie),
      await comeBack({ code: "c", state: "" }, `${GOOGLE_COOKIE}=`),
      await comeBack({ error: "access_denied", state }, cookie),
    ];
    for (const attempt of attempts) {
      expect(attempt).toMatchObject({ location: `${ORIGIN}/?signin=google-failed`, signedIn: false });
    }
    expect(outside).not.toHaveBeenCalled();
    // An old Google page must not break the sign-in that was started after it.
    expect(attempts.map(({ cleared }) => cleared)).toEqual([false, false, false, false, true]);
  });

  it.each([
    ["another app", { aud: "other" }],
    ["another issuer", { iss: "https://evil.example" }],
    ["another sign-in", { nonce: "other" }],
    ["an expired token", { exp: Date.now() / 1000 - 1 }],
    ["no subject", { sub: undefined }],
  ])("refuses a token for %s", async (_label, claims) => {
    const { cookie, state } = start();
    googleAnswers(state, claims);
    expect(await comeBack({ code: "c", state }, cookie)).toMatchObject({
      location: `${ORIGIN}/?signin=google-failed`,
      signedIn: false,
    });
    expect(app.auth.listUsers(database())).toEqual([]);
  });

  it.each([
    ["an unverified address", { email_verified: false }, false],
    ["an address Google does not manage", { email: "a@example.com" }, false],
    ["a Workspace address", { email: "a@example.com", hd: "example.com" }, true],
  ])("with %s, signed in is %3$s", async (_label, claims, signedIn) => {
    const { cookie, state } = start();
    googleAnswers(state, claims);
    const result = await comeBack({ code: "c", state }, cookie);
    expect(result.signedIn).toBe(signedIn);
    expect(result.location).toBe(signedIn ? `${ORIGIN}/` : `${ORIGIN}/?signin=use-code`);
  });
});

it("offers neither way when it is not set up", async () => {
  for (const name of ["RESEND_API_KEY", "MAIL_FROM", "GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET"]) {
    vi.stubEnv(`MEALNOTE_${name}`, "");
  }
  expect((await askCode("a@example.com")).status).toBe(404);
  expect(app.start.GET().status).toBe(404);
  expect((await app.callback.GET(new Request(`${ORIGIN}/api/auth/google/callback`))).status).toBe(404);
});
