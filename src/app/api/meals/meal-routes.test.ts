import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DELETE, PUT } from "@/app/api/meals/[id]/route";
import { GET, POST } from "@/app/api/meals/route";
import { calculateNutrition } from "@/lib/nutrition/engine";
import {
  createNutritionInputItem,
  createUserAddedNutritionItem,
  type NutritionInputItem,
} from "@/lib/nutrition/review";
import { createUser, issueLoginCode, redeemLoginCode, type User } from "@/lib/server/auth";
import { CURRENT_NUTRITION_VERSION } from "@/lib/server/nutrition-version";
import { sharedDatabase } from "@/lib/server/runtime";

const ORIGIN: string = "https://meal.example";
const EATEN_AT: string = "2026-12-23T12:00:00.000Z";
const DAY: string = "from=2026-12-23T00:00:00.000Z&to=2026-12-24T00:00:00.000Z";

const RICE: NutritionInputItem = createNutritionInputItem({
  food_name: "米饭",
  portion_text: "半碗",
  estimated_grams: 100,
  oil_level: "none",
  confidence: 0.9,
  source: "text",
  type: "food",
  assumptions: [],
  needs_confirmation: false,
});

interface Account {
  user: User;
  cookie: string;
}

interface CallOptions {
  origin?: string | null;
  shownAccount?: string;
  signedOut?: boolean;
}

let directory: string;
let alice: Account;
let bob: Account;

function database() {
  return sharedDatabase(join(directory, "test.db"));
}

function signUp(name: string): Account {
  const user: User = createUser(database(), name);
  const login = redeemLoginCode(database(), issueLoginCode(database(), user.id).code);
  return { user, cookie: `__Host-mealnote_session=${login?.token}` };
}

function call(
  account: Account,
  method: string,
  path: string = "",
  body?: unknown,
  options: CallOptions = {},
): Promise<Response> {
  const headers: Headers = new Headers({
    "X-MealNote-Account": options.shownAccount ?? account.user.id,
  });
  if (!options.signedOut) {
    headers.set("Cookie", account.cookie);
  }
  if (method !== "GET" && options.origin !== null) {
    headers.set("Origin", options.origin ?? ORIGIN);
  }
  const request: Request = new Request(`${ORIGIN}/api/meals${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const context = { params: Promise.resolve({ id: path.slice(1) }) };
  switch (method) {
    case "GET":
      return GET(request);
    case "POST":
      return POST(request);
    case "PUT":
      return PUT(request, context);
    default:
      return DELETE(request, context);
  }
}

function content(overrides: object = {}) {
  return {
    input_source: "text",
    raw_input: "半碗米饭",
    items: [RICE],
    version: CURRENT_NUTRITION_VERSION,
    ...overrides,
  };
}

function newMeal(overrides: object = {}) {
  return { id: randomUUID() as string, eaten_at: EATEN_AT, ...content(), ...overrides };
}

function storedRows(): unknown[] {
  return database().prepare("SELECT * FROM meals ORDER BY owner_id, id").all();
}

async function listed(account: Account): Promise<Record<string, unknown>[]> {
  const response = await call(account, "GET", `?${DAY}`);
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("private, no-store");
  return ((await response.json()) as { meals: Record<string, unknown>[] }).meals;
}

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "mealnote-meals-"));
  vi.stubEnv("MEALNOTE_MODE", "cloud");
  vi.stubEnv("MEALNOTE_DB_PATH", join(directory, "test.db"));
  vi.stubEnv("MEALNOTE_ORIGIN", ORIGIN);
  alice = signUp("Alice");
  bob = signUp("Bob");
});

afterEach(() => {
  database().close();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  rmSync(directory, { recursive: true, force: true });
});

describe("saving", () => {
  it("stores the values the server calculated, with their version", async () => {
    const meal = newMeal();
    const response = await call(alice, "POST", "", meal);
    const expected = {
      id: meal.id,
      eaten_at: EATEN_AT,
      input_source: "text",
      raw_input: "半碗米饭",
      snapshot: { ...CURRENT_NUTRITION_VERSION, nutrition: calculateNutrition([RICE]) },
      revision: 1,
    };

    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({ meal: expected });
    expect(await listed(alice)).toEqual([expected]);
  });

  it.each([
    ["kcal", { kcal: 1 }],
    ["nutrition", { nutrition: calculateNutrition([RICE]) }],
    ["owner_id", { owner_id: "someone" }],
    ["user_id", { user_id: "someone" }],
    ["kcal inside an item", { items: [{ ...RICE, kcal: 1 }] }],
    ["no items", { items: [] }],
    ["an id that is not a UUID", { id: "1" }],
    ["a time with an offset", { eaten_at: "2026-12-23T12:00:00+01:00" }],
  ])("rejects a body with %s and stores nothing", async (_label, overrides) => {
    expect((await call(alice, "POST", "", newMeal(overrides))).status).toBe(400);
    expect(storedRows()).toEqual([]);
  });

  it("stores one meal when the first response was lost, and reports changed content", async () => {
    const meal = newMeal();
    await call(alice, "POST", "", meal);
    const before = storedRows();

    expect((await call(alice, "POST", "", meal)).status).toBe(200);
    const changed = await call(alice, "POST", "", { ...meal, raw_input: "一碗米饭" });
    expect(changed.status).toBe(409);
    expect(await changed.json()).toMatchObject({ code: "meal-exists", revision: 1 });
    expect(storedRows()).toEqual(before);
  });

  it("updates only the revision the page has", async () => {
    const meal = newMeal();
    await call(alice, "POST", "", meal);
    const updated = await call(alice, "PUT", `/${meal.id}`, content({ raw_input: "二", revision: 1 }));
    expect(updated.status).toBe(200);
    expect(await updated.json()).toMatchObject({ meal: { raw_input: "二", revision: 2 } });

    const stale = await call(alice, "PUT", `/${meal.id}`, content({ raw_input: "三", revision: 1 }));
    expect(stale.status).toBe(409);
    expect(await stale.json()).toMatchObject({ code: "meal-changed", meal: { raw_input: "二", revision: 2 } });
    expect(await listed(alice)).toMatchObject([{ raw_input: "二", revision: 2 }]);
  });

  it("does not bring a deleted meal back", async () => {
    const meal = newMeal();
    await call(alice, "POST", "", meal);
    expect((await call(alice, "DELETE", `/${meal.id}`)).status).toBe(200);
    expect((await call(alice, "DELETE", `/${meal.id}`)).status).toBe(404);

    const update = await call(alice, "PUT", `/${meal.id}`, content({ revision: 1 }));
    expect(update.status).toBe(409);
    const answer = (await update.json()) as object;
    expect(answer).toMatchObject({ code: "meal-changed", error: expect.stringContaining("删除") });
    expect(answer).not.toHaveProperty("meal");
    expect(storedRows()).toEqual([]);
  });

  it("asks for a new calculation when the preview came from other nutrition data", async () => {
    const meal = newMeal();
    await call(alice, "POST", "", meal);
    const before = storedRows();
    const unknownFood = { ...createUserAddedNutritionItem("米饭"), food_name: "旧名字" };
    for (const version of [
      { ...CURRENT_NUTRITION_VERSION, engine_version: 0 },
      { ...CURRENT_NUTRITION_VERSION, catalog_digest: "0".repeat(64) },
    ]) {
      const responses = [
        await call(alice, "POST", "", newMeal({ version, items: [unknownFood] })),
        await call(alice, "PUT", `/${meal.id}`, content({ version, revision: 1 })),
      ];
      for (const response of responses) {
        expect(response.status).toBe(409);
        expect(await response.json()).toMatchObject({ code: "nutrition-changed" });
      }
    }
    expect(storedRows()).toEqual(before);
  });

  it("keeps the values of meals saved with an older food catalog", async () => {
    await call(alice, "POST", "", newMeal());
    database().exec(`UPDATE meals SET nutrition_snapshot = json_set(
      nutrition_snapshot, '$.catalog_digest', '${"1".repeat(64)}', '$.nutrition.totals.kcal', 999)`);
    expect(await listed(alice)).toMatchObject([
      { snapshot: { catalog_digest: "1".repeat(64), nutrition: { totals: { kcal: 999 } } } },
    ]);
  });

  it("does not leak database errors", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    database().exec(
      "CREATE TRIGGER fail BEFORE INSERT ON meals BEGIN SELECT RAISE(ABORT, 'secret path'); END",
    );
    const response = await call(alice, "POST", "", newMeal());
    expect(response.status).toBe(500);
    expect(await response.text()).not.toContain("secret path");
    expect(log).toHaveBeenCalledOnce();
  });
});

describe("access", () => {
  it("keeps two accounts apart, even with the same meal id", async () => {
    const meal = newMeal();
    await call(alice, "POST", "", meal);
    const before = storedRows();

    expect(await listed(bob)).toEqual([]);
    const refused = await call(bob, "PUT", `/${meal.id}`, content({ revision: 1 }));
    expect(refused.status).toBe(409);
    expect(await refused.json()).not.toHaveProperty("meal");
    expect((await call(bob, "DELETE", `/${meal.id}`)).status).toBe(404);
    expect(storedRows()).toEqual(before);

    expect((await call(bob, "POST", "", { ...meal, raw_input: "Bob" })).status).toBe(201);
    expect(await listed(alice)).toMatchObject([{ raw_input: "半碗米饭" }]);
    expect(await listed(bob)).toMatchObject([{ raw_input: "Bob" }]);
  });

  async function statuses(options: CallOptions): Promise<number[]> {
    const [existing] = await listed(alice);
    const path: string = `/${String(existing.id)}`;
    const responses = [
      await call(alice, "GET", `?${DAY}`, undefined, options),
      await call(alice, "POST", "", newMeal(), options),
      await call(alice, "PUT", path, content({ raw_input: "改", revision: 1 }), options),
      await call(alice, "DELETE", path, undefined, options),
    ];
    return responses.map((response) => response.status);
  }

  it("refuses requests without a session, from another site or for another shown account", async () => {
    await call(alice, "POST", "", newMeal());
    const before = storedRows();

    expect(await statuses({ signedOut: true })).toEqual([401, 401, 401, 401]);
    expect(await statuses({ shownAccount: bob.user.id })).toEqual([409, 409, 409, 409]);
    for (const origin of [null, "null", "https://evil.example"]) {
      expect(await statuses({ origin })).toEqual([200, 403, 403, 403]);
    }
    expect(storedRows()).toEqual(before);
  });

  it.each(["", "?from=2026-12-23&to=2026-12-24", "?from=2026-12-23T00:00:00.000Z"])(
    "rejects an incomplete range: %s",
    async (query) => {
      expect((await call(alice, "GET", query)).status).toBe(400);
    },
  );

  it("is not available in the demo", async () => {
    vi.stubEnv("MEALNOTE_MODE", "demo");
    vi.stubEnv("MEALNOTE_DB_PATH", "");
    vi.stubEnv("MEALNOTE_ORIGIN", "");
    expect((await call(alice, "GET", `?${DAY}`)).status).toBe(404);
    expect((await call(alice, "POST", "", newMeal())).status).toBe(404);
  });
});
