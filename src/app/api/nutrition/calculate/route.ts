import type { NextResponse } from "next/server";
import { z, ZodError } from "zod";
import { readJsonBody } from "@/lib/http/read-json-body";
import { calculateNutrition, type NutritionResult } from "@/lib/nutrition/engine";
import { nutritionInputItemSchema, type NutritionInputItem } from "@/lib/nutrition/review";
import { mealErrorResponse } from "@/lib/server/meal-request";
import { CURRENT_NUTRITION_VERSION } from "@/lib/server/nutrition-version";
import { checkWriteAccess, privateJson } from "@/lib/server/request-access";

const calculationRequestSchema = z
  .object({ items: z.array(nutritionInputItemSchema).min(1).max(20) })
  .strict();

export async function POST(request: Request): Promise<NextResponse> {
  try {
    const access = checkWriteAccess(request);
    if (access.denied) {
      return access.denied;
    }
    const rawBody: unknown = await readJsonBody(request, 100_000);
    const input: { items: NutritionInputItem[] } = calculationRequestSchema.parse(rawBody);
    const nutrition: NutritionResult = calculateNutrition(input.items);
    return privateJson({ nutrition, version: CURRENT_NUTRITION_VERSION });
  } catch (error: unknown) {
    if (error instanceof ZodError) {
      return privateJson({ error: (error.issues[0]?.message ?? "确认数据结构不正确。").trim() }, 400);
    }
    return mealErrorResponse(error);
  }
}
