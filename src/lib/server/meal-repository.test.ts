import type { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { calculateNutrition } from "@/lib/nutrition/engine";
import { acknowledgeNutritionItem, createUserAddedNutritionItem } from "@/lib/nutrition/review";
import { openDatabase } from "@/lib/server/database";
import {
  createMeal,
  deleteMeal,
  listMeals,
  updateMeal,
  type MealContent,
  type NewMeal,
} from "@/lib/server/meal-repository";

const ALICE: string = "user-alice";
const BOB: string = "user-bob";
const MEAL_ID: string = "3f0c2a52-7f0e-4c52-9a39-0d3c0a8f1b11";
const OTHER_ID: string = "8d1b7f0a-2f4b-4f0e-8a55-5a7d9e6c2c22";
const DAY_START: string = "2026-12-23T00:00:00.000Z";
const DAY_END: string = "2026-12-24T00:00:00.000Z";

function content(rawInput: string, ...foods: string[]): MealContent {
  return {
    input_source: "text",
    raw_input: rawInput,
    snapshot: {
      engine_version: 1,
      catalog_digest: "a".repeat(64),
      nutrition: calculateNutrition(
        foods.map((food: string) => acknowledgeNutritionItem(createUserAddedNutritionItem(food))),
      ),
    },
  };
}

function newMeal(overrides: Partial<NewMeal> = {}): NewMeal {
  return {
    id: MEAL_ID,
    eaten_at: "2026-12-23T12:00:00.000Z",
    ...content("一碗米饭", "米饭"),
    ...overrides,
  };
}

let database: DatabaseSync;

/** Every stored byte, so "unchanged" covers revision and timestamps as well. */
function rowsOf(ownerId: string): unknown[] {
  return database.prepare("SELECT * FROM meals WHERE owner_id = ? ORDER BY id").all(ownerId);
}

beforeEach(() => {
  database = openDatabase(":memory:");
  for (const id of [ALICE, BOB]) {
    database.prepare("INSERT INTO users (id, display_name, created_at) VALUES (?, ?, ?)").run(id, id, DAY_START);
  }
});

afterEach(() => {
  database.close();
});

describe("isolation between two users", () => {
  it("does not let another user read, update or delete a meal", () => {
    createMeal(database, ALICE, newMeal());
    const before = rowsOf(ALICE);

    expect(listMeals(database, BOB, DAY_START, DAY_END)).toEqual([]);
    expect(updateMeal(database, BOB, MEAL_ID, 1, content("偷改", "饺子"))).toEqual({
      status: "conflict",
      current: undefined,
    });
    expect(deleteMeal(database, BOB, MEAL_ID)).toBe(false);
    expect(rowsOf(ALICE)).toEqual(before);
  });

  it("keeps two users apart even when they use the same meal id", () => {
    createMeal(database, ALICE, newMeal());
    const before = rowsOf(ALICE);

    expect(createMeal(database, BOB, newMeal(content("饺子", "饺子"))).status).toBe("created");
    expect(updateMeal(database, BOB, MEAL_ID, 1, content("汤面", "汤面")).status).toBe("updated");
    expect(rowsOf(ALICE)).toEqual(before);
    expect(deleteMeal(database, BOB, MEAL_ID)).toBe(true);
    expect(rowsOf(ALICE)).toEqual(before);
  });

  it("does not store a meal for an unknown owner", () => {
    expect(() => createMeal(database, "nobody", newMeal())).toThrow(/FOREIGN KEY constraint failed/);
    expect(rowsOf("nobody")).toEqual([]);
  });
});

describe("createMeal", () => {
  it("returns the first result when the same request is retried", () => {
    const first = createMeal(database, ALICE, newMeal());
    const before = rowsOf(ALICE);
    const retry = createMeal(database, ALICE, newMeal());

    expect(first).toMatchObject({ status: "created", meal: { revision: 1 } });
    expect(retry).toMatchObject({ status: "already-saved", meal: { revision: 1 } });
    expect(rowsOf(ALICE)).toEqual(before);
  });

  it("conflicts instead of replacing when the content differs", () => {
    createMeal(database, ALICE, newMeal());
    const before = rowsOf(ALICE);
    const result = createMeal(database, ALICE, newMeal(content("改过", "饺子")));

    expect(result).toMatchObject({ status: "conflict", current: { raw_input: "一碗米饭" } });
    expect(rowsOf(ALICE)).toEqual(before);
  });

  it("does not let a delayed first save overwrite a later update", () => {
    createMeal(database, ALICE, newMeal());
    updateMeal(database, ALICE, MEAL_ID, 1, content("两碗米饭", "米饭", "米饭"));
    const before = rowsOf(ALICE);

    expect(createMeal(database, ALICE, newMeal()).status).toBe("conflict");
    expect(rowsOf(ALICE)).toEqual(before);
  });

  it("rejects a meal without items and stores nothing", () => {
    const meal = newMeal();
    const empty: NewMeal = {
      ...meal,
      snapshot: { ...meal.snapshot, nutrition: { ...meal.snapshot.nutrition, items: [] } },
    };
    expect(() => createMeal(database, ALICE, empty)).toThrow(/items/);
    expect(rowsOf(ALICE)).toEqual([]);
  });
});

describe("updateMeal", () => {
  it("replaces the content and increases the revision", () => {
    createMeal(database, ALICE, newMeal());
    const next = content("饺子", "饺子");

    expect(updateMeal(database, ALICE, MEAL_ID, 1, next)).toEqual({
      status: "updated",
      meal: { ...newMeal(), ...next, revision: 2 },
    });
    expect(listMeals(database, ALICE, DAY_START, DAY_END)).toHaveLength(1);
  });

  it("rejects an update based on an older revision and reports the current meal", () => {
    createMeal(database, ALICE, newMeal());
    updateMeal(database, ALICE, MEAL_ID, 1, content("新内容", "饺子"));
    const before = rowsOf(ALICE);

    expect(updateMeal(database, ALICE, MEAL_ID, 1, content("旧内容", "米饭"))).toMatchObject({
      status: "conflict",
      current: { raw_input: "新内容", revision: 2 },
    });
    expect(rowsOf(ALICE)).toEqual(before);
  });

  it("treats a retry of an update that already arrived as success", () => {
    createMeal(database, ALICE, newMeal());
    const next = content("饺子", "饺子");
    updateMeal(database, ALICE, MEAL_ID, 1, next);
    const before = rowsOf(ALICE);

    expect(updateMeal(database, ALICE, MEAL_ID, 1, next)).toMatchObject({
      status: "updated",
      meal: { raw_input: "饺子", revision: 2 },
    });
    expect(rowsOf(ALICE)).toEqual(before);
  });

  it("does not bring back a deleted meal", () => {
    createMeal(database, ALICE, newMeal());
    deleteMeal(database, ALICE, MEAL_ID);

    expect(updateMeal(database, ALICE, MEAL_ID, 1, content("复活", "米饭"))).toEqual({
      status: "conflict",
      current: undefined,
    });
    expect(rowsOf(ALICE)).toEqual([]);
  });

  it("keeps the old meal complete when the write fails", () => {
    createMeal(database, ALICE, newMeal());
    const before = rowsOf(ALICE);
    database.exec(
      "CREATE TRIGGER fail_update AFTER UPDATE ON meals BEGIN SELECT RAISE(ABORT, 'disk trouble'); END",
    );

    expect(() => updateMeal(database, ALICE, MEAL_ID, 1, content("新", "饺子"))).toThrow(
      /disk trouble/,
    );
    expect(database.isTransaction).toBe(false);
    expect(rowsOf(ALICE)).toEqual(before);
  });
});

describe("listMeals and deleteMeal", () => {
  it("includes the start and excludes the end of the range, oldest first", () => {
    const at = (id: string, eatenAt: string): void => {
      createMeal(database, ALICE, newMeal({ id, eaten_at: eatenAt }));
    };
    at("11111111-1111-4111-8111-111111111111", "2026-12-23T23:59:59.999Z");
    at("22222222-2222-4222-8222-222222222222", DAY_START);
    at("33333333-3333-4333-8333-333333333333", DAY_END);
    at("44444444-4444-4444-8444-444444444444", "2026-12-22T23:59:59.999Z");

    expect(listMeals(database, ALICE, DAY_START, DAY_END).map((meal) => meal.eaten_at)).toEqual([
      DAY_START,
      "2026-12-23T23:59:59.999Z",
    ]);
  });

  it("deletes only the requested meal and reports a missing one", () => {
    createMeal(database, ALICE, newMeal());
    createMeal(database, ALICE, newMeal({ id: OTHER_ID }));

    expect(deleteMeal(database, ALICE, MEAL_ID)).toBe(true);
    expect(deleteMeal(database, ALICE, MEAL_ID)).toBe(false);
    expect(listMeals(database, ALICE, DAY_START, DAY_END).map((meal) => meal.id)).toEqual([OTHER_ID]);
  });

  it("refuses to return a damaged snapshot", () => {
    createMeal(database, ALICE, newMeal());
    database.exec(
      "UPDATE meals SET nutrition_snapshot = json_set(nutrition_snapshot, '$.nutrition.totals.kcal', -1)",
    );
    expect(() => listMeals(database, ALICE, DAY_START, DAY_END)).toThrow(/kcal/);
  });
});
