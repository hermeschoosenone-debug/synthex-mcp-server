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

import {
  decodePaymentRequiredHeader,
  decodePaymentResponseHeader,
  paymentHeaders,
  resolvePayerKey,
  signEip3009,
  type PaymentChallenge,
  type PaymentRequirement,
  type SettlementReceipt,
} from './payment.js';
import {
  DEFAULT_BASE_URL,
  PAYMENT_REQUIRED_HEADER,
  PAYMENT_RESPONSE_HEADER,
  type JsonSchema,
  type ToolDefinition,
} from './types.js';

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
export function configFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): ProxyConfig {
  const timeoutRaw = Number(env['SYNTHX_TIMEOUT_MS'] ?? '30000');
  return {
    baseUrl: (env['SYNTHX_BASE_URL'] ?? DEFAULT_BASE_URL).replace(/\/+$/, ''),
    timeoutMs: Number.isFinite(timeoutRaw) && timeoutRaw > 0 ? timeoutRaw : 30000,
    allowLiveSpend: env['SYNTHX_ALLOW_LIVE_SPEND'] === '1',
    payerKey: resolvePayerKey(env),
    ...(env['SYNTHX_DEFAULT_HEADERS']
      ? { defaultHeaders: JSON.parse(env['SYNTHX_DEFAULT_HEADERS']) as Record<string, string> }
      : {}),
  };
}

/** Split tool arguments into query params, body fields and header params. */
export function splitArguments(
  tool: ToolDefinition,
  args: Record<string, unknown>,
): {
  query: Record<string, string>;
  body: Record<string, unknown>;
  headers: Record<string, string>;
} {
  const query: Record<string, string> = {};
  const body: Record<string, unknown> = {};
  const headers: Record<string, string> = {};

  const bodySchema = tool.inputSchema as { properties?: Record<string, unknown> };
  const bodyProps = new Set(Object.keys(bodySchema.properties ?? {}));

  for (const [key, value] of Object.entries(args ?? {})) {
    if (value === undefined) continue;
    if (tool.endpoint.queryParams.includes(key)) {
      query[key] = String(value);
      continue;
    }
    if (tool.endpoint.headerParams.includes(key)) {
      headers[key] = String(value);
      continue;
    }
    // Everything else is a body field. For a GET route with no body, the
    // arguments still travel as query parameters.
    if (tool.endpoint.hasBody && bodyProps.has(key)) {
      body[key] = value;
    } else if (!tool.endpoint.hasBody) {
      query[key] = String(value);
    } else {
      body[key] = value;
    }
  }

  return { query, body, headers };
}

function buildUrl(
  baseUrl: string,
  path: string,
  query: Record<string, string>,
): string {
  const url = new URL(`${baseUrl}${path}`);
  for (const [key, value] of Object.entries(query)) {
    url.searchParams.set(key, value);
  }
  return url.toString();
}

async function readBody(response: Response): Promise<unknown> {
  const text = await response.text();
  if (text.length === 0) return null;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

/**
 * Invoke a paid tool on the remote service.
 *
 * Never throws for an HTTP-level failure — failures are returned as an
 * outcome so the MCP layer can render them as `isError` results with
 * actionable detail.
 */
export async function callPaidTool(
  tool: ToolDefinition,
  args: Record<string, unknown>,
  config: ProxyConfig,
): Promise<ProxyOutcome> {
  const { query, body, headers } = splitArguments(tool, args);
  const url = buildUrl(config.baseUrl, tool.endpoint.path, query);

  const requestHeaders: Record<string, string> = {
    accept: 'application/json',
    ...(config.defaultHeaders ?? {}),
    ...headers,
  };

  const hasBody = tool.endpoint.hasBody && Object.keys(body).length > 0;
  if (hasBody && !tool.endpoint.multipart) {
    requestHeaders['content-type'] = 'application/json';
  }

  // Encode the body ONCE, before the first request. The payment gate answers
  // 402 before the route validates its body, so a file that cannot be decoded
  // must be refused here: sent as-is it would be paid for and then rejected.
  let encodedBody: FormData | string | undefined;
  if (hasBody) {
    try {
      encodedBody = tool.endpoint.multipart
        ? toMultipart(body, tool.inputSchema)
        : JSON.stringify(body);
    } catch (error) {
      if (!(error instanceof InvalidFileArgumentError)) throw error;
      return {
        status: 0,
        body: {
          error: 'invalid_file_argument',
          error_message: error.message,
          field: error.field,
          url,
          charged: false,
        },
        settlement: null,
        paymentRequiredWithoutKey: false,
        challenge: null,
        paid: false,
      };
    }
  }

  const makeRequest = (extraHeaders: Record<string, string>) =>
    fetch(url, {
      method: tool.endpoint.method,
      headers: { ...requestHeaders, ...extraHeaders },
      ...(encodedBody !== undefined ? { body: encodedBody } : {}),
      signal: AbortSignal.timeout(config.timeoutMs),
    });

  let response: Response;
  try {
    response = await makeRequest({});
  } catch (error) {
    return {
      status: 0,
      body: {
        error: 'upstream_unreachable',
        error_message: error instanceof Error ? error.message : String(error),
        url,
      },
      settlement: null,
      paymentRequiredWithoutKey: false,
      challenge: null,
      paid: false,
    };
  }

  if (response.status !== 402) {
    const parsed = await readBody(response);
    const settlement = decodePaymentResponseHeader(
      response.headers.get(PAYMENT_RESPONSE_HEADER),
    );
    return {
      status: response.status,
      body: parsed,
      settlement,
      paymentRequiredWithoutKey: false,
      challenge: null,
      paid: false,
    };
  }

  // --- 402: the route demands payment -----------------------------------
  let challenge: PaymentChallenge;
  try {
    challenge = decodePaymentRequiredHeader(
      response.headers.get(PAYMENT_REQUIRED_HEADER),
    );
  } catch (error) {
    return {
      status: 402,
      body: {
        error: 'payment_challenge_undecodable',
        error_message: error instanceof Error ? error.message : String(error),
        url,
      },
      settlement: null,
      paymentRequiredWithoutKey: false,
      challenge: null,
      paid: false,
    };
  }

  const requirement = pickRequirement(challenge);
  if (!requirement) {
    return {
      status: 402,
      body: {
        error: 'no_payment_requirement',
        error_message:
          'The 402 challenge did not advertise any payment requirement this client can satisfy.',
        challenge,
      },
      settlement: null,
      paymentRequiredWithoutKey: false,
      challenge,
      paid: false,
    };
  }

  if (!config.payerKey) {
    // No key: report the exact requirements and let the caller decide.
    // This is NEVER a stubbed success.
    return {
      status: 402,
      body: {
        error: 'payment_required',
        error_message:
          'This tool requires an x402 payment. Set SYNTHX_PAYER_PRIVATE_KEY to the ' +
          'payer key and retry, or call the route directly with your own payment.',
        url,
        payment_required: {
          scheme: requirement.scheme,
          network: requirement.network,
          asset: requirement.asset,
          amount_atomic: requirement.amount,
          pay_to: requirement.payTo,
          max_amount_required_atomic: requirement.amount,
          price_usd: tool.pricing.amountUsd,
          currency: tool.pricing.currency,
          rail: tool.pricing.rail,
        },
      },
      settlement: null,
      paymentRequiredWithoutKey: true,
      challenge,
      paid: false,
    };
  }

  if (!config.allowLiveSpend) {
    return {
      status: 402,
      body: {
        error: 'live_spend_disabled',
        error_message:
          'A payer key is configured but live spend is disabled. Set ' +
          'SYNTHX_ALLOW_LIVE_SPEND=1 to permit real on-chain payment.',
        url,
        payment_required: {
          scheme: requirement.scheme,
          network: requirement.network,
          asset: requirement.asset,
          amount_atomic: requirement.amount,
          pay_to: requirement.payTo,
          price_usd: tool.pricing.amountUsd,
          currency: tool.pricing.currency,
          rail: tool.pricing.rail,
        },
      },
      settlement: null,
      paymentRequiredWithoutKey: false,
      challenge,
      paid: false,
    };
  }

  // --- sign + retry ----------------------------------------------------
  const payload = await signEip3009(config.payerKey, requirement);
  let paidResponse: Response;
  try {
    paidResponse = await makeRequest(paymentHeaders(payload));
  } catch (error) {
    return {
      status: 0,
      body: {
        error: 'upstream_unreachable_after_payment',
        error_message: error instanceof Error ? error.message : String(error),
        url,
      },
      settlement: null,
      paymentRequiredWithoutKey: false,
      challenge,
      paid: false,
    };
  }

  const parsed = await readBody(paidResponse);
  const settlement = decodePaymentResponseHeader(
    paidResponse.headers.get(PAYMENT_RESPONSE_HEADER),
  );

  return {
    status: paidResponse.status,
    body: parsed,
    settlement,
    paymentRequiredWithoutKey: false,
    challenge,
    paid: true,
  };
}

/**
 * Choose the payment requirement to satisfy.
 *
 * Prefers an `exact` USDC requirement on Base mainnet — the only rail this
 * client settles.
 */
export function pickRequirement(
  challenge: PaymentChallenge,
): PaymentRequirement | null {
  if (challenge.accepts.length === 0) return null;
  const exact = challenge.accepts.find(
    (a) => a.scheme === 'exact' && a.network === 'eip155:8453',
  );
  return exact ?? challenge.accepts[0] ?? null;
}

/** A tool argument that should have been a file but cannot be decoded. */
export class InvalidFileArgumentError extends Error {
  constructor(
    /** The argument name, e.g. `file`. */
    readonly field: string,
    reason: string,
  ) {
    super(
      `Argument \`${field}\` must be a file: ${reason}. Pass the file's bytes ` +
        'as a base64 string or as a data: URL such as ' +
        '`data:application/pdf;base64,JVBERi0x...`. A file path or URL is not read.',
    );
    this.name = 'InvalidFileArgumentError';
  }
}

/** Default filename extension for a mime type; anything else is `.bin`. */
const EXTENSION_BY_MIME: Readonly<Record<string, string>> = {
  'application/pdf': 'pdf',
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/tiff': 'tiff',
  'image/bmp': 'bmp',
  'text/plain': 'txt',
  'text/csv': 'csv',
  'application/json': 'json',
  'application/zip': 'zip',
};

/** Leading bytes that identify the file types an upload route reads. */
const MAGIC_BYTES: readonly (readonly [string, readonly number[]])[] = [
  ['application/pdf', [0x25, 0x50, 0x44, 0x46]],
  ['image/png', [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]],
  ['image/jpeg', [0xff, 0xd8, 0xff]],
  ['image/gif', [0x47, 0x49, 0x46, 0x38]],
  ['image/tiff', [0x49, 0x49, 0x2a, 0x00]],
  ['image/tiff', [0x4d, 0x4d, 0x00, 0x2a]],
  ['image/bmp', [0x42, 0x4d]],
  ['application/zip', [0x50, 0x4b, 0x03, 0x04]],
];

function sniffMime(bytes: Uint8Array): string {
  for (const [mime, magic] of MAGIC_BYTES) {
    if (magic.every((byte, index) => bytes[index] === byte)) return mime;
  }
  // RIFF....WEBP
  if (
    bytes.length >= 12 &&
    Buffer.from(bytes.subarray(0, 4)).toString('latin1') === 'RIFF' &&
    Buffer.from(bytes.subarray(8, 12)).toString('latin1') === 'WEBP'
  ) {
    return 'image/webp';
  }
  return 'application/octet-stream';
}

/**
 * True when a property schema declares raw bytes: OpenAPI 3.1
 * `contentMediaType: application/octet-stream` or OpenAPI 3.0
 * `format: binary`, directly or inside a nullable `anyOf` / `oneOf`.
 */
export function isBinarySchema(schema: unknown): boolean {
  if (!schema || typeof schema !== 'object') return false;
  const s = schema as Record<string, unknown>;
  if (
    s['contentMediaType'] === 'application/octet-stream' ||
    s['format'] === 'binary'
  ) {
    return true;
  }
  for (const key of ['anyOf', 'oneOf'] as const) {
    const variants = s[key];
    if (Array.isArray(variants) && variants.some(isBinarySchema)) return true;
  }
  return false;
}

/** Reduce a caller-supplied filename to a safe basename, or null. */
function safeFilename(raw: string): string | null {
  const base = (raw.split(/[\\/]/).pop() ?? '').replace(/["\r\n\0]/g, '').trim();
  return base.length > 0 && base !== '.' && base !== '..' ? base : null;
}

function decodeBase64(field: string, text: string): Uint8Array {
  const compact = text.replace(/\s+/g, '').replace(/-/g, '+').replace(/_/g, '/');
  if (
    compact.length === 0 ||
    !/^[A-Za-z0-9+/]+={0,2}$/.test(compact) ||
    compact.replace(/=+$/, '').length % 4 === 1
  ) {
    throw new InvalidFileArgumentError(field, 'the value is not valid base64');
  }
  return Buffer.from(compact, 'base64');
}

/**
 * Decode a file argument (a `data:` URL or bare base64) into a File.
 *
 * The default filename is `upload.<ext>` from the mime type, which is the
 * data: URL's own type or, for bare base64, sniffed from the leading bytes.
 * A `name=` / `filename=` parameter in the data: URL overrides it.
 */
function toFile(field: string, value: unknown): File {
  if (typeof value !== 'string') {
    throw new InvalidFileArgumentError(
      field,
      `got ${value === null ? 'null' : typeof value}, expected a string`,
    );
  }

  let bytes: Uint8Array;
  let mime = '';
  let filename: string | null = null;

  const dataUrl = /^data:([^,]*),(.*)$/s.exec(value.trim());
  if (dataUrl) {
    const params = (dataUrl[1] ?? '').split(';').map((p) => p.trim());
    const payload = dataUrl[2] ?? '';
    const declared = (params[0] ?? '').toLowerCase();
    if (declared.includes('/')) mime = declared;
    const isBase64 = params.some((p) => p.toLowerCase() === 'base64');
    for (const param of params.slice(1)) {
      const named = /^(?:name|filename)=(.*)$/i.exec(param);
      if (!named) continue;
      try {
        filename = safeFilename(decodeURIComponent(named[1] ?? ''));
      } catch {
        filename = safeFilename(named[1] ?? '');
      }
    }
    if (isBase64) {
      bytes = decodeBase64(field, payload);
    } else {
      try {
        bytes = Buffer.from(decodeURIComponent(payload), 'utf-8');
      } catch {
        throw new InvalidFileArgumentError(
          field,
          'the data: URL payload is not valid percent-encoding',
        );
      }
      if (bytes.length === 0) {
        throw new InvalidFileArgumentError(field, 'the data: URL is empty');
      }
    }
  } else {
    bytes = decodeBase64(field, value);
  }

  if (!mime) mime = sniffMime(bytes);
  return new File(
    // A fresh Uint8Array: a Buffer may be a view onto a shared pool.
    [new Uint8Array(bytes)],
    filename ?? `upload.${EXTENSION_BY_MIME[mime] ?? 'bin'}`,
    { type: mime },
  );
}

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
export function toMultipart(
  fields: Record<string, unknown>,
  inputSchema: JsonSchema = {},
): FormData {
  const properties = (inputSchema['properties'] ?? {}) as Record<string, unknown>;
  const form = new FormData();
  for (const [key, value] of Object.entries(fields)) {
    if (value === undefined || value === null) continue;
    const schema = properties[key] as Record<string, unknown> | undefined;
    if (value instanceof Blob) {
      form.append(key, value);
    } else if (value instanceof ArrayBuffer) {
      form.append(key, new File([value], 'upload.bin'));
    } else if (isBinarySchema(schema)) {
      form.append(key, toFile(key, value));
    } else if (Array.isArray(value) && isBinarySchema(schema?.['items'])) {
      for (const item of value) form.append(key, toFile(key, item));
    } else if (typeof value === 'object') {
      form.append(key, JSON.stringify(value));
    } else {
      form.append(key, String(value));
    }
  }
  return form;
}

/**
 * Call the free catalogue route.
 *
 * This is the ONE free tool. It reads the public catalogue and requires no
 * payment, so a reviewer can prove the server works without spending.
 */
export async function callCatalogue(
  config: ProxyConfig,
  _args: Record<string, unknown> = {},
): Promise<ProxyOutcome> {
  const url = buildUrl(config.baseUrl, '/.well-known/x402.json', {});
  try {
    const response = await fetch(url, {
      method: 'GET',
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(config.timeoutMs),
    });
    const parsed = await readBody(response);
    return {
      status: response.status,
      body: parsed,
      settlement: null,
      paymentRequiredWithoutKey: false,
      challenge: null,
      paid: false,
    };
  } catch (error) {
    return {
      status: 0,
      body: {
        error: 'catalogue_unreachable',
        error_message: error instanceof Error ? error.message : String(error),
        url,
      },
      settlement: null,
      paymentRequiredWithoutKey: false,
      challenge: null,
      paid: false,
    };
  }
}
