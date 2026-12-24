import type { InputSource } from "@/lib/ai/meal-analysis-schema";
import { ACCOUNT_HEADER } from "@/lib/http/account-header";
import type { NutritionInputItem } from "@/lib/nutrition/review";
import { dayRange, localDay } from "@/lib/storage/local-day";
import {
  LocalPersistenceError,
  localPersistenceErrorMessage,
  readSavedMeals,
  removeMeal,
  saveMeal,
  type LocalStorageLike,
  type SavedMeal,
} from "@/lib/storage/local-meal-storage";

export interface AccountUser {
  id: string;
  display_name: string;
}

/** What the server says when the page and the session no longer belong together. */
export interface AccountProblem {
  code?: string;
  user?: AccountUser;
}

export interface NutritionVersion {
  engine_version: number;
  catalog_digest: string;
}

export interface MealToSave {
  meal: SavedMeal;
  saved: boolean;
  revision: number | undefined;
  input_source: InputSource;
  items: NutritionInputItem[];
  version: NutritionVersion | undefined;
}

export type MealStoreErrorKind =
  /** An earlier first save did arrive; saving again updates it. */
  | "already-exists"
  /** A newer version is stored, perhaps from an update whose answer was lost. The user decides. */
  | "changed-elsewhere"
  /** Saving again records a new one. */
  | "removed-elsewhere"
  | "nutrition-changed"
  | "account"
  | "failed";

interface AccountMeal {
  id: string;
  eaten_at: string;
  raw_input: string;
  snapshot: { nutrition: SavedMeal["nutrition"] };
  revision: number;
}

interface MealApiResponse extends AccountProblem {
  meal?: AccountMeal;
  meals?: AccountMeal[];
  revision?: number;
  error?: string;
}

export class MealStoreError extends Error {
  readonly kind: MealStoreErrorKind;
  readonly details: MealApiResponse;

  constructor(kind: MealStoreErrorKind, message: string, details: MealApiResponse = {}) {
    super(message);
    this.name = "MealStoreError";
    this.kind = kind;
    this.details = details;
  }
}

/** The page depends on these three operations only. Meals of a day come newest first. */
export interface MealStore {
  list(day: string): Promise<SavedMeal[]>;
  save(input: MealToSave): Promise<{ revision: number | undefined }>;
  remove(mealId: string): Promise<void>;
}

export function createLocalMealStore(storage: LocalStorageLike, profileName: string): MealStore {
  return {
    async list(day: string): Promise<SavedMeal[]> {
      try {
        return readSavedMeals(storage, profileName).filter(
          (meal: SavedMeal) => localDay(new Date(meal.created_at)) === day,
        );
      } catch (error: unknown) {
        throw new MealStoreError("failed", localPersistenceErrorMessage(error));
      }
    },
    async save({ meal, saved }: MealToSave): Promise<{ revision: undefined }> {
      try {
        saveMeal(storage, profileName, meal, saved ? "update" : "create");
        return { revision: undefined };
      } catch (error: unknown) {
        const removedElsewhere: boolean =
          saved && error instanceof LocalPersistenceError && error.code === "conflict";
        throw new MealStoreError(
          removedElsewhere ? "removed-elsewhere" : "failed",
          localPersistenceErrorMessage(error),
        );
      }
    },
    async remove(mealId: string): Promise<void> {
      try {
        removeMeal(storage, profileName, mealId);
      } catch (error: unknown) {
        throw new MealStoreError(
          "failed",
          error instanceof LocalPersistenceError && error.code === "write-failed"
            ? "删除失败，这一餐仍然保留。请检查浏览器存储权限后重试。"
            : localPersistenceErrorMessage(error),
        );
      }
    },
  };
}

const ERROR_KINDS: Readonly<Record<string, MealStoreErrorKind>> = {
  "signed-out": "account",
  "account-changed": "account",
  "meal-exists": "already-exists",
  "meal-changed": "removed-elsewhere",
  "nutrition-changed": "nutrition-changed",
};

/** `accountId` is the account the page shows; the server refuses it when the session differs. */
export function createAccountMealStore(accountId: string): MealStore {
  async function send(
    method: string,
    path: string,
    failure: string,
    body?: object,
  ): Promise<MealApiResponse> {
    let response: Response;
    let answer: MealApiResponse;
    try {
      response = await fetch(`/api/meals${path}`, {
        method,
        headers: { "Content-Type": "application/json", [ACCOUNT_HEADER]: accountId },
        body: body && JSON.stringify(body),
      });
      answer = (await response.json()) as MealApiResponse;
    } catch {
      throw new MealStoreError("failed", `${failure}请检查网络后重试。`);
    }
    if (!response.ok) {
      const kind: MealStoreErrorKind | undefined = ERROR_KINDS[answer.code ?? ""];
      throw new MealStoreError(
        kind === "removed-elsewhere" && answer.meal ? "changed-elsewhere" : kind ?? "failed",
        kind ? answer.error ?? failure : `${failure}${answer.error ?? ""}`,
        answer,
      );
    }
    return answer;
  }

  return {
    async list(day: string): Promise<SavedMeal[]> {
      const query: string = new URLSearchParams(dayRange(day)).toString();
      const { meals = [] } = await send("GET", `?${query}`, "没有读到记录。");
      return meals
        .map((meal: AccountMeal) => ({
          id: meal.id,
          created_at: meal.eaten_at,
          input_text: meal.raw_input,
          nutrition: meal.snapshot.nutrition,
        }))
        .reverse();
    },
    async save(input: MealToSave): Promise<{ revision: number | undefined }> {
      const failure: string = "保存失败，本餐内容仍保留。";
      const content = {
        input_source: input.input_source,
        raw_input: input.meal.input_text,
        items: input.items,
        version: input.version,
      };
      const { meal } = input.saved
        ? await send("PUT", `/${input.meal.id}`, failure, { ...content, revision: input.revision })
        : await send("POST", "", failure, {
            ...content,
            id: input.meal.id,
            eaten_at: input.meal.created_at,
          });
      return { revision: meal?.revision };
    },
    async remove(mealId: string): Promise<void> {
      try {
        await send("DELETE", `/${mealId}`, "删除失败，这一餐仍然保留。");
      } catch (error: unknown) {
        // Already gone, for example because the first answer was lost: that is what was asked for.
        if (!(error instanceof MealStoreError && error.details.code === "meal-not-found")) {
          throw error;
        }
      }
    },
  };
}
