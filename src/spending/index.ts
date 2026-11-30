import { KrakenError } from "../client.js";
import { computeSpending, type GroupBy, type SpendingResult } from "./compute.js";
import { parseNightWindow } from "./e7.js";
import { loadInputs } from "./fetch.js";
import type { PaymentMethod } from "./tariffs.js";
import { parseLondon } from "./time.js";

export interface GetSpendingArgs {
  period_from: string;
  period_to: string;
  group_by?: GroupBy;
  account_number?: string;
  payment_method?: PaymentMethod;
}

const DEFAULT_E7_NIGHT = "00:30-07:30";
const DEFAULT_GAS_CALORIFIC_VALUE = 39.5; // MJ/m³
const CALORIFIC_VALUE_RANGE = { min: 30, max: 50 }; // GB gas is about 38-40 MJ/m³; outside this is likely a unit mistake

/** OCTOPUS_GAS_CALORIFIC_VALUE in MJ/m³ (default 39.5). */
export function parseGasCalorificValue(raw: string | undefined): number {
  const v = raw?.trim();
  if (!v) return DEFAULT_GAS_CALORIFIC_VALUE;
  const n = Number(v);
  if (!Number.isFinite(n) || n < CALORIFIC_VALUE_RANGE.min || n > CALORIFIC_VALUE_RANGE.max) {
    throw new KrakenError(
      `Invalid OCTOPUS_GAS_CALORIFIC_VALUE "${v}": use the calorific value in MJ/m³ from your gas bill, ` +
        `between ${CALORIFIC_VALUE_RANGE.min} and ${CALORIFIC_VALUE_RANGE.max} (default ${DEFAULT_GAS_CALORIFIC_VALUE}).`,
    );
  }
  return n;
}

/** OCTOPUS_GAS_UNIT: "m3" (SMETS2, default) or "kWh" (SMETS1). */
export function parseGasUnit(raw: string | undefined): "m3" | "kWh" {
  const v = raw?.trim();
  if (!v) return "m3";
  const lower = v.toLowerCase();
  if (lower === "m3" || lower === "m³") return "m3";
  if (lower === "kwh") return "kWh";
  throw new KrakenError(`Invalid OCTOPUS_GAS_UNIT "${v}": use m3 (SMETS2 meters, default) or kWh (SMETS1 meters).`);
}

function parseDate(name: string, value: string): Date {
  const t = parseLondon(value);
  if (Number.isNaN(t)) throw new KrakenError(`Invalid ${name} "${value}": use ISO 8601, e.g. 2026-10-01T00:00:00Z.`);
  return new Date(t);
}

/** Estimate spend for a period: read env once, fetch inputs, compute. */
export async function getSpending(args: GetSpendingArgs): Promise<SpendingResult> {
  const from = parseDate("period_from", args.period_from);
  const to = parseDate("period_to", args.period_to);
  if (from >= to) throw new KrakenError("period_from must be before period_to.");

  const account = args.account_number?.trim() || process.env.OCTOPUS_ACCOUNT_NUMBER?.trim();
  if (!account) {
    throw new KrakenError(
      "No account number given. Pass account_number (e.g. A-1234ABCD), or set the OCTOPUS_ACCOUNT_NUMBER " +
        "environment variable in your MCP server config.",
    );
  }
  const nightWindow = parseNightWindow(process.env.OCTOPUS_E7_NIGHT?.trim() || DEFAULT_E7_NIGHT);
  const gasCalorificValue = parseGasCalorificValue(process.env.OCTOPUS_GAS_CALORIFIC_VALUE);
  const gasUnit = parseGasUnit(process.env.OCTOPUS_GAS_UNIT);

  const inputs = await loadInputs(account, from, to);
  if (inputs.fuels.gas) inputs.fuels.gas.gasUnit = gasUnit;
  return computeSpending(inputs, {
    groupBy: args.group_by ?? "month",
    paymentMethod: args.payment_method ?? "DIRECT_DEBIT",
    nightWindow,
    gasCalorificValue,
  });
}
