import { createHash } from "node:crypto";
import { FOOD_PROFILES } from "@/lib/nutrition/food-database";

/** Increase whenever `calculateNutrition` returns different values for the same input. */
const NUTRITION_ENGINE_VERSION: number = 1;

export interface NutritionVersion {
  engine_version: number;
  catalog_digest: string;
}

export const CURRENT_NUTRITION_VERSION: NutritionVersion = {
  engine_version: NUTRITION_ENGINE_VERSION,
  catalog_digest: createHash("sha256").update(JSON.stringify(FOOD_PROFILES)).digest("hex"),
};
