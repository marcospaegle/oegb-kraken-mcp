---
type: research-questions
repos:
  - identifier: "github.com/marcospaegle/oegb-kraken-mcp"
    sha: "986f297854bfc3a4b9d07ab5ad7e3da3e1e1f37c"
flow: tdd
---

# Research Questions: Energy cost data in the Kraken REST API and this server

## Key Context Pointers

- `src/client.ts`: `krakenGet` (auth, errors), `summarisePage` (pagination)
- `src/tools.ts`: the five registered tools, `run()` wrapper, shared zod schemas
- `src/index.ts`: server instructions
- `README.md`: tool list, env vars
- REST schema: https://api.oegb-kraken.energy/v1/schema/
- REST docs: https://developer.oegb-kraken.energy/rest/

## Questions

1. **Account response.** What does `GET /accounts/{number}/` return for meter points, meters and agreements? Cover the fields (`tariff_code`, `valid_from`/`valid_to`), open-ended agreements, several meters per point, export MPANs, and any field that shows payment method. How does a tariff code map to its product code?
2. **Consumption response.** What do `/{fuel}-meter-points/.../consumption/` intervals look like (`interval_start`/`interval_end`, timezone, units)? How does `group_by` align day/week/month/quarter buckets in BST/GMT? What happens with missing intervals, `page_size` limits and page counts across a month or year? How can a caller tell SMETS1 kWh gas from SMETS2 m³?
3. **Rates response.** What shape do `standard-unit-rates`, `day-/night-unit-rates` and `standing-charges` take? Cover `valid_from`/`valid_to` (null ends), the `payment_method` values and how often each appears, newest-first order, and how period filters treat rates that straddle the window. How do fixed, variable, Agile (half-hourly) and Economy 7 tariffs differ here?
4. **Economy 7 and time-of-use.** For dual-register (`E-2R-`) meters, how does consumption relate to day/night registers? Does the API state which half-hours are day vs night, or must the caller infer them?
5. **Server internals.** How do `krakenGet`, `summarisePage` and `run()` handle auth, errors, pagination and output today? Do any helpers fetch every page or call other tools' endpoints internally? What build, lint and test setup exists (`package.json`, `tsconfig.json`)? Are there tests?
6. **Rate limits and volume.** What does the API document about rate limits, max `page_size` and response size? Roughly how many requests does a year of half-hourly consumption plus Agile rates take?
7. **Calorific value and billing conventions.** What CV and volume-correction factor (1.02264) does Octopus use on bills? Is standing charge billed per calendar day in local time? How is VAT rounded on bills? Use public sources.
