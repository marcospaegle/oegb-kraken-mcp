import { KrakenError, krakenGet, krakenGetAll, seg } from "../client.js";
import type { AgreementInputs, FuelInputs, Interval, SpendingInputs } from "./compute.js";
import { parseTariffCode, toRateRow, type Fuel, type RateRow } from "./tariffs.js";

export interface ApiAgreement {
  tariff_code: string;
  valid_from: string;
  valid_to: string | null;
}

interface ApiMeterPoint {
  mpan?: string; // electricity
  mprn?: string; // gas
  is_export?: boolean;
  meters?: Array<{ serial_number: string }>;
  agreements?: ApiAgreement[];
}

interface ApiAccount {
  properties?: Array<{ electricity_meter_points?: ApiMeterPoint[]; gas_meter_points?: ApiMeterPoint[] }>;
}

export interface ApiRate {
  value_exc_vat: number;
  valid_from: string | null;
  valid_to: string | null;
  payment_method?: string | null;
}

export interface ApiInterval {
  consumption: number | string;
  interval_start: string;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** Agreements that last longer than zero seconds and overlap [from, to). */
function overlapping(agreements: ApiAgreement[], from: number, to: number): ApiAgreement[] {
  return agreements.filter((a) => {
    const start = Date.parse(a.valid_from);
    const end = a.valid_to ? Date.parse(a.valid_to) : Infinity;
    return end > start && start < to && end > from;
  });
}

export function toIntervals(rows: ApiInterval[]): Interval[] {
  return rows.map((r) => ({ start: new Date(r.interval_start), kwhOrM3: Number(r.consumption) }));
}

export type RateType = "standard-unit-rates" | "day-unit-rates" | "night-unit-rates" | "standing-charges";

/** Rate endpoints an agreement needs: standard for single-rate tariffs, day + night for Economy 7 (2R and FLAT2R). */
export function rateTypesFor(tariffCode: string): RateType[] {
  return parseTariffCode(tariffCode).registers === "single"
    ? ["standard-unit-rates", "standing-charges"]
    : ["day-unit-rates", "night-unit-rates", "standing-charges"];
}

/** Build AgreementInputs from an API agreement and its rate rows (keyed by rate endpoint). */
export function toAgreementInputs(a: ApiAgreement, rates: Partial<Record<RateType, ApiRate[]>>): AgreementInputs {
  const tariff = parseTariffCode(a.tariff_code);
  const rows = (type: RateType): RateRow[] => (rates[type] ?? []).map(toRateRow);
  return {
    fuel: tariff.fuel,
    tariffCode: a.tariff_code,
    validFrom: new Date(a.valid_from),
    validTo: a.valid_to ? new Date(a.valid_to) : null,
    registers: tariff.registers,
    unitRates: rows("standard-unit-rates"),
    dayRates: rows("day-unit-rates"),
    nightRates: rows("night-unit-rates"),
    standingCharges: rows("standing-charges"),
  };
}

/** The window to fetch an agreement's rates for: the agreement clipped to the period, a day earlier for a mid-day start's standing charge. */
export function rateWindow(a: ApiAgreement, from: number, to: number): { period_from: string; period_to: string } {
  const start = Date.parse(a.valid_from);
  const end = a.valid_to ? Date.parse(a.valid_to) : Infinity;
  return {
    period_from: new Date(Math.max(start, from - DAY_MS)).toISOString(),
    period_to: new Date(Math.min(end, to)).toISOString(),
  };
}

async function loadAgreement(a: ApiAgreement, from: number, to: number): Promise<AgreementInputs> {
  const { productCode, fuel } = parseTariffCode(a.tariff_code);
  const query = { ...rateWindow(a, from, to), page_size: 1500 };
  const base = `/products/${seg(productCode)}/${fuel}-tariffs/${seg(a.tariff_code)}`;
  const types = rateTypesFor(a.tariff_code);
  const fetched = await Promise.all(types.map((type) => krakenGetAll(`${base}/${type}/`, query) as Promise<ApiRate[]>));
  return toAgreementInputs(a, Object.fromEntries(types.map((type, i) => [type, fetched[i]])));
}

interface FuelPoint {
  id: string; // MPAN or MPRN
  meters: Array<{ serial_number: string }>;
  agreements: ApiAgreement[];
}

/** Error if two supplies of one fuel have agreements active at the same time: the inputs hold one timeline per fuel. */
function assertOneSupplyAtATime(fuel: Fuel, points: FuelPoint[], from: number, to: number): void {
  const all = points.flatMap((p) => p.agreements.map((a) => ({ point: p, a })));
  for (const x of all) {
    for (const y of all) {
      if (x.point === y.point) continue;
      const xs = Date.parse(x.a.valid_from);
      const xe = x.a.valid_to ? Date.parse(x.a.valid_to) : Infinity;
      const ys = Date.parse(y.a.valid_from);
      const ye = y.a.valid_to ? Date.parse(y.a.valid_to) : Infinity;
      if (Math.max(xs, ys, from) < Math.min(xe, ye, to)) {
        throw new KrakenError(
          `This account has more than one import ${fuel} supply active in the requested period; get_spending supports one ` +
            "at a time. Narrow the period to one supply.",
        );
      }
    }
  }
}

/** Consumption and rates for one fuel's meter points. */
async function loadFuel(fuel: Fuel, points: FuelPoint[], from: Date, to: Date): Promise<FuelInputs> {
  const f = from.getTime();
  const t = to.getTime();
  const consumptionQuery = { period_from: from.toISOString(), period_to: to.toISOString(), page_size: 25000 };
  const intervals: Interval[] = [];
  const agreementInputs: AgreementInputs[] = [];
  for (const point of points) {
    for (const meter of point.meters) {
      // A meter with no data (e.g. a replaced meter) returns no rows and adds nothing.
      const rows = (await krakenGetAll(
        `/${fuel}-meter-points/${seg(point.id)}/meters/${seg(meter.serial_number)}/consumption/`,
        consumptionQuery,
        { auth: true },
      )) as ApiInterval[];
      intervals.push(...toIntervals(rows));
    }
    agreementInputs.push(...(await Promise.all(point.agreements.map((a) => loadAgreement(a, f, t)))));
  }
  for (const a of agreementInputs) {
    if (a.fuel !== fuel) throw new KrakenError(`Tariff ${a.tariffCode} on a ${fuel} meter point is not a ${fuel} tariff.`);
  }
  return { intervals, agreements: agreementInputs };
}

/** Read the account, then consumption and rates for every import electricity and gas meter point active in [from, to). */
export async function loadInputs(accountNumber: string, from: Date, to: Date): Promise<SpendingInputs> {
  const f = from.getTime();
  const t = to.getTime();
  const account = (await krakenGet(`/accounts/${seg(accountNumber)}/`, {}, { auth: true })) as ApiAccount;
  const properties = account.properties ?? [];

  const pointsFor = (fuel: Fuel): FuelPoint[] =>
    properties
      .flatMap((p) => (fuel === "electricity" ? p.electricity_meter_points : p.gas_meter_points) ?? [])
      .filter((p) => !p.is_export)
      .map((p) => ({
        id: (fuel === "electricity" ? p.mpan : p.mprn) ?? "",
        meters: p.meters ?? [],
        agreements: overlapping(p.agreements ?? [], f, t),
      }))
      .filter((p) => p.id !== "" && p.agreements.length > 0);

  const byFuel = { electricity: pointsFor("electricity"), gas: pointsFor("gas") };
  if (byFuel.electricity.length === 0 && byFuel.gas.length === 0) {
    throw new KrakenError(
      "No import electricity or gas tariff agreement on this account overlaps the requested period. Check the dates with get_account.",
    );
  }

  const fuels: SpendingInputs["fuels"] = {};
  for (const fuel of ["electricity", "gas"] as const) {
    if (byFuel[fuel].length === 0) continue;
    assertOneSupplyAtATime(fuel, byFuel[fuel], f, t);
    fuels[fuel] = await loadFuel(fuel, byFuel[fuel], from, to);
  }
  return { periodFrom: from, periodTo: to, fuels };
}
