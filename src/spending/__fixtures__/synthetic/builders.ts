// Small hand-built inputs for compute tests. Times are UTC unless an offset is given.
import type { AgreementInputs, Interval, SpendingConfig } from "../../compute.js";
import type { RateRow } from "../../tariffs.js";

export const HH = 30 * 60 * 1000;

export function rate(
  valueExcVat: number,
  validFrom: string | null = null,
  validTo: string | null = null,
  paymentMethod: string | null = null,
): RateRow {
  return {
    valueExcVat,
    validFrom: validFrom ? new Date(validFrom) : null,
    validTo: validTo ? new Date(validTo) : null,
    paymentMethod,
  };
}

/** One interval per half-hour in [from, to). */
export function halfHours(from: string, to: string, kwh: number | ((start: Date) => number)): Interval[] {
  const out: Interval[] = [];
  for (let t = Date.parse(from); t < Date.parse(to); t += HH) {
    const start = new Date(t);
    out.push({ start, kwhOrM3: typeof kwh === "number" ? kwh : kwh(start) });
  }
  return out;
}

export function single(opts: {
  from: string;
  to?: string | null;
  unit: number;
  standing: number;
  tariffCode?: string;
}): AgreementInputs {
  return {
    fuel: "electricity",
    tariffCode: opts.tariffCode ?? "E-1R-TEST-C",
    validFrom: new Date(opts.from),
    validTo: opts.to ? new Date(opts.to) : null,
    registers: "single",
    unitRates: [rate(opts.unit)],
    dayRates: [],
    nightRates: [],
    standingCharges: [rate(opts.standing)],
  };
}

export function dual(opts: { from: string; to?: string | null; day: number; night: number; standing: number }): AgreementInputs {
  return {
    fuel: "electricity",
    tariffCode: "E-2R-TEST-C",
    validFrom: new Date(opts.from),
    validTo: opts.to ? new Date(opts.to) : null,
    registers: "dual",
    unitRates: [],
    dayRates: [rate(opts.day)],
    nightRates: [rate(opts.night)],
    standingCharges: [rate(opts.standing)],
  };
}

export const config: SpendingConfig = {
  groupBy: "day",
  paymentMethod: "DIRECT_DEBIT",
  nightWindow: { startMin: 30, endMin: 450 },
  gasCalorificValue: 39.5,
};

export function gas(opts: { from: string; to?: string | null; unit: number; standing: number }): AgreementInputs {
  return { ...single({ ...opts, tariffCode: "G-1R-TEST-C" }), fuel: "gas" };
}
