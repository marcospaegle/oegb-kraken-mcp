import type { Fuel } from "./tariffs.js";

/** Domestic electricity VAT fell from 5% to 0% at 00:00 on 1 Oct 2026, Europe/London (23:00 UTC on 30 Sep). */
const ELECTRICITY_VAT_CUT = Date.UTC(2026, 8, 30, 23, 0, 0);

/**
 * VAT rate for a fuel at an instant. The API's value_inc_vat uses today's rate for rows still in force,
 * so historical costs apply VAT here to value_exc_vat instead.
 */
export function vatRate(fuel: Fuel, at: Date): number {
  if (fuel === "gas") return 0.05;
  return at.getTime() < ELECTRICITY_VAT_CUT ? 0.05 : 0;
}
