# oegb-kraken-mcp

A read-only [MCP](https://modelcontextprotocol.io) server for the Octopus Energy Kraken REST API (`https://api.oegb-kraken.energy/v1`, [docs](https://developer.oegb-kraken.energy/rest/)).
It lets AI agents look up tariffs, half-hourly prices, account details and smart-meter consumption, and estimate what you spend. It only sends `GET` requests.

## Tools

| Tool | What it does | API key |
|---|---|---|
| `list_products` | List products (Agile, Go, Flexible…) | no |
| `get_product` | Product details and regional tariff codes | no |
| `get_tariff_rates` | Unit rates, day/night rates, standing charges | no |
| `get_account` | Account, meter points (MPAN/MPRN), meter serials, tariff agreements | **yes** |
| `get_consumption` | Electricity/gas consumption, optionally grouped by hour/day/week/month/quarter | **yes** |
| `get_spending` | Estimated cost (inc. VAT) per fuel for a period, split into energy and standing charges, per day/week/month | **yes** |

## API key and account number

Set two env vars:

| Env var | What it is |
|---|---|
| `OCTOPUS_API_KEY` | Your personal API key, from your Octopus account under **Personal details → API access**. It stays on your machine and is sent only to the Kraken API |
| `OCTOPUS_ACCOUNT_NUMBER` | Your account number, e.g. `A-1234ABCD`, shown on your bills and the Octopus dashboard |

Everything else has a default (see [Optional settings](#optional-settings)).

## Install

Requires Node.js 18+.

**Claude Code**

```sh
claude mcp add oegb-kraken -e OCTOPUS_API_KEY=sk_live_xxx -e OCTOPUS_ACCOUNT_NUMBER=A-1234ABCD -- npx -y oegb-kraken-mcp
```

**Claude Desktop** (`claude_desktop_config.json`) and other MCP clients:

```json
{
  "mcpServers": {
    "oegb-kraken": {
      "command": "npx",
      "args": ["-y", "oegb-kraken-mcp"],
      "env": {
        "OCTOPUS_API_KEY": "sk_live_xxx",
        "OCTOPUS_ACCOUNT_NUMBER": "A-1234ABCD"
      }
    }
  }
}
```

The products and prices tools work without a key. Leave `env` out if you only need those.

## Spending estimates

`get_spending` multiplies your half-hourly usage by your tariff's rates and adds standing charges and VAT. It uses Direct Debit prices unless you ask for non-Direct Debit. Credits and bill adjustments are not included.

## Optional settings

You don't need these. Set one only if its default doesn't match your meter or setup.

| Env var | Default | What it is |
|---|---|---|
| `OCTOPUS_API_BASE_URL` | `https://api.oegb-kraken.energy/v1` | Kraken API base URL |
| `OCTOPUS_E7_NIGHT` | `00:30-07:30` | Economy 7 night hours, in GMT all year. Check your bill or ask Octopus |
| `OCTOPUS_GAS_UNIT` | `m3` | Gas meter unit: `m3` for SMETS2 meters, `kWh` for SMETS1 |
| `OCTOPUS_GAS_CALORIFIC_VALUE` | `39.5` | Gas calorific value in MJ/m³, shown on your gas bill. Gas costs are approximate |

## Example prompts

- "What are the Agile prices for region C tonight?"
- "How much electricity did I use per day last week?"
- "What did I spend on energy in October, by week?"

## Development

```sh
npm install
npm run build
npx @modelcontextprotocol/inspector node dist/index.js
```

This repo's `.mcp.json` runs the local build in Claude Code. It reads `OCTOPUS_API_KEY` and `OCTOPUS_ACCOUNT_NUMBER` from your shell, so `export` them (for example in `~/.zshrc`) before starting `claude`. To override an optional setting, add it to `env` in `.mcp.json` the same way.

Publish with `npm publish`. `prepublishOnly` builds first, and only `dist/` is shipped.
