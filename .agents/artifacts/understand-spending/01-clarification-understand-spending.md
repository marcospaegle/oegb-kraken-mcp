---
type: clarification
status: clear   # clarifying | waiting-on-owner | clear
date: 2026-11-30
owner: "Marcos Paegle"
---

# Clarification: Let agents tell users what their energy costs

## Original Ask

> Help me understand what I'm spending

## Goal

Let an agent answer "what am I spending, and where does it go?" from the user's own meter data: an estimated cost for any period, split into energy and standing charges for each fuel.

## Success Measure

| Metric | Today | Target | Source |
| --- | --- | --- | --- |
| Estimate for the last full month vs the Octopus bill for the same dates, before credits and adjustments | No tool returns a cost | Electricity within 2%, gas within 5% | User's Octopus bill (manual check) |

## Scope

- **In:** estimated spend from the REST API, as a total plus a breakdown per day/week/month, split into energy cost and standing charge, per fuel (electricity, gas)
- **Out:** actual bills, balance, payments, and the GraphQL API (Q1); comparison with other tariffs (Q2); write operations, since the server stays read-only (`GET` only)

## Constraints

- Read-only server, single API key per install — `src/client.ts:18-26`, README
- Works for every user of the published MCP server, not only the owner's account — user

## Decisions

| # | Question | Decision | Source |
| --- | --- | --- | --- |
| Q1 | Estimate, actual bills, or both? | Estimate from REST (consumption × rates + standing charges). No GraphQL, no actual bills or balance | user |
| Q2 | What should the answer show? | Total plus a breakdown per period (day/week/month), split into energy cost and standing charge, per fuel. No tariff comparison: it needs rates for other products and roughly doubles scope | user (accepted recommendation) |
| Q3 | How will you know it's right? | Compare the last full month with the Octopus bill: electricity within 2%, gas within 5% (gas is looser because the API has no calorific value) | user (accepted recommendation) |
| Q4 | How to convert SMETS2 gas m³ to kWh? | Default CV of 39.5 MJ/m³, overridable by an env var (e.g. `OCTOPUS_GAS_CALORIFIC_VALUE`); label gas totals approximate | user (accepted recommendation) |
| Q5 | VAT and payment method? | Show costs inc. VAT; use Direct Debit rates unless the account says otherwise | user (confirmed assumptions) |

## Known Facts

| Fact | Source |
| --- | --- |
| No tool computes cost; agents must join consumption × unit rates + standing charges themselves | `src/tools.ts` |
| REST API has no bills, balance, or transactions; those exist only in the Kraken GraphQL API | [REST schema](https://api.oegb-kraken.energy/v1/schema/) paths; GraphQL `account.bills/balance/transactions` |
| Unit rates and standing charges change over time (`valid_from`/`valid_to`) and differ by `payment_method` (DD / non-DD) | REST schema, live `VAR-22-11-01` rates |
| Standing charges are pence per day; every rate has `value_exc_vat` and `value_inc_vat` (5% VAT) | REST schema |
| SMETS2 gas consumption is in m³; kWh = m³ × 1.02264 × CV ÷ 3.6, and the API gives no calorific value (CV) | REST schema, `src/tools.ts:124` |
| Consumption needs a smart meter; non-smart meters return nothing | REST schema |
| Tariff history per meter comes from `get_account` agreements | `src/tools.ts:96-99` |

## Open Questions

None.
