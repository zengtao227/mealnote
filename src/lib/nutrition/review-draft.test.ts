import { describe, expect, it } from "vitest";
import {
  acknowledgeNutritionItem,
  createUserAddedNutritionItem,
  nutritionInputItemSchema,
} from "@/lib/nutrition/review";
import {
  calculationBlocker,
  createReviewDraftItem,
  editGramsText,
  parseGramsText,
  type ReviewDraftItem,
} from "@/lib/nutrition/review-draft";

function acknowledgedRice(): ReviewDraftItem {
  return createReviewDraftItem(acknowledgeNutritionItem(createUserAddedNutritionItem("米饭")));
}

describe("review draft weight input", () => {
  it.each([
    ["200", 200],
    ["1", 1],
    ["5000", 5000],
    ["100.5", 100.5],
    ["", undefined],
    ["  ", undefined],
    ["0", undefined],
    ["0.5", undefined],
    ["5001", undefined],
    ["-3", undefined],
    ["abc", undefined],
  ])("parses %j as %j", (text: string, expected: number | undefined) => {
    expect(parseGramsText(text)).toBe(expected);
  });

  it("becomes 200 when cleared and then typed as 200", () => {
    const cleared = editGramsText(acknowledgedRice(), "");
    expect(cleared.gramsText).toBe("");
    const typed = ["2", "20", "200"].reduce(editGramsText, cleared);
    expect(typed.gramsText).toBe("200");
    expect(typed.input.estimated_grams).toBe(200);
  });

  it("blocks calculation while the weight is invalid even though the last valid value remains", () => {
    const cleared = editGramsText(acknowledgedRice(), "");
    expect(calculationBlocker([acknowledgedRice()])).toBeUndefined();
    expect(calculationBlocker([cleared])).toBe("还有 1 项重量需要填写");
  });

  it("requires confirmation again after a real weight change", () => {
    const changed = editGramsText(acknowledgedRice(), "321");
    expect(calculationBlocker([changed])).toBe("还有 1 项待明确确认");
  });

  it("keeps a unique identity through edits, also for two entries of the same food", () => {
    const first = acknowledgedRice();
    const second = acknowledgedRice();
    expect(first.id).not.toBe(second.id);
    expect(editGramsText(first, "321").id).toBe(first.id);
  });

  it("blocks calculation of an empty meal", () => {
    expect(calculationBlocker([])).toBe("请先添加至少一项食物");
  });

  it("keeps the typed text out of the item sent to the strict API schema", () => {
    const { input } = editGramsText(acknowledgedRice(), "200");
    expect(nutritionInputItemSchema.safeParse(input).success).toBe(true);
  });
});
