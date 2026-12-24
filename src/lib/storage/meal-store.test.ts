import { afterEach, describe, expect, it, vi } from "vitest";
import { calculateNutrition } from "@/lib/nutrition/engine";
import { acknowledgeNutritionItem, createUserAddedNutritionItem } from "@/lib/nutrition/review";
import {
  mealsKeyForProfile,
  type LocalStorageLike,
  type SavedMeal,
} from "@/lib/storage/local-meal-storage";
import {
  createAccountMealStore,
  createLocalMealStore,
  type MealToSave,
} from "@/lib/storage/meal-store";

const item = acknowledgeNutritionItem(createUserAddedNutritionItem("米饭"));

function meal(id: string, createdAt: string): SavedMeal {
  return { id, created_at: createdAt, input_text: "米饭", nutrition: calculateNutrition([item]) };
}

function toSave(overrides: Partial<MealToSave> = {}): MealToSave {
  return {
    meal: meal("m", "2026-12-23T12:00:00.000Z"),
    saved: false,
    revision: undefined,
    input_source: "text",
    items: [item],
    version: { engine_version: 1, catalog_digest: "d" },
    ...overrides,
  };
}

function memoryStorage(initial: Record<string, string> = {}): LocalStorageLike {
  const values: Map<string, string> = new Map(Object.entries(initial));
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
    removeItem: (key: string) => void values.delete(key),
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("local meal store", () => {
  it("still reads records written before versioning, by local day", async () => {
    vi.stubEnv("TZ", "Asia/Shanghai");
    const legacy: string = JSON.stringify([
      meal("late", "2026-12-22T16:30:00.000Z"),
      meal("early", "2026-12-22T15:30:00.000Z"),
    ]);
    const store = createLocalMealStore(memoryStorage({ [mealsKeyForProfile("t")]: legacy }), "t");
    expect((await store.list("2026-12-23")).map(({ id }) => id)).toEqual(["late"]);
    expect((await store.list("2026-12-22")).map(({ id }) => id)).toEqual(["early"]);
  });

  it("tells a meal removed elsewhere from other failures", async () => {
    const store = createLocalMealStore(memoryStorage(), "t");
    await expect(store.save(toSave({ saved: true }))).rejects.toMatchObject({
      kind: "removed-elsewhere",
    });
    await store.save(toSave());
    await expect(store.save(toSave())).rejects.toMatchObject({ kind: "failed" });
  });
});

describe("account meal store", () => {
  function answer(status: number, body: object) {
    const fetchMock = vi.fn(async () => Response.json(body, { status }));
    vi.stubGlobal("fetch", fetchMock);
    return fetchMock;
  }

  it("creates without a revision, updates with one, and never sends nutrition values", async () => {
    const fetchMock = answer(200, { meal: { revision: 5 } });
    const store = createAccountMealStore("alice");
    expect(await store.save(toSave())).toEqual({ revision: 5 });
    await store.save(toSave({ saved: true, revision: 5 }));

    const calls = fetchMock.mock.calls as unknown as [string, RequestInit][];
    const bodies = calls.map(([, init]) => JSON.parse(String(init.body)) as object);
    expect(calls.map(([url, init]) => `${init.method} ${url}`)).toEqual([
      "POST /api/meals",
      "PUT /api/meals/m",
    ]);
    expect(calls[0][1].headers).toMatchObject({ "X-MealNote-Account": "alice" });
    expect(bodies[0]).not.toHaveProperty("revision");
    expect(bodies[1]).toHaveProperty("revision", 5);
    expect(JSON.stringify(bodies)).not.toContain("kcal");
  });

  it.each([
    [401, { code: "signed-out" }, "account"],
    [409, { code: "account-changed", user: { id: "bob" } }, "account"],
    [409, { code: "meal-exists", revision: 3 }, "already-exists"],
    [409, { code: "meal-changed", meal: { revision: 2 } }, "changed-elsewhere"],
    [409, { code: "meal-changed" }, "removed-elsewhere"],
    [409, { code: "nutrition-changed" }, "nutrition-changed"],
    [500, { error: "出错" }, "failed"],
  ])("maps %i %j to %s", async (status, body, kind) => {
    answer(status, body);
    await expect(createAccountMealStore("alice").save(toSave())).rejects.toMatchObject({
      kind,
      details: body,
    });
  });

  it("keeps a lost connection apart and accepts a meal that is already gone", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("offline")));
    await expect(createAccountMealStore("alice").list("2026-12-23")).rejects.toMatchObject({
      kind: "failed",
      message: expect.stringContaining("网络"),
    });
    answer(404, { code: "meal-not-found" });
    await expect(createAccountMealStore("alice").remove("m")).resolves.toBeUndefined();
    answer(500, {});
    await expect(createAccountMealStore("alice").remove("m")).rejects.toMatchObject({
      kind: "failed",
    });
  });
});
