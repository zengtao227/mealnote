import { afterEach, describe, expect, it, vi } from "vitest";
import { dayRange, localDay, shiftDay } from "@/lib/storage/local-day";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("local days", () => {
  it.each([
    ["Asia/Shanghai", "2026-12-23", "2026-12-22T16:00:00.000Z", "2026-12-23T16:00:00.000Z"],
    ["Europe/Zurich", "2026-12-23", "2026-12-22T23:00:00.000Z", "2026-12-23T23:00:00.000Z"],
    ["Europe/Zurich", "2026-03-29", "2026-03-28T23:00:00.000Z", "2026-03-29T22:00:00.000Z"],
    ["Europe/Zurich", "2026-10-25", "2026-10-24T22:00:00.000Z", "2026-10-25T23:00:00.000Z"],
  ])("covers one calendar day in %s on %s", (zone, day, from, to) => {
    vi.stubEnv("TZ", zone);
    expect(dayRange(day)).toEqual({ from, to });
    expect(localDay(new Date(from))).toBe(day);
    expect(localDay(new Date(new Date(to).getTime() - 1))).toBe(day);
    expect(localDay(new Date(to))).toBe(shiftDay(day, 1));
  });

  it("moves across months and years", () => {
    expect(shiftDay("2026-12-31", 1)).toBe("2027-01-01");
    expect(shiftDay("2026-03-01", -1)).toBe("2026-02-28");
  });
});
