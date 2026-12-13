import { describe, expect, test } from "bun:test";
import { shouldOpenHomeView } from "../src/platform/home_routing.js";
import {
  computeReadingSummary,
  localDateKey,
} from "../src/platform/reading_stats_logic.js";

describe("Home view routing", () => {
  test("explicit ?home=1 or ?picker=1 always opens Home", () => {
    expect(
      shouldOpenHomeView({
        search: "?home=1",
        isExtension: true,
        hasPending: true,
        hasIntendedUrl: true,
        newtabBehavior: "resume",
      }),
    ).toBe(true);
    expect(
      shouldOpenHomeView({
        search: "?picker=1",
        isExtension: true,
        hasPending: false,
        hasIntendedUrl: false,
        newtabBehavior: "resume",
      }),
    ).toBe(true);
  });

  test("pending file handoff or explicit URL opens the reader directly", () => {
    expect(
      shouldOpenHomeView({
        search: "",
        isExtension: true,
        hasPending: true,
        hasIntendedUrl: false,
        newtabBehavior: "home",
      }),
    ).toBe(false);
    expect(
      shouldOpenHomeView({
        search: "?url=https://example.com/paper.pdf",
        isExtension: true,
        hasPending: false,
        hasIntendedUrl: true,
        newtabBehavior: "home",
      }),
    ).toBe(false);
  });

  test("bare extension new tab follows newtab_behavior preference", () => {
    expect(
      shouldOpenHomeView({
        search: "",
        isExtension: true,
        hasPending: false,
        hasIntendedUrl: false,
        newtabBehavior: "home",
      }),
    ).toBe(true);
    expect(
      shouldOpenHomeView({
        search: "",
        isExtension: true,
        hasPending: false,
        hasIntendedUrl: false,
        newtabBehavior: "resume",
      }),
    ).toBe(false);
  });
});

describe("Reading momentum summary & streak calculation", () => {
  test("returns zeros when no reading stats exist", () => {
    expect(computeReadingSummary([], "2026-12-13", 2)).toEqual({
      todayMinutes: 0,
      streakDays: 0,
      inProgressCount: 2,
    });
  });

  test("counts consecutive days ending today and requires >= 60s per day", () => {
    const summary = computeReadingSummary(
      [
        { date: "2026-12-10", activeSeconds: 30, documentIds: ["a"] }, // below 60s breaks earlier streak
        { date: "2026-12-11", activeSeconds: 120, documentIds: ["a"] },
        { date: "2026-12-12", activeSeconds: 600, documentIds: ["a"] },
        { date: "2026-12-13", activeSeconds: 950, documentIds: ["a", "b"] },
      ],
      "2026-12-13",
      3,
    );
    expect(summary).toEqual({
      todayMinutes: 15,
      streakDays: 3,
      inProgressCount: 3,
    });
  });

  test("keeps streak alive in the morning when yesterday qualified even if today is 0m", () => {
    const summary = computeReadingSummary(
      [
        { date: "2026-12-11", activeSeconds: 300, documentIds: ["a"] },
        { date: "2026-12-12", activeSeconds: 420, documentIds: ["a"] },
      ],
      "2026-12-13",
      1,
    );
    expect(summary).toEqual({
      todayMinutes: 0,
      streakDays: 2,
      inProgressCount: 1,
    });
  });

  test("resets streak after a 2-day gap", () => {
    const summary = computeReadingSummary(
      [{ date: "2026-12-10", activeSeconds: 500, documentIds: ["a"] }],
      "2026-12-13",
      0,
    );
    expect(summary.streakDays).toBe(0);
  });

  test("formats localDateKey as YYYY-MM-DD", () => {
    expect(localDateKey(new Date(2026, 0, 5))).toBe("2026-01-05");
  });
});
