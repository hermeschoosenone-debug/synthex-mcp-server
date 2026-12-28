# npm auto-publish

`scripts/autopublish.py` publishes `synthex-mcp-server` to npm with no human step, **only after a payment test passes**.

Cron (root, hourly; self-activates once this file is on `main`):

```
17 * * * * [ -f /root/synthex-mcp-server/scripts/autopublish.py ] && git -C /root/synthex-mcp-server pull -q --ff-only && /usr/local/lib/hermes-agent/venv/bin/python3 /root/synthex-mcp-server/scripts/autopublish.py >> /var/log/synthex_mcp_autopublish.log 2>&1
```

A release happens when the live OpenAPI spec yields a tool set that differs from the manifest inside the latest npm tarball (new, removed or changed route), or when `package.json` carries a version npm lacks.

Before the gates run, the manifest is regenerated (`npm run generate`) and the README's live numbers are re-synced to it and to the live service (`npm run readme:sync`), because `npm test` fails on a README that disagrees with either. The synced `README.md` is what gets published and is committed in the release PR.

Payment test (all must pass):
1. Through the built MCP server with no key, each tool under test advertises the production wallet, USDC on Base and the manifest price.
2. One real paid call on the production origin through the existing delegation path (`x402-receive/payverify34/pay_one.py --execute`, gated by `bazaar_pay_gate.py`, verified on-chain). Route: cheapest new/changed route under $0.05 with a safe body, else the canary `POST /v1/email/verify` ($0.002). Not repeated for the same manifest hash within 24 h.

Failure: nothing is published; one GitHub issue per stage and manifest hash. Success: publish, poll the registry, push `release/<version>` and open a PR so `main` matches npm (never merged by the script).

Flags: `--dry-run` (all gates plus the unpaid checks and the pay_one dry run; no payment, no publish), `--force`, `--no-issue`, `--keep`.
Token: the existing file `/root/.hermes/npm_*.json`, written to a 0600 temp npmrc and deleted; output is scrubbed.
A change of `payTo` blocks the release (human decision).

## Payment test (b) fallback (2026-12-27)

The payer gate allows one paid call per route, so the paid test can find every route already spent. Owner
decision (rizz, 2026-12-27 23:47Z): in that case the release accepts a payment the gate recorded as settled in
the last 2 hours, through a route in the manifest, for exactly its manifest price, if Base confirms it (receipt
status 1, exactly one USDC Transfer of that amount from the demo-1 payer to payTo). `recent_paid_proof` in
`autopublish.py`; tests in `scripts/test_autopublish_proof.py`. It never pays and never edits the gate. Lint,
typecheck, tests, build and the MCP handshake are unchanged.
