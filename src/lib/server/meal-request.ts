import type { NextResponse } from "next/server";
import { z } from "zod";
import { inputSourceSchema } from "@/lib/ai/meal-analysis-schema";
import { readJsonBody, RequestBodyError } from "@/lib/http/read-json-body";
import { calculateNutrition, NutritionResolutionError } from "@/lib/nutrition/engine";
import { nutritionInputItemSchema, NutritionConfirmationError } from "@/lib/nutrition/review";
import { instantSchema, type MealContent } from "@/lib/server/meal-repository";
import { CURRENT_NUTRITION_VERSION } from "@/lib/server/nutrition-version";
import { privateJson } from "@/lib/server/request-access";

const MAX_REQUEST_BYTES: number = 100_000;

// Strict on purpose: nutrition values or an owner in the body are refused, not ignored.
const contentRequestSchema = z
  .object({
    input_source: inputSourceSchema,
    raw_input: z.string().max(1000),
    items: z.array(nutritionInputItemSchema).min(1).max(20),
    version: z.object({ engine_version: z.number(), catalog_digest: z.string() }).strict(),
  })
  .strict();

export const createMealRequestSchema = contentRequestSchema
  .extend({ id: z.uuid(), eaten_at: instantSchema })
  .strict();

export const updateMealRequestSchema = contentRequestSchema
  .extend({ revision: z.number().int().positive() })
  .strict();

class NutritionChangedError extends Error {}

/** Keeps bad requests apart from schema errors raised while reading stored data. */
export function parseRequest<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    throw new RequestBodyError("餐食请求格式不正确。");
  }
  return parsed.data;
}

export async function readMealRequest<T>(request: Request, schema: z.ZodType<T>): Promise<T> {
  return parseRequest(schema, await readJsonBody(request, MAX_REQUEST_BYTES));
}

/** Recalculates on the server; the client only says which version its preview came from. */
export function toMealContent(input: z.infer<typeof contentRequestSchema>): MealContent {
  // Before recalculating: a renamed food should ask for a new preview, not fail as unknown.
  if (
    input.version.engine_version !== CURRENT_NUTRITION_VERSION.engine_version ||
    input.version.catalog_digest !== CURRENT_NUTRITION_VERSION.catalog_digest
  ) {
    throw new NutritionChangedError();
  }
  return {
    input_source: input.input_source,
    raw_input: input.raw_input,
    snapshot: { ...CURRENT_NUTRITION_VERSION, nutrition: calculateNutrition(input.items) },
  };
}

export function mealErrorResponse(error: unknown): NextResponse {
  if (error instanceof NutritionChangedError) {
    return privateJson(
      { error: "营养数据刚更新过，请重新计算后再保存。", code: "nutrition-changed" },
      409,
    );
  }
  if (error instanceof RequestBodyError) {
    return privateJson({ error: error.message.trim() }, 400);
  }
  if (error instanceof NutritionConfirmationError || error instanceof NutritionResolutionError) {
    return privateJson({ error: error.message }, 422);
  }
  console.error("餐食请求失败：", error);
  return privateJson({ error: "服务器暂时出错，请稍后重试。" }, 500);
}
