import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadInputs } from "./fetch.js";

function json(body: unknown) {
  return new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
}
const page = (results: unknown[]) => ({ count: results.length, next: null, previous: null, results });

const account = {
  number: "A-TEST",
  properties: [
    {
      electricity_meter_points: [
        {
          mpan: "1111",
          is_export: false,
          meters: [{ serial_number: "EMPTY" }, { serial_number: "LIVE" }],
          agreements: [
            { tariff_code: "E-2R-OLD-22-01-01-H", valid_from: "2020-01-01T00:00:00Z", valid_to: "2021-01-01T00:00:00Z" },
            { tariff_code: "E-FLAT2R-VAR-22-11-01-H", valid_from: "2026-09-30T00:00:00+01:00", valid_to: null },
          ],
        },
        {
          mpan: "9999",
          is_export: true,
          meters: [{ serial_number: "EXPORT" }],
          agreements: [{ tariff_code: "E-1R-OUTGOING-VAR-24-10-26-H", valid_from: "2026-01-01T00:00:00Z", valid_to: null }],
        },
      ],
      gas_meter_points: [],
    },
  ],
};

const rate = { value_exc_vat: 25, value_inc_vat: 25, valid_from: "2026-09-30T23:00:00Z", valid_to: null, payment_method: "DIRECT_DEBIT" };

const gasPoint = {
  mprn: "2222",
  meters: [{ serial_number: "GASMETER" }],
  agreements: [{ tariff_code: "G-1R-VAR-22-11-01-H", valid_from: "2026-09-30T00:00:00+01:00", valid_to: null }],
};
const gasOnlyAccount = { number: "A-GAS", properties: [{ electricity_meter_points: [], gas_meter_points: [gasPoint] }] };
const dualFuelAccount = {
  number: "A-DUAL",
  properties: [{ ...account.properties[0], gas_meter_points: [gasPoint] }],
};

describe("loadInputs", () => {
  let paths: string[];

  beforeEach(() => {
    vi.stubEnv("OCTOPUS_API_KEY", "sk_test");
    paths = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: URL | string) => {
        const url = new URL(String(input));
        // Match on the path suffix so the test does not depend on OCTOPUS_API_BASE_URL.
        const p = url.pathname;
        paths.push(p + url.search);
        if (p.endsWith("/accounts/A-TEST/")) return json(account);
        if (p.endsWith("/accounts/A-GAS/")) return json(gasOnlyAccount);
        if (p.endsWith("/accounts/A-DUAL/")) return json(dualFuelAccount);
        if (p.endsWith("/gas-meter-points/2222/meters/GASMETER/consumption/"))
          return json(page([{ consumption: 1.5, interval_start: "2026-11-02T00:00:00Z", interval_end: "2026-11-02T00:30:00Z" }]));
        if (p.endsWith("/meters/EMPTY/consumption/")) return json(page([]));
        if (p.endsWith("/meters/LIVE/consumption/"))
          return json(
            page([
              { consumption: 0.5, interval_start: "2026-11-02T00:30:00Z", interval_end: "2026-11-02T01:00:00Z" },
              { consumption: 0.25, interval_start: "2026-11-02T00:00:00Z", interval_end: "2026-11-02T00:30:00Z" },
            ]),
          );
        if (/\/(day|night|standard)-unit-rates\/$|\/standing-charges\/$/.test(p)) return json(page([rate]));
        return new Response("not found", { status: 404 });
      }),
    );
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("skips export points, sums meters, and fetches day + night rates for FLAT2R", async () => {
    const inputs = await loadInputs("A-TEST", new Date("2026-11-02T00:00:00Z"), new Date("2026-11-03T00:00:00Z"));

    expect(paths.some((p) => p.includes("/9999/") || p.includes("OUTGOING"))).toBe(false);
    expect(paths.some((p) => p.includes("E-2R-OLD"))).toBe(false); // agreement outside the period

    const elec = inputs.fuels.electricity!;
    expect(elec.intervals.reduce((s, i) => s + i.kwhOrM3, 0)).toBe(0.75);
    expect(paths.filter((p) => p.includes("/consumption/"))).toHaveLength(2);
    expect(paths.find((p) => p.includes("/LIVE/consumption/"))).toContain("page_size=25000");

    const ratePaths = paths.filter((p) => p.includes("/products/VAR-22-11-01/electricity-tariffs/E-FLAT2R-VAR-22-11-01-H/"));
    expect(ratePaths.map((p) => p.split("/").at(-2)?.split("?")[0]).sort()).toEqual([
      "day-unit-rates",
      "night-unit-rates",
      "standing-charges",
    ]);
    expect(paths.some((p) => p.includes("standard-unit-rates"))).toBe(false);

    expect(elec.agreements).toHaveLength(1);
    expect(elec.agreements[0]).toMatchObject({ registers: "dual", tariffCode: "E-FLAT2R-VAR-22-11-01-H" });
    expect(elec.agreements[0].dayRates[0]).toEqual({
      valueExcVat: 25,
      validFrom: new Date("2026-09-30T23:00:00Z"),
      validTo: null,
      paymentMethod: "DIRECT_DEBIT",
    });
    expect(inputs.fuels.gas).toBeUndefined();
  });

  it("loads a gas-only account without an electricity key", async () => {
    const inputs = await loadInputs("A-GAS", new Date("2026-11-02T00:00:00Z"), new Date("2026-11-03T00:00:00Z"));

    expect(inputs.fuels.electricity).toBeUndefined();
    const g = inputs.fuels.gas!;
    expect(g.intervals).toEqual([{ start: new Date("2026-11-02T00:00:00Z"), kwhOrM3: 1.5 }]);
    expect(paths.find((p) => p.includes("/gas-meter-points/2222/meters/GASMETER/consumption/"))).toContain("page_size=25000");

    const ratePaths = paths.filter((p) => p.includes("/products/VAR-22-11-01/gas-tariffs/G-1R-VAR-22-11-01-H/"));
    expect(ratePaths.map((p) => p.split("/").at(-2)?.split("?")[0]).sort()).toEqual(["standard-unit-rates", "standing-charges"]);
    expect(g.agreements).toHaveLength(1);
    expect(g.agreements[0]).toMatchObject({ fuel: "gas", registers: "single", tariffCode: "G-1R-VAR-22-11-01-H" });
    expect(g.agreements[0].unitRates).toHaveLength(1);
    expect(paths.some((p) => p.includes("electricity-meter-points"))).toBe(false);
  });

  it("loads electricity and gas together", async () => {
    const inputs = await loadInputs("A-DUAL", new Date("2026-11-02T00:00:00Z"), new Date("2026-11-03T00:00:00Z"));

    expect(inputs.fuels.electricity!.intervals.reduce((s, i) => s + i.kwhOrM3, 0)).toBe(0.75);
    expect(inputs.fuels.gas!.intervals.reduce((s, i) => s + i.kwhOrM3, 0)).toBe(1.5);
  });
});
