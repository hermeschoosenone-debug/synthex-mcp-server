#!/usr/bin/env tsx
/**
 * README live-number gate.
 *
 * README.md quotes prices and tool counts that the hosted service decides, not
 * this package. They went stale once already (web_read was quoted at $0.003
 * after the route dropped to $0.002). This script is the guard:
 *
 *   npm run readme:check   measure the live service and exit 1 when a number
 *                          in README.md disagrees with it
 *   npm run readme:sync    measure the live service and rewrite those numbers
 *                          (and their "measured" dates) in README.md
 *
 * `npm test` runs the same check (test/readme-live.test.ts), so a stale README
 * cannot be published: `prepublishOnly` runs the tests.
 *
 * What is measured (nothing here is paid — an unpaid request gets a 402):
 *   - the 402 `accepts[0].amount` and `payTo` of every flagship route
 *   - `tools/list` on /mcp and /mcp/all (total, paid, free, per-tool price)
 *   - `GET /v1/public/stats` paid/free route counts
 * Also gated, from the committed manifest rather than the network: the tool
 * counts the package itself ships (`paidToolCount` + the free `catalogue`), so
 * `npm run generate && npm run readme:sync` leaves no stale package count.
 *
 * Every README number the gate owns is a named "slot": a regex whose named
 * groups are compared with the live value. Dates are never compared (a
 * measurement does not expire at midnight); `--write` sets them to today.
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const README_PATH = resolve(ROOT, 'README.md');
const MANIFEST_PATH = resolve(ROOT, 'src/generated/tools.manifest.json');
export const DEFAULT_ORIGIN = 'https://x402.synthexforge.com';
export const TRIAL_ROUTE = 'POST /v1/pass/purchase/trial';
const USDC_DECIMALS = 6;

export interface RouteQuote {
  /** `accepts[0].amount` from the 402, in atomic USDC. */
  readonly amountAtomic: string;
  readonly payTo: string;
}

export interface ToolListing {
  readonly total: number;
  readonly paid: number;
  readonly free: number;
  /** Tools carrying x402.price_usd, x402.httpRoute and x402.payTo. */
  readonly fullyPriced: number;
  /** Price in atomic USDC by tool name. */
  readonly priceByTool: Readonly<Record<string, number>>;
  /** Route ("POST /v1/web/read") by tool name. */
  readonly routeByTool: Readonly<Record<string, string>>;
}

export interface LiveSurface {
  /** UTC date of the measurement, YYYY-MM-DD. */
  readonly measuredOn: string;
  /** 402 quote by route key ("POST /v1/web/read"). */
  readonly quotes: Readonly<Record<string, RouteQuote>>;
  readonly mcp: ToolListing;
  readonly mcpAll: ToolListing;
  readonly stats: { readonly paidEndpoints: number; readonly freeEndpoints: number };
  /** Paid tools in this package's committed manifest. */
  readonly packagePaidTools: number;
}

// ---------------------------------------------------------------- formatting

/** 2000 -> "0.002", 20000 -> "0.02", 500000 -> "0.50", 29000000 -> "29.00". */
export function atomicToUsd(atomic: number | string): string {
  const fixed = (Number(atomic) / 10 ** USDC_DECIMALS).toFixed(USDC_DECIMALS);
  return fixed.replace(/(\.\d{2}\d*?)0+$/, '$1');
}

function usdToAtomic(usd: string | number): number {
  return Math.round(Number(usd) * 10 ** USDC_DECIMALS);
}

// --------------------------------------------------------------------- slots

const FLAGSHIP_HEADING =
  /^### \d+\. `(?<tool>\w+)` — \$(?<usd>[\d.]+) — `(?<route>(?:GET|POST) \/[^`\s]+)`$/gmd;

/** Flagship routes named by the quickstart headings, in README order. */
export function flagshipRoutes(readme: string): string[] {
  return [...readme.matchAll(FLAGSHIP_HEADING)].map((m) => m.groups?.['route'] ?? '');
}

interface SlotContext {
  readonly live: LiveSurface;
  readonly readme: string;
  /** Offset of the match in the README. */
  readonly index: number;
}

interface Slot {
  readonly id: string;
  readonly pattern: RegExp;
  /** Fewest matches the README must contain; a deleted claim is a failure. */
  readonly min: number;
  /** Groups compared as USD amounts (so "0.5" equals "0.50"). */
  readonly usdGroups?: readonly string[];
  /** Groups compared case-insensitively and never rewritten by --write. */
  readonly fixedGroups?: readonly string[];
  /** Live value for each named group, or a string describing why none exists. */
  readonly expect: (groups: Record<string, string>, ctx: SlotContext) => Record<string, string> | string;
}

function quoteFor(live: LiveSurface, route: string): RouteQuote | string {
  return live.quotes[route] ?? `no live 402 quote was measured for ${route}`;
}

/** The flagship route whose quickstart section contains `index`. */
function enclosingFlagshipRoute(readme: string, index: number): string | undefined {
  let route: string | undefined;
  for (const m of readme.matchAll(FLAGSHIP_HEADING)) {
    if ((m.index ?? 0) > index) break;
    route = m.groups?.['route'];
  }
  return route;
}

function listingCounts(l: ToolListing): Record<string, string> {
  return { total: String(l.total), paid: String(l.paid), free: String(l.free) };
}

/**
 * Counts the package itself serves: one tool per paid route in the committed
 * manifest, plus the single free `catalogue` tool.
 */
function packageCounts(live: LiveSurface): { paid: string; total: string } {
  return { paid: String(live.packagePaidTools), total: String(live.packagePaidTools + 1) };
}

const DATE = '(?<date>\\d{4}-\\d{2}-\\d{2})';

export const SLOTS: readonly Slot[] = [
  {
    id: 'flagship heading price',
    pattern: FLAGSHIP_HEADING,
    min: 3,
    usdGroups: ['usd'],
    fixedGroups: ['tool', 'route'],
    expect: (g, { live }) => {
      const tool = g['tool'] ?? '';
      const route = g['route'] ?? '';
      const q = quoteFor(live, route);
      if (typeof q === 'string') return q;
      const listed = live.mcpAll.routeByTool[tool];
      if (listed !== route) {
        return `/mcp/all lists \`${tool}\` on ${listed ?? 'no route (tool not found)'}, README says ${route}`;
      }
      if (live.mcpAll.priceByTool[tool] !== Number(q.amountAtomic)) {
        return `live surfaces disagree for ${route}: 402 amount ${q.amountAtomic}, /mcp/all price ${live.mcpAll.priceByTool[tool]} atomic`;
      }
      return { usd: atomicToUsd(q.amountAtomic), tool, route };
    },
  },
  {
    id: 'flagship price in prose',
    pattern: /`(?<tool>\w+)`\s+at\s+\*\*\$(?<usd>[\d.]+)\*\*/gd,
    min: 2,
    usdGroups: ['usd'],
    fixedGroups: ['tool'],
    expect: (g, { live }) => {
      const tool = g['tool'] ?? '';
      const price = live.mcpAll.priceByTool[tool];
      if (price === undefined) return `\`${tool}\` is not a tool on /mcp/all`;
      const q = live.quotes[live.mcpAll.routeByTool[tool] ?? ''];
      if (q && Number(q.amountAtomic) !== price) {
        return `live surfaces disagree for \`${tool}\`: 402 amount ${q.amountAtomic}, /mcp/all price ${price} atomic`;
      }
      return { usd: atomicToUsd(price), tool };
    },
  },
  {
    id: 'cheapest paid tool',
    pattern: /cheapest paid tool on the hosted `\/mcp\/all`\s+endpoint\s+costs\s+\*\*\$(?<usd>[\d.]+)\*\*/gd,
    min: 1,
    usdGroups: ['usd'],
    expect: (_g, { live }) => {
      const paid = Object.values(live.mcpAll.priceByTool).filter((p) => p > 0);
      return { usd: atomicToUsd(Math.min(...paid)) };
    },
  },
  {
    id: '402 atomic amount',
    pattern: /amount `(?<atomic>\d+)` = \$(?<usd>[\d.]+)/gd,
    min: 1,
    usdGroups: ['usd'],
    expect: (_g, { live, readme, index }) => {
      const route = enclosingFlagshipRoute(readme, index);
      if (!route) return 'an atomic amount is quoted outside any flagship section';
      const q = quoteFor(live, route);
      if (typeof q === 'string') return q;
      return { atomic: q.amountAtomic, usd: atomicToUsd(q.amountAtomic) };
    },
  },
  {
    id: 'trial pass price',
    pattern: /`POST \/v1\/pass\/purchase\/trial`\s+costs\s+\*\*\$(?<usd>[\d.]+)\s/gd,
    min: 1,
    usdGroups: ['usd'],
    expect: (_g, { live }) => {
      const q = quoteFor(live, TRIAL_ROUTE);
      return typeof q === 'string' ? q : { usd: atomicToUsd(q.amountAtomic) };
    },
  },
  {
    id: 'payTo address',
    pattern: /\(`eip155:8453`\)\s+to\s+`(?<payTo>0x[0-9a-fA-F]{40})`/gd,
    min: 1,
    fixedGroups: ['payTo'],
    expect: (_g, { live }) => {
      const payTos = new Set(Object.values(live.quotes).map((q) => q.payTo.toLowerCase()));
      if (payTos.size !== 1) return `the measured routes do not share one payTo: ${[...payTos].join(', ')}`;
      return { payTo: Object.values(live.quotes)[0]?.payTo ?? '' };
    },
  },
  {
    id: '/mcp tool counts',
    pattern: new RegExp(`\\((?<total>\\d+) in total: (?<paid>\\d+) paid, (?<free>\\d+) free;\\s+measured\\s+${DATE}\\)`, 'gd'),
    min: 1,
    expect: (_g, { live }) => ({ ...listingCounts(live.mcp), date: live.measuredOn }),
  },
  {
    id: '/mcp/all tool counts',
    pattern: new RegExp(
      `served \\*\\*(?<total>\\d+) tools\\*\\* \\((?<paid>\\d+) paid, (?<free>\\d+) free\\)\\s+when\\s+measured\\s+on\\s+${DATE}`,
      'gd',
    ),
    min: 1,
    expect: (_g, { live }) => ({ ...listingCounts(live.mcpAll), date: live.measuredOn }),
  },
  {
    id: '/mcp/all tools carrying x402 pricing',
    pattern: /every\s+one\s+of\s+the\s+(?<total>\d+)\s+carried/gd,
    min: 1,
    expect: (_g, { live }) =>
      live.mcpAll.fullyPriced === live.mcpAll.total
        ? { total: String(live.mcpAll.total) }
        : `only ${live.mcpAll.fullyPriced} of ${live.mcpAll.total} /mcp/all tools carry x402.price_usd, httpRoute and payTo; the README says every one does`,
  },
  {
    id: '/mcp/all total in the quickstart',
    pattern: new RegExp(`measured\\s+${DATE}\\s+across\\s+all\\s+(?<total>\\d+)\\s+\`/mcp/all\`\\s+tools`, 'gd'),
    min: 1,
    expect: (_g, { live }) => ({ total: String(live.mcpAll.total), date: live.measuredOn }),
  },
  {
    id: '/v1/public/stats route counts',
    pattern: new RegExp(
      `reported\\s+\\*\\*(?<paid>\\d+) paid and (?<free>\\d+) free HTTP routes\\*\\*\\s+on\\s+${DATE}`,
      'gd',
    ),
    min: 1,
    expect: (_g, { live }) => ({
      paid: String(live.stats.paidEndpoints),
      free: String(live.stats.freeEndpoints),
      date: live.measuredOn,
    }),
  },
  {
    id: 'package snapshot lag',
    pattern: /snapshot\s+is\s+\*\*(?<behind>\d+)\*\*\s+paid\s+routes?\s+behind/gd,
    min: 1,
    expect: (_g, { live }) => ({
      behind: String(Math.max(0, live.stats.paidEndpoints - live.packagePaidTools)),
    }),
  },
  {
    id: 'package tool counts (snapshot note)',
    pattern: /ships\s+\*\*(?<paid>\d+) paid tools \+ 1 free tool\*\*\s+\((?<total>\d+)\s+total\)/gd,
    min: 1,
    expect: (_g, { live }) => packageCounts(live),
  },
  {
    id: 'package paid tool count (tools section)',
    pattern: /^- \*\*(?<paid>\d+) paid tools\*\* — one per paid route/gmd,
    min: 1,
    expect: (_g, { live }) => ({ paid: packageCounts(live).paid }),
  },
  {
    id: 'package --count output',
    pattern: /paid, free, total:\s+```\n(?<paid>\d+)\n1\n(?<total>\d+)\n```/gd,
    min: 1,
    expect: (_g, { live }) => packageCounts(live),
  },
  {
    id: 'package handshake tool_count',
    pattern: /HANDSHAKE_OK tool_count=(?<total>\d+)/gd,
    min: 1,
    expect: (_g, { live }) => ({ total: packageCounts(live).total }),
  },
  {
    id: 'package tool_count equals --count',
    pattern: /`tool_count` \((?<total>\d+)\) equals `--count` \((?<paid>\d+) paid \+ 1 free\)/gd,
    min: 1,
    expect: (_g, { live }) => packageCounts(live),
  },
  {
    id: 'top-10 table price',
    pattern: /^\| `(?<tool>\w+)` \| `(?<route>(?:GET|POST) \/[^`\s]+)` \| \$(?<usd>[\d.]+) \|/gmd,
    min: 10,
    usdGroups: ['usd'],
    fixedGroups: ['tool', 'route'],
    expect: (g, { live }) => {
      const tool = g['tool'] ?? '';
      const route = g['route'] ?? '';
      const liveTool = Object.keys(live.mcpAll.routeByTool).find((t) => live.mcpAll.routeByTool[t] === route);
      if (!liveTool) return `${route} is not served by any /mcp/all tool`;
      return { usd: atomicToUsd(live.mcpAll.priceByTool[liveTool] ?? 0), tool, route };
    },
  },
];

// ------------------------------------------------------------ check and sync

interface Finding {
  readonly slot: string;
  readonly line: number;
  readonly problem: string;
  /** [start, end, replacement] edits that would fix it; empty when not fixable. */
  readonly edits: ReadonlyArray<readonly [number, number, string]>;
}

function lineOf(text: string, index: number): number {
  return text.slice(0, index).split('\n').length;
}

function inspect(readme: string, live: LiveSurface): { findings: Finding[]; edits: Array<readonly [number, number, string]> } {
  const findings: Finding[] = [];
  const edits: Array<readonly [number, number, string]> = [];
  for (const slot of SLOTS) {
    const matches = [...readme.matchAll(slot.pattern)];
    if (matches.length < slot.min) {
      findings.push({
        slot: slot.id,
        line: 0,
        problem: `expected at least ${slot.min} match(es) of ${slot.pattern.source}, found ${matches.length} — the claim was reworded or removed; update the slot in scripts/readme-live.ts with it`,
        edits: [],
      });
    }
    for (const m of matches) {
      const index = m.index ?? 0;
      const groups = (m.groups ?? {}) as Record<string, string>;
      const expected = slot.expect(groups, { live, readme, index });
      if (typeof expected === 'string') {
        findings.push({ slot: slot.id, line: lineOf(readme, index), problem: expected, edits: [] });
        continue;
      }
      for (const [name, want] of Object.entries(expected)) {
        const got = groups[name] ?? '';
        const span = m.indices?.groups?.[name];
        const fixed = slot.fixedGroups?.includes(name) ?? false;
        const same =
          name === 'date' ||
          (slot.usdGroups?.includes(name) ? usdToAtomic(got) === usdToAtomic(want) : fixed ? got.toLowerCase() === want.toLowerCase() : got === want);
        if (!same) {
          findings.push({
            slot: slot.id,
            line: lineOf(readme, index),
            problem: `README says ${name}=${got}, live says ${want} (in "${m[0].replace(/\s+/g, ' ')}")`,
            edits: span && !fixed ? [[span[0], span[1], want]] : [],
          });
        }
        if (span && !fixed && got !== want) edits.push([span[0], span[1], want]);
      }
    }
  }
  return { findings, edits };
}

/** Every disagreement between README text and the live surface, as readable lines. */
export function checkReadme(readme: string, live: LiveSurface): string[] {
  return inspect(readme, live).findings.map(
    (f) => `${f.line ? `README.md:${f.line}` : 'README.md'} [${f.slot}] ${f.problem}`,
  );
}

/**
 * README text with every gated number (and its measurement date) set to the
 * live value. Throws when a disagreement cannot be fixed by rewriting a number
 * (a missing claim, a changed payTo, a renamed tool) — those need a human.
 */
export function syncReadme(readme: string, live: LiveSurface): string {
  const { findings, edits } = inspect(readme, live);
  const unfixable = findings.filter((f) => f.edits.length === 0);
  if (unfixable.length > 0) {
    throw new Error(
      `cannot sync README.md automatically:\n${unfixable.map((f) => `  - [${f.slot}] ${f.problem}`).join('\n')}`,
    );
  }
  let out = readme;
  for (const [start, end, value] of [...edits].sort((a, b) => b[0] - a[0])) {
    out = out.slice(0, start) + value + out.slice(end);
  }
  return out;
}

// --------------------------------------------------------------- measurement

async function fetchRetry(url: string, init?: RequestInit): Promise<Response> {
  let last: unknown;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch(url, { ...init, signal: AbortSignal.timeout(20_000) });
      if (res.status < 500) return res;
      last = new Error(`${url} answered HTTP ${res.status}`);
    } catch (e) {
      last = e;
    }
    await new Promise((r) => setTimeout(r, 1_000 * (attempt + 1)));
  }
  throw new Error(`live measurement failed for ${url}: ${String(last)}`);
}

/** Unpaid request to a paid route; returns the 402's first payment requirement. */
async function quoteRoute(origin: string, routeKey: string): Promise<RouteQuote> {
  const [method = 'POST', path = ''] = routeKey.split(' ');
  const res = await fetchRetry(origin + path, {
    method,
    ...(method === 'GET' ? {} : { headers: { 'Content-Type': 'application/json' }, body: '{}' }),
  });
  const header = res.headers.get('payment-required');
  if (res.status !== 402 || !header) {
    throw new Error(`${routeKey}: expected HTTP 402 with a PAYMENT-REQUIRED header, got HTTP ${res.status}`);
  }
  const envelope = JSON.parse(Buffer.from(header, 'base64').toString('utf-8')) as {
    accepts?: Array<{ amount?: string; maxAmountRequired?: string; payTo?: string }>;
  };
  const first = envelope.accepts?.[0];
  const amount = first?.amount ?? first?.maxAmountRequired;
  if (!first || !amount || !first.payTo) {
    throw new Error(`${routeKey}: the 402 carries no accepts[0].amount / payTo`);
  }
  return { amountAtomic: String(amount), payTo: first.payTo };
}

async function listTools(origin: string, path: string): Promise<ToolListing> {
  const res = await fetchRetry(origin + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
  });
  const text = await res.text();
  // Streamable HTTP may answer as one SSE event; take its data line.
  const payload = text.trimStart().startsWith('{')
    ? text
    : (text.split('\n').filter((l) => l.startsWith('data:')).pop() ?? '').slice(5);
  const tools = (JSON.parse(payload) as {
    result?: { tools?: Array<{ name: string; x402?: { price_usd?: number; httpRoute?: string; payTo?: string } }> };
  }).result?.tools;
  if (!Array.isArray(tools) || tools.length === 0) {
    throw new Error(`${path}: tools/list returned no tools (HTTP ${res.status})`);
  }
  const priceByTool: Record<string, number> = {};
  const routeByTool: Record<string, string> = {};
  let fullyPriced = 0;
  for (const t of tools) {
    const x = t.x402 ?? {};
    priceByTool[t.name] = usdToAtomic(x.price_usd ?? 0);
    if (x.httpRoute) routeByTool[t.name] = x.httpRoute;
    if (typeof x.price_usd === 'number' && x.httpRoute && x.payTo) fullyPriced++;
  }
  const paid = Object.values(priceByTool).filter((p) => p > 0).length;
  return { total: tools.length, paid, free: tools.length - paid, fullyPriced, priceByTool, routeByTool };
}

/** Measure everything the README quotes. Unpaid: nothing here spends money. */
export async function fetchLive(readme: string, origin = DEFAULT_ORIGIN): Promise<LiveSurface> {
  const routes = [...new Set([...flagshipRoutes(readme), TRIAL_ROUTE])];
  const [quotes, mcp, mcpAll, statsRes] = await Promise.all([
    Promise.all(routes.map(async (r) => [r, await quoteRoute(origin, r)] as const)),
    listTools(origin, '/mcp'),
    listTools(origin, '/mcp/all'),
    fetchRetry(`${origin}/v1/public/stats`),
  ]);
  const services = ((await statsRes.json()) as { services?: { paid_endpoints?: number; free_endpoints?: number } }).services;
  if (typeof services?.paid_endpoints !== 'number' || typeof services.free_endpoints !== 'number') {
    throw new Error('/v1/public/stats carries no services.paid_endpoints / free_endpoints');
  }
  const manifest = JSON.parse(readFileSync(MANIFEST_PATH, 'utf-8')) as { paidToolCount: number };
  return {
    measuredOn: new Date().toISOString().slice(0, 10),
    quotes: Object.fromEntries(quotes),
    mcp,
    mcpAll,
    stats: { paidEndpoints: services.paid_endpoints, freeEndpoints: services.free_endpoints },
    packagePaidTools: manifest.paidToolCount,
  };
}

// ----------------------------------------------------------------------- CLI

async function main(): Promise<void> {
  const write = process.argv.includes('--write');
  const readme = readFileSync(README_PATH, 'utf-8');
  const live = await fetchLive(readme);
  const say = (s: string): void => void process.stdout.write(`${s}\n`);
  say(`live ${live.measuredOn}: /mcp ${live.mcp.total} tools (${live.mcp.paid} paid, ${live.mcp.free} free); ` +
    `/mcp/all ${live.mcpAll.total} tools (${live.mcpAll.paid} paid, ${live.mcpAll.free} free); ` +
    `stats ${live.stats.paidEndpoints} paid / ${live.stats.freeEndpoints} free routes; package ${live.packagePaidTools} paid tools`);
  for (const [route, q] of Object.entries(live.quotes)) {
    say(`live 402 ${route}: amount ${q.amountAtomic} = $${atomicToUsd(q.amountAtomic)} payTo ${q.payTo}`);
  }
  if (write) {
    const next = syncReadme(readme, live);
    if (next === readme) {
      say('README.md already matches the live service; nothing written');
    } else {
      writeFileSync(README_PATH, next);
      say('README.md rewritten from the live service');
    }
    return;
  }
  const problems = checkReadme(readme, live);
  if (problems.length > 0) {
    console.error(`README.md disagrees with the live service (${problems.length}):`);
    for (const p of problems) console.error(`  - ${p}`);
    console.error('Run `npm run readme:sync` to rewrite the numbers from the live service.');
    process.exit(1);
  }
  say('README.md matches the live service');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err: unknown) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
