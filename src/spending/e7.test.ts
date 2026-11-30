import { describe, expect, it } from "vitest";
import { KrakenError } from "../client.js";
import { isNight, parseNightWindow } from "./e7.js";

describe("parseNightWindow", () => {
  it("parses 00:30-07:30", () => {
    expect(parseNightWindow("00:30-07:30")).toEqual({ startMin: 30, endMin: 450 });
  });
  it("parses a window across midnight", () => {
    expect(parseNightWindow("23:00-06:00")).toEqual({ startMin: 1380, endMin: 360 });
  });
  it("throws a KrakenError naming the env var on a bad value", () => {
    expect(() => parseNightWindow("7am-midnight")).toThrow(KrakenError);
    expect(() => parseNightWindow("7am-midnight")).toThrow(/OCTOPUS_E7_NIGHT/);
    expect(() => parseNightWindow("25:00-07:00")).toThrow(/OCTOPUS_E7_NIGHT/);
  });
});

describe("isNight", () => {
  const w = parseNightWindow("00:30-07:30");

  it("includes the start and excludes the end", () => {
    expect(isNight(new Date("2026-11-10T00:00:00Z"), w)).toBe(false);
    expect(isNight(new Date("2026-11-10T00:30:00Z"), w)).toBe(true);
    expect(isNight(new Date("2026-11-10T07:00:00Z"), w)).toBe(true);
    expect(isNight(new Date("2026-11-10T07:30:00Z"), w)).toBe(false);
  });

  it("uses GMT minutes on a BST date", () => {
    // 01:00 BST is 00:00 GMT: day. 01:30 BST is 00:30 GMT: night.
    expect(isNight(new Date("2026-07-01T01:00:00+01:00"), w)).toBe(false);
    expect(isNight(new Date("2026-07-01T01:30:00+01:00"), w)).toBe(true);
  });

  it("handles a window across midnight", () => {
    const late = parseNightWindow("23:00-06:00");
    expect(isNight(new Date("2026-11-10T23:30:00Z"), late)).toBe(true);
    expect(isNight(new Date("2026-11-10T05:30:00Z"), late)).toBe(true);
    expect(isNight(new Date("2026-11-10T06:00:00Z"), late)).toBe(false);
    expect(isNight(new Date("2026-11-10T22:30:00Z"), late)).toBe(false);
  });
});
