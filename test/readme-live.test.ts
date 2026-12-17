/**
 * README live-number gate.
 *
 * README.md quotes prices and tool counts that the hosted service decides.
 * The last block of this file measures the live service (unpaid: 402 probes,
 * tools/list, public stats) and FAILS when README.md disagrees with it, so a
 * stale README cannot pass `npm test` — and `prepublishOnly` runs `npm test`.
 * Fix a failure with `npm run readme:sync`.
 *
 * The first blocks prove the checker itself against a fixed fixture, offline:
 * each kind of stale number must be caught, and sync must repair it.
 */

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  atomicToUsd,
  checkReadme,
  fetchLive,
  flagshipRoutes,
  README_PATH,
  syncReadme,
  TRIAL_ROUTE,
  type LiveSurface,
  type ToolListing,
} from '../scripts/readme-live.js';

const PAY_TO = '0x0c121d7857eaa264A3E7D883D1496658f6E74647';

const TABLE_TOOLS = Array.from({ length: 10 }, (_, i) => ({
  name: `v1_row_${i}`,
  route: `POST /v1/row/${i}`,
  atomic: 750_000,
}));

function listing(tools: Array<{ name: string; route: string; atomic: number }>, fullyPriced?: number): ToolListing {
  const paid = tools.filter((t) => t.atomic > 0).length;
  return {
    total: tools.length,
    paid,
    free: tools.length - paid,
    fullyPriced: fullyPriced ?? tools.length,
    priceByTool: Object.fromEntries(tools.map((t) => [t.name, t.atomic])),
    routeByTool: Object.fromEntries(tools.map((t) => [t.name, t.route])),
  };
}

const ALL_TOOLS = [
  { name: 'web_read', route: 'POST /v1/web/read', atomic: 2_000 },
  { name: 'verify_email', route: 'POST /v1/email/verify', atomic: 2_000 },
  { name: 'extract_invoice_text', route: 'POST /v1/invoice-ocr', atomic: 20_000 },
  { name: 'evm_balances', route: 'POST /v1/evm/balances', atomic: 1_000 },
  { name: 'get_service_health', route: 'GET /health', atomic: 0 },
  ...TABLE_TOOLS,
];

const LIVE: LiveSurface = {
  measuredOn: '2026-12-17',
  quotes: {
    'POST /v1/web/read': { amountAtomic: '2000', payTo: PAY_TO },
    'POST /v1/email/verify': { amountAtomic: '2000', payTo: PAY_TO },
    'POST /v1/invoice-ocr': { amountAtomic: '20000', payTo: PAY_TO },
    [TRIAL_ROUTE]: { amountAtomic: '500000', payTo: PAY_TO },
  },
  mcp: listing(ALL_TOOLS.slice(0, 5)),
  mcpAll: listing(ALL_TOOLS),
  stats: { paidEndpoints: 14, freeEndpoints: 7 },
  packagePaidTools: 11,
};

const GOOD = `
That endpoint serves the **gateway tools** (5 in total: 4 paid, 1 free; measured 2026-12-01) — a short list.

That served **15 tools** (14 paid, 1 free) when measured on 2026-12-01 (tools/list);
every one of the 15 carried \`x402.price_usd\`.

> \`GET /v1/public/stats\`
> reported **14 paid and 7 free HTTP routes** on 2026-12-01, so the package
> snapshot is **3** paid routes behind.

> The package itself ships **11 paid tools + 1 free tool** (12 total).

- **11 paid tools** — one per paid route on the remote service.

Prints the tool counts, one number per line — paid, free, total:

\`\`\`
11
1
12
\`\`\`

\`\`\`
HANDSHAKE_OK tool_count=12
\`\`\`

\`tool_count\` (12) equals \`--count\` (11 paid + 1 free).

Every route is paid in USDC on Base
(\`eip155:8453\`) to \`${PAY_TO}\`. The
cheapest paid tool on the hosted \`/mcp/all\` endpoint costs **$0.001**; the first
two calls below are \`verify_email\` at **$0.002** and \`web_read\` at **$0.002**
(measured 2026-12-01 across all 15 \`/mcp/all\` tools).

- **Trial pass.** \`POST /v1/pass/purchase/trial\` costs **$0.50 for 20 calls**.

### 1. \`web_read\` — $0.002 — \`POST /v1/web/read\`

Decode the requirement (scheme, network, asset, amount \`2000\` = $0.002, payTo):

### 2. \`verify_email\` — $0.002 — \`POST /v1/email/verify\`

### 3. \`extract_invoice_text\` — $0.02 — \`POST /v1/invoice-ocr\`

| Tool | Route | Price | What it does |
|---|---|---|---|
${TABLE_TOOLS.map((t) => `| \`${t.name}\` | \`${t.route}\` | $0.75 | Row. |`).join('\n')}
`;

/** Replace exactly one occurrence, so a typo in a test cannot pass silently. */
function mutate(text: string, from: string, to: string): string {
  expect(text.split(from)).toHaveLength(2);
  return text.replace(from, to);
}

describe('readme-live checker (offline fixture)', () => {
  it('accepts a README that agrees with the live surface', () => {
    expect(checkReadme(GOOD, LIVE)).toEqual([]);
  });

  it('does not compare measurement dates', () => {
    expect(checkReadme(GOOD, { ...LIVE, measuredOn: '2030-01-01' })).toEqual([]);
  });

  it('treats $0.5 and $0.50 as the same price', () => {
    expect(checkReadme(mutate(GOOD, '**$0.50 for', '**$0.5 for'), LIVE)).toEqual([]);
  });

  it.each([
    ['flagship heading price', '### 1. `web_read` — $0.002 —', '### 1. `web_read` — $0.003 —'],
    ['flagship price in prose', '`web_read` at **$0.002**', '`web_read` at **$0.003**'],
    ['402 atomic amount', 'amount `2000` = $0.002', 'amount `3000` = $0.002'],
    ['402 atomic amount', 'amount `2000` = $0.002', 'amount `2000` = $0.003'],
    ['cheapest paid tool', 'costs **$0.001**', 'costs **$0.002**'],
    ['trial pass price', 'costs **$0.50 for', 'costs **$0.25 for'],
    ['payTo address', `to \`${PAY_TO}\``, `to \`0x${'1'.repeat(40)}\``],
    ['/mcp tool counts', '(5 in total: 4 paid, 1 free;', '(7 in total: 4 paid, 1 free;'],
    ['/mcp tool counts', '(5 in total: 4 paid, 1 free;', '(5 in total: 3 paid, 2 free;'],
    ['/mcp/all tool counts', 'served **15 tools**', 'served **220 tools**'],
    ['/mcp/all tools carrying x402 pricing', 'every one of the 15 carried', 'every one of the 220 carried'],
    ['/mcp/all total in the quickstart', 'across all 15 `/mcp/all`', 'across all 220 `/mcp/all`'],
    ['/v1/public/stats route counts', '**14 paid and 7 free HTTP routes**', '**13 paid and 7 free HTTP routes**'],
    ['package snapshot lag', 'snapshot is **3** paid', 'snapshot is **0** paid'],
    ['top-10 table price', '| `v1_row_4` | `POST /v1/row/4` | $0.75 |', '| `v1_row_4` | `POST /v1/row/4` | $0.50 |'],
  ])('catches a stale %s (%s -> %s)', (slot, from, to) => {
    const problems = checkReadme(mutate(GOOD, from, to), LIVE);
    expect(problems.length).toBeGreaterThan(0);
    expect(problems.every((p) => p.includes(`[${slot}]`))).toBe(true);
  });

  it('catches a live price change with the README untouched', () => {
    const live: LiveSurface = {
      ...LIVE,
      quotes: { ...LIVE.quotes, 'POST /v1/web/read': { amountAtomic: '3000', payTo: PAY_TO } },
      mcpAll: { ...LIVE.mcpAll, priceByTool: { ...LIVE.mcpAll.priceByTool, web_read: 3_000 } },
    };
    const problems = checkReadme(GOOD, live);
    expect(problems.some((p) => p.includes('[flagship heading price]') && p.includes('live says 0.003'))).toBe(true);
    expect(problems.some((p) => p.includes('[402 atomic amount]') && p.includes('live says 3000'))).toBe(true);
  });

  it('fails when a gated claim is deleted instead of updated', () => {
    const problems = checkReadme(mutate(GOOD, 'served **15 tools** (14 paid, 1 free)', 'served many tools'), LIVE);
    expect(problems.some((p) => p.includes('[/mcp/all tool counts]') && p.includes('found 0'))).toBe(true);
  });

  it('fails when the 402 and /mcp/all disagree with each other', () => {
    const live: LiveSurface = {
      ...LIVE,
      mcpAll: { ...LIVE.mcpAll, priceByTool: { ...LIVE.mcpAll.priceByTool, web_read: 3_000 } },
    };
    expect(checkReadme(GOOD, live).some((p) => p.includes('live surfaces disagree'))).toBe(true);
  });

  it('fails when a tool on /mcp/all lacks x402 pricing metadata', () => {
    const live: LiveSurface = { ...LIVE, mcpAll: { ...LIVE.mcpAll, fullyPriced: 14 } };
    expect(checkReadme(GOOD, live).some((p) => p.includes('only 14 of 15'))).toBe(true);
  });

  it('sync rewrites stale numbers and dates from the live surface', () => {
    let stale = mutate(GOOD, '### 1. `web_read` — $0.002 —', '### 1. `web_read` — $0.003 —');
    stale = mutate(stale, 'amount `2000` = $0.002', 'amount `3000` = $0.003');
    stale = mutate(stale, 'served **15 tools** (14 paid, 1 free)', 'served **220 tools** (200 paid, 20 free)');
    const synced = syncReadme(stale, LIVE);
    expect(checkReadme(synced, LIVE)).toEqual([]);
    expect(synced).toContain('### 1. `web_read` — $0.002 —');
    expect(synced).toContain('amount `2000` = $0.002');
    expect(synced).toContain('served **15 tools** (14 paid, 1 free) when measured on 2026-12-17');
    expect(synced).not.toContain('2026-12-01');
  });

  it('catches package tool counts left behind by a regenerated manifest', () => {
    const grown: LiveSurface = { ...LIVE, packagePaidTools: 14 };
    const problems = checkReadme(GOOD, grown);
    for (const slot of [
      'package tool counts (snapshot note)',
      'package paid tool count (tools section)',
      'package --count output',
      'package handshake tool_count',
      'package tool_count equals --count',
      'package snapshot lag',
    ]) {
      expect(problems.some((p) => p.includes(`[${slot}]`)), slot).toBe(true);
    }
    const synced = syncReadme(GOOD, grown);
    expect(checkReadme(synced, grown)).toEqual([]);
    expect(synced).toContain('ships **14 paid tools + 1 free tool** (15 total)');
    expect(synced).toContain('- **14 paid tools** — one per paid route');
    expect(synced).toContain('total:\n\n```\n14\n1\n15\n```');
    expect(synced).toContain('HANDSHAKE_OK tool_count=15');
    expect(synced).toContain('`tool_count` (15) equals `--count` (14 paid + 1 free)');
    expect(synced).toContain('snapshot is **0** paid routes behind');
  });

  it('sync refuses to rewrite a payTo address', () => {
    const stale = mutate(GOOD, `to \`${PAY_TO}\``, `to \`0x${'1'.repeat(40)}\``);
    expect(() => syncReadme(stale, LIVE)).toThrow(/payTo/);
  });

  it('formats atomic USDC the way the README writes prices', () => {
    expect([1_000, 2_000, 20_000, 35_000, 500_000, 750_000, 29_000_000].map(atomicToUsd)).toEqual([
      '0.001', '0.002', '0.02', '0.035', '0.50', '0.75', '29.00',
    ]);
  });
});

describe('README.md against the live service', () => {
  const readme = readFileSync(README_PATH, 'utf-8');

  it('names the three flagship routes the gate probes', () => {
    expect(flagshipRoutes(readme)).toEqual([
      'POST /v1/web/read',
      'POST /v1/email/verify',
      'POST /v1/invoice-ocr',
    ]);
  });

  it('quotes the live 402 prices, tools/list counts and public route counts', async () => {
    const live = await fetchLive(readme);
    // A failure lists each disagreement as README.md:<line> [slot] README says X, live says Y.
    expect(checkReadme(readme, live), 'run `npm run readme:sync` to rewrite the numbers').toEqual([]);
  }, 90_000);
});
