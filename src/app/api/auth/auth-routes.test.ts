import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MealAnalysis } from "@/lib/ai/meal-analysis-schema";
import type { User } from "@/lib/server/auth";

const ORIGIN: string = "https://meal.example";
const FOREIGN_ORIGINS: (string | undefined)[] = [
  undefined,
  "null",
  "https://evil.example",
  "http://meal.example",
  "https://meal.example:8443",
  "https://meal.example.evil.example",
];

// Fresh modules per test: the login route keeps its failure counter in module state.
async function loadApp() {
  vi.resetModules();
  const [auth, runtime, login, logout, session, analyze, calculate] = await Promise.all([
    import("@/lib/server/auth"),
    import("@/lib/server/runtime"),
    import("@/app/api/auth/login/route"),
    import("@/app/api/auth/logout/route"),
    import("@/app/api/auth/session/route"),
    import("@/app/api/analyze/route"),
    import("@/app/api/nutrition/calculate/route"),
  ]);
  return { auth, runtime, login, logout, session, analyze, calculate };
}

type App = Awaited<ReturnType<typeof loadApp>>;

interface RequestOptions {
  origin?: string;
  cookie?: string;
  /** The account the page shows; null sends no header. */
  account?: string | null;
  headers?: Record<string, string>;
}

function post(path: string, body: unknown, options: RequestOptions = { origin: ORIGIN }): Request {
  return new Request(`${ORIGIN}${path}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(options.origin === undefined ? {} : { Origin: options.origin }),
      ...(options.cookie === undefined ? {} : { Cookie: options.cookie }),
      ...(options.account === null ? {} : { "X-MealNote-Account": options.account ?? alice.id }),
      ...options.headers,
    },
    body: JSON.stringify(body),
  });
}

let directory: string;
let app: App;
let alice: User;

function database() {
  return app.runtime.sharedDatabase(join(directory, "test.db"));
}

function newCode(): string {
  return app.auth.issueLoginCode(database(), alice.id).code;
}

async function signIn(user: User = alice): Promise<string> {
  const { code } = app.auth.issueLoginCode(database(), user.id);
  const response = await app.login.POST(post("/api/auth/login", { code }));
  return (response.headers.get("set-cookie") ?? "").split(";")[0];
}

function sessionStatus(cookie?: string): Promise<number> {
  const headers: HeadersInit = cookie === undefined ? {} : { Cookie: cookie };
  return app.session
    .GET(new Request(`${ORIGIN}/api/auth/session`, { headers }))
    .then((response) => response.status);
}

beforeEach(async () => {
  directory = mkdtempSync(join(tmpdir(), "mealnote-auth-"));
  vi.stubEnv("MEALNOTE_MODE", "cloud");
  vi.stubEnv("MEALNOTE_DB_PATH", join(directory, "test.db"));
  vi.stubEnv("MEALNOTE_ORIGIN", ORIGIN);
  vi.stubEnv("OPENAI_API_KEY", "");
  app = await loadApp();
  alice = app.auth.createUser(database(), "Alice");
});

afterEach(() => {
  if (process.env.MEALNOTE_MODE === "cloud") {
    database().close();
  }
  vi.unstubAllEnvs();
  rmSync(directory, { recursive: true, force: true });
});

describe("login", () => {
  it("sets a protected host-only cookie and never caches the answer", async () => {
    const response = await app.login.POST(post("/api/auth/login", { code: newCode() }));
    const cookie: string = response.headers.get("set-cookie") ?? "";

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(await response.json()).toEqual({ user: alice });
    expect(cookie).toMatch(/^__Host-mealnote_session=[A-Za-z0-9_-]{43}; Max-Age=7776000; /);
    expect(cookie).toMatch(/; Path=\/; HttpOnly; Secure; SameSite=Lax$/);
    expect(cookie).not.toMatch(/domain/i);
    expect(await sessionStatus(cookie.split(";")[0])).toBe(200);
  });

  it("lets only one of many simultaneous attempts use a code", async () => {
    const code: string = newCode();
    const responses = await Promise.all(
      Array.from({ length: 8 }, () => app.login.POST(post("/api/auth/login", { code }))),
    );
    expect(responses.filter((response) => response.status === 200)).toHaveLength(1);
    expect(responses.filter((response) => response.status === 401)).toHaveLength(7);
    expect(app.auth.listSessions(database(), alice.id)).toHaveLength(1);
  });

  it("answers wrong, used, expired and malformed codes identically", async () => {
    const used: string = newCode();
    await app.login.POST(post("/api/auth/login", { code: used }));
    const expired: string = app.auth.issueLoginCode(
      database(),
      alice.id,
      new Date(Date.now() - 11 * 60 * 1000),
    ).code;

    const answers = await Promise.all(
      ["ABCDEFGH", used, expired, "", "不是登录码"].map(async (code: string) => {
        const response = await app.login.POST(post("/api/auth/login", { code }));
        return [response.status, response.headers.get("set-cookie"), await response.text()];
      }),
    );
    expect(answers[0][0]).toBe(401);
    expect(answers[0][1]).toBeNull();
    for (const answer of answers) {
      expect(answer).toEqual(answers[0]);
    }
  });

  it("pauses only the source that keeps failing, also for its valid codes", async () => {
    const attempt = async (code: string, source?: string): Promise<number> => {
      const headers = source === undefined ? undefined : { "X-Real-IP": source };
      const response = await app.login.POST(
        post("/api/auth/login", { code }, { origin: ORIGIN, headers }),
      );
      return response.status;
    };
    for (const source of ["192.0.2.1", undefined]) {
      for (let count: number = 0; count < 10; count += 1) {
        expect(await attempt("ABCDEFGH", source)).toBe(401);
      }
      expect(await attempt(newCode(), source)).toBe(429);
    }
    expect(app.auth.listSessions(database(), alice.id)).toEqual([]);
    expect(await attempt(newCode(), "192.0.2.2")).toBe(200);
  });

  it.each(["user_id", "owner_id"])("rejects a body that names its own %s", async (field) => {
    const response = await app.login.POST(
      post("/api/auth/login", { code: newCode(), [field]: alice.id }),
    );
    expect(response.status).toBe(400);
  });
});

describe("cross-site requests", () => {
  it.each(FOREIGN_ORIGINS)("refuses every write from origin %s", async (origin) => {
    const cookie: string = await signIn();
    const code: string = newCode();
    const options: RequestOptions = { origin, cookie };
    const responses = [
      await app.login.POST(post("/api/auth/login", { code }, options)),
      await app.logout.POST(post("/api/auth/logout", {}, options)),
      await app.analyze.POST(post("/api/analyze", { text: "半碗米饭", source: "text" }, options)),
      await app.calculate.POST(post("/api/nutrition/calculate", { items: [] }, options)),
    ];
    expect(responses.map((response) => response.status)).toEqual([403, 403, 403, 403]);
    expect(await sessionStatus(cookie)).toBe(200);
    expect((await app.login.POST(post("/api/auth/login", { code }))).status).toBe(200);
  });

  it("does not trust Host or X-Forwarded-Host", async () => {
    const response = await app.login.POST(
      post(
        "/api/auth/login",
        { code: newCode() },
        {
          origin: "https://evil.example",
          headers: {
            Host: "evil.example",
            "X-Forwarded-Host": "evil.example",
            "X-Forwarded-Proto": "https",
          },
        },
      ),
    );
    expect(response.status).toBe(403);
  });
});

describe("sessions on protected routes", () => {
  const meal = { text: "半碗米饭", source: "text" };

  async function protectedStatuses(cookie?: string): Promise<number[]> {
    const options: RequestOptions = { origin: ORIGIN, cookie };
    return [
      await sessionStatus(cookie),
      (await app.analyze.POST(post("/api/analyze", meal, options))).status,
      (await app.calculate.POST(post("/api/nutrition/calculate", { items: [] }, options))).status,
    ];
  }

  it("answers 401 without a session or with a forged one", async () => {
    expect(await protectedStatuses()).toEqual([401, 401, 401]);
    expect(await protectedStatuses(`__Host-mealnote_session=${"A".repeat(43)}`)).toEqual([
      401, 401, 401,
    ]);
  });

  it("answers 401 on the next request after revocation or expiry", async () => {
    const revoked: string = await signIn();
    expect((await protectedStatuses(revoked)).slice(0, 2)).toEqual([200, 200]);
    const [session] = app.auth.listSessions(database(), alice.id);
    app.auth.revokeSession(database(), session.id);
    expect(await protectedStatuses(revoked)).toEqual([401, 401, 401]);

    const expired: string = await signIn();
    database().exec("UPDATE sessions SET expires_at = '2020-01-01T00:00:00.000Z'");
    expect(await protectedStatuses(expired)).toEqual([401, 401, 401]);
  });

  it("signs out this device and removes the cookie", async () => {
    const cookie: string = await signIn();
    const otherDevice: string = await signIn();
    const response = await app.logout.POST(post("/api/auth/logout", {}, { origin: ORIGIN, cookie }));

    expect(response.status).toBe(200);
    expect(response.headers.get("set-cookie")).toMatch(/^__Host-mealnote_session=; Max-Age=0; /);
    expect(await sessionStatus(cookie)).toBe(401);
    expect(await sessionStatus(otherDevice)).toBe(200);
  });

  it("rejects bodies that name an owner, and never lets meal data be cached", async () => {
    const options: RequestOptions = { origin: ORIGIN, cookie: await signIn() };
    const analyze = (body: object) => app.analyze.POST(post("/api/analyze", body, options));
    const calculate = (body: object) =>
      app.calculate.POST(post("/api/nutrition/calculate", body, options));

    const analyzed = await analyze(meal);
    const { analysis } = (await analyzed.clone().json()) as { analysis: MealAnalysis };
    const confirmed = {
      items: analysis.items.map((item) => ({
        ...item,
        confirmation_acknowledged: true,
        edited_fields: [],
        review_metadata_basis: "client-reported",
      })),
    };
    const accepted = [analyzed, await calculate(confirmed)];
    const rejected = [];
    for (const field of ["user_id", "owner_id"]) {
      rejected.push(await analyze({ ...meal, [field]: alice.id }));
      rejected.push(await calculate({ ...confirmed, [field]: alice.id }));
    }
    const unrecognized = await analyze({ ...meal, text: "你好" });

    expect(accepted.map((response) => response.status)).toEqual([200, 200]);
    expect(rejected.map((response) => response.status)).toEqual([400, 400, 400, 400]);
    expect(unrecognized.status).toBe(422);
    for (const response of [...accepted, ...rejected, unrecognized]) {
      expect(response.headers.get("cache-control")).toBe("private, no-store");
    }
  });

  it("refuses a page that shows another account than the session, and keeps that session", async () => {
    const bob: User = app.auth.createUser(database(), "Bob");
    const cookie: string = await signIn(bob);
    for (const account of [alice.id, null]) {
      const options: RequestOptions = { origin: ORIGIN, cookie, account };
      const responses = [
        await app.analyze.POST(post("/api/analyze", meal, options)),
        await app.calculate.POST(post("/api/nutrition/calculate", { items: [] }, options)),
        await app.logout.POST(post("/api/auth/logout", {}, options)),
      ];
      for (const response of responses) {
        expect(response.status).toBe(409);
        expect(response.headers.get("set-cookie")).toBeNull();
        expect(await response.json()).toMatchObject({ code: "account-changed", user: bob });
      }
    }
    expect(await sessionStatus(cookie)).toBe(200);
  });

  it("refuses photos on the server in cloud mode", async () => {
    const cookie: string = await signIn();
    const response = await app.analyze.POST(
      post(
        "/api/analyze",
        { ...meal, image_data_url: "data:image/png;base64,AAAA" },
        { origin: ORIGIN, cookie },
      ),
    );
    expect(response.status).toBe(422);
    expect(await response.text()).toContain("还不能上传照片");
  });
});

describe("demo mode", () => {
  it("needs no account and offers no account routes", async () => {
    database().close();
    vi.stubEnv("MEALNOTE_MODE", "demo");
    vi.stubEnv("MEALNOTE_DB_PATH", "");
    vi.stubEnv("MEALNOTE_ORIGIN", "");
    const analyzed = await app.analyze.POST(
      post("/api/analyze", { text: "半碗米饭", source: "text" }, {}),
    );
    expect(analyzed.status).toBe(200);
    expect(await sessionStatus()).toBe(404);
    expect((await app.login.POST(post("/api/auth/login", { code: "ABCDEFGH" }))).status).toBe(404);
  });
});
