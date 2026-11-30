import { describe, expect, it } from "vitest";
import { vatRate } from "./vat.js";

describe("vatRate", () => {
  it("charges 5% on electricity up to the end of 30 Sep 2026 (London)", () => {
    expect(vatRate("electricity", new Date("2026-09-30T23:30:00+01:00"))).toBe(0.05);
  });
  it("charges 0% on electricity from 00:00 on 1 Oct 2026 (London)", () => {
    expect(vatRate("electricity", new Date("2026-10-01T00:00:00+01:00"))).toBe(0);
  });
  it("charges 5% on gas before and after the cut", () => {
    expect(vatRate("gas", new Date("2026-09-01T00:00:00Z"))).toBe(0.05);
    expect(vatRate("gas", new Date("2026-11-01T00:00:00Z"))).toBe(0.05);
  });
});
