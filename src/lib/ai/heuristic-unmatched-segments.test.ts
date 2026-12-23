import { describe, expect, it } from "vitest";
import { findUnmatchedSegments } from "@/lib/ai/heuristic-provider";

describe("findUnmatchedSegments", () => {
  it.each([
    ["半碗米饭，一个馒头", ["一个馒头"]],
    ["一个馒头、两根油条；一杯豆浆", ["一个馒头", "两根油条", "一杯豆浆"]],
    ["半碗米饭\n一个馒头", ["一个馒头"]],
    ["早餐饼，半碗米饭", ["早餐饼"]],
  ])("reports fragments without a food in %s", (text: string, expected: string[]) => {
    expect(findUnmatchedSegments(text)).toEqual(expected);
  });

  it.each([
    "午餐，半碗米饭",
    "今天中午吃了：半碗米饭",
    "番茄炒蛋，少油",
    "番茄炒蛋，大概吃了三分之一盘",
    "100.5克米饭",
    "米饭，100.5克",
    "半碗米饭。",
    "，，半碗米饭！！",
  ])("does not report meal words, portions or oil in %s", (text: string) => {
    expect(findUnmatchedSegments(text)).toEqual([]);
  });

  it("does not detect an unknown food joined to a known one", () => {
    expect(findUnmatchedSegments("米饭配馒头")).toEqual([]);
  });

  it("stays fast on the longest accepted input of repeated portion words", () => {
    const startedAt: number = performance.now();
    findUnmatchedSegments(`${"一两".repeat(499)}馍`);
    expect(performance.now() - startedAt).toBeLessThan(500);
  });
});
