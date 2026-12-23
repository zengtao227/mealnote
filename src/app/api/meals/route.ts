import { NextResponse } from "next/server";
import { createMeal, instantSchema, listMeals } from "@/lib/server/meal-repository";
import {
  createMealRequestSchema,
  mealErrorResponse,
  parseRequest,
  readMealRequest,
  toMealContent,
} from "@/lib/server/meal-request";
import { openAccount, privateJson } from "@/lib/server/request-access";

export async function GET(request: Request): Promise<NextResponse> {
  try {
    const account = openAccount(request);
    if (account instanceof NextResponse) {
      return account;
    }
    const query: URLSearchParams = new URL(request.url).searchParams;
    const from: string = parseRequest(instantSchema, query.get("from"));
    const to: string = parseRequest(instantSchema, query.get("to"));
    return privateJson({ meals: listMeals(account.database, account.ownerId, from, to) });
  } catch (error: unknown) {
    return mealErrorResponse(error);
  }
}

export async function POST(request: Request): Promise<NextResponse> {
  try {
    const account = openAccount(request);
    if (account instanceof NextResponse) {
      return account;
    }
    const input = await readMealRequest(request, createMealRequestSchema);
    const result = createMeal(account.database, account.ownerId, {
      id: input.id,
      eaten_at: input.eaten_at,
      ...toMealContent(input),
    });
    if (result.status === "conflict") {
      return privateJson(
        {
          error: "这一餐之前已经保存成功，内容和现在不同。再点一次，就用现在的内容更新它。",
          code: "meal-exists",
          revision: result.current.revision,
        },
        409,
      );
    }
    return privateJson({ meal: result.meal }, result.status === "created" ? 201 : 200);
  } catch (error: unknown) {
    return mealErrorResponse(error);
  }
}
