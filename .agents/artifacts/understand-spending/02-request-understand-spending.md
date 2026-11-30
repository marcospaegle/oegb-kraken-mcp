---
type: request
repos:
  - identifier: "github.com/marcospaegle/oegb-kraken-mcp"
    sha: "986f297854bfc3a4b9d07ab5ad7e3da3e1e1f37c"
---

# Original Request: Let agents tell users what their energy costs

> Help me understand what I'm spending

Desired result: an agent can answer "what am I spending, and where does it go?" from the user's own meter data. It gives an estimated cost (inc. VAT) for any period as a total plus a day/week/month breakdown, split into energy cost and standing charge for each fuel. Electricity should land within 2% of the Octopus bill, and gas within 5%.

Settled choices (from the clarification doc):

- REST only: consumption × unit rates + standing charges. No GraphQL, bills, balance or tariff comparison.
- SMETS2 gas m³ → kWh uses a default CV of 39.5 MJ/m³, overridable by an env var (e.g. `OCTOPUS_GAS_CALORIFIC_VALUE`). Gas totals are labelled approximate.
- Use Direct Debit rates unless the account says otherwise.
- The server stays read-only (`GET` only) and must work for any user of the published package.

## Source Pointers

- Clarification: `.agents/artifacts/understand-spending/01-clarification-understand-spending.md`
- `src/tools.ts`, `src/client.ts`, `src/index.ts`, `README.md`
- REST schema: https://api.oegb-kraken.energy/v1/schema/
- REST docs: https://developer.oegb-kraken.energy/rest/
