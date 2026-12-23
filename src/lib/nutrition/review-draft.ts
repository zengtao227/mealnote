import { applyNutritionItemEdit, type NutritionInputItem } from "@/lib/nutrition/review";

const MIN_GRAMS: number = 1;
const MAX_GRAMS: number = 5000;

/** The typed weight stays beside the item so it can be empty while editing without becoming data. */
export interface ReviewDraftItem {
  /** Stable identity for rendering; the food name and position both change while reviewing. */
  id: string;
  input: NutritionInputItem;
  gramsText: string;
}

export function createReviewDraftItem(input: NutritionInputItem): ReviewDraftItem {
  return { id: crypto.randomUUID(), input, gramsText: String(input.estimated_grams) };
}

export function parseGramsText(text: string): number | undefined {
  if (text.trim() === "") {
    return undefined;
  }
  const grams: number = Number(text);
  return grams >= MIN_GRAMS && grams <= MAX_GRAMS ? grams : undefined;
}

export function editGramsText(draft: ReviewDraftItem, gramsText: string): ReviewDraftItem {
  const grams: number | undefined = parseGramsText(gramsText);
  return {
    ...draft,
    input:
      grams === undefined
        ? draft.input
        : applyNutritionItemEdit(draft.input, { estimated_grams: grams }),
    gramsText,
  };
}

/** Returns why nutrition cannot be calculated yet, or undefined when the review is complete. */
export function calculationBlocker(drafts: readonly ReviewDraftItem[]): string | undefined {
  if (drafts.length === 0) {
    return "请先添加至少一项食物";
  }
  const invalidGramsCount: number = drafts.filter(
    (draft: ReviewDraftItem) => parseGramsText(draft.gramsText) === undefined,
  ).length;
  if (invalidGramsCount > 0) {
    return `还有 ${invalidGramsCount} 项重量需要填写`;
  }
  const pendingCount: number = drafts.filter(
    ({ input }: ReviewDraftItem) => input.needs_confirmation && !input.confirmation_acknowledged,
  ).length;
  return pendingCount > 0 ? `还有 ${pendingCount} 项待明确确认` : undefined;
}
