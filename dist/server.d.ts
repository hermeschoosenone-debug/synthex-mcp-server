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
import type { Tool } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { type ProxyConfig } from './proxy.js';
import { type Flagship } from './flagships.js';
import { GATEWAY_TOOLS } from './gateway.js';
import { type JsonSchema, type ToolDefinition, type ToolManifest } from './types.js';
/** The committed tool manifest, loaded once at import time. */
export declare const MANIFEST: ToolManifest;
/** Which tools `tools/list` returns. */
export type Toolset = 'default' | 'premium' | 'all';
/** Read SYNTHX_TOOLSET: "all" (or "full") lists every route, "premium" the gateway plus the six Counterparty-Check tools; anything else is the default. */
export declare function toolsetFromEnv(env?: NodeJS.ProcessEnv): Toolset;
/** Convert an internal tool definition into the MCP `Tool` shape (the full per-route tool). */
export declare function toMcpTool(tool: ToolDefinition): Tool;
/** A flagship: the same route, a hand-written verb_noun definition. */
export declare function toFlagshipTool(flagship: Flagship, tool: ToolDefinition): Tool;
/**
 * The tool list for a toolset.
 *
 *  - `all`:     every per-route tool (v1_* ids) plus the free `catalogue` tool.
 *  - `premium`: three gateway tools plus the six Counterparty-Check tools.
 *  - `default`: three gateway tools plus ten flagships. Every route stays
 *               reachable through `call_service`.
 */
export declare function buildToolList(manifest?: ToolManifest, toolset?: Toolset): Tool[];
/**
 * Create the MCP server instance.
 *
 * Exported so tests can drive `tools/list` and `tools/call` directly without
 * spawning a transport. `toolset` picks what `tools/list` shows; every route
 * stays callable by id, alias or `call_service` in either mode.
 */
export declare function createServer(config: ProxyConfig, toolset?: Toolset): Server;
/** Re-export the manifest type for consumers. */
export type { ToolManifest, ToolDefinition, JsonSchema };
export { z };
export { GATEWAY_TOOLS };
//# sourceMappingURL=server.d.ts.map