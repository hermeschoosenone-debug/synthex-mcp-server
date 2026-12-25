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
/** True when a parameter description is filler rather than documentation. */
export declare function isGenericParamDoc(description: unknown): boolean;
/**
 * Build a real description for one parameter: meaning, format, an example and
 * the default. Keeps any non-generic text already present.
 */
export declare function paramDoc(name: string, schema: Record<string, unknown>, required: boolean): Record<string, unknown>;
/** Document every parameter of an input schema. */
export declare function documentInputSchema(schema: JsonSchema): JsonSchema;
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
export declare const VERBS: Set<string>;
/** Strip payment boilerplate and input lists; keep the meaning and the fields. */
export declare function cleanHosted(description: string): HostedBlurb;
/** True when the text opens with a known imperative verb. */
export declare function startsWithVerb(text: string): boolean;
/**
 * Guarantee a verb-first opening. When the hosted tagline is a noun phrase,
 * lead with a short verb phrase built from the tool's own verb_noun alias and
 * keep the tagline after it.
 */
export declare function leadWithVerb(blurb: string, alias: string | undefined): string;
/** One-line disambiguation for families of near-neighbour routes (by hosted alias). */
export declare const NEIGHBOURS: Record<string, string>;
/** Format a price for prose: at least two decimals, up to three. */
export declare function priceLabel(amountUsd: string): string;
/** The "Use it when" sentence: curated for neighbours, derived otherwise. */
export declare function useWhen(tool: ToolDefinition): string;
/** The "Paid: ..." behaviour sentence. */
export declare function behaviour(tool: ToolDefinition): string;
/** Trim `text` to at most `max` words, preferring the last clause boundary, ending with a full stop. */
export declare function fitWords(text: string, max: number): string;
/** Compose the full A-template description for a catalogue tool. */
export declare function composeDescription(tool: ToolDefinition): string;
//# sourceMappingURL=describe.d.ts.map