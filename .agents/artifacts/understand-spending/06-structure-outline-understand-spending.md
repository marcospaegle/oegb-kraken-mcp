---
type: structure-outline
repos:
  - identifier: "github.com/marcospaegle/oegb-kraken-mcp"
    sha: "986f297854bfc3a4b9d07ab5ad7e3da3e1e1f37c"
flow: tdd
---

# Outline: `get_spending` tool

Build `get_spending` in three slices. First add test tooling and fix `get_consumption`. Then ship electricity end to end and check it against the owner's bills. Then add gas. Design: `05-tdd-understand-spending.md`. Facts: `04-research-understand-spending.md`.

## Desired End State

An agent calls `get_spending({ period_from, period_to, group_by })` and gets the cost (VAT included) per fuel: a total plus per-period energy and standing charges, coverage, and assumptions. On the owner's account it lands within 1% of each bill line from 18 Sep to 17 Nov 2026. `get_consumption` returns sorted rows, accepts up to 25,000 per page, and supports `hour`.

## Implementation Overview

- [x] Phase 1: Tests run, and `get_consumption` returns sorted, larger pages
- [x] Phase 2: `get_spending` estimates electricity and matches the owner's bills
- [x] Phase 3: `get_spending` estimates gas, and the docs describe the tool

## ✅ Phase 1: Tests run, and `get_consumption` returns sorted, larger pages

This phase adds vitest and the paging helper the later phases need. It also fixes the three `get_consumption` gaps from research finding 3. It comes first because every later phase depends on `npm test` and `krakenGetAll`.

### Change Outline

```diff
 package.json
+  "devDependencies": { "vitest": "<current major>" }
+  "scripts": { "test": "vitest run" }
 tsconfig.json
+  "exclude": ["src/**/*.test.ts", "src/**/__fixtures__/**"]
 src/
 ├── client.ts            + krakenGetAll, sortByIntervalStart
+├── client.test.ts
 └── tools.ts             get_consumption: page_size ≤ 25000, + "hour", − order_by, sorted output
```

```ts
// client.ts
export async function krakenGetAll(path: string, query?: Query, opts?: { auth?: boolean }): Promise<unknown[]>
// first page via krakenGet; then GET each absolute `next` URL with the same headers/error handling

export function sortByIntervalStart(data: unknown): unknown
// if data.results holds { interval_start }, sort by Date.parse(interval_start) ascending
```

Refactor `krakenGet` so the absolute `next` URL reuses the same header and error code (for example a private `getUrl(url, opts)`). Keep the error messages unchanged.

```diff
   get_consumption
-    "... Use group_by to aggregate, and order_by=period for oldest first (default is newest first). ..."
+    "... Results are sorted oldest first. Use group_by to aggregate. For costs, use get_spending. ..."
-    group_by: z.enum(["day", "week", "month", "quarter"]).optional(),
-    order_by: z.enum(["period", "-period"]).optional(),
+    group_by: z.enum(["hour", "day", "week", "month", "quarter"]).optional(),
-    page_size: pageSize,
+    page_size: consumptionPageSize,   // 1..25000
```

Tests in `client.test.ts` stub `globalThis.fetch` with `vi.stubGlobal`:

| Case | Expect |
| --- | --- |
| 3 pages linked by `next` | Results concatenated in order; 3 fetches; auth header on each |
| 429 on page 2 | Throws `KrakenError` with the rate-limit hint |
| Unordered `results` with mixed `Z`/`+01:00` | `sortByIntervalStart` orders by instant |
| Non-consumption payload | Returned unchanged |

### Validation

#### Automated Verification

- [x] `npm test`: client tests pass
- [x] `npm run build`: compiles; `ls dist` shows no `*.test.js`

#### Manual Verification

- [x] In Claude Code (repo `.mcp.json`) or `npx @modelcontextprotocol/inspector node dist/index.js`, call `get_consumption` for a year with `page_size: 25000`. Expect one page of about 17,500 rows, oldest first. (Verified 2026-11-30: 17,519 rows, 2025-11-30T00:00Z → 2026-11-29T23:30Z.)

## ✅ Phase 2: `get_spending` estimates electricity and matches the owner's bills

This phase delivers the whole tool for electricity: every tariff shape the owner has had (`2R`, `FLAT2R`, fixed, variable), E7 split, VAT by date, coverage, and buckets. Gas waits for Phase 3 because the owner's account cannot check it.

### Change Outline

```text
src/spending/
├── tariffs.ts          parseTariffCode, pickRate
├── vat.ts              vatRate
├── e7.ts               parseNightWindow, isNight
├── compute.ts          computeSpending (pure)
├── fetch.ts            loadInputs (all I/O)
├── index.ts            getSpending: reads env, loadInputs → computeSpending
├── *.test.ts           one per module
├── bills.test.ts       skips unless __fixtures__/owner-bills.json exists
└── __fixtures__/
    └── synthetic/      committed hand-built cases
scripts/capture-bill-fixture.ts   self-contained; node --env-file=.env scripts/capture-bill-fixture.ts
.gitignore              + src/spending/__fixtures__/owner-bills.json
```

Contracts (from the TDD):

```ts
// tariffs.ts
parseTariffCode("E-FLAT2R-OE-FIX-12M-25-09-27-H")
  → { fuel: "electricity", registers: "dual", productCode: "OE-FIX-12M-25-09-27", region: "H" }
pickRate(rows: RateRow[], at: Date, paymentMethod): RateRow   // payment match or null; valid_from ≤ at < valid_to
// vat.ts
vatRate(fuel: Fuel, at: Date): number    // electricity 0.05 before 2026-10-01 Europe/London, else 0; gas 0.05
// e7.ts
parseNightWindow("00:30-07:30") → { startMin: 30, endMin: 450 }   // throws KrakenError naming OCTOPUS_E7_NIGHT
isNight(start: Date, w): boolean                                   // UTC minutes; handles windows across midnight
```

`computeSpending(inputs, config)` steps, per fuel:

```text
drop intervals outside [periodFrom, periodTo); sort
costedTo = end of last local day with data; count missing half-hours up to costedTo
for each interval
  agreement = one containing start (skip zero-length)
  kWh = roundHalfEven(Math.round(v*1000), 10) / 1000
  rate = single ? pickRate(unit) : isNight ? pickRate(night) : pickRate(day)
  energyPence += kWh × rate.valueExcVat × (1 + vatRate(fuel, start))
for each local day in [periodFrom, costedTo)
  standingPence += pickRate(standing, localMidnight).valueExcVat × (1 + vatRate(fuel, localMidnight))
bucket by groupBy (local day / Monday week / month); round £ half-even at output
```

`loadInputs` reads the account and picks import points (`!is_export`) with agreements overlapping the period. It reads each meter's consumption with `page_size: 25000` via `krakenGetAll`, and each agreement's rates via `krakenGetAll` with `period_from`/`period_to` set to the agreement clipped to the period. `getSpending` validates `period_from < period_to`, falls back to `OCTOPUS_ACCOUNT_NUMBER`, and defaults `payment_method` to `DIRECT_DEBIT`.

Register in `tools.ts`:

```ts
server.registerTool("get_spending", {
  title: "Estimate energy spend",
  description: "Estimated cost (inc. VAT) of the user's electricity and gas for a period, from smart-meter data and tariff rates. " +
    "Needs OCTOPUS_API_KEY. Returns totals, a day/week/month breakdown split into energy and standing charges, coverage, and assumptions.",
  inputSchema: { period_from: isoDate, period_to: isoDate, group_by: z.enum(["day","week","month"]).optional(),
                 account_number: z.string().min(1).optional(), payment_method: z.enum(["DIRECT_DEBIT","NON_DIRECT_DEBIT"]).optional() },
  annotations,
}, (args) => run(() => getSpending(args)));
```

Tests (synthetic, committed):

| File | Cases |
| --- | --- |
| `tariffs.test.ts` | `E-1R-`, `E-2R-`, `E-FLAT2R-`, `G-1R-`; bad code throws; `pickRate` by date, DD vs non-DD, `null` method, `valid_to` boundary, open `valid_to` |
| `vat.test.ts` | 30 Sep 2026 23:30 BST → 0.05; 1 Oct 2026 00:00 BST → 0; gas → 0.05 |
| `e7.test.ts` | `00:30-07:30`; `23:00-06:00`; a BST date uses GMT minutes; `"7am-midnight"` throws naming the env var |
| `compute.test.ts` | Ties `0.015`→`0.02`, `0.025`→`0.02`; shuffled input; touching row at `periodTo` dropped; zero-length agreement skipped; tariff change mid-period; 23 h and 25 h days give one standing charge each; coverage clips at last full day and counts 1 missing slot; week buckets start Monday |
| `fetch.test.ts` | Stubbed fetch: export point skipped; two meters summed (one empty); `FLAT2R` agreement requests day + night endpoints |
| `bills.test.ts` | Owner's 6 bill lines, each within 1% (local only) |

`capture-bill-fixture.ts` fetches the account, consumption for 18 Sep – 18 Nov 2026 and the five agreements' rates. It writes them, with MPAN, serials and account number removed, plus the bill lines from finding 9, to `owner-bills.json`.

### Validation

#### Automated Verification

- [x] `npm test`: all synthetic tests pass; `bills.test.ts` reports skipped when the fixture is absent
- [x] `node --env-file=.env scripts/capture-bill-fixture.ts && npm test`: the bill test runs and passes (owner's machine)
- [x] `npm run build`: compiles
- [x] `git status --short` does not list `owner-bills.json`

#### Manual Verification

- [x] In Claude Code, ask "What did I spend on electricity in October 2026, by week?" Expect about £143 total, weekly rows, `assumptions` naming Direct Debit and the E7 window, and `coverage` with 0 missing.
- [x] Ask for "this month". Expect `coverage.electricity.costed_to` to be the last full day, not today.
- [x] Set `OCTOPUS_E7_NIGHT=bad` and call again. Expect an error naming the variable.

## ✅ Phase 3: `get_spending` estimates gas, and the docs describe the tool

This phase adds gas: unit choice, m³ → kWh, CV, 5% VAT, and the size warning. It finishes with the server instructions and README.

### Change Outline

```diff
 src/spending/
   index.ts     + read OCTOPUS_GAS_UNIT (m3 | kWh, default m3), OCTOPUS_GAS_CALORIFIC_VALUE (default 39.5)
   compute.ts   + gas: kWh = m3 × 1.02264 × cv ÷ 3.6 when unit = m3; warning when mean kWh/day ∉ [1, 200]
                + approximate_fuels: ["gas"]; assumptions list unit and CV
   fetch.ts     + gas_meter_points → /gas-meter-points/{mprn}/meters/{serial}/consumption/, G-1R rates
 src/index.ts   instructions: "For costs, call get_spending."
 README.md      + get_spending row; + OCTOPUS_E7_NIGHT, OCTOPUS_GAS_UNIT, OCTOPUS_GAS_CALORIFIC_VALUE; + example prompt
```

Tests (synthetic):

| File | Cases |
| --- | --- |
| `compute.test.ts` | 10 m³ at CV 39.5 → 112.21 kWh; `unit=kWh` passes through; gas VAT 5% after 1 Oct 2026; 0.2 kWh/day and 500 kWh/day both warn; `approximate_fuels` set only when gas is present |
| `fetch.test.ts` | Gas point fetched; account with gas only returns no electricity key |
| `index.test.ts` | `OCTOPUS_GAS_CALORIFIC_VALUE=abc` and `OCTOPUS_GAS_UNIT=litres` throw naming the variable |

### Validation

#### Automated Verification

- [x] `npm test`: all tests pass
- [x] `npm run build`: compiles

#### Manual Verification

- [x] On the owner’s account (no gas), the result has no `gas` key and no gas assumptions.
- [x] Read the README additions: env vars and defaults are clear to a new user.

## Open Questions

1. **Version bump** — release `get_spending` as 0.3.0 (`package.json`, `src/index.ts`)? Not decided in the TDD.
