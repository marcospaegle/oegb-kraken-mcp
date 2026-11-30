---
type: design-tdd
repos:
  - identifier: "github.com/marcospaegle/oegb-kraken-mcp"
    sha: "986f297854bfc3a4b9d07ab5ad7e3da3e1e1f37c"
flow: tdd
status: approved
---

# TDD: Estimated spend per fuel and period

Inputs: `02-request-understand-spending.md`, `04-research-understand-spending.md`.

## System Design

### The server computes spend in a new `get_spending` tool

Decided: Option A. Today an agent chains `get_account` → `get_consumption` → `get_tariff_rates` and joins the results itself. A bill-accurate estimate needs sorting, date-clipped rate selection, payment method, VAT by fuel and date, and half-even rounding (research finding 9), so the server does it in one tool. The existing tools stay; `get_consumption` also gains `page_size` up to 25,000, `group_by=hour`, and sorted output.

```mermaid
flowchart LR
    Agent -->|get_spending| S[Server]
    S -->|account, consumption, rates| K[(Kraken REST)]
    S -->|totals + breakdown| Agent
    Agent -.->|still available| P[list_products, get_product,<br/>get_tariff_rates, get_account,<br/>get_consumption]
```

### The tool takes one call and returns totals plus a breakdown

The contract follows from settled choices (clarification Q2, Q4, Q5):

```ts
get_spending({
  period_from: string,                      // ISO 8601; required
  period_to: string,                        // ISO 8601, exclusive; required
  group_by?: "day" | "week" | "month",      // breakdown buckets, local time; default "month"
  account_number?: string,                  // defaults to OCTOPUS_ACCOUNT_NUMBER
  payment_method?: "DIRECT_DEBIT" | "NON_DIRECT_DEBIT",  // default DIRECT_DEBIT; account has no field
})
→ {
  currency: "GBP", vat_included: true, approximate_fuels: ["gas"]?,
  totals: { total, electricity?: FuelCost, gas?: FuelCost },
  periods: [{ start, end, electricity?: FuelCost, gas?: FuelCost, total }],
  coverage: {...},                          // see "covers only what the meter recorded"
  assumptions: string[],                    // payment method, CV, E7 window
}
FuelCost = { kwh, energy, standing, total }   // £, inc VAT
```

### Meter facts the API lacks come from env vars

| Env var | Default | Why |
| --- | --- | --- |
| `OCTOPUS_E7_NIGHT` | `00:30-07:30`, GMT all year | Not in the API (finding 6); matches the owner's bill (finding 9) |
| `OCTOPUS_GAS_CALORIFIC_VALUE` | `39.5` MJ/m³ | Clarification Q4 |

Both are facts about the meter, set once per install like the API key. The values used appear in `assumptions`.

### The server fetches account, consumption and rates, then joins them per half-hour

```mermaid
sequenceDiagram
    participant Agent
    participant Tool as get_spending
    participant K as Kraken REST
    Agent->>Tool: period, group_by, payment_method?
    Tool->>K: GET /accounts/{n}/
    Note over Tool: import meter points whose agreements overlap the period<br/>(skip is_export)
    loop each meter of each point
        Tool->>K: GET consumption, page_size=25000, all pages
    end
    loop each agreement overlapping the period
        Tool->>K: GET unit rates (standard or day+night), all pages
        Tool->>K: GET standing charges
    end
    Note over Tool: sort half-hours, convert gas m³→kWh,<br/>price each half-hour, add standing per local day,<br/>apply VAT by fuel and date, round, bucket
    Tool-->>Agent: totals, periods, assumptions
```

Rules from the research:

| Rule | Source |
| --- | --- |
| Tariff code → product: drop first two dash parts and trailing region; `2R`/`FLAT2R` use day+night endpoints | Findings 2, 4 |
| Sum all meters on a point; a meter with no data adds nothing | Finding 2 |
| Skip zero-length agreements | Finding 2 |
| Rate rows: filter by `payment_method` (or `null`), pick the row whose `[valid_from, valid_to)` contains the half-hour | Finding 4 |
| Price = `value_exc_vat`; VAT: electricity 5% before 2026-10-01 local, 0% after; gas 5% | Finding 5 |
| Round each half-hour to 0.01 kWh, half-even | Finding 3 |
| Standing charge per local calendar day, rate in force at that day's start | Findings 8, 9 |
| Drop consumption rows outside `[period_from, period_to)` (API returns touching rows) | Finding 3 |

### The estimate covers only what the meter recorded, and says so

Data lags by about a day, and gaps happen (finding 3). The tool:

- moves the period end back to the end of the last local day with data, per fuel;
- costs missing half-hours inside the period as zero and counts them;
- charges standing only for the days costed;
- errors if a fuel has no data at all in the period (for example a non-smart meter).

```ts
coverage: {
  electricity?: { requested_to: string, costed_to: string, missing_half_hours: number },
  gas?:         { requested_to: string, costed_to: string, missing_half_hours: number },
}
```

### Scope

- **In:** import electricity and gas, all properties and meters on the account, any period, DD or non-DD, Economy 7 and flat/variable/fixed/Agile/Go tariffs.
- **Out:** export earnings, tariff comparison, actual bills or balance, Northern Ireland VAT, credits and adjustments.

## Program Design

System Design approved 2026-11-30. Program Design approved 2026-11-30.

### Pure cost logic sits apart from fetching, so tests need no network

```diff
 src/
 ├── client.ts            # krakenGet, summarisePage
+│                        # + krakenGetAll(path, query, opts): follows `next` until done
 ├── index.ts             # mention get_spending in instructions
 ├── tools.ts             # + register get_spending; get_consumption fixes
+├── spending/
+│   ├── tariffs.ts       # parseTariffCode, ratePicker(rows, paymentMethod)
+│   ├── vat.ts           # vatRate(fuel, localDate)
+│   ├── e7.ts            # parseNightWindow(env), isNight(intervalStart, window)
+│   ├── compute.ts       # computeSpending(inputs) → result   (pure, no I/O)
+│   ├── fetch.ts         # loadInputs(account, period, deps) → inputs   (all I/O)
+│   └── index.ts         # getSpending(args): loadInputs + computeSpending
+└── spending/*.test.ts   # unit tests per module + bill fixture test
```

```text
get_spending handler (tools.ts)
  run(() => getSpending(args))
    loadInputs                       # I/O through krakenGet / krakenGetAll
      account → points, meters, agreements in period
      consumption per meter (page_size 25000)
      rates + standing charges per agreement
    computeSpending(inputs, config)  # pure
      sort, clip, coverage
      price each half-hour → energy
      standing per local day
      VAT, round, bucket by group_by
```

The bill fixture test replays the owner's 18 Sep – 9 Nov data (stripped of identifiers) and asserts each bill line within 1%.

### Tests run on vitest

```jsonc
// package.json
"devDependencies": { "vitest": "<current major>" },
"scripts": { "test": "vitest run" }
// tsconfig.json: "exclude": ["src/**/*.test.ts"] so tsc never emits tests into dist/
```

Vitest runs `.ts` directly and resolves `.js` imports. `fetch.ts` tests stub `globalThis.fetch` with `vi.stubGlobal`.

### Usage rounds in integer watt-hours; money stays a float until output

```ts
const wh = Math.round(kwh * 1000);            // exact for 3-decimal input
const rounded = roundHalfEven(wh, 10) / 1000; // integer half-even to 10 Wh
pence += rounded * rateExcVat;                // float; error far below £0.01
// round to £0.01 (half-even) only when reporting
```

No new runtime dependency.

### `computeSpending` takes plain data and config, so every rule is unit-testable

Env vars are read once in `spending/index.ts`; everything below it receives values.

```ts
// spending/compute.ts
type Fuel = "electricity" | "gas";
interface Interval { start: Date; kwhOrM3: number }
interface RateRow { valueExcVat: number; validFrom: Date | null; validTo: Date | null; paymentMethod: string | null }
interface AgreementInputs {
  fuel: Fuel; validFrom: Date; validTo: Date | null;
  registers: "single" | "dual";               // 1R → single; 2R and FLAT2R → dual
  unitRates: RateRow[];                       // single
  dayRates: RateRow[]; nightRates: RateRow[]; // dual
  standingCharges: RateRow[];
}
interface SpendingInputs {
  periodFrom: Date; periodTo: Date;
  fuels: Partial<Record<Fuel, { intervals: Interval[]; gasUnit?: "kWh" | "m3"; agreements: AgreementInputs[] }>>;
}
interface SpendingConfig {
  groupBy: "day" | "week" | "month";
  paymentMethod: "DIRECT_DEBIT" | "NON_DIRECT_DEBIT";
  nightWindow: { startMin: number; endMin: number };   // minutes after 00:00 GMT
  gasCalorificValue: number;
}
export function computeSpending(inputs: SpendingInputs, config: SpendingConfig): SpendingResult;

// spending/fetch.ts
export async function loadInputs(accountNumber: string, from: Date, to: Date): Promise<SpendingInputs>;

// spending/index.ts
export async function getSpending(args: GetSpendingArgs): Promise<SpendingResult>;
```

`gasUnit` comes from `OCTOPUS_GAS_UNIT` (see below), not from the API.

### Synthetic fixtures run in CI; the real-bill fixture stays local

```text
src/spending/__fixtures__/
├── synthetic/*.ts         # committed: small hand-built cases per rule
└── owner-bills.json       # git-ignored: owner's 18 Sep – 17 Nov half-hours + region H rates + bill lines
```

```ts
// spending/bills.test.ts
const fixture = path.join(import.meta.dirname, "__fixtures__/owner-bills.json");  // in .gitignore
describe.skipIf(!existsSync(fixture))("owner bills", () => {
  it.each(bills)("$period within 1%", ...);
});
```

A script `scripts/capture-bill-fixture.ts` (run by the owner with `.env`) writes `owner-bills.json` with identifiers removed.

### Gas unit comes from an env var, with a warning when the result looks wrong

```ts
// OCTOPUS_GAS_UNIT = "m3" (default) | "kWh"
const kwh = unit === "m3" ? m3 * 1.02264 * cv / 3.6 : value;
if (meanKwhPerDay < 1 || meanKwhPerDay > 200)
  assumptions.push(`Gas use of ${meanKwhPerDay.toFixed(1)} kWh/day looks unusual; check OCTOPUS_GAS_UNIT (now ${unit}).`);
```

Final env vars:

| Env var | Default |
| --- | --- |
| `OCTOPUS_E7_NIGHT` | `00:30-07:30` (GMT) |
| `OCTOPUS_GAS_CALORIFIC_VALUE` | `39.5` |
| `OCTOPUS_GAS_UNIT` | `m3` |

Invalid values throw `KrakenError` naming the variable, so the agent can tell the user.

### Paging moves into `client.ts`; existing tools change only at the edges

```ts
// client.ts
export async function krakenGetAll(path: string, query: Query = {}, opts: { auth?: boolean } = {}): Promise<unknown[]>
// follows `next` (absolute URL) via the same auth and error handling; returns concatenated results
```

```diff
 // tools.ts
 const pageSize = z.number().int().min(1).max(1500).optional().describe("Results per page (default 100, max 1500).");
+const consumptionPageSize = z.number().int().min(1).max(25000).optional().describe("Results per page (default 100, max 25000: a year of half-hours).");
 ...
   get_consumption
-    "Use group_by to aggregate, and order_by=period for oldest first (default is newest first)."
+    "Results are sorted oldest first. Use group_by to aggregate. For costs, use get_spending."
-    group_by: z.enum(["day", "week", "month", "quarter"]).optional(),
-    order_by: z.enum(["period", "-period"]).optional(),
+    group_by: z.enum(["hour", "day", "week", "month", "quarter"]).optional(),
-    page_size: pageSize,
+    page_size: consumptionPageSize,
-  (…) => run(async () => summarisePage(await krakenGet(…)))
+  (…) => run(async () => sortByIntervalStart(summarisePage(await krakenGet(…))))
+
+  server.registerTool("get_spending", { title: "Estimate energy spend", description, inputSchema, annotations },
+    (args) => run(() => getSpending(args)));
```

`order_by` is dropped because the API ignores it (finding 3); the tool sorts each page instead. The sort is per page: with `page_size` up to 25,000 a year fits on one page.

`index.ts` instructions and the `README.md` tool table and env var list mention `get_spending` and the three new env vars.

### Tests cover each rule with a small synthetic case

| Test file | Cases |
| --- | --- |
| `tariffs.test.ts` | `E-1R-`, `E-2R-`, `E-FLAT2R-`, `G-1R-` parsing; rate picked by date and payment method; `null` payment method; boundary at `valid_to` |
| `vat.test.ts` | Electricity 5% on 30 Sep 2026, 0% on 1 Oct 2026 (local); gas 5% |
| `e7.test.ts` | Parse `00:30-07:30`; window across midnight (`23:00-06:00`); GMT in summer; invalid string |
| `compute.test.ts` | Half-even rounding ties (`0.015` → `0.02`, `0.025` → `0.02`); unordered input; touching rows clipped; zero-length agreement skipped; mid-period tariff change; standing per local day incl. 23 h/25 h days; coverage clipping and missing count; gas m³ conversion and warning; `group_by` week starts Monday |
| `client.test.ts` | `krakenGetAll` follows `next` over 3 pages with stubbed `fetch` |
| `fetch.test.ts` | Export points skipped; two meters summed; `2R`/`FLAT2R` hit day + night endpoints |
| `bills.test.ts` | Owner's bill lines within 1% (local only) |

## Patterns to Follow

- Tools register through `server.registerTool(name, {title, description, inputSchema, annotations}, handler)` with zod shapes — `src/tools.ts:24-43`
- Handlers wrap work in `run()`, which returns JSON text or `isError` — `src/tools.ts:13-21`
- All HTTP goes through `krakenGet(path, query, {auth})`; user errors throw `KrakenError` — `src/client.ts:11-43`
- Path segments go through `seg()` — `src/client.ts:7-9`
