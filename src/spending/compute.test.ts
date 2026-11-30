import { describe, expect, it } from "vitest";
import { KrakenError } from "../client.js";
import { config, dual, gas, halfHours, single } from "./__fixtures__/synthetic/builders.js";
import { computeSpending, roundUsageWh, type SpendingInputs } from "./compute.js";

const elec = (periodFrom: string, periodTo: string, fuel: SpendingInputs["fuels"]["electricity"]): SpendingInputs => ({
  periodFrom: new Date(periodFrom),
  periodTo: new Date(periodTo),
  fuels: { electricity: fuel },
});

// 2 Nov 2026 is a Monday in GMT, after the electricity VAT cut (0%), so pence are easy to check.
const DAY_FROM = "2026-11-02T00:00:00Z";
const DAY_TO = "2026-11-03T00:00:00Z";

describe("roundUsageWh", () => {
  it("rounds half-hours to 0.01 kWh, ties to even", () => {
    expect(roundUsageWh(0.015)).toBe(20);
    expect(roundUsageWh(0.025)).toBe(20);
    expect(roundUsageWh(0.035)).toBe(40);
    expect(roundUsageWh(0.078)).toBe(80);
    expect(roundUsageWh(1.234)).toBe(1230);
  });
});

describe("computeSpending", () => {
  it("prices a day: energy + one standing charge", () => {
    const r = computeSpending(
      elec(DAY_FROM, DAY_TO, {
        intervals: halfHours(DAY_FROM, DAY_TO, 0.5),
        agreements: [single({ from: "2026-01-01T00:00:00Z", unit: 20, standing: 50 })],
      }),
      config,
    );
    expect(r.totals.electricity).toEqual({ kwh: 24, energy: 4.8, standing: 0.5, total: 5.3 });
    expect(r.totals.total).toBe(5.3);
    expect(r.periods).toHaveLength(1);
    expect(r.periods[0]).toMatchObject({ start: "2026-11-02T00:00:00Z", end: "2026-11-03T00:00:00Z", total: 5.3 });
    expect(r.coverage.electricity).toEqual({
      requested_to: "2026-11-03T00:00:00Z",
      costed_to: "2026-11-03T00:00:00Z",
      missing_half_hours: 0,
    });
    expect(r.assumptions.join(" ")).toContain("Direct Debit");
  });

  it("gives the same result for shuffled input", () => {
    const intervals = halfHours(DAY_FROM, DAY_TO, (t) => (t.getUTCHours() + 1) / 10);
    const agreements = [single({ from: "2026-01-01T00:00:00Z", unit: 20, standing: 50 })];
    const ordered = computeSpending(elec(DAY_FROM, DAY_TO, { intervals, agreements }), config);
    const shuffled = [...intervals].sort((a, b) => ((a.start.getTime() * 7919) % 97) - ((b.start.getTime() * 7919) % 97));
    expect(computeSpending(elec(DAY_FROM, DAY_TO, { intervals: shuffled, agreements }), config)).toEqual(ordered);
  });

  it("drops the touching row the API returns at period_to", () => {
    const intervals = [...halfHours(DAY_FROM, DAY_TO, 0.5), { start: new Date(DAY_TO), kwhOrM3: 100 }];
    const r = computeSpending(
      elec(DAY_FROM, DAY_TO, { intervals, agreements: [single({ from: "2026-01-01T00:00:00Z", unit: 20, standing: 50 })] }),
      config,
    );
    expect(r.totals.electricity?.kwh).toBe(24);
    expect(r.coverage.electricity?.costed_to).toBe("2026-11-03T00:00:00Z");
  });

  it("skips a zero-length agreement", () => {
    const r = computeSpending(
      elec(DAY_FROM, DAY_TO, {
        intervals: halfHours(DAY_FROM, DAY_TO, 0.5),
        agreements: [
          single({ from: DAY_FROM, to: DAY_FROM, unit: 1000, standing: 1000, tariffCode: "E-1R-ZERO-C" }),
          single({ from: DAY_FROM, unit: 20, standing: 50 }),
        ],
      }),
      config,
    );
    expect(r.totals.electricity?.total).toBe(5.3);
    expect(r.assumptions.join(" ")).not.toContain("E-1R-ZERO-C");
  });

  it("switches tariff mid-period", () => {
    const noon = "2026-11-02T12:00:00Z";
    const r = computeSpending(
      elec(DAY_FROM, DAY_TO, {
        intervals: halfHours(DAY_FROM, DAY_TO, 0.5),
        agreements: [
          single({ from: "2026-01-01T00:00:00Z", to: noon, unit: 10, standing: 50 }),
          single({ from: noon, unit: 20, standing: 90 }),
        ],
      }),
      config,
    );
    // 12 kWh × 10p + 12 kWh × 20p; standing from the agreement in force at local midnight.
    expect(r.totals.electricity).toEqual({ kwh: 24, energy: 3.6, standing: 0.5, total: 4.1 });
  });

  it("splits Economy 7 usage into night and day rates", () => {
    const r = computeSpending(
      elec(DAY_FROM, DAY_TO, {
        intervals: halfHours(DAY_FROM, DAY_TO, 1),
        agreements: [dual({ from: "2026-01-01T00:00:00Z", day: 30, night: 10, standing: 0 })],
      }),
      config,
    );
    // 14 night half-hours (00:30–07:30 GMT) at 10p, 34 day half-hours at 30p.
    expect(r.totals.electricity?.energy).toBe(11.6);
    expect(r.assumptions.join(" ")).toContain("00:30-07:30 GMT");
  });

  it("applies 5% VAT to electricity before 1 Oct 2026", () => {
    const from = "2026-09-29T23:00:00Z"; // 30 Sep local midnight (BST)
    const to = "2026-09-30T23:00:00Z";
    const r = computeSpending(
      elec(from, to, { intervals: halfHours(from, to, 0.5), agreements: [single({ from: "2026-01-01T00:00:00Z", unit: 20, standing: 40 })] }),
      config,
    );
    expect(r.totals.electricity).toEqual({ kwh: 24, energy: 5.04, standing: 0.42, total: 5.46 });
  });

  it.each([
    ["23 h day (clocks forward)", "2026-03-29T00:00:00Z", "2026-03-29T23:00:00Z", 46],
    ["25 h day (clocks back)", "2026-10-24T23:00:00Z", "2026-10-26T00:00:00Z", 50],
  ])("charges one standing charge for a %s", (_, from, to, slots) => {
    const r = computeSpending(
      elec(from, to, { intervals: halfHours(from, to, 0.1), agreements: [single({ from: "2026-01-01T00:00:00Z", unit: 0, standing: 100 })] }),
      config,
    );
    expect(r.periods).toHaveLength(1);
    expect(r.totals.electricity?.standing).toBe(from.startsWith("2026-03") ? 1.05 : 1);
    expect(r.totals.electricity?.kwh).toBeCloseTo(slots * 0.1, 6);
    expect(r.coverage.electricity?.missing_half_hours).toBe(0);
  });

  it("clips coverage at the last full day and counts a missing slot", () => {
    const from = "2026-11-02T00:00:00Z";
    const to = "2026-11-05T00:00:00Z";
    const intervals = halfHours(from, "2026-11-04T12:00:00Z", 0.5).filter((i) => i.start.toISOString() !== "2026-11-02T01:30:00.000Z");
    const r = computeSpending(
      elec(from, to, { intervals, agreements: [single({ from: "2026-01-01T00:00:00Z", unit: 20, standing: 50 })] }),
      config,
    );
    expect(r.coverage.electricity).toEqual({
      requested_to: "2026-11-05T00:00:00Z",
      costed_to: "2026-11-04T00:00:00Z",
      missing_half_hours: 1,
    });
    expect(r.periods.map((p) => p.start)).toEqual(["2026-11-02T00:00:00Z", "2026-11-03T00:00:00Z"]);
    expect(r.totals.electricity?.kwh).toBe(47.5);
    expect(r.totals.electricity?.standing).toBe(1);
  });

  it("starts week buckets on Monday, clipped to the period", () => {
    const from = "2026-11-01T00:00:00Z"; // Sunday
    const to = "2026-11-10T00:00:00Z";
    const r = computeSpending(
      elec(from, to, { intervals: halfHours(from, to, 0.5), agreements: [single({ from: "2026-01-01T00:00:00Z", unit: 20, standing: 50 })] }),
      { ...config, groupBy: "week" },
    );
    expect(r.periods.map((p) => [p.start, p.end])).toEqual([
      ["2026-11-01T00:00:00Z", "2026-11-02T00:00:00Z"],
      ["2026-11-02T00:00:00Z", "2026-11-09T00:00:00Z"],
      ["2026-11-09T00:00:00Z", "2026-11-10T00:00:00Z"],
    ]);
    expect(r.periods[1].electricity?.standing).toBe(3.5);
  });

  it("labels month buckets in local time across BST", () => {
    const from = "2026-09-30T23:00:00Z"; // 1 Oct local midnight
    const to = "2026-11-02T00:00:00Z";
    const r = computeSpending(
      elec(from, to, { intervals: halfHours(from, to, 0.1), agreements: [single({ from: "2026-01-01T00:00:00Z", unit: 10, standing: 10 })] }),
      { ...config, groupBy: "month" },
    );
    expect(r.periods.map((p) => [p.start, p.end])).toEqual([
      ["2026-10-01T00:00:00+01:00", "2026-11-01T00:00:00Z"],
      ["2026-11-01T00:00:00Z", "2026-11-02T00:00:00Z"],
    ]);
  });

  it("errors when a fuel has no data in the period", () => {
    expect(() =>
      computeSpending(elec(DAY_FROM, DAY_TO, { intervals: [], agreements: [single({ from: DAY_FROM, unit: 20, standing: 50 })] }), config),
    ).toThrow(KrakenError);
  });
});

describe("computeSpending: gas", () => {
  const gasOnly = (fuel: SpendingInputs["fuels"]["gas"]): SpendingInputs => ({
    periodFrom: new Date(DAY_FROM),
    periodTo: new Date(DAY_TO),
    fuels: { gas: fuel },
  });
  // One reading per day keeps the conversion easy to check; the rest of the day reads zero.
  const oneReading = (value: number) => halfHours(DAY_FROM, DAY_TO, (t) => (t.toISOString() === DAY_FROM.replace("Z", ".000Z") ? value : 0));
  const agreements = [gas({ from: "2026-01-01T00:00:00Z", unit: 10, standing: 20 })];

  it("converts 10 m³ at CV 39.5 to 112.21 kWh and marks gas approximate", () => {
    const r = computeSpending(gasOnly({ intervals: oneReading(10), gasUnit: "m3", agreements }), config);
    expect(r.totals.gas?.kwh).toBe(112.21);
    expect(r.totals.electricity).toBeUndefined();
    expect(r.approximate_fuels).toEqual(["gas"]);
    const text = r.assumptions.join(" ");
    expect(text).toContain("39.5 MJ/m³");
    expect(text).toContain("OCTOPUS_GAS_CALORIFIC_VALUE");
    expect(text).not.toContain("looks unusual");
    expect(text).not.toContain("Economy 7");
  });

  it("uses the configured calorific value", () => {
    const r = computeSpending(gasOnly({ intervals: oneReading(10), gasUnit: "m3", agreements }), { ...config, gasCalorificValue: 36 });
    expect(r.totals.gas?.kwh).toBe(102.26); // 10 × 1.02264 × 36 ÷ 3.6
  });

  it("passes kWh readings through with unit kWh", () => {
    const r = computeSpending(gasOnly({ intervals: oneReading(10), gasUnit: "kWh", agreements }), config);
    expect(r.totals.gas?.kwh).toBe(10);
    expect(r.assumptions.join(" ")).toContain("OCTOPUS_GAS_UNIT=kWh");
  });

  it("applies 5% VAT to gas after 1 Oct 2026", () => {
    const r = computeSpending(gasOnly({ intervals: halfHours(DAY_FROM, DAY_TO, 0.5), gasUnit: "kWh", agreements }), config);
    // 24 kWh × 10p × 1.05 = £2.52; 20p × 1.05 = £0.21
    expect(r.totals.gas).toEqual({ kwh: 24, energy: 2.52, standing: 0.21, total: 2.73 });
    expect(r.assumptions.join(" ")).toContain("gas 5%");
  });

  it.each([
    ["0.2 kWh/day", 0.2, "0.2 kWh/day"],
    ["500 kWh/day", 500, "500.0 kWh/day"],
  ])("warns about the gas unit at %s", (_, kwh, shown) => {
    const r = computeSpending(gasOnly({ intervals: oneReading(kwh), gasUnit: "kWh", agreements }), config);
    const warning = r.assumptions.find((a) => a.includes("looks unusual"));
    expect(warning).toContain(shown);
    expect(warning).toContain("OCTOPUS_GAS_UNIT (now kWh)");
  });

  it("leaves approximate_fuels out without gas", () => {
    const r = computeSpending(
      elec(DAY_FROM, DAY_TO, { intervals: halfHours(DAY_FROM, DAY_TO, 0.5), agreements: [single({ from: DAY_FROM, unit: 20, standing: 50 })] }),
      config,
    );
    expect(r).not.toHaveProperty("approximate_fuels");
    expect(r.assumptions.join(" ")).not.toMatch(/gas/i);
  });

  it("costs electricity and gas side by side", () => {
    const r = computeSpending(
      {
        periodFrom: new Date(DAY_FROM),
        periodTo: new Date(DAY_TO),
        fuels: {
          electricity: { intervals: halfHours(DAY_FROM, DAY_TO, 0.5), agreements: [single({ from: DAY_FROM, unit: 20, standing: 50 })] },
          gas: { intervals: halfHours(DAY_FROM, DAY_TO, 0.5), gasUnit: "kWh", agreements },
        },
      },
      config,
    );
    expect(r.totals.total).toBe(8.03); // 5.30 electricity + 2.73 gas
    expect(r.periods[0]).toMatchObject({ total: 8.03, electricity: { total: 5.3 }, gas: { total: 2.73 } });
  });
});
