import { NextResponse } from "next/server";
import { deleteMeal, updateMeal } from "@/lib/server/meal-repository";
import {
  mealErrorResponse,
  readMealRequest,
  toMealContent,
  updateMealRequestSchema,
} from "@/lib/server/meal-request";
import { openAccount, privateJson } from "@/lib/server/request-access";

interface MealRouteContext {
  params: Promise<{ id: string }>;
}

export async function PUT(request: Request, context: MealRouteContext): Promise<NextResponse> {
  try {
    const account = openAccount(request);
    if (account instanceof NextResponse) {
      return account;
    }
    const { id } = await context.params;
    const input = await readMealRequest(request, updateMealRequestSchema);
    const result = updateMeal(
      account.database,
      account.ownerId,
      id,
      input.revision,
      toMealContent(input),
    );
    if (result.status === "conflict") {
      const error: string = result.current
        ? "没有覆盖：这一餐已经有更新的记录。"
        : "这一餐已在别处删除，没有更新。再点一次保存，会把现在的内容另记为一餐。";
      return privateJson({ error, code: "meal-changed", meal: result.current }, 409);
    }
    return privateJson({ meal: result.meal });
  } catch (error: unknown) {
    return mealErrorResponse(error);
  }
}

export async function DELETE(request: Request, context: MealRouteContext): Promise<NextResponse> {
  try {
    const account = openAccount(request);
    if (account instanceof NextResponse) {
      return account;
    }
    const { id } = await context.params;
    return deleteMeal(account.database, account.ownerId, id)
      ? privateJson({ ok: true })
      : privateJson({ error: "没有找到这一餐。", code: "meal-not-found" }, 404);
  } catch (error: unknown) {
    return mealErrorResponse(error);
  }
}
