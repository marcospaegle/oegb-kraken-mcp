import { KrakenError } from "../client.js";
import { formatNightWindow, isNight, type NightWindow } from "./e7.js";
import { pickRate, type Fuel, type PaymentMethod, type RateRow, type Registers } from "./tariffs.js";
import {
  HALF_HOUR_MS,
  addDays,
  addMonths,
  formatLocal,
  localDate,
  localMidnight,
  monthStart,
  weekStart,
} from "./time.js";
import { vatRate } from "./vat.js";

export type { Fuel } from "./tariffs.js";
export type GroupBy = "day" | "week" | "month";

export interface Interval {
  start: Date;
  kwhOrM3: number;
}

export interface AgreementInputs {
  fuel: Fuel;
  tariffCode?: string; // for messages and assumptions only
  validFrom: Date;
  validTo: Date | null;
  registers: Registers; // 1R → single; 2R and FLAT2R → dual
  unitRates: RateRow[]; // single
  dayRates: RateRow[]; // dual
  nightRates: RateRow[]; // dual
  standingCharges: RateRow[];
}

export interface FuelInputs {
  intervals: Interval[]; // may hold several rows per half-hour (one per meter); each is rounded and costed on its own
  gasUnit?: "kWh" | "m3";
  agreements: AgreementInputs[];
}

export interface SpendingInputs {
  periodFrom: Date;
  periodTo: Date; // exclusive
  fuels: Partial<Record<Fuel, FuelInputs>>;
}

export interface SpendingConfig {
  groupBy: GroupBy;
  paymentMethod: PaymentMethod;
  nightWindow: NightWindow; // minutes after 00:00 GMT
  gasCalorificValue: number;
}

export interface FuelCost {
  kwh: number;
  energy: number; // £ inc VAT
  standing: number; // £ inc VAT
  total: number; // £ inc VAT
}

export interface FuelCoverage {
  requested_to: string;
  costed_to: string;
  missing_half_hours: number;
}

export interface SpendingResult {
  currency: "GBP";
  vat_included: true;
  approximate_fuels?: Fuel[];
  period: { from: string; to: string; group_by: GroupBy };
  totals: { total: number } & Partial<Record<Fuel, FuelCost>>;
  periods: Array<{ start: string; end: string; total: number } & Partial<Record<Fuel, FuelCost>>>;
  coverage: Partial<Record<Fuel, FuelCoverage>>;
  assumptions: string[];
}

const FUELS: Fuel[] = ["electricity", "gas"];

/** Volume correction for domestic gas supplies (Gas (Calculation of Thermal Energy) Regulations 1996). */
export const GAS_VOLUME_CORRECTION = 1.02264;

/** Gas kWh from a metered volume: m³ × 1.02264 × CV (MJ/m³) ÷ 3.6. */
export function gasKwh(m3: number, calorificValue: number): number {
  return (m3 * GAS_VOLUME_CORRECTION * calorificValue) / 3.6;
}

/** Mean daily gas use outside this range (kWh/day) suggests OCTOPUS_GAS_UNIT is wrong. */
const GAS_KWH_PER_DAY = { min: 1, max: 200 };

/** Round a non-negative integer to a multiple of `step`, ties to the even multiple. */
export function roundHalfEven(n: number, step: number): number {
  const q = Math.floor(n / step);
  const r = n - q * step;
  if (r * 2 > step) return (q + 1) * step;
  if (r * 2 < step) return q * step;
  return (q % 2 === 0 ? q : q + 1) * step;
}

/** Billing rounding: each half-hour to 0.01 kWh, half to even, in integer watt-hours. */
export function roundUsageWh(kwh: number): number {
  return roundHalfEven(Math.round(kwh * 1000), 10);
}

/** Pence (float) → pounds to the penny, half to even. */
function pounds(pence: number): number {
  const scaled = Math.round(Math.abs(pence) * 1e4);
  return (Math.sign(pence) * roundHalfEven(scaled, 1e4)) / 1e6;
}

interface Acc {
  wh: number;
  energy: number; // pence
  standing: number; // pence
}

const emptyAcc = (): Acc => ({ wh: 0, energy: 0, standing: 0 });

function fuelCost(a: Acc): FuelCost {
  return {
    kwh: Math.round(a.wh / 10) / 100,
    energy: pounds(a.energy),
    standing: pounds(a.standing),
    total: pounds(a.energy + a.standing),
  };
}

function bucketKey(date: string, groupBy: GroupBy): string {
  return groupBy === "day" ? date : groupBy === "week" ? weekStart(date) : monthStart(date);
}

function bucketEnd(key: string, groupBy: GroupBy): string {
  return groupBy === "day" ? addDays(key, 1) : groupBy === "week" ? addDays(key, 7) : addMonths(key, 1);
}

/** End of the last complete local day with data, never after periodTo. */
function costedEnd(lastStart: number, periodTo: number): number {
  const lastEnd = lastStart + HALF_HOUR_MS;
  if (lastEnd >= periodTo) return periodTo;
  if (localMidnight(localDate(lastEnd)) === lastEnd) return lastEnd;
  return localMidnight(localDate(lastStart));
}

function describeAgreement(a: AgreementInputs): string {
  const to = a.validTo ? localDate(a.validTo.getTime()) : "now";
  return `${a.tariffCode ?? `${a.fuel} tariff`} (${localDate(a.validFrom.getTime())} to ${to})`;
}

/** Estimate spend from consumption, tariff agreements and rates. Pure: no I/O, no env. */
export function computeSpending(inputs: SpendingInputs, config: SpendingConfig): SpendingResult {
  const from = inputs.periodFrom.getTime();
  const to = inputs.periodTo.getTime();
  const pm = config.paymentMethod;

  const buckets = new Map<string, Partial<Record<Fuel, Acc>>>();
  const totals: Partial<Record<Fuel, Acc>> = {};
  const coverage: Partial<Record<Fuel, FuelCoverage>> = {};
  const assumptions: string[] = [
    `Prices use ${pm === "DIRECT_DEBIT" ? "Direct Debit" : "non-Direct Debit"} rates: the API does not say how the account pays. ` +
      "Pass payment_method to change this.",
  ];
  const tariffNotes: string[] = [];
  let usedDual = false;

  const add = (fuel: Fuel, t: number, f: (a: Acc) => void) => {
    const key = bucketKey(localDate(t), config.groupBy);
    let b = buckets.get(key);
    if (!b) buckets.set(key, (b = {}));
    f((b[fuel] ??= emptyAcc()));
    f((totals[fuel] ??= emptyAcc()));
  };

  for (const fuel of FUELS) {
    const input = inputs.fuels[fuel];
    if (!input) continue;

    // The API returns every interval that touches the window, unordered: clip to [from, to) and sort.
    let rows = input.intervals
      .filter((i) => i.start.getTime() >= from && i.start.getTime() < to)
      .sort((a, b) => a.start.getTime() - b.start.getTime());
    if (rows.length === 0) {
      throw new KrakenError(
        `No ${fuel} consumption data between ${formatLocal(from)} and ${formatLocal(to)}. ` +
          "Consumption needs a smart meter, and data usually arrives a day late.",
      );
    }
    const costedTo = costedEnd(rows[rows.length - 1].start.getTime(), to);
    if (costedTo <= from) {
      throw new KrakenError(
        `No complete day of ${fuel} consumption data between ${formatLocal(from)} and ${formatLocal(to)} yet. ` +
          "Data usually arrives a day late.",
      );
    }
    rows = rows.filter((i) => i.start.getTime() < costedTo);

    const firstSlot = Math.ceil(from / HALF_HOUR_MS) * HALF_HOUR_MS;
    const expected = Math.max(0, Math.ceil((costedTo - firstSlot) / HALF_HOUR_MS));
    const present = new Set(rows.map((i) => i.start.getTime()).filter((t) => t % HALF_HOUR_MS === 0)).size;
    coverage[fuel] = {
      requested_to: formatLocal(to),
      costed_to: formatLocal(costedTo),
      missing_half_hours: Math.max(0, expected - present),
    };

    // Zero-length agreements (valid_from == valid_to) never apply.
    const agreements = input.agreements
      .filter((a) => a.validTo === null || a.validTo.getTime() > a.validFrom.getTime())
      .sort((a, b) => a.validFrom.getTime() - b.validFrom.getTime());
    const agreementAt = (t: number) =>
      agreements.find((a) => a.validFrom.getTime() <= t && (a.validTo === null || t < a.validTo.getTime()));
    const used = new Set<AgreementInputs>();
    const rateAt = (rows: RateRow[], at: Date, a: AgreementInputs, what: string) => {
      try {
        return pickRate(rows, at, pm);
      } catch (err) {
        throw new KrakenError(`${(err as Error).message.replace(/\.$/, "")} for ${what} on ${describeAgreement(a)}.`);
      }
    };

    // SMETS2 gas meters report m³; convert each half-hour to kWh before billing rounding.
    const gasUnit = input.gasUnit ?? "m3";
    const toKwh = fuel === "gas" && gasUnit === "m3" ? (v: number) => gasKwh(v, config.gasCalorificValue) : (v: number) => v;

    let uncosted = 0;
    for (const i of rows) {
      const t = i.start.getTime();
      const a = agreementAt(t);
      if (!a) {
        uncosted++;
        continue;
      }
      used.add(a);
      const wh = roundUsageWh(toKwh(i.kwhOrM3));
      let rate: RateRow;
      if (a.registers === "single") {
        rate = rateAt(a.unitRates, i.start, a, "unit rate");
      } else {
        usedDual = true;
        rate = isNight(i.start, config.nightWindow)
          ? rateAt(a.nightRates, i.start, a, "night unit rate")
          : rateAt(a.dayRates, i.start, a, "day unit rate");
      }
      const pence = (wh / 1000) * rate.valueExcVat * (1 + vatRate(fuel, i.start));
      add(fuel, t, (acc) => {
        acc.wh += wh;
        acc.energy += pence;
      });
    }

    // Standing charge: one per local calendar day costed, at the rate in force at that day's local midnight.
    let days = 0;
    for (let d = localDate(from); localMidnight(d) < costedTo; d = addDays(d, 1)) {
      days++;
      const midnight = localMidnight(d);
      const a = agreementAt(midnight);
      if (!a) continue;
      used.add(a);
      const at = new Date(midnight);
      const pence = rateAt(a.standingCharges, at, a, "standing charge").valueExcVat * (1 + vatRate(fuel, at));
      add(fuel, midnight, (acc) => {
        acc.standing += pence;
      });
    }

    if (fuel === "gas") {
      assumptions.push(
        gasUnit === "m3"
          ? `Gas readings are taken as m³ (SMETS2) and converted to kWh as m³ × ${GAS_VOLUME_CORRECTION} × ` +
              `${config.gasCalorificValue} MJ/m³ ÷ 3.6. Bills use the period's actual calorific value, so gas is approximate. ` +
              "Set OCTOPUS_GAS_CALORIFIC_VALUE to the value on your bill, or OCTOPUS_GAS_UNIT=kWh for a SMETS1 meter."
          : "Gas readings are taken as kWh (SMETS1, OCTOPUS_GAS_UNIT=kWh). Set OCTOPUS_GAS_UNIT=m3 for a SMETS2 meter.",
      );
      const perDay = (totals.gas?.wh ?? 0) / 1000 / days;
      if (perDay < GAS_KWH_PER_DAY.min || perDay > GAS_KWH_PER_DAY.max) {
        assumptions.push(`Gas use of ${perDay.toFixed(1)} kWh/day looks unusual; check OCTOPUS_GAS_UNIT (now ${gasUnit}).`);
      }
    }
    if (uncosted > 0) {
      assumptions.push(`${uncosted} ${fuel} half-hours fall outside any tariff agreement on the account and are not costed.`);
    }
    if (used.size > 0) {
      tariffNotes.push(`${fuel[0].toUpperCase()}${fuel.slice(1)} tariffs: ${[...used].map(describeAgreement).join("; ")}.`);
    }
  }

  if (usedDual) {
    assumptions.push(
      `Economy 7 night rate applies ${formatNightWindow(config.nightWindow)} GMT all year (the API does not give switching times). ` +
        "Set OCTOPUS_E7_NIGHT if your meter switches at other times.",
    );
  }
  const vatNotes = [
    inputs.fuels.electricity ? "electricity 5% before 1 Oct 2026 and 0% from then" : null,
    inputs.fuels.gas ? "gas 5%" : null,
  ].filter(Boolean);
  assumptions.push(`VAT included: ${vatNotes.join("; ")}.`);
  assumptions.push(
    "Usage is each half-hour rounded to 0.01 kWh, as on Octopus bills. Credits, discounts and bill adjustments are not included.",
  );
  assumptions.push(...tariffNotes);

  const periods = [...buckets.keys()].sort().map((key) => {
    const b = buckets.get(key)!;
    const row: SpendingResult["periods"][number] = {
      start: formatLocal(Math.max(localMidnight(key), from)),
      end: formatLocal(Math.min(localMidnight(bucketEnd(key, config.groupBy)), to)),
      total: pounds(FUELS.reduce((s, f) => s + (b[f] ? b[f].energy + b[f].standing : 0), 0)),
    };
    for (const f of FUELS) if (b[f]) row[f] = fuelCost(b[f]);
    return row;
  });

  const totalsOut: SpendingResult["totals"] = {
    total: pounds(FUELS.reduce((s, f) => s + (totals[f] ? totals[f].energy + totals[f].standing : 0), 0)),
  };
  for (const f of FUELS) if (totals[f]) totalsOut[f] = fuelCost(totals[f]);

  return {
    currency: "GBP",
    vat_included: true,
    ...(inputs.fuels.gas ? { approximate_fuels: ["gas" as const] } : {}),
    period: { from: formatLocal(from), to: formatLocal(to), group_by: config.groupBy },
    totals: totalsOut,
    periods,
    coverage,
    assumptions,
  };
}
