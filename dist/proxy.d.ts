/**
 * The paid-call proxy.
 *
 * This is the ONLY place where a remote route is invoked. The flow is:
 *
 *   1. POST/GET the route.
 *   2. If 200 -> return the body. (The free surface, or a route that did not
 *      demand payment.)
 *   3. If 402 -> decode the `PAYMENT-REQUIRED` challenge.
 *        - No payer key configured -> return an isError result carrying the
 *          exact requirements and a one-line instruction. NEVER a stub.
 *        - Payer key configured -> sign an EIP-3009 authorization, retry with
 *          the payment headers, and return the body PLUS the settlement
 *          transaction hash from `PAYMENT-RESPONSE`.
 *
 * Live spend is gated behind `SYNTHX_ALLOW_LIVE_SPEND=1`, which is OFF by
 * default. Tests use a local fixture server, never the live endpoint.
 */
import { type PaymentChallenge, type PaymentRequirement, type SettlementReceipt } from './payment.js';
import { type JsonSchema, type ToolDefinition } from './types.js';
/** Configuration for the proxy. */
export interface ProxyConfig {
    /** Base URL of the remote service. */
    readonly baseUrl: string;
    /** Per-request timeout in milliseconds. */
    readonly timeoutMs: number;
    /** Allow a real on-chain payment. Default false. */
    readonly allowLiveSpend: boolean;
    /** Payer private key, or null when unconfigured. */
    readonly payerKey: string | null;
    /** Extra headers applied to every upstream request. */
    readonly defaultHeaders?: Readonly<Record<string, string>>;
}
/** The outcome of a proxied call. */
export interface ProxyOutcome {
    /** HTTP status of the final upstream response. */
    readonly status: number;
    /** The parsed response body (JSON when possible, else raw text). */
    readonly body: unknown;
    /** The settlement receipt, when the service returned one. */
    readonly settlement: SettlementReceipt | null;
    /** True when the call was rejected because no payer key is configured. */
    readonly paymentRequiredWithoutKey: boolean;
    /** The decoded challenge, when a 402 was received. */
    readonly challenge: PaymentChallenge | null;
    /** Whether an actual payment was signed and submitted. */
    readonly paid: boolean;
}
/** Build the default proxy configuration from the environment. */
export declare function configFromEnv(env?: NodeJS.ProcessEnv): ProxyConfig;
/** Split tool arguments into query params, body fields and header params. */
export declare function splitArguments(tool: ToolDefinition, args: Record<string, unknown>): {
    query: Record<string, string>;
    body: Record<string, unknown>;
    headers: Record<string, string>;
};
/**
 * Invoke a paid tool on the remote service.
 *
 * Never throws for an HTTP-level failure — failures are returned as an
 * outcome so the MCP layer can render them as `isError` results with
 * actionable detail.
 */
export declare function callPaidTool(tool: ToolDefinition, args: Record<string, unknown>, config: ProxyConfig): Promise<ProxyOutcome>;
/**
 * Choose the payment requirement to satisfy.
 *
 * Prefers an `exact` USDC requirement on Base mainnet — the only rail this
 * client settles.
 */
export declare function pickRequirement(challenge: PaymentChallenge): PaymentRequirement | null;
/** A tool argument that should have been a file but cannot be decoded. */
export declare class InvalidFileArgumentError extends Error {
    /** The argument name, e.g. `file`. */
    readonly field: string;
    constructor(
    /** The argument name, e.g. `file`. */
    field: string, reason: string);
}
/**
 * True when a property schema declares raw bytes: OpenAPI 3.1
 * `contentMediaType: application/octet-stream` or OpenAPI 3.0
 * `format: binary`, directly or inside a nullable `anyOf` / `oneOf`.
 */
export declare function isBinarySchema(schema: unknown): boolean;
/**
 * Build a multipart/form-data body without pulling in a dependency.
 *
 * A field whose schema declares raw bytes (see `isBinarySchema`) is sent as a
 * real file part, with a filename and Content-Type, decoded from a `data:`
 * URL or a bare base64 string. An MCP client can only pass JSON, so this is
 * the one way a file reaches a route that takes `UploadFile`.
 *
 * Every other field keeps its encoding: JSON for objects, String() for
 * scalars. A `data:` URL or base64 text on a field the schema does not
 * declare binary is sent verbatim as text.
 *
 * @throws InvalidFileArgumentError when a binary field cannot be decoded.
 */
export declare function toMultipart(fields: Record<string, unknown>, inputSchema?: JsonSchema): FormData;
/**
 * Call the free catalogue route.
 *
 * This is the ONE free tool. It reads the public catalogue and requires no
 * payment, so a reviewer can prove the server works without spending.
 */
export declare function callCatalogue(config: ProxyConfig, _args?: Record<string, unknown>): Promise<ProxyOutcome>;
//# sourceMappingURL=proxy.d.ts.map