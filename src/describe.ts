/**
 * Description + parameter-documentation composer.
 *
 * Pure functions, no I/O. The generator (`scripts/generate-manifest.ts`) calls
 * these so the committed manifest is already at the quality bar, and the
 * server calls `composeDescription` so the text in `tools/list` can never
 * drift from the template.
 *
 * Template (Tool Definition Quality Score, tdqs.dev spec v1.2):
 *   1. what it does, verb first
 *   2. "Use it when ...; prefer <sibling> when ..."  (disambiguation)
 *   3. "Paid: $X USDC per call via x402 on Base ..." (cost, side effects)
 *   4. what it returns (key fields)
 */

import type { JsonSchema, ToolDefinition } from './types.js';

/** Phrases the hosted service uses as filler where no real doc exists. */
const GENERIC_PARAM =
  /(this operation (operates on|acts on)|See the schema for its type|the operation (concerns|acts on)|the operation evaluates\.?$|See the operation description for its meaning|^Query parameter `)/i;

/** True when a parameter description is filler rather than documentation. */
export function isGenericParamDoc(description: unknown): boolean {
  if (typeof description !== 'string') return true;
  const d = description.trim();
  return d.length < 12 || GENERIC_PARAM.test(d);
}

const humanise = (name: string): string =>
  name
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .trim()
    .toLowerCase();

/** Hand-written docs for the parameter names that recur across the catalogue. */
const KNOWN_PARAMS: Record<string, { doc: string; example?: unknown }> = {
  as_of: {
    doc: 'ISO-8601 timestamp (UTC) the answer is evaluated at. Omit for "now".',
    example: '2026-12-01T00:00:00Z',
  },
  subject: {
    doc: 'The thing being assessed: an agent id, wallet address, domain or service name, as a string.',
    example: 'agent-7f3a',
  },
  observations: {
    doc: 'Your own dated observations about the subject, as an array of objects (each with a timestamp and the fields the chosen `lens` reads).',
    example: [{ at: '2026-11-30T12:00:00Z', outcome: 'ok' }],
  },
  text: { doc: 'The plain-text input to process (UTF-8, no markup required).' },
  identifier: { doc: 'Stable identifier of the entity: a wallet address, agent id, URL or catalogue key.' },
  requestId: { doc: 'Caller-chosen id echoed back in the response so you can correlate retries.', example: 'req-2026-12-01-001' },
  policy: { doc: 'The policy to evaluate against, as a JSON object of named limits or rules.', example: { max_usd: 5 } },
  action: { doc: 'The action being evaluated, as a short verb string or an object describing it.', example: 'transfer' },
  evidence: { doc: 'Supporting evidence as an array of objects or strings (receipts, hashes, log lines).', example: [{ type: 'receipt', ref: '0xabc' }] },
  agent_id: { doc: 'Identifier of the agent the request concerns.', example: 'agent-7f3a' },
  url: { doc: 'Absolute http(s) URL, including the scheme.', example: 'https://example.com/page' },
  lens: { doc: 'Which kind of evidence the observations contain; selects the scoring model. One of the lens names listed in the tool description.', example: 'mcp' },
  task: { doc: 'Plain-language description of the task or work item.', example: 'Summarise the attached invoice' },
  order: { doc: 'The order or trade to evaluate, as a JSON object (side, instrument, size, limit price).', example: { side: 'buy', instrument: 'ETH', size: 1 } },
  amount_usd: { doc: 'Amount in US dollars as a decimal number.', example: 12.5 },
  manifest: { doc: 'The MCP server manifest or tool list to analyse, as a JSON object.', example: { name: 'my-server', tools: [] } },
  context: { doc: 'Free-form context object that refines the answer (jurisdiction, purpose, counterparties).', example: { purpose: 'procurement' } },
  jurisdiction: { doc: 'ISO 3166-1 alpha-2 country code, or a region such as "EU".', example: 'GB' },
  limit: { doc: 'Maximum number of items to return (positive integer).', example: 10 },
  target: { doc: 'The host, endpoint or service the call acts on, as a domain or URL.', example: 'api.example.com' },
  period: { doc: 'Reporting period, e.g. "2026-11" for a month or "2026-Q4" for a quarter.', example: '2026-11' },
  receipt: { doc: 'A receipt object exactly as returned by an earlier call, unmodified.', example: { id: 'rcpt_123' } },
  claims: { doc: 'Array of claims to check, each a short statement or an object with a `text` field.', example: ['Shipped on 2026-11-30'] },
  actor: { doc: 'Who or what performs the action: an agent id, wallet address or service name.', example: 'agent-7f3a' },
  claim: { doc: 'A single claim to check, as a short factual statement.', example: 'Order 1234 was delivered' },
  chain: { doc: 'Chain name or CAIP-2 id, e.g. "base", "ethereum", or "eip155:8453".', example: 'base' },
  window_hours: { doc: 'How far back to look, in hours (positive integer).', example: 24 },
  checks: { doc: 'Names of the checks to run, as an array of strings. Omit for the default set.', example: ['liveness', 'pricing'] },
  address: { doc: 'EVM address, a 0x-prefixed 40-hex-digit string.', example: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913' },
  query: { doc: 'Search text in plain language.', example: 'verify an email address' },
  seed: { doc: 'Integer random seed; the same seed with the same inputs reproduces the result.', example: 42 },
  network: { doc: 'CAIP-2 network id, e.g. "eip155:8453" for Base mainnet.', example: 'eip155:8453' },
  asset: { doc: 'Token contract address or ticker symbol.', example: 'USDC' },
  deadline: { doc: 'ISO-8601 timestamp (UTC) by which the action must complete.', example: '2026-12-31T23:59:59Z' },
  reason: { doc: 'Short human-readable reason, stored with the record.', example: 'task completed' },
  scope: { doc: 'What the permission or check covers, as a short string or object.', example: 'read:invoices' },
  ttl_seconds: { doc: 'Time to live in seconds (positive integer).', example: 3600 },
  top_n: { doc: 'Number of top items to include (positive integer).', example: 5 },
  periods_per_year: { doc: 'Observation frequency: 252 daily, 52 weekly, 12 monthly.', example: 252 },
  email: { doc: 'The email address to check, e.g. jane.doe@example.com.', example: 'jane.doe@example.com' },
  token: { doc: 'Token contract address (0x…) or symbol such as "USDC".', example: 'USDC' },
  amount: { doc: "Amount in the token's smallest unit as an integer string, unless the tool says otherwise.", example: '250000000' },
  question: { doc: 'The question to answer, in plain language.', example: 'What drove ETH funding rates this week?' },
  intent: { doc: 'The commercial intent to evaluate, as a short plain-language string.', example: 'buy 100 licences for internal use' },
  topic: { doc: 'The topic to research, as a short phrase.', example: 'Base L2 fee trends' },
};

function primaryType(schema: Record<string, unknown>): string {
  const t = schema['type'];
  if (typeof t === 'string') return t;
  if (Array.isArray(t)) return String(t.find((x) => x !== 'null') ?? 'string');
  const any = (schema['anyOf'] ?? schema['oneOf']) as Record<string, unknown>[] | undefined;
  if (Array.isArray(any)) {
    const first = any.find((s) => s['type'] && s['type'] !== 'null');
    if (first) return primaryType(first);
  }
  return 'string';
}

function show(value: unknown): string {
  const s = JSON.stringify(value);
  return s.length > 60 ? `${s.slice(0, 57)}...` : s;
}

const TYPE_NOUN: Record<string, string> = {
  array: 'array',
  object: 'JSON object',
  boolean: 'boolean',
  integer: 'integer',
  number: 'number',
  string: 'string',
};

/**
 * Build a real description for one parameter: meaning, format, an example and
 * the default. Keeps any non-generic text already present.
 */
export function paramDoc(
  name: string,
  schema: Record<string, unknown>,
  required: boolean,
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...schema };
  delete out['title'];
  const known = KNOWN_PARAMS[name];
  const type = primaryType(schema);
  const existing = typeof schema['description'] === 'string' ? (schema['description'] as string) : '';
  const hasReal = !isGenericParamDoc(existing);

  let doc: string;
  if (hasReal) {
    doc = existing.trim();
  } else if (known) {
    doc = known.doc;
  } else if (name.endsWith('_id') || name === 'id') {
    doc = `Identifier of the ${humanise(name.replace(/_?id$/, '')) || 'record'} (string), as returned by an earlier call or your own system.`;
  } else if (name === 'wallet' || name.endsWith('_wallet')) {
    doc = `The ${humanise(name)} as an EVM address (0x-prefixed, 40 hex digits).`;
  } else if (name.endsWith('_usd')) {
    doc = `${humanise(name)} as a US-dollar decimal number.`;
  } else if (name.endsWith('_hash') || name.endsWith('_sha256')) {
    doc = `${humanise(name)} as a 0x-prefixed or plain hex string.`;
  } else if (name.endsWith('_at') || name.endsWith('_date') || name === 'date') {
    doc = `${humanise(name)} as an ISO-8601 UTC timestamp or date.`;
  } else if (/_(days|hours|seconds|ms)$/.test(name)) {
    doc = `${humanise(name)}, a positive integer.`;
  } else {
    const noun = TYPE_NOUN[type] ?? 'string';
    doc = `The ${humanise(name)}, as ${/^[aeiou]/.test(noun) ? 'an' : 'a'} ${noun}.`;
  }

  const enumVals = schema['enum'];
  if (Array.isArray(enumVals) && !/one of/i.test(doc)) {
    doc += ` One of: ${enumVals.map((v) => String(v)).join(', ')}.`;
  }
  const fromSchema =
    Array.isArray(schema['examples']) && (schema['examples'] as unknown[]).length > 0
      ? (schema['examples'] as unknown[])[0]
      : undefined;
  const example =
    fromSchema ?? known?.example ?? (Array.isArray(enumVals) ? enumVals[0] : undefined);
  if (
    !/(e\.g\.|example|for instance)/i.test(doc) &&
    example !== undefined
  ) {
    doc += ` Example: ${show(example)}.`;
  }
  if ('default' in schema && !/default/i.test(doc)) {
    doc += ` Default: ${show(schema['default'])}.`;
  } else if (!required && !('default' in schema) && !/optional|omit/i.test(doc)) {
    doc += ' Optional.';
  }
  out['description'] = doc;
  if (out['examples'] === undefined && known?.example !== undefined) {
    out['examples'] = [known.example];
  }
  // Document nested object properties one level down.
  const nested = out['properties'];
  if (nested && typeof nested === 'object') {
    const nestedReq = new Set(Array.isArray(out['required']) ? (out['required'] as string[]) : []);
    const next: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(nested as Record<string, unknown>)) {
      next[k] =
        v && typeof v === 'object' && isGenericParamDoc((v as Record<string, unknown>)['description'])
          ? paramDoc(k, v as Record<string, unknown>, nestedReq.has(k))
          : v;
    }
    out['properties'] = next;
  }
  return out;
}

/** Document every parameter of an input schema. */
export function documentInputSchema(schema: JsonSchema): JsonSchema {
  const props = schema['properties'];
  if (!props || typeof props !== 'object') return schema;
  const required = new Set(Array.isArray(schema['required']) ? (schema['required'] as string[]) : []);
  const next: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(props as Record<string, unknown>)) {
    next[k] =
      v && typeof v === 'object' ? paramDoc(k, v as Record<string, unknown>, required.has(k)) : v;
  }
  return { ...schema, properties: next };
}

/** Pieces recovered from a hosted description. */
export interface HostedBlurb {
  /** What the tool does, price/boilerplate removed. */
  readonly blurb: string;
  /** Field names listed after "Returns". */
  readonly returns: readonly string[];
  /** How many further fields the response has beyond those listed. */
  readonly moreFields: number;
}

/** Leading verbs that make a description verb-first. */
export const VERBS = new Set([
  'search', 'describe', 'call', 'read', 'verify', 'extract', 'check', 'get', 'estimate', 'quote',
  'scan', 'assess', 'create', 'settle', 'score', 'evaluate', 'compute', 'issue', 'attest', 'list',
  'reconcile', 'register', 'record', 'resolve', 'redact', 'translate', 'convert', 'validate',
  'detect', 'plan', 'discover', 'recommend', 'run', 'authorize', 'commit', 'release', 'ingest',
  'query', 'index', 'anchor', 'mint', 'negotiate', 'purchase', 'put', 'reserve', 'rule', 'screen',
  'simulate', 'summarise', 'summarize', 'download', 'generate', 'analyse', 'analyze', 'audit',
  'benchmark', 'build', 'clean', 'review', 'route', 'execute', 'fetch', 'find', 'forecast',
  'measure', 'monitor', 'prove', 'rank', 'rate', 'report', 'replay', 'sign', 'test', 'track',
  'trace', 'update', 'watch', 'adjudicate', 'declare', 'derive', 'enforce', 'explain', 'hand',
  'identify', 'inspect', 'locate', 'match', 'normalise', 'normalize', 'open', 'package',
  'price', 'process', 'propose', 'publish', 'refresh', 'remediate', 'reproduce', 'respond',
  'revoke', 'tag', 'transcribe', 'triage', 'unlock', 'upload', 'wrap', 'persist', 'grade', 'reconstruct', 'emit', 'turn', 'return', 'pin', 'judge', 'bind', 'apply', 'decide', 'show', 'compare', 'confirm', 'prepare', 'calculate', 'bundle', 'sign', 'submit', 'select', 'split', 'stream', 'estimate',
  'persist', 'mint', 'adjudicate', 'grade', 'reconstruct', 'emit', 'turn', 'compute', 'return', 'resolve', 'pin', 'judge', 'bind', 'apply', 'decide',
]);

/** Strip payment boilerplate and input lists; keep the meaning and the fields. */
export function cleanHosted(description: string): HostedBlurb {
  let d = description.replace(/\s+/g, ' ').trim();
  d = d.replace(/\s*Costs \$[\d.,]+ USDC per call, paid with x402.*$/i, '');
  d = d.replace(/\s*Free: no payment needed\.?$/i, '');
  d = d.replace(/;?\s*(required )?inputs?: (`[^`]+`(, )?)+\.?/gi, '');
  d = d.replace(/\s+\./g, '.').replace(/;\s*\./g, '.').trim();
  const returns: string[] = [];
  let more = 0;
  const m = /\s*Returns ((?:`[^`]+`(?:, )?)+)(?: and (\d+) more fields?)?\.?/.exec(d);
  if (m) {
    for (const f of (m[1] ?? '').matchAll(/`([^`]+)`/g)) if (f[1]) returns.push(f[1]);
    more = m[2] ? Number(m[2]) : 0;
    d = d.replace(m[0], '').trim();
  }
  d = d.replace(/0x[0-9a-fA-F]{40}/g, (a) => `${a.slice(0, 6)}…${a.slice(-4)}`);
  d = d.replace(/\bpayTo\b/g, 'payee');
  // Lead with what the tool does, not a question: move a leading question to the end.
  const sentences = d.split(/(?<=[.?!])\s+(?=[A-Z])/);
  const verbFirst = (x: string): boolean => VERBS.has((x.split(/\s+/)[0] ?? '').toLowerCase());
  if (sentences.length > 0 && !verbFirst(sentences[0] ?? '')) {
    const i = sentences.findIndex(verbFirst);
    if (i > 0) {
      const lead = sentences.slice(i);
      const displaced = sentences.slice(0, i).map((x) => (x.endsWith('?') ? `Answers: ${x}` : x));
      d = [...lead, ...displaced].join(' ');
    } else if ((sentences[0] ?? '').endsWith('?')) {
      d = `Answers: ${d}`;
    }
  }
  if (d.split(/\s+/).length > 60) {
    // Long blurb: drop worked examples ("Returns e.g. ...") — the Returns line covers it.
    d = d.split(/(?<=[.?!])\s+(?=[A-Z])/).filter((x) => !/^Returns e\.g\./.test(x)).join(' ');
  }
  if (d && !/[.!?]$/.test(d)) d += '.';
  return { blurb: d, returns, moreFields: more };
}

/** True when the text opens with a known imperative verb. */
export function startsWithVerb(text: string): boolean {
  return VERBS.has((text.trim().split(/\s+/)[0] ?? '').toLowerCase());
}

/**
 * Guarantee a verb-first opening. When the hosted tagline is a noun phrase,
 * lead with a short verb phrase built from the tool's own verb_noun alias and
 * keep the tagline after it.
 */
export function leadWithVerb(blurb: string, alias: string | undefined): string {
  if (startsWithVerb(blurb) || !alias) return blurb;
  const [verb, ...rest] = alias.split('_');
  const tail = blurb;
  if (VERBS.has(verb ?? '')) {
    const phrase = rest.length ? ` the ${rest.join(' ')}` : '';
    return `${(verb as string).charAt(0).toUpperCase()}${(verb as string).slice(1)}${phrase}. ${tail}`;
  }
  return `Return the ${alias.split('_').join(' ')}. ${tail}`;
}

/** One-line disambiguation for families of near-neighbour routes (by hosted alias). */
export const NEIGHBOURS: Record<string, string> = {
  get_counterparty_preflight:
    'Use it when you are about to pay or trust a counterparty host; prefer get_budget_preflight for a spend-limit check, get_quota_preflight for call quotas, or get_agent_preflight for a workflow-readiness check',
  get_agent_preflight:
    'Use it when you need to know whether a multi-step agent workflow can run now; prefer get_counterparty_preflight to vet one counterparty, or get_budget_preflight to vet one spend',
  get_budget_preflight:
    'Use it when you must decide whether ONE proposed spend fits a budget policy; prefer get_quota_preflight to reserve an outbound call, or get_counterparty_preflight to vet who you pay',
  get_quota_preflight:
    'Use it when you must reserve or refuse ONE outbound call against a quota; prefer get_budget_preflight for dollar budgets',
  assess_agent_verdict:
    'Use it when the subject is a wallet address; prefer assess_endpoint_verdict for a URL, assess_service_verdict for a listed service, or assess_tool_verdict for an MCP tool',
  assess_endpoint_verdict:
    'Use it when the subject is a URL you intend to call and pay; prefer assess_service_verdict for a catalogue-listed service, or assess_agent_verdict for a wallet',
  assess_service_verdict:
    'Use it when the subject is a service listed in a catalogue; prefer assess_endpoint_verdict for a raw URL, or assess_tool_verdict for one MCP tool',
  assess_tool_verdict:
    'Use it when you must decide whether to grant an MCP tool to an agent; prefer assess_service_verdict for a whole service',
  get_agent_reputation:
    'Use it when you hold the agent’s own signed outcome events; prefer get_bureau_reputation for the shared bureau history of an x402 endpoint',
  get_bureau_reputation:
    'Use it when you want the bureau’s shared signed observation history; prefer get_agent_reputation to score an agent from your own events',
  extract_invoice_text:
    'Use it when the invoice is an image or scan (png, jpg or pdf file); prefer extract_invoice_fields when you already have the invoice text',
  extract_invoice_fields:
    'Use it when you already have the invoice as text; prefer extract_invoice_text for an image or scan',
  get_signed_research_brief:
    'Use it when you need a cheap short brief on one topic; prefer create_signed_research_brief for a longer attested brief with sources',
  create_signed_research_brief:
    'Use it when you need a longer attested brief with sources; prefer get_signed_research_brief for a short, cheaper one',
  score_risk:
    'Use it when you need an overall risk score; prefer score_solvency for ability to pay, score_exposure for how exposed you are, or score_issuer for an issuer’s standing',
  score_solvency:
    'Use it when you need to judge whether a counterparty can meet obligations; prefer score_risk for overall risk',
  score_exposure:
    'Use it when you need to size how exposed you are to a counterparty or asset; prefer score_risk for the counterparty’s own riskiness',
  score_issuer:
    'Use it when you need an issuer’s legal and reporting standing; prefer score_risk for general risk',
  score_counterparty:
    'Use it when you need to screen an unknown counterparty before dealing; prefer estimate_default_probability for a probability of default',
  estimate_default_probability:
    'Use it when you need a probability of default; prefer score_counterparty for a 0-100 screening score',
  score_conduct:
    'Use it when you need to score behaviour from a conduct record; prefer score_counterparty for an overall screen',
  scan_prompt_injection:
    'Use it when an agent is about to read untrusted text, tool descriptions or tool results',
  base_gas_estimate:
    'Use it when you are about to send a Base transaction; prefer cross_chain_route_quote when the transfer crosses chains',
  cross_chain_route_quote:
    'Use it when you are about to bridge a token to another chain; prefer base_gas_estimate for a same-chain Base fee',
  verify_email:
    'Use it when you are about to send mail or save a lead; it does no SMTP probe, so treat "risky" as unverified rather than invalid',
  web_read: 'Use it when you need to read one page found by search; call it once per URL for several pages',
  base_token_safety:
    'Use it when an agent is about to buy, accept or list a Base token; prefer assess_agent_verdict for a wallet address',
};

/** Format a price for prose: at least two decimals, up to three. */
export function priceLabel(amountUsd: string): string {
  const n = Number(amountUsd);
  if (!Number.isFinite(n)) return `$${amountUsd}`;
  let s = n.toFixed(3);
  if (s.endsWith('0')) s = s.slice(0, -1);
  return `$${s}`;
}

const FAMILY_NAMES: Record<string, string> = {
  bio: 'BioTrust',
  agent: 'agent-trust',
  audit: 'audit',
  autonomy: 'agent-autonomy',
  commerce: 'agentic-commerce',
  data: 'data-provenance',
  evm: 'EVM chain-data',
  finance: 'finance',
  market: 'market-data',
  mcp: 'MCP-server',
  net: 'network',
  quant: 'quant-statistics',
  security: 'security',
  settlement: 'settlement',
  text: 'text',
  utils: 'document-utility',
  verdict: 'verdict',
  verticals: 'eligibility',
};

function familyOf(tool: ToolDefinition): string {
  const seg = tool.remotePath.split('/').filter(Boolean);
  const key = seg[0] === 'v1' ? seg[1] : seg[0];
  return FAMILY_NAMES[key ?? ''] ?? (key ?? 'catalogue').replace(/-/g, ' ');
}

/** The "Use it when" sentence: curated for neighbours, derived otherwise. */
export function useWhen(tool: ToolDefinition): string {
  const curated = NEIGHBOURS[tool.alias ?? tool.name];
  if (curated) return `${curated}.`;
  return (
    `Use it when you need exactly this task; it is one of the ${familyOf(tool)} routes, ` +
    `so call search_services with a few keywords to compare siblings and prices.`
  );
}

/** The "Paid: ..." behaviour sentence. */
export function behaviour(tool: ToolDefinition): string {
  const readOnly = tool.annotations?.readOnlyHint ?? tool.endpoint.method === 'GET';
  return (
    `Paid: ${priceLabel(tool.pricing.amountUsd)} USDC per call via x402 on Base (eip155:8453), ` +
    `not charged if the call fails; ` +
    `${readOnly ? 'read-only, repeat calls are safe' : 'it records or signs server-side state, so repeat calls are not free of effect'}; ` +
    `synchronous, one response, no polling.`
  );
}

/** Trim `text` to at most `max` words, preferring the last clause boundary, ending with a full stop. */
export function fitWords(text: string, max: number): string {
  const w = text.trim().split(/\s+/);
  if (w.length <= max || max < 8) return text;
  let cut = w.slice(0, max).join(' ');
  const i = Math.max(cut.lastIndexOf(', '), cut.lastIndexOf('; '), cut.lastIndexOf(' — '));
  if (i > cut.length * 0.6) cut = cut.slice(0, i);
  cut = cut.replace(/[\s,;:—-]+$/, '').replace(/\b(and|or|with|of|the|a|an|to|for|in|on|by)$/i, '').replace(/[\s,;:—-]+$/, '');
  return /[.?!]$/.test(cut) ? cut : `${cut}.`;
}

/** Compose the full A-template description for a catalogue tool. */
export function composeDescription(tool: ToolDefinition): string {
  // Keep the lead to ~65 words: whole sentences, never cut mid-sentence.
  const sentences = (tool.blurb ?? tool.description).trim().split(/(?<=[.?!])\s+(?=[A-Z])/);
  let blurb = sentences[0] ?? '';
  for (const next of sentences.slice(1)) {
    if ((blurb + ' ' + next).split(/\s+/).length > 65) break;
    blurb += ` ${next}`;
  }
  const tail: string[] = [];
  const fields = tool.outputFields ?? [];
  if (fields.length > 0) {
    const more = tool.outputMore ? ` and ${tool.outputMore} more` : '';
    tail.push(`Returns ${fields.slice(0, 5).map((f) => `\`${f}\``).join(', ')}${more}.`);
  } else {
    tail.push('Returns a JSON object with the result and, for signed routes, a signature.');
  }
  const rest = [useWhen(tool), behaviour(tool), ...tail];
  // The whole description must stay inside the 40-130 word lint (scripts/tdqs-lint.ts): a long
  // single-sentence lead is trimmed at a clause boundary so the fixed tail is never cut.
  const budget = 125 - rest.join(' ').split(/\s+/).length;
  blurb = fitWords(blurb, budget);
  return [blurb, ...rest].join(' ');
}
