/**
 * OpenAPI -> MCP tool manifest conversion.
 *
 * This module is deliberately PURE (no network, no filesystem) so it can be
 * unit-tested offline against the committed OpenAPI snapshot. The network
 * fetch lives in scripts/generate-manifest.ts.
 *
 * Every paid route in the source document becomes exactly one MCP tool. The
 * mapping is 1:1 and total: no route is dropped, merged or invented.
 */
import type { JsonSchema, ToolDefinition, ToolPricing } from './types.js';
/** Minimal shape of the OpenAPI document we consume. */
export interface OpenApiDocument {
    info?: {
        title?: string;
        version?: string;
    };
    paths?: Record<string, Record<string, unknown>>;
    components?: {
        schemas?: Record<string, unknown>;
    };
}
export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'DELETE' | 'PATCH';
/**
 * Resolve a local `#/components/schemas/...` reference.
 *
 * Only local refs are supported (the remote spec uses only these). A ref that
 * cannot be resolved returns undefined so the caller can record a diagnostic
 * rather than silently emitting a broken schema.
 */
export declare function resolveRef(doc: OpenApiDocument, ref: string): JsonSchema | undefined;
/** True when the schema (or any nested schema) carries a `$ref`. */
export declare function hasRef(schema: unknown): boolean;
/**
 * Strip OpenAPI-only keywords that are meaningless (or invalid) in MCP's
 * JSON Schema dialect, and inline all local `$ref`s.
 *
 * MCP clients validate tool arguments with a JSON Schema validator. OpenAPI's
 * `nullable`, `example`, `exclusiveMinimum` as a bool, and `discriminator` are
 * not part of JSON Schema, so they are removed rather than passed through
 * (a validator may reject the whole schema).
 */
export declare function toJsonSchema(doc: OpenApiDocument, schema: unknown, seen?: Set<string>): JsonSchema;
/**
 * Build a stable, collision-free tool name from a route path + method.
 *
 * Stability matters: the name is the tool's identity in every MCP client, so
 * it must not change when unrelated routes are added. The slug is derived from
 * the path only (not the method) — the current catalogue has no path with two
 * paid methods, and the generator asserts that, so path-only is stable and
 * readable.
 */
export declare function slugify(method: HttpMethod, path: string): string;
/** A paid route as discovered in the OpenAPI document. */
export interface DiscoveredRoute {
    readonly method: HttpMethod;
    readonly path: string;
    readonly operationId: string;
    readonly summary: string;
    readonly description: string;
    readonly requestSchema?: JsonSchema;
    readonly responseSchema?: JsonSchema;
    readonly queryParams: readonly string[];
    /** Full OpenAPI definition of each query parameter (schema, docs, required). */
    readonly queryDefs: Readonly<Record<string, Record<string, unknown>>>;
    readonly headerParams: readonly string[];
    readonly hasBody: boolean;
    readonly multipart: boolean;
    readonly pricing: ToolPricing;
}
/**
 * Discover every paid route in an OpenAPI document.
 *
 * A route is "paid" when its operation carries `x-payment-info`. This is the
 * same marker the remote service uses to decide whether to return a 402, so
 * the set of tools is exactly the set of routes that require payment.
 */
export declare function discoverPaidRoutes(doc: OpenApiDocument): DiscoveredRoute[];
/**
 * Convert discovered routes into MCP tool definitions.
 *
 * Throws when two routes would produce the same tool name — a silent
 * collision would make one route unreachable, so it must be a hard error.
 */
export declare function routesToTools(routes: readonly DiscoveredRoute[]): ToolDefinition[];
//# sourceMappingURL=openapi.d.ts.map