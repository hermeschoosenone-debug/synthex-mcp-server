/**
 * x402 payment: challenge decoding and EIP-3009 (EIP-712) signing.
 *
 * SECURITY RULES enforced here:
 *  - The private key is read from the environment ONLY. It is never logged,
 *    never returned inside a payload, never written to disk.
 *  - `signEip3009` returns a payload that contains the payer's PUBLIC address
 *    and a signature. It never contains the key.
 *  - No live spend happens unless the caller explicitly enables it.
 */
import { type Address, type Hex } from 'viem';
/** The EIP-712 domain of the USDC contract on Base mainnet. */
export declare const EIP712_DOMAIN: {
    readonly name: "USD Coin";
    readonly version: "2";
    readonly chainId: 8453;
    readonly verifyingContract: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
};
/** EIP-3009 `TransferWithAuthorization` field types. */
export declare const EIP3009_TYPES: {
    readonly TransferWithAuthorization: readonly [{
        readonly name: "from";
        readonly type: "address";
    }, {
        readonly name: "to";
        readonly type: "address";
    }, {
        readonly name: "value";
        readonly type: "uint256";
    }, {
        readonly name: "validAfter";
        readonly type: "uint256";
    }, {
        readonly name: "validBefore";
        readonly type: "uint256";
    }, {
        readonly name: "nonce";
        readonly type: "bytes32";
    }];
};
/** One payment option advertised by the remote service in its 402 challenge. */
export interface PaymentRequirement {
    readonly scheme: string;
    readonly network: string;
    readonly asset: string;
    readonly amount: string;
    readonly payTo: string;
    readonly maxTimeoutSeconds?: number;
    readonly extra?: Record<string, unknown>;
}
/** The decoded x402 v2 `payment-required` challenge. */
export interface PaymentChallenge {
    readonly x402Version: number;
    readonly error?: string;
    readonly resource?: {
        readonly url?: string;
        readonly description?: string;
        readonly mimeType?: string;
        readonly serviceName?: string;
        readonly tags?: readonly string[];
    };
    readonly accepts: readonly PaymentRequirement[];
}
/** The x402 v2 payment payload sent back to the remote service. */
export interface PaymentPayload {
    readonly x402Version: number;
    readonly payload: {
        readonly authorization: {
            readonly from: string;
            readonly to: string;
            readonly value: string;
            readonly valid_after: string;
            readonly valid_before: string;
            readonly nonce: string;
        };
        readonly signature: string;
    };
    readonly accepted: {
        readonly scheme: string;
        readonly network: string;
        readonly maxAmountRequired: string;
    };
}
/** The decoded x402 `PAYMENT-RESPONSE` settlement receipt. */
export interface SettlementReceipt {
    readonly success: boolean;
    readonly transaction?: string;
    readonly network?: string;
    readonly amount?: string;
    readonly payer?: string;
    readonly errorReason?: string;
    readonly errorMessage?: string;
}
/**
 * Decode a `PAYMENT-REQUIRED` header (base64 JSON) into a challenge.
 *
 * Throws when the header is absent or unparseable — the caller must not
 * silently treat "no challenge" as "payment succeeded".
 */
export declare function decodePaymentRequiredHeader(headerValue: string | undefined | null): PaymentChallenge;
/** Encode a settlement receipt header value (base64 JSON). */
export declare function encodePaymentResponseHeader(receipt: SettlementReceipt): string;
/**
 * Decode a `PAYMENT-RESPONSE` header into a settlement receipt.
 *
 * Returns null when the header is absent — a 200 without a settlement header
 * is NOT proof of payment and must be reported as such.
 */
export declare function decodePaymentResponseHeader(headerValue: string | undefined | null): SettlementReceipt | null;
/** Headers that carry the signed payment payload to the remote service. */
export declare function paymentHeaders(payload: PaymentPayload): Record<string, string>;
/**
 * Resolve the payer private key from the environment.
 *
 * Returns null when unset. The key is NEVER logged and never returned in any
 * payload — only the derived public address leaves this function.
 */
export declare function resolvePayerKey(env?: NodeJS.ProcessEnv): string | null;
/** Derive the public payer address from a private key. Never logs the key. */
export declare function payerAddressFromKey(privateKey: string): Address;
/**
 * Sign an EIP-3009 `transferWithAuthorization` for the given requirement.
 *
 * The returned payload carries the payer's public address and a 65-byte
 * signature. The private key is not part of the return value.
 */
export declare function signEip3009(privateKey: string, requirement: PaymentRequirement, opts?: {
    validAfter?: number;
    validBefore?: number;
    nonce?: string;
}): Promise<PaymentPayload>;
/** Human-readable amount for logging and for tool metadata. */
export declare function describeAmount(amountAtomic: string, decimals?: number): string;
/** Convert a USD price string to atomic units. */
export declare function usdToAtomic(usd: string, decimals?: number): string;
/** Base RPC endpoint used for optional receipt verification. */
export declare function defaultRpcUrl(): string;
/** Encode an ERC-20 `transferWithAuthorization` call (settlement tooling). */
export declare function encodeTransferWithAuthorization(args: {
    from: Address;
    to: Address;
    value: bigint;
    validAfter: bigint;
    validBefore: bigint;
    nonce: Hex;
    signature: Hex;
}): Hex;
//# sourceMappingURL=payment.d.ts.map