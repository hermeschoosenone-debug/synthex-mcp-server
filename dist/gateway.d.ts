/**
 * Gateway tools: `search_services`, `describe_service`, `call_service`.
 *
 * Together they reach every route in the manifest, so the short default tool
 * list loses nothing. Search and describe are local (no network, free); only
 * `call_service` moves money, and only through the same `callPaidTool` path as
 * every per-route tool, behind the same SYNTHX_ALLOW_LIVE_SPEND switch.
 */
import type { Tool } from '@modelcontextprotocol/sdk/types.js';
import type { JsonSchema, ToolDefinition, ToolManifest } from './types.js';
export declare const SEARCH_TOOL = "search_services";
export declare const DESCRIBE_TOOL = "describe_service";
export declare const CALL_TOOL = "call_service";
export declare const GATEWAY_TOOLS: readonly string[];
/** Default spend cap per `call_service` call, in USD. */
export declare const DEFAULT_MAX_PRICE_USD = 1;
/** The catalogue id of a tool: its stable per-route name, e.g. "v1_web_read". */
export declare function catalogueId(tool: ToolDefinition): string;
/** Resolve an id, alias, flagship name or "METHOD /path" to a catalogue tool. */
export declare function resolveService(manifest: ToolManifest, id: string): ToolDefinition | undefined;
/** One search hit. */
export interface ServiceHit {
    readonly id: string;
    readonly name: string;
    readonly price_usd: number;
    readonly method: string;
    readonly path: string;
    readonly summary: string;
    readonly score: number;
}
/** Rank catalogue routes against a free-text need. */
export declare function searchServices(manifest: ToolManifest, query: string, maxResults: number, maxPriceUsd?: number): ServiceHit[];
/** A runnable example argument object built from the input schema. */
export declare function exampleArguments(schema: JsonSchema): Record<string, unknown>;
/** Definitions of the three gateway tools. */
export declare function gatewayTools(manifest: ToolManifest): Tool[];
/** Description of one catalogue route for `describe_service`. */
export declare function describeService(tool: ToolDefinition): Record<string, unknown>;
//# sourceMappingURL=gateway.d.ts.map