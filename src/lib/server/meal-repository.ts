import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { inputSourceSchema } from "@/lib/ai/meal-analysis-schema";
import { transaction } from "@/lib/server/database";
import { canonicalIsoDateSchema, savedNutritionResultSchema } from "@/lib/storage/local-meal-storage";

/**
 * The only module that runs SQL on `meals`. SQLite has no row-level security, so every function
 * takes the owner from the authenticated session and every statement filters on it.
 */

const mealContentSchema = z
  .object({
    input_source: inputSourceSchema,
    raw_input: z.string().max(1000),
    snapshot: z
      .object({
        engine_version: z.number().int().positive(),
        catalog_digest: z.string().regex(/^[0-9a-f]{64}$/),
        nutrition: savedNutritionResultSchema,
      })
      .strict(),
  })
  .strict();

// Fixed-width UTC timestamps, so comparing them as text is comparing them in time.
export const instantSchema = canonicalIsoDateSchema.refine((value: string) => value.length === 24);

const newMealSchema = mealContentSchema
  .extend({ id: z.uuid(), eaten_at: instantSchema })
  .strict();

export type MealContent = z.infer<typeof mealContentSchema>;
export type NewMeal = z.infer<typeof newMealSchema>;
export type StoredMeal = NewMeal & { revision: number };

export type CreateMealResult =
  | { status: "created" | "already-saved"; meal: StoredMeal }
  | { status: "conflict"; current: StoredMeal };

export type UpdateMealResult =
  | { status: "updated"; meal: StoredMeal }
  | { status: "conflict"; current: StoredMeal | undefined };

interface MealRow {
  id: string;
  eaten_at: string;
  input_source: string;
  raw_input: string;
  nutrition_snapshot: string;
  revision: number;
}

const MEAL_COLUMNS: string = "id, eaten_at, input_source, raw_input, nutrition_snapshot, revision";

function toStoredMeal(row: MealRow): StoredMeal {
  const meal: NewMeal = newMealSchema.parse({
    id: row.id,
    eaten_at: row.eaten_at,
    input_source: row.input_source,
    raw_input: row.raw_input,
    snapshot: JSON.parse(row.nutrition_snapshot) as unknown,
  });
  return { ...meal, revision: row.revision };
}

function findMeal(database: DatabaseSync, ownerId: string, id: string): StoredMeal | undefined {
  const row = database
    .prepare(`SELECT ${MEAL_COLUMNS} FROM meals WHERE owner_id = ? AND id = ?`)
    .get(ownerId, id) as MealRow | undefined;
  return row && toStoredMeal(row);
}

function hasSameContent(current: StoredMeal, meal: MealContent): boolean {
  return (
    current.input_source === meal.input_source &&
    current.raw_input === meal.raw_input &&
    JSON.stringify(current.snapshot) === JSON.stringify(meal.snapshot)
  );
}

/** Never replaces an existing meal: a retry with the same content succeeds, anything else conflicts. */
export function createMeal(
  database: DatabaseSync,
  ownerId: string,
  input: NewMeal,
  now: Date = new Date(),
): CreateMealResult {
  const meal: NewMeal = newMealSchema.parse(input);
  const timestamp: string = now.toISOString();
  return transaction(database, (): CreateMealResult => {
    const current: StoredMeal | undefined = findMeal(database, ownerId, meal.id);
    if (current) {
      return current.eaten_at === meal.eaten_at && hasSameContent(current, meal)
        ? { status: "already-saved", meal: current }
        : { status: "conflict", current };
    }
    database
      .prepare(
        `INSERT INTO meals (owner_id, id, eaten_at, input_source, raw_input, nutrition_snapshot,
           revision, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)`,
      )
      .run(
        ownerId,
        meal.id,
        meal.eaten_at,
        meal.input_source,
        meal.raw_input,
        JSON.stringify(meal.snapshot),
        timestamp,
        timestamp,
      );
    return { status: "created", meal: { ...meal, revision: 1 } };
  });
}

/** Applies only to the revision the user was editing, and never brings back a removed meal. */
export function updateMeal(
  database: DatabaseSync,
  ownerId: string,
  id: string,
  revision: number,
  input: MealContent,
  now: Date = new Date(),
): UpdateMealResult {
  const content: MealContent = mealContentSchema.parse(input);
  return transaction(database, (): UpdateMealResult => {
    const row = database
      .prepare(
        `UPDATE meals SET input_source = ?, raw_input = ?, nutrition_snapshot = ?,
           revision = revision + 1, updated_at = ?
         WHERE owner_id = ? AND id = ? AND revision = ?
         RETURNING ${MEAL_COLUMNS}`,
      )
      .get(
        content.input_source,
        content.raw_input,
        JSON.stringify(content.snapshot),
        now.toISOString(),
        ownerId,
        id,
        revision,
      ) as MealRow | undefined;
    if (row) {
      return { status: "updated", meal: toStoredMeal(row) };
    }
    // The same content is already stored: a retry after the first response was lost.
    const current: StoredMeal | undefined = findMeal(database, ownerId, id);
    return current && hasSameContent(current, content)
      ? { status: "updated", meal: current }
      : { status: "conflict", current };
  });
}

/** Lists meals eaten in [from, to), oldest first. */
export function listMeals(
  database: DatabaseSync,
  ownerId: string,
  from: string,
  to: string,
): StoredMeal[] {
  const rows = database
    .prepare(
      `SELECT ${MEAL_COLUMNS} FROM meals
       WHERE owner_id = ? AND eaten_at >= ? AND eaten_at < ?
       ORDER BY eaten_at, id`,
    )
    .all(ownerId, instantSchema.parse(from), instantSchema.parse(to)) as unknown as MealRow[];
  return rows.map(toStoredMeal);
}

/** Returns false when this owner has no such meal. */
export function deleteMeal(database: DatabaseSync, ownerId: string, id: string): boolean {
  const result = database
    .prepare("DELETE FROM meals WHERE owner_id = ? AND id = ?")
    .run(ownerId, id);
  return Number(result.changes) === 1;
}
