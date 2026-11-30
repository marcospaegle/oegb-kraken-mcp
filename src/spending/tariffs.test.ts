import { describe, expect, it } from "vitest";
import { KrakenError } from "../client.js";
import { rate } from "./__fixtures__/synthetic/builders.js";
import { parseTariffCode, pickRate } from "./tariffs.js";

describe("parseTariffCode", () => {
  it.each([
    ["E-1R-VAR-22-11-01-C", { fuel: "electricity", registers: "single", productCode: "VAR-22-11-01", region: "C" }],
    ["E-2R-VAR-22-11-01-H", { fuel: "electricity", registers: "dual", productCode: "VAR-22-11-01", region: "H" }],
    ["E-FLAT2R-OE-FIX-12M-25-09-27-H", { fuel: "electricity", registers: "dual", productCode: "OE-FIX-12M-25-09-27", region: "H" }],
    ["G-1R-VAR-22-11-01-N", { fuel: "gas", registers: "single", productCode: "VAR-22-11-01", region: "N" }],
  ])("%s", (code, expected) => {
    expect(parseTariffCode(code)).toEqual(expected);
  });

  it("throws KrakenError on an unsupported code", () => {
    expect(() => parseTariffCode("E-4R-EV-23-01-01-C")).toThrow(KrakenError);
    expect(() => parseTariffCode("nonsense")).toThrow(/Unsupported tariff code "nonsense"/);
  });
});

describe("pickRate", () => {
  const rows = [
    rate(30, "2026-09-30T23:00:00Z", null, "DIRECT_DEBIT"),
    rate(32, "2026-09-30T23:00:00Z", null, "NON_DIRECT_DEBIT"),
    rate(25, "2026-06-30T23:00:00Z", "2026-09-30T23:00:00Z", "DIRECT_DEBIT"),
    rate(27, "2026-06-30T23:00:00Z", "2026-09-30T23:00:00Z", "NON_DIRECT_DEBIT"),
  ];

  it("picks by date and payment method", () => {
    expect(pickRate(rows, new Date("2026-08-01T00:00:00Z"), "DIRECT_DEBIT").valueExcVat).toBe(25);
    expect(pickRate(rows, new Date("2026-08-01T00:00:00Z"), "NON_DIRECT_DEBIT").valueExcVat).toBe(27);
  });

  it("treats valid_to as exclusive and an open valid_to as still in force", () => {
    expect(pickRate(rows, new Date("2026-09-30T22:59:59Z"), "DIRECT_DEBIT").valueExcVat).toBe(25);
    expect(pickRate(rows, new Date("2026-09-30T23:00:00Z"), "DIRECT_DEBIT").valueExcVat).toBe(30);
    expect(pickRate(rows, new Date("2030-01-01T00:00:00Z"), "NON_DIRECT_DEBIT").valueExcVat).toBe(32);
  });

  it("accepts rows with no payment method for either method", () => {
    const fixed = [rate(21.2575, "2026-03-31T00:00:00Z"), rate(24.5975, "2025-09-26T00:00:00Z", "2026-03-31T00:00:00Z")];
    expect(pickRate(fixed, new Date("2026-05-01T00:00:00Z"), "DIRECT_DEBIT").valueExcVat).toBe(21.2575);
    expect(pickRate(fixed, new Date("2026-01-01T00:00:00Z"), "NON_DIRECT_DEBIT").valueExcVat).toBe(24.5975);
  });

  it("throws when no row is in force", () => {
    expect(() => pickRate(rows, new Date("2020-01-01T00:00:00Z"), "DIRECT_DEBIT")).toThrow(KrakenError);
  });
});
