---
date: "2026-11-30T22:20:00+00:00"
repos:
  - identifier: "github.com/marcospaegle/oegb-kraken-mcp"
    sha: "986f297854bfc3a4b9d07ab5ad7e3da3e1e1f37c"
topic: "Energy cost data in the Kraken REST API and this server"
type: research
tags: [research, kraken-rest-api, consumption, tariffs, vat, economy-7, mcp-tools]
status: complete
flow: tdd
---

# Research: Energy cost data in the Kraken REST API and this server

## Research Question

From `03-research-questions-understand-spending.md`:

1. Account response: meter points, meters, agreements, payment method, tariff → product code
2. Consumption response: intervals, timezones, units, `group_by`, gaps, paging, SMETS1 vs SMETS2 gas
3. Rates response: shape, `valid_from`/`valid_to`, `payment_method`, order, period filters, tariff types
4. Economy 7: day/night registers and hours
5. Server internals: `krakenGet`, `summarisePage`, `run()`, build/lint/test setup
6. Rate limits and request volume
7. Calorific value, volume correction, standing-charge days, VAT on bills

## Research Methodology

This document describes the current system using facts from code, the live OpenAPI schema, the official REST guides, live API calls, and public web sources. Open questions name behaviour that still needs tracing.

| Source | How used |
| --- | --- |
| `src/*.ts`, `package.json`, `tsconfig.json`, `README.md` | Read in full |
| OpenAPI schema `GET /v1/schema/?format=json` | Downloaded and parsed |
| [API Endpoints guide](https://developer.oegb-kraken.energy/guides/rest/api-endpoints/), [REST API basics](https://developer.oegb-kraken.energy/guides/rest/rest-api-basics/) | Read in full |
| Public rate endpoints (VAR, Agile, Go, Fixed, Prepay, E7, FLAT2R; regions C and H) | `curl` on 2026-11-30 |
| Owner's account and consumption (key from the repo's `.env`) | `curl` on 2026-11-30: account, 13 months of half-hours, every `group_by`, boundary queries. Identifiers are left out of this document |
| Web (billing, E7 hours, VAT, rate limits) | Search plus a research subagent; links inline |

## Summary

The server is five thin `GET` passthroughs. Each tool fetches one page from one endpoint and returns raw JSON. No helper fetches every page, joins endpoints, or computes anything. There are no tests, no test runner and no linter; `npm run build` (`tsc`) is the only check.

The REST API has every input a cost estimate needs except three: the account's payment method, which half-hours count as Economy 7 night, and the gas calorific value. The account lists meters and dated tariff agreements. Consumption comes in half-hours or local-midnight buckets. Rates come as dated rows, and a period filter returns every row that overlaps the window.

Four findings change how a cost must be computed:

| Finding | Consequence |
| --- | --- |
| `value_inc_vat` uses the VAT rate on the row's latest day up to today. Electricity VAT fell from 5% to 0% on 1 Oct 2026 | Historical totals must apply VAT per fuel and day to `value_exc_vat` |
| Consumption rows come back **unordered**, whatever `order_by` says | Sort client-side before joining with rates |
| One `page_size=25000` call returns a full year (18,911 rows, ~2 MB, ~2 s) | The server's 1500 cap costs 12× the requests |
| Tariff codes include `E-FLAT2R-` (flat price on a dual-register meter) and agreements can last zero seconds | Code parsing and agreement selection must handle both |

The owner's account is **electricity only, on Economy 7**, so the gas 5% target cannot be checked against the owner's bill. Against the owner's electricity bills, consumption × DD `value_exc_vat` + standing charge, with VAT applied by date, lands **+0.02% over 18 Sep – 9 Nov** and −0.45% for the first E7 week (finding 9).

## Detailed Findings

### 1. The server is five single-page passthroughs with no tests

```text
registerTools(server)                     src/tools.ts:23
  list_products     → GET /products/                                     (public)
  get_product       → GET /products/{code}/                              (public)
  get_tariff_rates  → GET /products/{p}/{fuel}-tariffs/{t}/{rate_type}/  (public)
  get_account       → GET /accounts/{n}/                                 (auth)
  get_consumption   → GET /{fuel}-meter-points/{id}/meters/{serial}/consumption/ (auth)
each handler
  run(fn)                                 src/tools.ts:13
    krakenGet(path, query, {auth})        src/client.ts:11
    summarisePage(data)                   src/client.ts:51
    JSON.stringify(data, null, 2) → one text content block
```

| Part | Behaviour | Where |
| --- | --- | --- |
| `krakenGet` | Builds URL from `OCTOPUS_API_BASE_URL` (default `https://api.oegb-kraken.energy/v1`), drops `undefined`/`""` params, sends Basic auth (`key:`) whenever a key exists, throws `KrakenError` with a hint for 401/403/404/429 plus the first 500 chars of the body. No retry, no backoff | `src/client.ts:1-43` |
| `seg` | `encodeURIComponent(value.trim())` for path segments | `src/client.ts:7-9` |
| `summarisePage` | Replaces `next` URL with integer `next_page`; drops `previous` | `src/client.ts:51-60` |
| `run()` | Wraps result as JSON text; `KrakenError` → message, other errors → `Unexpected error:`; sets `isError` | `src/tools.ts:13-21` |
| Shared zod schemas | `isoDate` (string, described only), `page` (int ≥ 1), `pageSize` (1–1500) | `src/tools.ts:7-11` |
| Account default | `get_account` falls back to `OCTOPUS_ACCOUNT_NUMBER` | `src/tools.ts:106-114` |
| Server instructions | Describe the account → consumption + rates flow | `src/index.ts:6-17` |

Gaps against the API:

```diff
 get_consumption inputSchema
-  page_size: 1..1500                 # API accepts 25000 (verified live)
-  group_by: day|week|month|quarter   # API also accepts hour (verified live)
```

The tool description also says results are newest first by default and `order_by=period` gives oldest first (`src/tools.ts:125`). Live data contradicts both (finding 3).

#### Testing Patterns

No tests exist. `package.json` has `build`, `start` and `prepublishOnly` only; no test or lint script, no test dependency. TypeScript `strict` is on. Dependencies: `@modelcontextprotocol/sdk ^1.32.2`, `zod ^4.6.7`, `typescript ^7.0.2`. `fetch` is the global Node fetch (Node ≥ 18), so a test could stub `globalThis.fetch`. `.env` was not git-ignored; `.env` was added to `.gitignore` during this research.

### 2. The account gives dated tariff agreements per meter point, but no payment method

`GET /v1/accounts/{number}/` is **missing from the OpenAPI schema**, but works live. The owner's response:

```text
account { number, properties[] }
  property { id, moved_in_at, moved_out_at, address_*, town, county, postcode,
             electricity_meter_points[], gas_meter_points[] }       # owner: 2 properties, gas_meter_points empty
    electricity_meter_point { mpan, profile_class, consumption_day, consumption_night,
                              meters[], agreements[], is_export }
      meter { serial_number, registers[] { identifier, rate: "DAY"|"NIGHT", is_settlement_register } }
      agreement { tariff_code, valid_from, valid_to | null }
    gas_meter_point { mprn, consumption_standard, meters[] { serial_number }, agreements[] }   # from guide
```

Single-rate meters show `consumption_standard` and one `STANDARD` register (guide). E7 meters show `consumption_day`/`consumption_night` and `DAY`/`NIGHT` registers (live). Register identifiers vary by meter (`R1`/`R2`, `01`/`02`, `1`/`2`).

The owner's current meter point, agreement by agreement:

| Tariff code | From | To | Note |
| --- | --- | --- | --- |
| `E-2R-HELPFUL-24M-19-04-01-H` | 2020-10-18 | 2022-10-18 | |
| `E-2R-VAR-22-04-02-H` | 2022-10-18 | 2023-04-01 | |
| `E-2R-VAR-22-11-01-H` | 2023-04-01 | 2025-09-30 | |
| `E-2R-OE-FIX-12M-25-09-27-H` | 2025-09-30 | 2025-09-30 | **Zero length** |
| `E-FLAT2R-OE-FIX-12M-25-09-27-H` | 2025-09-30 | 2026-09-30 | Flat price on E7 meter |
| `E-FLAT2R-VAR-22-11-01-H` | 2026-09-30 | 2026-11-10 | Flat; fixed rolled to variable |
| `E-2R-VAR-22-11-01-H` | 2026-11-10 | `null` | Day/night split again |

| Question | Answer |
| --- | --- |
| Open-ended agreement | `valid_to: null` |
| Timestamps | Mixed offsets in one list: `…Z` and `…+01:00` |
| Several meters per point | Yes. The owner's point has two meters; one returns **no consumption at all**, the other has all of it. Nothing marks which is live |
| Several properties | Yes, with `moved_in_at`/`moved_out_at`; the old property has its own MPAN |
| Export | `is_export` on electricity points |
| Payment method | **No field** |

Tariff code → product code:

```text
<fuel>-<registers>-<product code>-<region>
E-1R-VAR-22-11-01-C             →  VAR-22-11-01
E-2R-VAR-22-11-01-H             →  VAR-22-11-01
E-FLAT2R-OE-FIX-12M-25-09-27-H  →  OE-FIX-12M-25-09-27
G-1R-VAR-22-11-01-N             →  VAR-22-11-01
```

Strip the first two dash-separated parts and the trailing region letter. `1R` = single register, `2R` = Economy 7, `FLAT2R` = one price on an E7 meter. `get_product` also lists a `four_rate_ev_electricity_tariffs` group, not sampled.

#### Testing Patterns

No tests. Checked live against the owner's account.

### 3. Consumption returns unordered local-offset intervals; `group_by` buckets by local midnight

```json
{ "consumption": 0.078, "interval_start": "2023-03-26T00:30:00Z", "interval_end": "2023-03-26T02:00:00+01:00" }
```

| Topic | Fact | Source |
| --- | --- | --- |
| Units | Electricity kWh to 0.001. Gas: SMETS1 kWh, SMETS2 m³ | Guide |
| Unit field | None | Schema |
| `consumption` type | JSON number (schema says string) | Live |
| Timestamps | `Z` in GMT, `+01:00` in BST, switching mid-interval at clock changes | Live |
| No period given | Last 7 days (336 rows) | Live |
| `period_from` / `period_to` | Returns every interval that **touches** the window: `00:00Z–01:00Z` gives 3 rows, including the slot starting at `01:00Z`; `00:10Z–00:50Z` gives 2 | Live |
| Timezone-less params | Read as Europe/London | Live, basics guide |
| **Order** | **Not guaranteed.** Default and `order_by=period` both returned unordered rows at `page_size` 1500, 5000 and 25000; small responses were sometimes ordered | Live |
| `page_size` | 25,000 works: Nov 2025 → Nov 2026 came back in one call, 18,911 rows, ~2 MB, ~2 s | Live |
| Gaps | 1 missing half-hour in 18,912 (2026-02-18 01:30Z); no zero-filled rows; no duplicates | Live |
| Billing rounding | Round each value to 0.01 kWh, half to even, before × price | Guide |

`group_by` buckets, all checked live:

| `group_by` | Bucket start | Example |
| --- | --- | --- |
| `hour` | Local hour | `2026-06-01T01:00:00+01:00` |
| `day` | Local midnight; 25 h and 23 h days at clock changes | `2026-10-25T00:00:00+01:00 → 2026-10-26T00:00:00Z` |
| `week` | Monday, local midnight | `2026-11-02T00:00:00Z` |
| `month` | 1st, local midnight | `2026-10-01T00:00:00+01:00 → 2026-11-01T00:00:00Z` |
| `quarter` | 1 Jan/Apr/Jul/Oct, local midnight | `2026-07-01T00:00:00+01:00` |

Buckets keep their full-period labels but sum only the intervals that touch the window. A day query ending at `2026-10-27T00:00Z` returned a `2026-10-27` bucket of 1.478 kWh: the single slot starting at `period_to`. Grouped results are unordered too. October's month bucket (486.325 kWh) equals the sum of its 1,490 half-hours.

#### Testing Patterns

No tests. Checked live.

### 4. Rates are dated rows; a period filter returns every overlapping row

```ts
{ value_exc_vat: number; value_inc_vat: number;   // pence, per kWh or per day
  valid_from: string | null; valid_to: string | null;  // UTC "Z"; null valid_to = still active
  payment_method: string | null }
```

Live results:

| Tariff | Rows | `payment_method` | Shape |
| --- | --- | --- | --- |
| `VAR-22-11-01` (1R, 2R, FLAT2R) | Quarterly steps | `DIRECT_DEBIT` / `NON_DIRECT_DEBIT` pairs | Region C 1R DD 26.5956p, region H 2R DD day 33.1644p / night 13.7966p since `2026-09-30T23:00Z` |
| `AGILE-24-10-01` unit rate | 38,736 (26 pages at 1500) | `null` | One row per half-hour |
| `AGILE-24-10-01` standing charge | 1 | `null` | 37.6525p/day since 2024-09-30 |
| `GO-VAR-22-10-14` | 3 for one day | `null` | Alternating segments: 9.4p `00:30–05:30Z`, 34.5297p otherwise |
| `OE-FIX-12M-25-09-27` (2R, FLAT2R) | 2 unit-rate rows, 1 standing | `null` | **Fixed price changed mid-term on 2026-03-31** (e.g. FLAT2R 24.5975p → 21.2575p) |
| `OE-FIX-12M-26-11-27` | 1 | `null` | One open-ended row |
| `SMART-PREPAY-VAR-22-10-22` | 16 | `null` | Quarterly steps |

| Behaviour | Fact |
| --- | --- |
| E7 / FLAT2R tariffs | `standard-unit-rates` returns `{"detail":"This tariff has day and night rates, not standard."}`. Use `day-unit-rates` + `night-unit-rates` |
| FLAT2R | Day and night rates are identical |
| Period filter | Returns every overlapping row: window 15 Sep – 15 Oct 2026 returned the Jul–Sep and the Oct–open rows; an Agile window `02:40Z–02:50Z` returned the `02:30–03:00` slot |
| Order | Newest first (all samples) |
| `page_size` | Max 1500 (schema) |
| `get_product` | Tariffs keyed by region, then `varying` (seen for VAR) or `direct_debit_monthly` (guide) |

Only the standard variable tariff splits by payment method. Fixed, Agile, Go and Prepay have one `null` row per period.

#### Testing Patterns

No tests. Checked live.

### 5. `value_inc_vat` uses today's VAT rate for still-active rows, so it is wrong across the Oct 2026 VAT cut

The schema describes `value_inc_vat` as the exclusive amount grossed up "at the market reduced rate on the latest day this charge is in force that is not after today… Charges still in force use today."

Domestic electricity VAT in Great Britain fell from 5% to 0% on 1 Oct 2026; gas stays at 5% ([vatcalc](https://www.vatcalc.com/uk/uk-cuts-domestic-energy-vat-from-5-to-0-oct-2026/), [EDF](https://www.edfenergy.com/energywise/vat-cut-on-electricity-bills-2026)). Live data:

| Row | `valid_from` | exc | inc | Implied VAT |
| --- | --- | --- | --- | --- |
| VAR elec DD unit (C) | 2026-06-30T23:00Z | 25.0927 | 26.347335 | 5% |
| VAR elec DD unit (C) | 2026-09-30T23:00Z | 26.5956 | 26.5956 | 0% |
| Agile half-hour (C) | 2026-09-30T22:30Z | 25.35 | 26.6175 | 5% |
| Agile half-hour (C) | 2026-09-30T23:00Z | 25.06 | 25.06 | 0% |
| VAR gas DD unit (C) | 2026-09-30T23:00Z | 7.7583 | 8.146215 | 5% |
| **Agile standing charge (C)** | **2024-09-30, open** | 37.6525 | 37.6525 | **0% for every day since 2024** |
| **Owner's FLAT2R fixed standing charge (H)** | **2025-09-26, open** | 41.5854 | 41.5854 | **0% for Oct 2025 – Sep 2026, billed at 5%** |
| Owner's FLAT2R fixed unit rate (H) | 2026-03-31, open | 21.2575 | 21.2575 | 0% for Apr – Sep 2026, billed at 5% |

```text
cost_inc_vat(day) = value_exc_vat × (1 + vat_rate(fuel, day))
vat_rate(electricity, day) = 0.05 before 2026-10-01 local, 0.00 from then
vat_rate(gas, day)         = 0.05
```

The end date of the electricity cut is unsettled: 31 Mar 2027 in most sources, extended to 30 Jun 2027 at the 28 Oct 2026 Budget in one.

#### Testing Patterns

None in code. Checked live.

### 6. The API does not give Economy 7 hours, but the owner's usage shows a GMT-fixed night load

No endpoint, field or register value gives switching times. The account's registers say only `DAY`/`NIGHT`. Consumption takes MPAN + serial, with no register parameter, and returns one combined figure per half-hour.

Public sources say E7 night is seven hours, set by region and meter; some meters follow clock time and others stay on GMT ([EDF](https://www.edfenergy.com/for-home/energywise/all-you-need-know-about-economy-7), [OVO forum](https://forum.ovoenergy.com/my-account-140/can-you-tell-me-my-day-night-switching-times-for-economy-7-50/index3.html), [MSE](https://forums.moneysavingexpert.com/discussion/5321254/changing-economy-7-times/p2)).

The owner's average use per half-hour (kWh, local time) shows a timed load starting at 00:00 UTC in both seasons:

| Local time | 00:00 | 00:30 | 01:00 | 01:30 | 02:00 | 02:30 | 03:00 | daytime |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Nov 10–29 (GMT) | **1.50** | **1.56** | **1.59** | **1.38** | 0.64 | 0.51 | 0.39 | 0.2–0.4 |
| Jul (BST) | 0.14 | 0.14 | **1.53** | **1.63** | **1.13** | 0.53 | 0.45 | 0.2–0.3 |

This is inference: it shows when a timed appliance runs, not where the meter switches registers.

#### Testing Patterns

None.

### 7. Rate limits are undocumented; a year of data takes a handful of requests

The REST guides and schema state no rate limit. The server maps `429` to "Rate limited by the Kraken API: wait and retry" (`src/client.ts:36-37`). About 25 requests in quick succession during this research hit no limit. Community reports mention throttling only for polling faster than ~30 s ([openHAB](https://community.openhab.org/t/oh4-octopus-energy-uk-real-time-electricity-consumption-data-with-home-mini/160187), [BottlecapDave FAQ](https://bottlecapdave.github.io/HomeAssistant-OctopusEnergy/faq)).

Requests for one year, one electricity + one gas meter:

| Data | API max page | Requests | With today's tool cap (1500) |
| --- | --- | --- | --- |
| Account | — | 1 | 1 |
| Electricity half-hours | 25,000 | 1 | 12 |
| Gas half-hours | 25,000 | 1 | 12 |
| Agile unit rates | 1500 | 12 | 12 |
| VAR / Fixed / Go / E7 rates | 1500 | 1 per rate type | 1 per rate type |
| Standing charges | 1500 | 1 per fuel | 1 per fuel |
| **Total, Agile + gas** | | **~17** | **~39** |

Each agreement in the window adds its own rate and standing-charge calls.

#### Testing Patterns

None.

### 8. Bills compute gas kWh with a period-average CV, then add VAT per fuel subtotal

| Convention | Fact | Source |
| --- | --- | --- |
| Volume correction | 1.02264 for supplies under 732,000 kWh/yr | [Gas (Calculation of Thermal Energy) Regs 1996, reg 2](https://www.legislation.gov.uk/uksi/1996/439/regulation/2) |
| Formula | kWh = m³ × 1.02264 × CV ÷ 3.6 (× 2.83 first for imperial ft³ meters) | [Octopus annotated statement](https://octopus.energy/documents/2634/Annotated_Statement_rebranded.pdf), via search |
| CV on bills | Average over the billing period, one decimal (sample 38.0); typical 38–40 MJ/m³ | Same; forum reports |
| Standing charge | Days × daily rate (sample: 16 days × 26.16p = £4.19) | Annotated statement |
| VAT | Applied to each fuel's subtotal (sample: £11.35 gas → £0.57 VAT) | Annotated statement, via search summary |
| Consumption rounding | 0.01 kWh, half to even | API Endpoints guide |

With a 39.5 default, a true CV of 38.0–40.0 moves gas kWh by −3.8% to +1.3%.

### 9. The estimate method matches the owner's bills to within 1%

The owner pays by Direct Debit and supplied bill lines (VAT included). Method: for each bill period, take the half-hours from local midnight on the first day to local midnight after the last day, round each half-hour half-even to 0.01 kWh, multiply by the DD `value_exc_vat` in force, add days × DD standing charge, then apply VAT for the fuel and date.

| Bill period | Tariff | VAT | kWh | Estimate | Bill | Diff |
| --- | --- | --- | --- | --- | --- | --- |
| 18–29 Sep 2026 | `E-FLAT2R-OE-FIX-12M-25-09-27-H` | 5% | 168.12 | £42.76 | £42.78 | −0.05% |
| 30 Sep 2026 | `E-FLAT2R-VAR-22-11-01-H` (Jul–Sep rates) | 5% | 10.42 | £3.22 | £3.19 | +0.94% |
| 1–17 Oct 2026 | `E-FLAT2R-VAR-22-11-01-H` | 0% | 259.99 | £76.68 | £76.68 | 0.00% |
| 18 Oct – 9 Nov 2026 | `E-FLAT2R-VAR-22-11-01-H` | 0% | 397.48 | £115.85 | £115.82 | +0.03% |
| **18 Sep – 9 Nov** | | | | **£238.51** | **£238.47** | **+0.02%** |
| 10–17 Nov 2026 | `E-2R-VAR-22-11-01-H`, night 00:30–07:30 | 0% | 146.98 | £40.09 | £40.27 | −0.45% |

Three checks against the method:

- **`value_inc_vat` fails.** For 18–29 Sep it gives £40.73 (−4.79%), because the fixed tariff's rows are still active and carry today's 0% VAT (finding 5).
- **Bills split at tariff and price changes.** Octopus billed 30 Sep alone: the day the fixed tariff ended and the variable tariff's last Jul–Sep price applied.
- **Night window fit.** For the E7 period, a seven-hour night window was tried at every half-hour start. 00:30–07:30 fits best (−0.45%); 01:00 gives +4.12% and 23:00 gives −4.75%. All of November is GMT, so this cannot tell a GMT-fixed meter from a clock-time one; the summer usage pattern (finding 6) points to GMT.

Payment method matters: for October, non-DD rates give £152.77 against £143.08 for DD (6.8% apart).

#### Testing Patterns

None. Computed from live data and the owner's bill lines.

## Code References

All repository files in scope (exhaustive for `src/`):

| File | Role |
| --- | --- |
| `src/client.ts:1` | `BASE_URL` from `OCTOPUS_API_BASE_URL` |
| `src/client.ts:11-43` | `krakenGet`: auth, query building, error hints |
| `src/client.ts:51-60` | `summarisePage`: `next` URL → `next_page` |
| `src/tools.ts:5-11` | Annotations, `isoDate`, `page`, `pageSize` (max 1500) |
| `src/tools.ts:13-21` | `run()` output and error wrapper |
| `src/tools.ts:63-89` | `get_tariff_rates` |
| `src/tools.ts:91-116` | `get_account` and `OCTOPUS_ACCOUNT_NUMBER` fallback |
| `src/tools.ts:118-149` | `get_consumption` (`group_by` lacks `hour`; description claims ordering) |
| `src/index.ts:6-17` | Server name, version, instructions |
| `package.json` | Scripts, deps, Node ≥ 18 |
| `tsconfig.json` | `strict`, `NodeNext`, `src` → `dist` |
| `README.md` | Tool table, env vars, install |
| `.gitignore` | Now includes `.env` |

External: OpenAPI schema `https://api.oegb-kraken.energy/v1/schema/?format=json` · [API Endpoints guide](https://developer.oegb-kraken.energy/guides/rest/api-endpoints/) · [REST API basics](https://developer.oegb-kraken.energy/guides/rest/rest-api-basics/)

## Architecture Documentation

```mermaid
flowchart LR
    Agent -->|tool call| MCP[McpServer stdio<br/>src/index.ts]
    MCP --> T[registerTools<br/>src/tools.ts]
    T --> R["run()"]
    R --> K["krakenGet()"]
    K -->|GET, Basic auth| API[(Kraken REST v1)]
    K --> S["summarisePage()"]
    S --> R
    R -->|JSON text| Agent
```

Each tool maps to one endpoint and one page. Today an agent estimating cost must page through results, sort them, map tariff code to product code, pick rates by payment method and date, convert gas m³, split E7 usage, and apply VAT, all in its own reasoning.

Inputs per cost line:

```mermaid
flowchart TD
    A[account.agreements<br/>tariff_code, valid_from/to] --> P[product code + fuel + 1R/2R/FLAT2R]
    P --> UR[unit rates<br/>standard or day/night]
    P --> SC[standing charges]
    C[consumption<br/>unordered, kWh or m³] --> E[energy cost]
    UR --> E
    CV[CV: not in API] --> E
    E7[E7 hours: not in API] --> E
    SC --> D[standing cost = days × p/day]
    PM[payment method: not in API] --> UR
    PM --> SC
    VAT[VAT by fuel and date] --> E
    VAT --> D
```

## Open Questions

1. **E7 switching times** — the API gives none. The owner's bill fits 00:30–07:30 in GMT; whether the window shifts in BST is unconfirmed until a summer E7 bill exists.
2. **30 Sep 3p difference** — the one-day bill is £0.03 below the estimate; likely rounding, not traced.
3. **Gas behaviour** — the owner has no gas, so SMETS2 m³ data and the 5% target are untested on a real account.
4. **Electricity VAT end date** — 31 Mar 2027 or 30 Jun 2027.
5. **Octopus CV method** — period average on bills; source of daily values undocumented.
