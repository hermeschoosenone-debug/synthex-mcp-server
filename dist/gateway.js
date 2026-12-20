/**
 * Gateway tools: `search_services`, `describe_service`, `call_service`.
 *
 * Together they reach every route in the manifest, so the short default tool
 * list loses nothing. Search and describe are local (no network, free); only
 * `call_service` moves money, and only through the same `callPaidTool` path as
 * every per-route tool, behind the same SYNTHX_ALLOW_LIVE_SPEND switch.
 */
import { composeDescription, priceLabel } from './describe.js';
import { FLAGSHIPS, PREMIUM } from './flagships.js';
export const SEARCH_TOOL = 'search_services';
export const DESCRIBE_TOOL = 'describe_service';
export const CALL_TOOL = 'call_service';
export const GATEWAY_TOOLS = [SEARCH_TOOL, DESCRIBE_TOOL, CALL_TOOL];
/** Default spend cap per `call_service` call, in USD. */
export const DEFAULT_MAX_PRICE_USD = 1;
/** The catalogue id of a tool: its stable per-route name, e.g. "v1_web_read". */
export function catalogueId(tool) {
    return tool.name;
}
/** Resolve an id, alias, flagship name or "METHOD /path" to a catalogue tool. */
export function resolveService(manifest, id) {
    const needle = id.trim();
    const lower = needle.toLowerCase();
    const flagship = [...FLAGSHIPS, ...PREMIUM].find((f) => f.name === needle);
    for (const t of manifest.tools) {
        const route = `${t.endpoint.method} ${t.remotePath}`;
        if (t.name === needle ||
            t.alias === needle ||
            route.toLowerCase() === lower ||
            (flagship && route === flagship.route)) {
            return t;
        }
    }
    return undefined;
}
const tokens = (s) => s
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length > 1);
const HAND_WRITTEN = new Map([...FLAGSHIPS, ...PREMIUM].map((f) => [f.route, f]));
/** Rank catalogue routes against a free-text need. */
export function searchServices(manifest, query, maxResults, maxPriceUsd) {
    const q = tokens(query);
    if (q.length === 0)
        return [];
    const hits = [];
    for (const t of manifest.tools) {
        const price = Number(t.pricing.amountUsd);
        if (maxPriceUsd !== undefined && price > maxPriceUsd)
            continue;
        // A hand-written flagship/premium entry adds its verb_noun name, title and
        // description, so a need like "sanctions" finds `screen_sanctions`.
        const hand = HAND_WRITTEN.get(`${t.endpoint.method} ${t.remotePath}`);
        const nameToks = new Set(tokens(`${t.name} ${t.alias ?? ''} ${t.remotePath} ${hand ? `${hand.name} ${hand.title}` : ''}`));
        const textToks = new Set(tokens(`${t.blurb ?? t.description} ${hand ? hand.description : ''}`));
        let score = 0;
        for (const w of q) {
            if (nameToks.has(w))
                score += 3;
            else if ([...nameToks].some((n) => n.startsWith(w) || w.startsWith(n)))
                score += 1.5;
            if (textToks.has(w))
                score += 1;
        }
        if (score > 0) {
            hits.push({
                id: catalogueId(t),
                name: t.alias ?? t.name,
                price_usd: price,
                method: t.endpoint.method,
                path: t.remotePath,
                summary: (t.blurb ?? t.description).slice(0, 220),
                score: Math.round(score * 10) / 10,
            });
        }
    }
    hits.sort((a, b) => b.score - a.score || a.price_usd - b.price_usd);
    return hits.slice(0, maxResults);
}
/** A runnable example argument object built from the input schema. */
export function exampleArguments(schema) {
    const props = (schema['properties'] ?? {});
    const required = Array.isArray(schema['required']) ? schema['required'] : [];
    const keys = required.length > 0 ? required : Object.keys(props).slice(0, 2);
    const out = {};
    for (const k of keys) {
        const p = props[k] ?? {};
        const ex = Array.isArray(p['examples']) ? p['examples'][0] : undefined;
        if (ex !== undefined)
            out[k] = ex;
        else if ('default' in p)
            out[k] = p['default'];
        else {
            const type = Array.isArray(p['type']) ? p['type'][0] : p['type'];
            out[k] =
                type === 'integer' || type === 'number' ? 1 : type === 'boolean' ? true : type === 'array' ? [] : type === 'object' ? {} : 'example';
        }
    }
    return out;
}
const READ_ONLY = {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
};
/** Definitions of the three gateway tools. */
export function gatewayTools(manifest) {
    const n = manifest.paidToolCount;
    const flagshipNames = FLAGSHIPS.map((f) => f.name).join(', ');
    return [
        {
            name: SEARCH_TOOL,
            title: 'Search the service catalogue',
            description: `Find paid Synthex Forge routes by need, ranked by keyword match, across all ${n} catalogue routes. ` +
                `Use it when none of the listed tools fits, or to compare siblings and prices (for example "verify invoice" or "token risk"); ` +
                `prefer describe_service once you have an id, and call_service to run it. ` +
                `Free: no payment and no network call, answers instantly from the bundled catalogue; read-only. ` +
                `Returns up to max_results hits, each with id, name, price_usd, HTTP method, path and a one-line summary.`,
            inputSchema: {
                type: 'object',
                properties: {
                    query: {
                        type: 'string',
                        description: 'What you need, in plain words or keywords. Example: "check if a token is a scam".',
                        examples: ['check if a token is a scam'],
                    },
                    max_results: {
                        type: 'integer',
                        description: 'How many hits to return, 1 to 25. Default: 8.',
                        minimum: 1,
                        maximum: 25,
                        default: 8,
                    },
                    max_price_usd: {
                        type: 'number',
                        description: 'Only return routes priced at or below this many US dollars. Example: 0.05. Optional.',
                        examples: [0.05],
                    },
                },
                required: ['query'],
            },
            outputSchema: {
                type: 'object',
                properties: {
                    count: { type: 'integer', description: 'Number of hits returned.' },
                    hits: {
                        type: 'array',
                        description: 'Matching routes, best first.',
                        items: {
                            type: 'object',
                            properties: {
                                id: { type: 'string', description: 'Catalogue id to pass to describe_service or call_service.' },
                                name: { type: 'string', description: 'Verb_noun alias of the route.' },
                                price_usd: { type: 'number', description: 'Price per call in USD.' },
                                method: { type: 'string', description: 'HTTP method of the route.' },
                                path: { type: 'string', description: 'Route path on x402.synthexforge.com.' },
                                summary: { type: 'string', description: 'One-line description.' },
                                score: { type: 'number', description: 'Keyword match score; higher is better.' },
                            },
                        },
                    },
                },
                required: ['count', 'hits'],
            },
            annotations: READ_ONLY,
            _meta: { 'synthex.io/free': true, 'synthex.io/gateway': true },
        },
        {
            name: DESCRIBE_TOOL,
            title: 'Describe one catalogue route',
            description: `Show everything needed to call one catalogue route: full description, price, input JSON Schema, required fields and a ready-to-use example argument object. ` +
                `Use it when you have an id and want the arguments right the first time, before call_service; prefer search_services when you do not have an id yet; the ten listed flagship tools (${flagshipNames}) are already fully described and need no lookup. ` +
                `Free: no payment and no network call, answers instantly; read-only. Returns id, name, description, price_usd, method, path, input_schema, required and example_arguments; an unknown id returns an error with close matches.`,
            inputSchema: {
                type: 'object',
                properties: {
                    id: {
                        type: 'string',
                        description: 'Catalogue id or name from search_services, or "METHOD /path". Example: "v1_email_verify" or "verify_email".',
                        examples: ['v1_email_verify'],
                    },
                },
                required: ['id'],
            },
            outputSchema: {
                type: 'object',
                properties: {
                    id: { type: 'string', description: 'Catalogue id.' },
                    name: { type: 'string', description: 'Verb_noun alias.' },
                    description: { type: 'string', description: 'Full description including price and what it returns.' },
                    price_usd: { type: 'number', description: 'Price per call in USD.' },
                    method: { type: 'string', description: 'HTTP method.' },
                    path: { type: 'string', description: 'Route path.' },
                    input_schema: { type: 'object', description: 'JSON Schema of the arguments.' },
                    required: { type: 'array', items: { type: 'string' }, description: 'Required argument names.' },
                    example_arguments: { type: 'object', description: 'Arguments you can pass to call_service as-is.' },
                },
                required: ['id', 'description', 'price_usd', 'input_schema'],
            },
            annotations: READ_ONLY,
            _meta: { 'synthex.io/free': true, 'synthex.io/gateway': true },
        },
        {
            name: CALL_TOOL,
            title: 'Call any catalogue route',
            description: `Call any paid catalogue route by id and pay for it with x402, reaching all ${n} routes. ` +
                `Use it when the route you need is not in the tool list, after search_services and describe_service; prefer the listed flagship tools for the ten common tasks, which carry typed arguments. ` +
                `Paid: the route's own price in USDC on Base (eip155:8453), signed by the server's payer key and not charged if the call fails; synchronous; refuses any route priced above max_price_usd (default $${DEFAULT_MAX_PRICE_USD.toFixed(2)}) before paying; ` +
                `side effects depend on the route (describe_service lists them), so it is not marked read-only. ` +
                `Returns status, remote route, settlement_tx (the on-chain hash) and the route's JSON result.`,
            inputSchema: {
                type: 'object',
                properties: {
                    id: {
                        type: 'string',
                        description: 'Catalogue id or name of the route, from search_services. Example: "v1_x402_quote".',
                        examples: ['v1_x402_quote'],
                    },
                    arguments: {
                        type: 'object',
                        description: 'Arguments for the route, as described by describe_service. Example: {"email":"jane.doe@gmail.com"}. Default: {}.',
                        default: {},
                    },
                    max_price_usd: {
                        type: 'number',
                        description: `Refuse to pay if the route costs more than this many US dollars. Raise it deliberately for expensive routes. Default: ${DEFAULT_MAX_PRICE_USD}.`,
                        default: DEFAULT_MAX_PRICE_USD,
                        minimum: 0,
                    },
                },
                required: ['id'],
            },
            outputSchema: {
                type: 'object',
                properties: {
                    status: { type: 'integer', description: 'HTTP status of the remote route (200 on success).' },
                    tool: { type: 'string', description: 'Catalogue id of the route that was called.' },
                    remote: { type: 'string', description: 'The remote "METHOD /path" that served the call.' },
                    settlement_tx: { type: 'string', description: 'On-chain transaction hash of the USDC settlement, when paid.' },
                    settlement: { type: 'object', description: 'Full settlement receipt, when paid.' },
                    payment_required: { type: 'array', description: 'x402 payment requirements, present when the route answered 402.' },
                    result: { description: 'Parsed JSON body returned by the remote route; shape depends on the route.' },
                },
                required: ['status', 'tool', 'remote'],
            },
            annotations: {
                readOnlyHint: false,
                destructiveHint: false,
                idempotentHint: false,
                openWorldHint: true,
            },
            _meta: { 'synthex.io/gateway': true, 'synthex.io/paid': true },
        },
    ];
}
/** Description of one catalogue route for `describe_service`. */
export function describeService(tool) {
    const required = Array.isArray(tool.inputSchema['required'])
        ? tool.inputSchema['required']
        : [];
    return {
        id: catalogueId(tool),
        name: tool.alias ?? tool.name,
        description: composeDescription(tool),
        price_usd: Number(tool.pricing.amountUsd),
        price_label: `${priceLabel(tool.pricing.amountUsd)} USDC`,
        method: tool.endpoint.method,
        path: tool.remotePath,
        input_schema: tool.inputSchema,
        required,
        example_arguments: exampleArguments(tool.inputSchema),
    };
}
//# sourceMappingURL=gateway.js.map