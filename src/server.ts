/**
 * The MCP server.
 *
 * Uses the low-level `Server` class from @modelcontextprotocol/sdk rather than
 * the higher-level `McpServer`, because the tool schemas come from a live
 * OpenAPI document as raw JSON Schema. `McpServer.registerTool` converts Zod
 * shapes into JSON Schema, which would require re-deriving 121 schemas in Zod
 * and would silently drop OpenAPI fidelity. The low-level API accepts the
 * JSON Schema verbatim.
 */

import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';
import type { Tool } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import manifestJson from './generated/tools.manifest.json' with { type: 'json' };
import {
  callCatalogue,
  callPaidTool,
  isBinarySchema,
  type ProxyConfig,
} from './proxy.js';
import { composeDescription } from './describe.js';
import { FLAGSHIPS, PREMIUM, resultSchema, type Flagship } from './flagships.js';
import {
  CALL_TOOL,
  DEFAULT_MAX_PRICE_USD,
  DESCRIBE_TOOL,
  GATEWAY_TOOLS,
  SEARCH_TOOL,
  describeService,
  gatewayTools,
  resolveService,
  searchServices,
} from './gateway.js';
import {
  FREE_TOOL_NAME,
  type JsonSchema,
  type ToolDefinition,
  type ToolManifest,
} from './types.js';

const SERVER_NAME = 'synthex-mcp-server';
const SERVER_VERSION = '1.3.0';

const INSTRUCTIONS = [
  'Synthex Forge x402 MCP server.',
  '',
  'Every paid tool proxies a REAL remote route on https://x402.synthexforge.com.',
  'Paid routes require x402 payment in USDC on Base mainnet (EIP-3009',
  'transferWithAuthorization). This server signs the authorization with the key in',
  'SYNTHX_PAYER_PRIVATE_KEY and returns the settlement transaction hash with the',
  'result.',
  '',
  'If a payer key is not configured, a paid call returns an isError result carrying',
  'the exact payment requirements. It is never silently stubbed.',
  '',
  'Default toolset: search_services (free) finds a route by need, describe_service',
  '(free) shows its schema and an example, call_service pays for ANY route in the',
  'catalogue, and ten flagship tools cover the most common tasks. Set',
  'SYNTHX_TOOLSET=all to list every per-route tool instead.',
].join('\n');

/** The committed tool manifest, loaded once at import time. */
export const MANIFEST = manifestJson as unknown as ToolManifest;

/** The free catalogue tool. Exactly one free tool ships in this package. */
const CATALOGUE_TOOL: Tool = {
  name: FREE_TOOL_NAME,
  title: 'Synthex Forge catalogue',
  description:
    'Read the LIVE Synthex Forge x402 catalogue: every route, its price, its rail ' +
    'and whether it is free or paid. No payment required — this is the free tool.',
  inputSchema: {
    type: 'object',
    properties: {},
  },
  annotations: {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: true,
  },
  _meta: {
    'synthex.io/free': true,
    'synthex.io/endpoint': { method: 'GET', path: '/.well-known/x402.json' },
  },
};

/** What a caller must put in a file argument; shown on the tool's schema. */
const FILE_ARGUMENT_HINT =
  "The file's bytes as a base64 string, or as a data: URL such as " +
  '`data:application/pdf;base64,JVBERi0x...`. It is uploaded as a real file ' +
  'part. A file path or URL is NOT read.';

/**
 * Tell the caller how to pass a file. The generated schema only says
 * `type: string`, which a model reads as "a path" — and a path is refused.
 */
function withFileHints(tool: ToolDefinition): JsonSchema {
  const properties = tool.inputSchema['properties'];
  if (!tool.endpoint.multipart || !properties || typeof properties !== 'object') {
    return tool.inputSchema;
  }
  const hinted: Record<string, unknown> = {};
  for (const [key, schema] of Object.entries(properties as Record<string, unknown>)) {
    const isFile =
      isBinarySchema(schema) ||
      isBinarySchema((schema as Record<string, unknown> | null)?.['items']);
    hinted[key] = isFile
      ? { ...(schema as Record<string, unknown>), description: FILE_ARGUMENT_HINT }
      : schema;
  }
  return { ...tool.inputSchema, properties: hinted };
}


/** Which tools `tools/list` returns. */
export type Toolset = 'default' | 'premium' | 'all';

/** Read SYNTHX_TOOLSET: "all" (or "full") lists every route, "premium" the gateway plus the six Counterparty-Check tools; anything else is the default. */
export function toolsetFromEnv(env: NodeJS.ProcessEnv = process.env): Toolset {
  const v = (env['SYNTHX_TOOLSET'] ?? '').trim().toLowerCase();
  if (v === 'all' || v === 'full') return 'all';
  return v === 'premium' ? 'premium' : 'default';
}

/** The generic response envelope every paid tool returns as structuredContent. */
function envelopeSchema(result: JsonSchema): Tool['outputSchema'] {
  return {
    type: 'object',
    properties: {
      status: { type: 'integer', description: 'HTTP status of the remote route (200 on success).' },
      tool: { type: 'string', description: 'Catalogue id of the route that was called.' },
      remote: { type: 'string', description: 'The remote "METHOD /path" that served the call.' },
      payment: { type: 'string', description: 'Present when a payment was signed and submitted.' },
      settlement_tx: { type: 'string', description: 'On-chain transaction hash of the USDC settlement, when paid.' },
      settlement: { type: 'object', description: 'Full settlement receipt from the facilitator, when paid.' },
      payment_required: { type: 'array', description: 'x402 payment requirements, present when the route answered 402.' },
      result,
    },
    required: ['status', 'tool', 'remote'],
  } as Tool['outputSchema'];
}

const HINTS = (tool: ToolDefinition) => ({
  readOnlyHint: tool.annotations?.readOnlyHint ?? tool.endpoint.method === 'GET',
  destructiveHint: false,
  idempotentHint: tool.annotations?.idempotentHint ?? tool.endpoint.method === 'GET',
  openWorldHint: tool.annotations?.openWorldHint ?? true,
});

const titleCase = (s: string): string =>
  s.replace(/_/g, ' ').replace(/\b[a-z]/g, (c) => c.toUpperCase());

function toolMeta(tool: ToolDefinition): Tool['_meta'] {
  return {
    'synthex.io/price': {
      amount: tool.pricing.amountUsd,
      currency: tool.pricing.currency,
      amountAtomic: tool.pricing.amountAtomic,
      asset: tool.pricing.asset,
      assetSymbol: tool.pricing.assetSymbol,
      network: tool.pricing.network,
      payTo: tool.pricing.payTo,
      scheme: tool.pricing.scheme,
      rail: tool.pricing.rail,
    },
    'synthex.io/endpoint': {
      method: tool.endpoint.method,
      path: tool.endpoint.path,
      baseUrl: 'https://x402.synthexforge.com',
    },
    'synthex.io/operationId': tool.operationId,
    'synthex.io/paid': true,
  };
}

/** Convert an internal tool definition into the MCP `Tool` shape (the full per-route tool). */
export function toMcpTool(tool: ToolDefinition): Tool {
  return {
    name: tool.name,
    title: titleCase(tool.alias ?? tool.name),
    description: composeDescription(tool),
    inputSchema: withFileHints(tool) as Tool['inputSchema'],
    outputSchema: envelopeSchema({
      description: 'Parsed JSON body returned by the remote route.',
      ...(tool.outputFields?.length
        ? {
            properties: Object.fromEntries(
              tool.outputFields.map((f) => [f, { description: `Response field \`${f}\`.` }]),
            ),
          }
        : {}),
      additionalProperties: true,
    }),
    annotations: HINTS(tool),
    _meta: toolMeta(tool),
  };
}

/** A flagship: the same route, a hand-written verb_noun definition. */
export function toFlagshipTool(flagship: Flagship, tool: ToolDefinition): Tool {
  const base = (withFileHints(tool)['properties'] ?? {}) as Record<string, unknown>;
  const properties: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(flagship.params)) {
    properties[k] = base[k] && typeof base[k] === 'object' ? { ...(base[k] as object), ...v } : v;
  }
  const required = flagship.required ?? (tool.inputSchema['required'] as string[] | undefined) ?? [];
  return {
    name: flagship.name,
    title: flagship.title,
    description: flagship.description,
    inputSchema: {
      type: 'object',
      properties,
      ...(required.length ? { required: [...required] } : {}),
    } as Tool['inputSchema'],
    outputSchema: envelopeSchema(resultSchema(flagship.returns)),
    annotations: HINTS(tool),
    _meta: toolMeta(tool),
  };
}

/**
 * The tool list for a toolset.
 *
 *  - `all`:     every per-route tool (v1_* ids) plus the free `catalogue` tool.
 *  - `premium`: three gateway tools plus the six Counterparty-Check tools.
 *  - `default`: three gateway tools plus ten flagships. Every route stays
 *               reachable through `call_service`.
 */
export function buildToolList(
  manifest: ToolManifest = MANIFEST,
  toolset: Toolset = 'all',
): Tool[] {
  if (toolset === 'all') {
    return [...manifest.tools.map(toMcpTool), CATALOGUE_TOOL];
  }
  const flagships: Tool[] = [];
  for (const f of toolset === 'premium' ? PREMIUM : FLAGSHIPS) {
    const tool = resolveService(manifest, f.route);
    if (tool) flagships.push(toFlagshipTool(f, tool));
  }
  return [...gatewayTools(manifest), ...flagships];
}

const errorResult = (payload: Record<string, unknown>) => ({
  isError: true,
  content: [{ type: 'text' as const, text: JSON.stringify(payload, null, 2) }],
});

/** Run one catalogue route through the payment proxy and shape the MCP result. */
async function invoke(
  tool: ToolDefinition,
  args: Record<string, unknown>,
  config: ProxyConfig,
) {
  const outcome = await callPaidTool(tool, args, config);
  const payload: Record<string, unknown> = {
    status: outcome.status,
    tool: tool.name,
    remote: `${tool.endpoint.method} ${tool.remotePath}`,
  };
  if (outcome.paid) payload['payment'] = 'signed and submitted';
  if (outcome.settlement) {
    payload['settlement'] = outcome.settlement;
    if (outcome.settlement.transaction) {
      payload['settlement_tx'] = outcome.settlement.transaction;
    }
  }
  if (outcome.challenge) {
    payload['payment_required'] = outcome.challenge.accepts;
  }
  payload['result'] = outcome.body;

  const text = JSON.stringify(payload, null, 2);
  // Status 0 means no upstream response at all: the call was refused
  // locally (an undecodable file) or the service was unreachable.
  const isError =
    outcome.status === 0 ||
    outcome.status >= 400 ||
    outcome.paymentRequiredWithoutKey ||
    (outcome.settlement !== null && outcome.settlement.success === false);

  return {
    ...(isError ? { isError: true } : {}),
    content: [{ type: 'text' as const, text }],
    structuredContent: payload,
  };
}

/**
 * Create the MCP server instance.
 *
 * Exported so tests can drive `tools/list` and `tools/call` directly without
 * spawning a transport. `toolset` picks what `tools/list` shows; every route
 * stays callable by id, alias or `call_service` in either mode.
 */
export function createServer(
  config: ProxyConfig,
  toolset: Toolset = toolsetFromEnv(),
): Server {
  const server = new Server(
    { name: SERVER_NAME, version: SERVER_VERSION },
    {
      capabilities: { tools: {} },
      instructions: INSTRUCTIONS,
    },
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: buildToolList(MANIFEST, toolset),
  }));

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const { name } = request.params;
    const args = (request.params.arguments ?? {}) as Record<string, unknown>;

    if (name === FREE_TOOL_NAME) {
      const outcome = await callCatalogue(config, args);
      if (outcome.status !== 200) {
        return errorResult({
          error: 'catalogue_unavailable',
          status: outcome.status,
          body: outcome.body,
        });
      }
      return {
        content: [
          { type: 'text' as const, text: JSON.stringify(outcome.body, null, 2) },
        ],
      };
    }

    if (name === SEARCH_TOOL) {
      const query = typeof args['query'] === 'string' ? args['query'] : '';
      if (!query.trim()) {
        return errorResult({ error: 'query_required', message: 'Pass a non-empty `query`.' });
      }
      const max = Math.min(25, Math.max(1, Number(args['max_results'] ?? 8) || 8));
      const cap = args['max_price_usd'] === undefined ? undefined : Number(args['max_price_usd']);
      const hits = searchServices(MANIFEST, query, max, Number.isFinite(cap) ? cap : undefined);
      const payload = { count: hits.length, hits };
      return {
        content: [{ type: 'text' as const, text: JSON.stringify(payload, null, 2) }],
        structuredContent: payload,
      };
    }

    if (name === DESCRIBE_TOOL) {
      const id = typeof args['id'] === 'string' ? args['id'] : '';
      const tool = resolveService(MANIFEST, id);
      if (!tool) {
        const near = searchServices(MANIFEST, id, 5).map((h) => h.id);
        return errorResult({ error: 'unknown_service', id, did_you_mean: near });
      }
      const payload = describeService(tool);
      return {
        content: [{ type: 'text' as const, text: JSON.stringify(payload, null, 2) }],
        structuredContent: payload,
      };
    }

    if (name === CALL_TOOL) {
      const id = typeof args['id'] === 'string' ? args['id'] : '';
      const tool = resolveService(MANIFEST, id);
      if (!tool) {
        const near = searchServices(MANIFEST, id, 5).map((h) => h.id);
        return errorResult({ error: 'unknown_service', id, did_you_mean: near });
      }
      const cap = Number(args['max_price_usd'] ?? DEFAULT_MAX_PRICE_USD);
      const price = Number(tool.pricing.amountUsd);
      if (Number.isFinite(cap) && price > cap) {
        return errorResult({
          error: 'price_above_cap',
          id: tool.name,
          price_usd: price,
          max_price_usd: cap,
          charged: false,
          message: `This route costs $${price}, above max_price_usd $${cap}. Nothing was paid; raise max_price_usd to proceed.`,
        });
      }
      const inner =
        args['arguments'] && typeof args['arguments'] === 'object' && !Array.isArray(args['arguments'])
          ? (args['arguments'] as Record<string, unknown>)
          : {};
      return invoke(tool, inner, config);
    }

    // A per-route tool: by catalogue id, hosted alias or flagship name.
    const tool = resolveService(MANIFEST, name);
    if (!tool) {
      return errorResult({
        error: 'unknown_tool',
        message:
          `Unknown tool "${name}". Call tools/list, or use ${SEARCH_TOOL} to find a route ` +
          `among ${MANIFEST.paidToolCount} paid routes.`,
      });
    }
    return invoke(tool, args, config);
  });

  return server;
}

/** Re-export the manifest type for consumers. */
export type { ToolManifest, ToolDefinition, JsonSchema };
export { z };
export { GATEWAY_TOOLS };
