# synthex-mcp-server

[![synthex-mcp-server MCP server](https://glama.ai/mcp/servers/hermeschoosenone-debug/synthex-mcp-server/badges/score.svg)](https://glama.ai/mcp/servers/hermeschoosenone-debug/synthex-mcp-server)

An MCP (Model Context Protocol) server for the **Synthex Forge x402** service catalogue.

Every paid route on the remote service at
[`https://x402.synthexforge.com`](https://x402.synthexforge.com) is exposed as
an MCP tool. Calling a paid tool proxies the request to the remote route, pays
for it with the [x402](https://x402.org) protocol (USDC on Base mainnet,
EIP-3009 `transferWithAuthorization`), and returns the result together with the
**on-chain settlement transaction hash**.

## Try it on Glama

This server is listed on [Glama](https://glama.ai/mcp/servers/hermeschoosenone-debug/synthex-mcp-server). There you can browse its tools and check its quality score, and test it online with the [MCP Inspector](https://glama.ai/mcp/inspector) before installing it.

## What this package is — and is not

**This is the client-side MCP implementation of a remote paid service.**

The server logic, the pricing, the data, the signatures and the settlement all
live in the hosted Synthex Forge service. This repository contains **no**
service-side handlers, no seeds, no internal logic. It is a transport: it maps
MCP tool calls onto HTTP calls to the remote service and handles the x402
payment handshake in between.

The tool list is **generated** from the remote service's live OpenAPI document
(`https://x402.synthexforge.com/openapi.json`) and committed to the repository,
so the package works offline and installs in one command.

## Install

### 1. npx from GitHub — no account, no npm registry needed

```bash
npx -y github:hermeschoosenone-debug/synthex-mcp-server --help
```

This is the zero-account install path. `npx` clones the GitHub repo, npm runs
the package's `prepare` script (which runs `npm run build`), and the CLI is
ready. `dist/` is committed as well, so the build is a safety net rather than
a hard requirement.

Add it to any MCP host that spawns a stdio server:

```json
{
  "mcpServers": {
    "synthex": {
      "command": "npx",
      "args": ["-y", "github:hermeschoosenone-debug/synthex-mcp-server"]
    }
  }
}
```

The JSON key is `mcpServers` in Claude Desktop, Claude Code, Cursor and Cline.
The `command`/`args` pair is the standard MCP stdio server config used by
those hosts. Verified by driving the installed binary with the official MCP
SDK client — see [Proof](#proof).

### 2. Remote endpoint — streamable HTTP, no local install

Hosts that support a remote MCP server can point straight at the hosted
service and run nothing locally:

```
https://x402.synthexforge.com/mcp
```

That endpoint serves the **gateway tools** (15 in total: 6 paid, 9 free; measured 2026-12-20) —
the short list: free health, discovery and preflight helpers such as
`get_service_health` and `search_capabilities`, plus a few paid tools such as
`web_read`, `verify_email` and `verify_mcp_uptime`.

For the **full catalogue**, use the `/mcp/all` variant:

```
https://x402.synthexforge.com/mcp/all
```

That served **241 tools** (211 paid, 30 free) when measured on 2026-12-20 (`tools/list` over
`POST https://x402.synthexforge.com/mcp/all`); every one of the 241 carried
`x402.price_usd`, `x402.httpRoute` and `x402.payTo`.

> Counts above are live-service measurements, not package constants. The package
> itself ships **211 paid tools + 1 free tool** (212 total), regenerated from
> the live OpenAPI document; the remote service may carry more tools than the
> package snapshot. `GET https://x402.synthexforge.com/v1/public/stats`
> reported **211 paid and 160 free HTTP routes** on 2026-12-20, so the package
> snapshot is **0** paid routes behind. Run `npm run generate:check` to see
> which routes differ.
>
> The live numbers in this README (flagship prices, tool counts, route counts)
> are checked against the service by `npm run readme:check`, which `npm test`
> also runs; `npm run readme:sync` rewrites them from a fresh measurement.

### 3. From npm

```bash
npx -y synthex-mcp-server
```

`synthex-mcp-server` is on npm: 1.1.0 was published 2026-12-07, and
`npx -y synthex-mcp-server` is a working install path. If an older copy is
already installed globally or sitting in your npx cache, npx may run that
instead; `npx -y synthex-mcp-server@latest` always fetches the current release.

The MCP host config is the same as path 1 with the npm name:

```json
{
  "mcpServers": {
    "synthex": {
      "command": "npx",
      "args": ["-y", "synthex-mcp-server"]
    }
  }
}
```

### Running it locally

For a hosted listing or a remote client, use the **streamable HTTP** transport:

```bash
npx -y github:hermeschoosenone-debug/synthex-mcp-server --http --port 8080
```

The MCP endpoint is then `http://<host>:8080/mcp`.

### Python — no public install path yet

There is **no public Python package** for this service. `synthex-x402` exists as a
built wheel inside our private service repo (`sdk/python`) but has **not been
published to PyPI**, so `pip install synthex-x402` and `uvx synthex-x402` do not
work. For Python hosts, either use path 1/2 above to run the MCP server, or call
the HTTP API directly with `httpx`/`requests` and handle the 402 envelope
yourself (see `GET /docs`).

## First call in two minutes

**There is no free tier.** Every route below is paid in USDC on Base
(`eip155:8453`) to `0x0c121d7857eaa264A3E7D883D1496658f6E74647`. The
cheapest paid tool on the hosted `/mcp/all` endpoint costs **$0.001**; the first
two calls below are `verify_email` at **$0.002** and `web_read` at **$0.002**
(measured 2026-12-20 across all 241 `/mcp/all` tools). The price you pay is
always the amount in the live `402`, not a number printed here or in the
package manifest. What costs nothing is the `catalogue` tool, `tools/list`, and the
unpaid probes below: an unpaid request gets `HTTP 402` with a
`PAYMENT-REQUIRED` header and is not charged.

**Two ways to pay:**

- **Per call (x402).** Give the MCP server a payer key and switch on live
  spend. It signs an EIP-3009 authorization for the exact price and returns the
  settlement tx hash with the result:

  ```json
  {
    "mcpServers": {
      "synthex": {
        "command": "npx",
        "args": ["-y", "synthex-mcp-server"],
        "env": {
          "SYNTHX_PAYER_PRIVATE_KEY": "0x<your Base wallet key holding USDC>",
          "SYNTHX_ALLOW_LIVE_SPEND": "1"
        }
      }
    }
  }
  ```

- **Trial pass.** `POST /v1/pass/purchase/trial` costs **$0.50 for 20 calls
  over 7 days**, on any paid route priced at $0.25 or less (all three below).
  Buy it once through MCP (*"Use the synthex v1_pass_purchase_trial tool"*),
  copy `pass_token` from the result, and send it as the `X-Zeux-Pass` header on
  plain HTTP calls, as shown in each paid replay below. Add an
  `Idempotency-Key` header so a retried call is replayed, not charged twice.

Tool names: by default the npm/GitHub package lists `read_web_page`,
`verify_email` and `extract_invoice_text`, and `call_service` reaches every other
route by id. With `SYNTHX_TOOLSET=all` it lists the per-route names
`v1_web_read`, `v1_email_verify` and `v1_invoice_ocr`, which every mode accepts
when calling. The hosted `https://x402.synthexforge.com/mcp/all` endpoint
exposes the same routes as `web_read`, `verify_email` and `extract_invoice_text`.

### 1. `web_read` — $0.002 — `POST /v1/web/read`

Fetches one public page and returns its main text as clean markdown, with the
title, canonical URL, language, publish date (when the page has one) and
outbound links. No JavaScript rendering, no LLM.

**In Claude Desktop / Cursor**, once the server is configured:

> Use the synthex v1_web_read tool to read https://example.com

**Free probe** (returns 402 with the price; nothing is charged):

```bash
curl -si -X POST https://x402.synthexforge.com/v1/web/read \
  -H 'Content-Type: application/json' \
  -d '{"url": "https://example.com"}' | grep -iE '^HTTP/|^payment-required:'
```

Decode the requirement (scheme, network, asset, amount `2000` = $0.002, payTo):

```bash
curl -s -D - -o /dev/null -X POST https://x402.synthexforge.com/v1/web/read \
  -H 'Content-Type: application/json' \
  -d '{"url": "https://example.com"}' \
  | sed -n 's/^[Pp][Aa][Yy][Mm][Ee][Nn][Tt]-[Rr][Ee][Qq][Uu][Ii][Rr][Ee][Dd]: //p' \
  | tr -d '\r' | base64 -d
```

**Paid replay** with a trial pass (`PASS` is the `pass_token` you bought):

```bash
PASS='ps1....'   # paste your pass_token
curl -s -X POST https://x402.synthexforge.com/v1/web/read \
  -H 'Content-Type: application/json' \
  -H "X-Zeux-Pass: $PASS" \
  -H "Idempotency-Key: $(uuidgen)" \
  -d '{"url": "https://example.com"}'
```

### 2. `verify_email` — $0.002 — `POST /v1/email/verify`

Returns a `deliverable` / `risky` / `undeliverable` verdict plus the signals
behind it: RFC syntax, MX records, disposable-domain, role-address,
free-provider and a typo suggestion.

**In Claude Desktop / Cursor:**

> Use the synthex v1_email_verify tool to check someone@example.com

**Free probe:**

```bash
curl -si -X POST https://x402.synthexforge.com/v1/email/verify \
  -H 'Content-Type: application/json' \
  -d '{"email": "someone@example.com"}' | grep -iE '^HTTP/|^payment-required:'
```

**Paid replay** with a trial pass:

```bash
curl -s -X POST https://x402.synthexforge.com/v1/email/verify \
  -H 'Content-Type: application/json' \
  -H "X-Zeux-Pass: $PASS" \
  -H "Idempotency-Key: $(uuidgen)" \
  -d '{"email": "someone@example.com"}'
```

### 3. `extract_invoice_text` — $0.02 — `POST /v1/invoice-ocr`

Upload an invoice or receipt as the multipart field `file`. Returns `vendor`,
`amount`, `currency`, `date`, `invoice_id` and `line_items`.

**Use HTTP for this one, not the stdio MCP tool.** MCP tool arguments are
JSON, and this package sends a string `file` argument as a plain text form
field (`toMultipart` in `src/proxy.ts`), not as a file upload. The route
expects a real file part, so `v1_invoice_ocr` through the stdio server is not a
working path today.

**Free probe** (`invoice.pdf` is any local file; nothing is read or charged):

```bash
curl -si -X POST https://x402.synthexforge.com/v1/invoice-ocr \
  -F 'file=@invoice.pdf' | grep -iE '^HTTP/|^payment-required:'
```

**Paid replay** with a trial pass:

```bash
curl -s -X POST https://x402.synthexforge.com/v1/invoice-ocr \
  -H "X-Zeux-Pass: $PASS" \
  -H "Idempotency-Key: $(uuidgen)" \
  -F 'file=@invoice.pdf'
```

## The tools

### Toolsets: a short default list, every route still reachable

`tools/list` returns **13 tools** by default, so an agent sees a focused menu
instead of 211 near-neighbours. Nothing is removed: `call_service` pays for any
catalogue route by id, `SYNTHX_TOOLSET=all` lists every per-route tool, and
`SYNTHX_TOOLSET=premium` lists the three gateway tools plus six counterparty-check
tools (below).

| Tool | Price | Use it to |
|---|---|---|
| `search_services` | free | find a catalogue route by need (local, no network) |
| `describe_service` | free | get one route's schema, price and a ready example |
| `call_service` | route price | call ANY of the 211 paid routes by id (`max_price_usd` guard, default $1) |
| `read_web_page` | $0.002 | read a public page as clean markdown |
| `verify_email` | $0.002 | check an address can receive mail |
| `extract_invoice_text` | $0.02 | pull vendor, total and line items from an invoice image |
| `check_token_safety` | $0.01 | rate a Base token low / medium / high risk |
| `get_research_brief` | $0.035 | short Ed25519-signed research brief |
| `estimate_gas` | $0.001 | Base fee and priority-fee tiers for a gas limit |
| `quote_cross_chain_route` | $0.002 | cheapest and fastest bridge route |
| `scan_prompt_injection` | $0.50 | find injection in text, tool descriptions or tool results |
| `assess_endpoint` | $0.02 | signed verdict on whether a URL will deliver if paid |
| `check_counterparty` | $0.01 | signed preflight before paying a new host |

Every description follows one template: what it does, **when to use it and which
sibling to prefer**, a `Paid:` line (price, settlement, read-only or not),
and what it returns. Every parameter carries a format and an example, every tool
has an `outputSchema` and truthful `readOnlyHint` / `idempotentHint` /
`openWorldHint` / `destructiveHint` annotations. `npm run tdqs:lint` enforces this
(it runs inside `npm test`); set `TDQS_BIN=tdqs` to also run the official
[`tdqs`](https://github.com/glama-ai/tdqs) linter.

### Premium toolset: counterparty checks

`SYNTHX_TOOLSET=premium` lists the three gateway tools plus six tools for
checking who you are about to pay. The default list is unchanged, and all six
are reachable from the default set through `search_services` and `call_service`.
Each gives evidence for a decision, never a safe or unsafe ruling.

| Tool | Price | Use it to |
|---|---|---|
| `screen_sanctions` | $0.05 | screen a name or wallet against OFAC, EU, UK and UN lists (recorded daily) |
| `check_company` | $0.25 | is this company real: LEI, SEC, Companies House, sanctions, domain age, MX, TLS |
| `check_x402_seller` | $0.005 | history, live probe and payee screen of an x402 seller before you pay it |
| `check_wallet_risk` | $0.05 | a Base wallet and its direct counterparties against OFAC |
| `check_token_pretrade` | $0.02 | a Base token plus its owner, deployer and top holders against OFAC |
| `check_mcp_server` | $0.005 | registry record, live tools and hidden-instruction scan of an MCP server |

**Full list.** Set `SYNTHX_TOOLSET=all` to list:

- **211 paid tools** — one per paid route, named `v1_*` as before (the verb_noun
  alias, e.g. `verify_email`, is also accepted when calling). Descriptions,
  parameter docs and annotations are generated from the live OpenAPI document
  and hosted surface by `npm run generate`, so they stay in template on every
  regeneration.
- **1 free tool** — `catalogue`. It reads the live public catalogue
  (`GET /.well-known/x402.json`) with no payment, so you can verify the server
  works without spending anything.

### Top 10 tools

Ranked by external x402 payment challenges per route in the origin request
log (our own monitoring probes excluded), measured 2026-12-05. This ranks
demand, not sales. Prices are USDC on Base, per call.

| Tool | Route | Price | What it does |
|---|---|---|---|
| `v1_score_risk_score` | `POST /v1/score/risk-score` | $0.75 | Score how risky a counterparty or asset is, 0-100, from your own dated observations. |
| `v1_score_solvency_score` | `POST /v1/score/solvency-score` | $0.75 | Score whether a counterparty can meet its obligations, 0-100, from your own dated observations. |
| `v1_score_default_probability` | `POST /v1/score/default-probability` | $0.75 | Estimate the probability that a counterparty defaults, from your own dated observations. |
| `v1_score_exposure_score` | `POST /v1/score/exposure-score` | $0.75 | Score how exposed you are to a counterparty or asset, 0-100, from your own dated observations. |
| `v1_score_issuer_score` | `POST /v1/score/issuer-score` | $0.75 | Score an issuer's legal and reporting standing, 0-100, from your own dated observations. |
| `v1_score_conduct_score` | `POST /v1/score/conduct-score` | $0.75 | Score a counterparty's conduct record, 0-100, from your own dated observations. |
| `v1_score_counterparty_score` | `POST /v1/score/counterparty-score` | $0.75 | Score an unknown counterparty before you deal with it, 0-100, from your own dated observations. |
| `api_ebook_download` | `GET /api/ebook/download` | $29.00 | Download the full ebook 'x402 — The Agent Economy' (Facilitator Press / Synthex Forge): 121 pages, 12 chapters, 19 code blocks on building machine-native services agents pay for over x402. |
| `v1_agent_reputation` | `POST /v1/agent-reputation` | $0.25 | Compute + sign a deterministic reputation composite ('Credit Bureau of the Agentic Economy') for an agent from its signed outcome events; required inputs: `agent`, `events`. |
| `v1_signed_research` | `GET /v1/signed-research` | $0.035 | Generate a tamper-evident signed research brief on a requested topic (Ed25519 + SHA-256); required inputs: `topic`. |

There is exactly one free tool by design: a paid route is a product surface,
and this package must not become a way around it.

### Uploading a file (`v1_invoice_ocr`)

An MCP client can only send JSON, so a file argument travels as a string. For
a tool whose schema declares the argument as raw bytes
(`contentMediaType: application/octet-stream`), pass either:

- a `data:` URL — `data:application/pdf;base64,JVBERi0x...`, or
- the bare base64 of the file's bytes.

The server decodes it and uploads a real multipart file part. The filename
defaults to `upload.<ext>` from the mime type (sniffed from the leading bytes
for bare base64); a `name=` parameter in the data: URL overrides it
(`data:application/pdf;name=march.pdf;base64,...`). A file path or URL is
**not** read: it is refused locally with `invalid_file_argument`, before any
request or payment signature. Every other argument is sent as before.

## Payment model

Paid routes use the x402 v2 flow:

1. The server calls the remote route without payment.
2. The remote service answers `HTTP 402` with a base64 `PAYMENT-REQUIRED`
   header describing the requirement (scheme, network, asset, amount, payTo).
3. This server signs an EIP-3009 `transferWithAuthorization` over the USDC
   contract on Base mainnet and retries the request with the signed payload in
   the `PAYMENT-SIGNATURE` header.
4. The remote service settles and answers `HTTP 200` with a `PAYMENT-RESPONSE`
   header carrying the settlement transaction hash.

The result returned to the MCP client includes `settlement_tx` — the real
on-chain transaction hash. It is verifiable independently on Base.

### If no payer key is configured

A paid call returns an `isError` result carrying the exact payment
requirements and a one-line instruction. **It is never silently stubbed into a
fake success.** You can then either configure a key or call the route directly
with your own payment.

### Environment variables

| Variable | Required | Meaning |
| --- | --- | --- |
| `SYNTHX_PAYER_PRIVATE_KEY` | for paid calls | EIP-3009 payer key. Read from the environment only — never logged, never written to disk, never included in a payload. |
| `SYNTHX_ALLOW_LIVE_SPEND` | no | Set to `1` to permit a real on-chain payment. **Off by default.** With a key set but this flag off, paid calls return `live_spend_disabled`. |
| `SYNTHX_TOOLSET` | no | `all` lists every per-route tool; anything else (default) lists the 13-tool focused set. Every route is callable in both modes. |
| `SYNTHX_BASE_URL` | no | Override the remote service base URL. |
| `SYNTHX_TIMEOUT_MS` | no | Per-request timeout in milliseconds (default `30000`). |

Without `SYNTHX_PAYER_PRIVATE_KEY`, the free `catalogue` tool and `tools/list`
still work — you can inspect the whole catalogue and its prices for free.

## Inspecting the catalogue

```bash
npx -y synthex-mcp-server --list-tools
```

Prints the generated manifest: every tool with its remote route and price.

```bash
npx -y synthex-mcp-server --count
```

Both also work from GitHub with
`npx -y github:hermeschoosenone-debug/synthex-mcp-server --list-tools` (or `--count`).

Prints the tool counts, one number per line — paid, free, total:

```
211
1
212
```

The first number is the paid-tool count, which must equal the number of paid
routes in the remote service's live OpenAPI document. `npm run generate:check`
verifies exactly that.

## Proof

Every claim above is backed by a command that was actually run.

**The package installs and runs from GitHub with no npm account:**

```bash
$ cd $(mktemp -d) && npx -y github:hermeschoosenone-debug/synthex-mcp-server --help
synthex-mcp-server — MCP server for the Synthex Forge x402 paid catalogue
...
```

**The installed binary completes a real MCP handshake** (initialize +
notifications/initialized + tools/list) driven by the official MCP SDK client:

```bash
$ npm run handshake
HANDSHAKE_OK server=synthex-mcp-server version=1.3.0
HANDSHAKE_OK capabilities.tools=yes
HANDSHAKE_OK tool_count=212
HANDSHAKE_OK free_tool_present=true
```

`tool_count` (212) equals `--count` (211 paid + 1 free) — the server serves
exactly the manifest it ships.

## Regenerating the tool list

The manifest is committed at `src/generated/tools.manifest.json`. To refresh it
against the live service:

```bash
npm run generate        # fetch the live OpenAPI document and rewrite the manifest
npm run generate:check  # verify the committed manifest still matches the live spec
```

`generate:check` exits non-zero when the committed tool set drifts from the
live paid-route set — it compares the route sets, not just the counts, so a
swapped or renamed route is caught.

## Development

```bash
npm ci
npm test        # 80 tests: payment flow, manifest integrity, secret-leak guard, README live-number gate (needs network)
npm run lint
npm run typecheck
npm run build
```

The test suite proves the real x402 flow — 402 challenge, EIP-3009 signing,
retry with the payment header, settlement receipt — against a **local fixture
server** that speaks the real protocol. **No real USDC is spent in tests**, and
live spend is gated behind `SYNTHX_ALLOW_LIVE_SPEND=1`, which is off by
default.

## Docker

```bash
docker build -t synthex-mcp-server .
docker run --rm -p 8080:8080   -e SYNTHX_PAYER_PRIVATE_KEY=0x...   -e SYNTHX_ALLOW_LIVE_SPEND=1   synthex-mcp-server --http --port 8080
```

## Security notes

- The payer key is read from the environment only. It is never logged, never
  written to disk, and never appears in a payment payload (the payload carries
  the payer's **public** address and a signature).
- A test scans the whole repository for key-shaped literals and fails if one is
  committed.
- `SYNTHX_ALLOW_LIVE_SPEND` gates real on-chain payment and defaults to off.

## License

MIT — see [LICENSE](./LICENSE).

## Links

- Remote service: https://x402.synthexforge.com
- Live catalogue: https://x402.synthexforge.com/.well-known/x402.json
- OpenAPI document: https://x402.synthexforge.com/openapi.json
- x402 protocol: https://x402.org
