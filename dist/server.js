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
import { CallToolRequestSchema, ListToolsRequestSchema, } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import manifestJson from './generated/tools.manifest.json' with { type: 'json' };
import { callCatalogue, callPaidTool, isBinarySchema, } from './proxy.js';
import { FREE_TOOL_NAME, } from './types.js';
const SERVER_NAME = 'synthex-mcp-server';
const SERVER_VERSION = '1.1.2';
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
    'The `catalogue` tool is free: it reads the live public catalogue with no payment.',
].join('\n');
/** The committed tool manifest, loaded once at import time. */
export const MANIFEST = manifestJson;
/** The free catalogue tool. Exactly one free tool ships in this package. */
const CATALOGUE_TOOL = {
    name: FREE_TOOL_NAME,
    title: 'Synthex Forge catalogue',
    description: 'Read the LIVE Synthex Forge x402 catalogue: every route, its price, its rail ' +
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
const FILE_ARGUMENT_HINT = "The file's bytes as a base64 string, or as a data: URL such as " +
    '`data:application/pdf;base64,JVBERi0x...`. It is uploaded as a real file ' +
    'part. A file path or URL is NOT read.';
/**
 * Tell the caller how to pass a file. The generated schema only says
 * `type: string`, which a model reads as "a path" — and a path is refused.
 */
function withFileHints(tool) {
    const properties = tool.inputSchema['properties'];
    if (!tool.endpoint.multipart || !properties || typeof properties !== 'object') {
        return tool.inputSchema;
    }
    const hinted = {};
    for (const [key, schema] of Object.entries(properties)) {
        const isFile = isBinarySchema(schema) ||
            isBinarySchema(schema?.['items']);
        hinted[key] = isFile
            ? { ...schema, description: FILE_ARGUMENT_HINT }
            : schema;
    }
    return { ...tool.inputSchema, properties: hinted };
}
/** Convert an internal tool definition into the MCP `Tool` shape. */
export function toMcpTool(tool) {
    const priceLabel = `${tool.pricing.amountUsd} ${tool.pricing.currency}`;
    return {
        name: tool.name,
        title: tool.description.slice(0, 120) || tool.name,
        description: `${tool.description}\n\n` +
            `Remote route: ${tool.endpoint.method} ${tool.remotePath} ` +
            `(${priceLabel} ${tool.pricing.rail} on ${tool.pricing.network}).`,
        inputSchema: withFileHints(tool),
        ...(tool.outputSchema
            ? { outputSchema: tool.outputSchema }
            : {}),
        annotations: {
            readOnlyHint: tool.endpoint.method === 'GET',
            destructiveHint: false,
            idempotentHint: tool.endpoint.method === 'GET',
            openWorldHint: true,
        },
        _meta: {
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
        },
    };
}
/** The full tool list: every paid route plus the single free catalogue tool. */
export function buildToolList(manifest = MANIFEST) {
    return [...manifest.tools.map(toMcpTool), CATALOGUE_TOOL];
}
/**
 * Create the MCP server instance.
 *
 * Exported so tests can drive `tools/list` and `tools/call` directly without
 * spawning a transport.
 */
export function createServer(config) {
    const server = new Server({ name: SERVER_NAME, version: SERVER_VERSION }, {
        capabilities: { tools: {} },
        instructions: INSTRUCTIONS,
    });
    const toolIndex = new Map();
    for (const tool of MANIFEST.tools) {
        toolIndex.set(tool.name, tool);
    }
    server.setRequestHandler(ListToolsRequestSchema, async () => ({
        tools: buildToolList(),
    }));
    server.setRequestHandler(CallToolRequestSchema, async (request) => {
        const { name } = request.params;
        const args = (request.params.arguments ?? {});
        if (name === FREE_TOOL_NAME) {
            const outcome = await callCatalogue(config, args);
            if (outcome.status !== 200) {
                return {
                    isError: true,
                    content: [
                        {
                            type: 'text',
                            text: JSON.stringify({
                                error: 'catalogue_unavailable',
                                status: outcome.status,
                                body: outcome.body,
                            }, null, 2),
                        },
                    ],
                };
            }
            return {
                content: [
                    { type: 'text', text: JSON.stringify(outcome.body, null, 2) },
                ],
            };
        }
        const tool = toolIndex.get(name);
        if (!tool) {
            return {
                isError: true,
                content: [
                    {
                        type: 'text',
                        text: `Unknown tool "${name}". Call tools/list for the available tools ` +
                            `(${MANIFEST.paidToolCount} paid + 1 free).`,
                    },
                ],
            };
        }
        const outcome = await callPaidTool(tool, args, config);
        const payload = {
            status: outcome.status,
            tool: tool.name,
            remote: `${tool.endpoint.method} ${tool.remotePath}`,
        };
        if (outcome.paid)
            payload['payment'] = 'signed and submitted';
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
        const isError = outcome.status === 0 ||
            outcome.status >= 400 ||
            outcome.paymentRequiredWithoutKey ||
            (outcome.settlement !== null && outcome.settlement.success === false);
        return {
            ...(isError ? { isError: true } : {}),
            content: [{ type: 'text', text }],
        };
    });
    return server;
}
export { z };
//# sourceMappingURL=server.js.map