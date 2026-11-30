import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { KrakenError } from "../client.js";
import { getSpending, parseGasCalorificValue, parseGasUnit } from "./index.js";

describe("parseGasCalorificValue", () => {
  it("defaults to 39.5 and reads a number", () => {
    expect(parseGasCalorificValue(undefined)).toBe(39.5);
    expect(parseGasCalorificValue(" ")).toBe(39.5);
    expect(parseGasCalorificValue("38.7")).toBe(38.7);
  });

  it.each(["abc", "0", "11.1", "-39.5"])("rejects %s, naming the variable", (v) => {
    expect(() => parseGasCalorificValue(v)).toThrow(KrakenError);
    expect(() => parseGasCalorificValue(v)).toThrow(/OCTOPUS_GAS_CALORIFIC_VALUE/);
  });
});

describe("parseGasUnit", () => {
  it("defaults to m3 and accepts m3 or kWh in any case", () => {
    expect(parseGasUnit(undefined)).toBe("m3");
    expect(parseGasUnit("M3")).toBe("m3");
    expect(parseGasUnit("m³")).toBe("m3");
    expect(parseGasUnit("kwh")).toBe("kWh");
  });

  it("rejects litres, naming the variable", () => {
    expect(() => parseGasUnit("litres")).toThrow(KrakenError);
    expect(() => parseGasUnit("litres")).toThrow(/OCTOPUS_GAS_UNIT/);
  });
});

describe("getSpending env checks", () => {
  const args = { period_from: "2026-11-02T00:00:00Z", period_to: "2026-11-03T00:00:00Z", account_number: "A-TEST" };
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it.each([
    ["OCTOPUS_GAS_CALORIFIC_VALUE", "abc"],
    ["OCTOPUS_GAS_UNIT", "litres"],
  ])("throws naming %s=%s before calling the API", async (name, value) => {
    vi.stubEnv(name, value);
    await expect(getSpending(args)).rejects.toThrow(new RegExp(name));
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
