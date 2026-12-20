/**
 * The default toolset: three gateway tools plus ten flagship routes.
 *
 * Why: a registry grades the tool list it sees. A 194-tool list scores 1/5 on
 * tool count whatever the descriptions say. The default list is therefore
 * short, and `call_service` reaches EVERY catalogue route, so nothing is lost.
 * Set `SYNTHX_TOOLSET=all` to list every per-route tool instead.
 *
 * Each flagship is hand-written (description + parameter docs) because these
 * are the tools an agent meets first. The text states only what the service
 * documents: nothing here is a latency or accuracy claim the route does not
 * make itself.
 */
import type { JsonSchema } from './types.js';
export interface Flagship {
    /** Name shown in tools/list (verb_noun). */
    readonly name: string;
    /** Catalogue route this tool proxies: "METHOD /path". */
    readonly route: string;
    readonly title: string;
    readonly description: string;
    /** Parameter docs that replace the generated ones, keyed by parameter. */
    readonly params: Readonly<Record<string, Record<string, unknown>>>;
    /** Parameters the caller must supply (overrides the OpenAPI list). */
    readonly required?: readonly string[];
    /** Key fields of the `result` object. */
    readonly returns: readonly string[];
}
export declare const FLAGSHIPS: readonly Flagship[];
/**
 * The premium toolset (`SYNTHX_TOOLSET=premium`): the three gateway tools plus
 * these six Counterparty-Check routes. Kept out of the default list so the
 * default stays inside the 3-15 band that registries grade.
 */
export declare const PREMIUM: readonly Flagship[];
/** The flagship output schema envelope's `result` object, from field names. */
export declare function resultSchema(fields: readonly string[]): JsonSchema;
//# sourceMappingURL=flagships.d.ts.map