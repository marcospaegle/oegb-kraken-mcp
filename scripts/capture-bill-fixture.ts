// Capture the owner's bill fixture for src/spending/bills.test.ts.
//   node --env-file=.env scripts/capture-bill-fixture.ts
// Writes src/spending/__fixtures__/owner-bills.json (git-ignored) with half-hourly consumption, the tariff agreements
// in force, their rates, and the bill lines from research finding 9. MPAN, meter serials and the account number are
// not written. Self-contained so it runs with plain Node (type stripping), without a build.
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

const BASE_URL = (process.env.OCTOPUS_API_BASE_URL?.trim() || "https://api.oegb-kraken.energy/v1").replace(/\/+$/, "");
const apiKey = process.env.OCTOPUS_API_KEY;
const accountNumber = process.env.OCTOPUS_ACCOUNT_NUMBER?.trim();
if (!apiKey || !accountNumber) {
  console.error("Set OCTOPUS_API_KEY and OCTOPUS_ACCOUNT_NUMBER (e.g. node --env-file=.env ...).");
  process.exit(1);
}

// Bill lines, VAT included, before credits and adjustments. Days are inclusive, Europe/London.
const bills = [
  { period: "18-29 Sep 2026", first_day: "2026-09-18", last_day: "2026-09-29", amount: 42.78 },
  { period: "30 Sep 2026", first_day: "2026-09-30", last_day: "2026-09-30", amount: 3.19 },
  { period: "1-17 Oct 2026", first_day: "2026-10-01", last_day: "2026-10-17", amount: 76.68 },
  { period: "18 Oct - 9 Nov 2026", first_day: "2026-10-18", last_day: "2026-11-09", amount: 115.82 },
  { period: "18 Sep - 9 Nov 2026", first_day: "2026-09-18", last_day: "2026-11-09", amount: 238.47 },
  { period: "10-17 Nov 2026 (Economy 7)", first_day: "2026-11-10", last_day: "2026-11-17", amount: 40.27 },
];
const FROM = "2026-09-17T23:00:00Z"; // 18 Sep 2026 00:00 BST
const TO = "2026-11-18T00:00:00Z"; // 18 Nov 2026 00:00 GMT
const DAY_MS = 24 * 60 * 60 * 1000;

interface Page { next?: string | null; results?: unknown[] }
interface Agreement { tariff_code: string; valid_from: string; valid_to: string | null }
interface MeterPoint { mpan: string; is_export?: boolean; meters?: Array<{ serial_number: string }>; agreements?: Agreement[] }

async function get(url: string): Promise<unknown> {
  const res = await fetch(url, {
    headers: { Accept: "application/json", Authorization: "Basic " + Buffer.from(`${apiKey}:`).toString("base64") },
  });
  // Print only the path's status, never the URL: it holds the MPAN, serials or account number.
  if (!res.ok) throw new Error(`HTTP ${res.status} from the Kraken API`);
  return res.json();
}

async function getAll(pathAndQuery: string): Promise<unknown[]> {
  let page = (await get(BASE_URL + pathAndQuery)) as Page;
  const out = [...(page.results ?? [])];
  while (page.next) {
    page = (await get(page.next)) as Page;
    out.push(...(page.results ?? []));
  }
  return out;
}

const enc = encodeURIComponent;
const from = Date.parse(FROM);
const to = Date.parse(TO);
const account = (await get(`${BASE_URL}/accounts/${enc(accountNumber)}/`)) as {
  properties: Array<{ electricity_meter_points?: MeterPoint[] }>;
};

const points = account.properties
  .flatMap((p) => p.electricity_meter_points ?? [])
  .filter((p) => !p.is_export)
  .map((p) => ({
    point: p,
    agreements: (p.agreements ?? []).filter((a) => {
      const s = Date.parse(a.valid_from);
      const e = a.valid_to ? Date.parse(a.valid_to) : Infinity;
      return e > s && s < to && e > from;
    }),
  }))
  .filter((p) => p.agreements.length > 0);

const consumption: Array<{ interval_start: string; consumption: number }> = [];
const agreements: Array<Agreement & { rates: Record<string, unknown[]> }> = [];
for (const { point, agreements: active } of points) {
  for (const meter of point.meters ?? []) {
    const rows = (await getAll(
      `/electricity-meter-points/${enc(point.mpan)}/meters/${enc(meter.serial_number)}/consumption/` +
        `?period_from=${enc(FROM)}&period_to=${enc(TO)}&page_size=25000`,
    )) as Array<{ interval_start: string; consumption: number }>;
    consumption.push(...rows.map((r) => ({ interval_start: r.interval_start, consumption: r.consumption })));
  }
  for (const a of active) {
    const m = /^([EG])-(1R|2R|FLAT2R)-(.+)-([A-P])$/.exec(a.tariff_code);
    if (!m) throw new Error(`Unsupported tariff code ${a.tariff_code}`);
    const types = m[2] === "1R" ? ["standard-unit-rates", "standing-charges"] : ["day-unit-rates", "night-unit-rates", "standing-charges"];
    const s = Date.parse(a.valid_from);
    const e = a.valid_to ? Date.parse(a.valid_to) : Infinity;
    const q = `?period_from=${enc(new Date(Math.max(s, from - DAY_MS)).toISOString())}` +
      `&period_to=${enc(new Date(Math.min(e, to)).toISOString())}&page_size=1500`;
    const rates: Record<string, unknown[]> = {};
    for (const type of types) {
      rates[type] = await getAll(`/products/${enc(m[3])}/electricity-tariffs/${enc(a.tariff_code)}/${type}/${q}`);
    }
    agreements.push({ tariff_code: a.tariff_code, valid_from: a.valid_from, valid_to: a.valid_to, rates });
  }
}

const out = path.join(import.meta.dirname, "../src/spending/__fixtures__/owner-bills.json");
mkdirSync(path.dirname(out), { recursive: true });
writeFileSync(
  out,
  JSON.stringify({ captured_at: new Date().toISOString(), period_from: FROM, period_to: TO, consumption, agreements, bills }, null, 2) + "\n",
);
console.log(`Wrote ${path.relative(process.cwd(), out)}: ${consumption.length} half-hours, ${agreements.length} agreements, ${bills.length} bill lines.`);
