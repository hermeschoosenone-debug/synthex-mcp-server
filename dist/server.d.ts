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
import { type JsonSchema, type ToolDefinition, type ToolManifest } from './types.js';
/** The committed tool manifest, loaded once at import time. */
export declare const MANIFEST: ToolManifest;
/** Convert an internal tool definition into the MCP `Tool` shape. */
export declare function toMcpTool(tool: ToolDefinition): Tool;
/** The full tool list: every paid route plus the single free catalogue tool. */
export declare function buildToolList(manifest?: ToolManifest): Tool[];
/**
 * Create the MCP server instance.
 *
 * Exported so tests can drive `tools/list` and `tools/call` directly without
 * spawning a transport.
 */
export declare function createServer(config: ProxyConfig): Server;
/** Re-export the manifest type for consumers. */
export type { ToolManifest, ToolDefinition, JsonSchema };
export { z };
//# sourceMappingURL=server.d.ts.map