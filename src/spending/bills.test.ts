// Replays the owner's real half-hours and tariff rates against their Octopus bill lines (research finding 9).
// The fixture holds personal usage data, so it is git-ignored; create it with
//   node --env-file=.env scripts/capture-bill-fixture.ts
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { computeSpending } from "./compute.js";
import { toAgreementInputs, toIntervals, type ApiAgreement, type ApiInterval, type ApiRate, type RateType } from "./fetch.js";
import { addDays, localMidnight } from "./time.js";

interface BillFixture {
  consumption: ApiInterval[];
  agreements: Array<ApiAgreement & { rates: Partial<Record<RateType, ApiRate[]>> }>;
  bills: Array<{ period: string; first_day: string; last_day: string; amount: number }>;
}

const fixturePath = path.join(import.meta.dirname, "__fixtures__/owner-bills.json");
const fixture: BillFixture | null = existsSync(fixturePath) ? JSON.parse(readFileSync(fixturePath, "utf8")) : null;

describe.skipIf(!fixture)("owner bills", () => {
  const f = fixture!;
  const bills = f?.bills ?? [];

  it.each(bills)("$period within 1% of £$amount", ({ first_day, last_day, amount }) => {
    const result = computeSpending(
      {
        periodFrom: new Date(localMidnight(first_day)),
        periodTo: new Date(localMidnight(addDays(last_day, 1))),
        fuels: {
          electricity: {
            intervals: toIntervals(f.consumption),
            agreements: f.agreements.map((a) => toAgreementInputs(a, a.rates)),
          },
        },
      },
      { groupBy: "month", paymentMethod: "DIRECT_DEBIT", nightWindow: { startMin: 30, endMin: 450 }, gasCalorificValue: 39.5 },
    );
    const diff = (result.totals.total - amount) / amount;
    console.log(`${first_day}..${last_day}: estimate £${result.totals.total.toFixed(2)} vs bill £${amount.toFixed(2)} (${(diff * 100).toFixed(2)}%)`);
    expect(result.coverage.electricity?.missing_half_hours).toBeLessThanOrEqual(1);
    expect(Math.abs(diff)).toBeLessThan(0.01);
  });
});
