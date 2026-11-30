import { KrakenError } from "../client.js";

export type Fuel = "electricity" | "gas";
export type PaymentMethod = "DIRECT_DEBIT" | "NON_DIRECT_DEBIT";
export type Registers = "single" | "dual";

export interface RateRow {
  valueExcVat: number; // pence per kWh, or per day for standing charges
  validFrom: Date | null;
  validTo: Date | null;
  paymentMethod: string | null;
}

export interface ParsedTariff {
  fuel: Fuel;
  registers: Registers;
  productCode: string;
  region: string;
}

/**
 * Split a tariff code into fuel, register type, product code and region.
 * `<E|G>-<1R|2R|FLAT2R>-<product code>-<region>`: 1R is single-rate; 2R (Economy 7) and FLAT2R (one price on an
 * Economy 7 meter) are dual-register and use the day/night rate endpoints.
 */
export function parseTariffCode(code: string): ParsedTariff {
  const m = /^([EG])-(1R|2R|FLAT2R)-(.+)-([A-P])$/.exec(code.trim());
  if (!m) {
    throw new KrakenError(
      `Unsupported tariff code "${code}": get_spending handles single-rate (1R) and Economy 7 (2R, FLAT2R) tariffs only.`,
    );
  }
  const [, fuel, registers, productCode, region] = m;
  return {
    fuel: fuel === "E" ? "electricity" : "gas",
    registers: registers === "1R" ? "single" : "dual",
    productCode,
    region,
  };
}

/** Convert a rate row from the API (snake_case, ISO strings) to a RateRow. */
export function toRateRow(row: {
  value_exc_vat: number;
  valid_from: string | null;
  valid_to: string | null;
  payment_method?: string | null;
}): RateRow {
  return {
    valueExcVat: row.value_exc_vat,
    validFrom: row.valid_from ? new Date(row.valid_from) : null,
    validTo: row.valid_to ? new Date(row.valid_to) : null,
    paymentMethod: row.payment_method ?? null,
  };
}

/** The row in force at `at` (valid_from ≤ at < valid_to) for this payment method, or for rows with no payment method. */
export function pickRate(rows: RateRow[], at: Date, paymentMethod: PaymentMethod): RateRow {
  const t = at.getTime();
  const inForce = rows.filter(
    (r) =>
      (r.paymentMethod === null || r.paymentMethod === paymentMethod) &&
      (r.validFrom === null || r.validFrom.getTime() <= t) &&
      (r.validTo === null || t < r.validTo.getTime()),
  );
  const row = inForce.find((r) => r.paymentMethod === paymentMethod) ?? inForce[0];
  if (!row) throw new KrakenError(`No ${paymentMethod} rate in force at ${at.toISOString()}.`);
  return row;
}
