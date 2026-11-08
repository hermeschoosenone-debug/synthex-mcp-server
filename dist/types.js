/**
 * Shared types for the Synthex Forge x402 MCP server.
 *
 * The paid surface is REMOTE (https://x402.synthexforge.com). This package is
 * the client-side MCP implementation of that remote surface: it proxies every
 * paid route over HTTP and settles payment with the x402 protocol.
 */
/** Header names used by the x402 protocol. */
export const PAYMENT_REQUIRED_HEADER = 'PAYMENT-REQUIRED';
export const PAYMENT_SIGNATURE_HEADER = 'PAYMENT-SIGNATURE';
export const PAYMENT_RESPONSE_HEADER = 'PAYMENT-RESPONSE';
/** v1 legacy header, still accepted by the remote service. */
export const X_PAYMENT_HEADER = 'X-PAYMENT';
/** The remote service that hosts the paid surface. */
export const DEFAULT_BASE_URL = 'https://x402.synthexforge.com';
/** EIP-712 domain for Base mainnet USDC (EIP-3009 transferWithAuthorization). */
export const USDC_BASE = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913';
export const USDC_DECIMALS = 6;
export const CHAIN_ID = 8453;
export const TOKEN_NAME = 'USD Coin';
export const TOKEN_VERSION = '2';
/** The single free tool this package ships. */
export const FREE_TOOL_NAME = 'catalogue';
//# sourceMappingURL=types.js.map