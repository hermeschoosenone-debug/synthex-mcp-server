/**
 * Multipart file-upload tests.
 *
 * `POST /v1/invoice-ocr` takes `file: UploadFile = File(...)`. An MCP client
 * can only send JSON, so the file arrives as a string: a `data:` URL or bare
 * base64. These tests prove that string leaves the proxy as a real multipart
 * FILE part (filename + Content-Type), and that an ordinary string argument
 * is STILL a plain text field. Both directions are asserted on the bytes the
 * local fixture actually received. NO REAL USDC IS SPENT.
 */

import { describe, expect, it } from 'vitest';
import { callPaidTool, toMultipart } from '../src/proxy.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { configFromEnv } from '../src/proxy.js';
import { createServer, MANIFEST } from '../src/server.js';
import { startFixture, type RecordedRequest } from './fixtures/x402-server.js';
import type { ToolDefinition } from '../src/types.js';

const TEST_KEY = `0x${'11'.repeat(32)}`;

/** A minimal PDF: starts with the %PDF magic bytes and holds non-UTF-8 bytes. */
const PDF_BYTES = Buffer.concat([
  Buffer.from('%PDF-1.4\n', 'latin1'),
  Buffer.from([0x00, 0xff, 0xfe, 0x80, 0x0d, 0x0a]),
  Buffer.from('%%EOF\n', 'latin1'),
]);
const PDF_B64 = PDF_BYTES.toString('base64');
/** The 8-byte PNG signature plus padding. */
const PNG_BYTES = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01, 0x02, 0x03,
]);

/** A multipart tool shaped like the generated `v1_invoice_ocr`, plus a text field. */
function uploadTool(
  fileSchema: Record<string, unknown> = {
    type: 'string',
    contentMediaType: 'application/octet-stream',
    title: 'File',
  },
): ToolDefinition {
  return {
    name: 'test_upload',
    description: 'Fixture multipart route.',
    inputSchema: {
      type: 'object',
      properties: {
        file: fileSchema,
        note: { type: 'string' },
        meta: { type: 'object' },
        copies: { type: 'integer' },
      },
      required: ['file'],
    },
    endpoint: {
      method: 'POST',
      path: '/v1/paid',
      hasBody: true,
      multipart: true,
      queryParams: [],
      headerParams: [],
    },
    pricing: {
      amountUsd: '0.02',
      currency: 'USD',
      amountAtomic: '20000',
      asset: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913',
      assetSymbol: 'USDC',
      network: 'eip155:8453',
      payTo: '0xc8fF67FAE72596478599EAAcfad8656fAe1113c8',
      scheme: 'exact',
      rail: 'x402/base/usdc',
    },
    operationId: 'test_upload_op',
    remotePath: '/v1/paid',
  };
}

/** Parse the bytes a server received back into form parts, as a server would. */
async function parseRecorded(request: RecordedRequest): Promise<FormData> {
  const contentType = request.headers['content-type'] ?? '';
  expect(contentType).toMatch(/^multipart\/form-data; boundary=/);
  return new Response(new Uint8Array(request.rawBody), {
    headers: { 'content-type': contentType },
  }).formData();
}

/** The raw header block of the part named `name`, straight from the wire. */
function partHeaders(request: RecordedRequest, name: string): string {
  const wire = request.rawBody.toString('latin1');
  const start = wire.indexOf(`name="${name}"`);
  expect(start).toBeGreaterThan(-1);
  const lineStart = wire.lastIndexOf('\r\n', start) + 2;
  return wire.slice(lineStart, wire.indexOf('\r\n\r\n', start));
}

async function send(
  tool: ToolDefinition,
  args: Record<string, unknown>,
  config: { payerKey?: string | null; allowLiveSpend?: boolean } = {},
) {
  const fixture = await startFixture();
  try {
    const outcome = await callPaidTool(tool, args, {
      baseUrl: fixture.url,
      timeoutMs: 10_000,
      allowLiveSpend: config.allowLiveSpend ?? false,
      payerKey: config.payerKey ?? null,
    });
    return { outcome, requests: [...fixture.requests] };
  } finally {
    await fixture.close();
  }
}

describe('multipart upload on the wire (fixture server)', () => {
  it('sends a data: URL as a FILE part with filename and Content-Type', async () => {
    const { requests } = await send(uploadTool(), {
      file: `data:application/pdf;base64,${PDF_B64}`,
      note: 'march invoice',
    });
    expect(requests).toHaveLength(1);
    const request = requests[0]!;

    const headers = partHeaders(request, 'file');
    expect(headers).toContain(
      'Content-Disposition: form-data; name="file"; filename="upload.pdf"',
    );
    expect(headers).toContain('Content-Type: application/pdf');

    const form = await parseRecorded(request);
    const file = form.get('file');
    expect(file).toBeInstanceOf(File);
    expect((file as File).name).toBe('upload.pdf');
    expect((file as File).type).toBe('application/pdf');
    const received = Buffer.from(await (file as File).arrayBuffer());
    expect(received.equals(PDF_BYTES)).toBe(true);
  });

  it('sends bare base64 as a FILE part when the schema declares octet-stream', async () => {
    const { requests } = await send(uploadTool(), { file: PDF_B64 });
    const request = requests[0]!;

    const headers = partHeaders(request, 'file');
    expect(headers).toContain('filename="upload.pdf"');
    expect(headers).toContain('Content-Type: application/pdf');

    const file = (await parseRecorded(request)).get('file');
    expect(file).toBeInstanceOf(File);
    const received = Buffer.from(await (file as File).arrayBuffer());
    expect(received.equals(PDF_BYTES)).toBe(true);
  });

  it('STILL sends a plain string argument as a text field, not a file', async () => {
    const { requests } = await send(uploadTool(), {
      file: PDF_B64,
      // Valid base64 AND a valid data: URL, on fields the schema does NOT
      // declare binary: both must stay text, byte for byte.
      note: PDF_B64,
      meta: { ref: 'INV-7', url: 'data:text/plain;base64,aGk=' },
      copies: 2,
    });
    const request = requests[0]!;

    const noteHeaders = partHeaders(request, 'note');
    expect(noteHeaders).toBe('Content-Disposition: form-data; name="note"');
    expect(noteHeaders).not.toContain('filename=');
    expect(noteHeaders).not.toContain('Content-Type');

    const form = await parseRecorded(request);
    expect(form.get('note')).toBe(PDF_B64);
    expect(typeof form.get('note')).toBe('string');
    // Objects keep JSON-stringify, scalars keep String().
    expect(form.get('meta')).toBe(
      JSON.stringify({ ref: 'INV-7', url: 'data:text/plain;base64,aGk=' }),
    );
    expect(form.get('copies')).toBe('2');
    expect(partHeaders(request, 'meta')).not.toContain('filename=');
    expect(partHeaders(request, 'copies')).not.toContain('filename=');
  });

  it('carries the same file part on the paid retry', async () => {
    const { outcome, requests } = await send(
      uploadTool(),
      { file: `data:image/png;base64,${PNG_BYTES.toString('base64')}` },
      { payerKey: TEST_KEY, allowLiveSpend: true },
    );
    expect(outcome.status).toBe(200);
    expect(outcome.paid).toBe(true);
    expect(requests).toHaveLength(2);
    for (const request of requests) {
      const file = (await parseRecorded(request)).get('file');
      expect(file).toBeInstanceOf(File);
      expect((file as File).name).toBe('upload.png');
      expect((file as File).type).toBe('image/png');
      const received = Buffer.from(await (file as File).arrayBuffer());
      expect(received.equals(PNG_BYTES)).toBe(true);
    }
    expect(requests[1]!.headers['payment-signature']).toBeTruthy();
  });

  it('refuses an undecodable file BEFORE any request, so nothing is charged', async () => {
    const { outcome, requests } = await send(
      uploadTool(),
      { file: '/home/me/invoice.pdf' },
      { payerKey: TEST_KEY, allowLiveSpend: true },
    );
    expect(requests).toHaveLength(0);
    expect(outcome.status).toBe(0);
    expect(outcome.paid).toBe(false);
    expect(outcome.settlement).toBeNull();
    const body = outcome.body as { error: string; error_message: string; field: string };
    expect(body.error).toBe('invalid_file_argument');
    expect(body.field).toBe('file');
    expect(body.error_message).toMatch(/base64/);
  });
});

describe('toMultipart encoding rules', () => {
  const schema = uploadTool().inputSchema;

  async function filePart(
    value: unknown,
    inputSchema: Record<string, unknown> = schema,
  ): Promise<File> {
    const part = toMultipart({ file: value }, inputSchema).get('file');
    expect(part).toBeInstanceOf(File);
    return part as File;
  }

  it('derives the default filename from the mime type', async () => {
    const cases: [string, string][] = [
      ['application/pdf', 'upload.pdf'],
      ['image/png', 'upload.png'],
      ['image/jpeg', 'upload.jpg'],
      ['image/webp', 'upload.webp'],
      ['text/plain', 'upload.txt'],
      ['application/x-unknown-thing', 'upload.bin'],
    ];
    for (const [mime, filename] of cases) {
      const file = await filePart(`data:${mime};base64,aGVsbG8=`);
      expect(file.name).toBe(filename);
      expect(file.type).toBe(mime);
    }
  });

  it('sniffs the type of bare base64 from its magic bytes', async () => {
    const png = await filePart(PNG_BYTES.toString('base64'));
    expect([png.name, png.type]).toEqual(['upload.png', 'image/png']);

    const jpeg = await filePart(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2]).toString('base64'));
    expect([jpeg.name, jpeg.type]).toEqual(['upload.jpg', 'image/jpeg']);

    const unknown = await filePart(Buffer.from('hello world').toString('base64'));
    expect([unknown.name, unknown.type]).toEqual([
      'upload.bin',
      'application/octet-stream',
    ]);
  });

  it('honours a name= parameter in the data: URL, stripped to a safe basename', async () => {
    const named = await filePart(
      `data:application/pdf;name=march%20invoice.pdf;base64,${PDF_B64}`,
    );
    expect(named.name).toBe('march invoice.pdf');

    const hostile = await filePart(
      `data:application/pdf;name=..%2F..%2Fetc%2Fpass%22wd%0D%0A.pdf;base64,${PDF_B64}`,
    );
    expect(hostile.name).toBe('passwd.pdf');
  });

  it('accepts `format: binary`, a nullable (anyOf) file and unpadded / url-safe / wrapped base64', async () => {
    const binary = { type: 'object', properties: { file: { type: 'string', format: 'binary' } } };
    expect((await filePart(PDF_B64, binary)).type).toBe('application/pdf');

    const nullable = {
      type: 'object',
      properties: {
        file: {
          anyOf: [
            { type: 'string', contentMediaType: 'application/octet-stream' },
            { type: 'null' },
          ],
        },
      },
    };
    expect((await filePart(PDF_B64, nullable)).type).toBe('application/pdf');

    const bytes = Buffer.from([0xfb, 0xff, 0xfe, 0x3e, 0x3f]);
    const variants = [
      bytes.toString('base64').replace(/=+$/, ''),
      bytes.toString('base64url'),
      bytes.toString('base64').replace(/(.{4})/g, '$1\n'),
    ];
    for (const variant of variants) {
      const file = await filePart(variant);
      expect(Buffer.from(await file.arrayBuffer()).equals(bytes)).toBe(true);
    }
  });

  it('decodes a percent-encoded (non-base64) data: URL', async () => {
    const file = await filePart('data:text/plain,hello%20world');
    expect(await file.text()).toBe('hello world');
    expect(file.name).toBe('upload.txt');
  });

  it('sends an array of files as repeated file parts', async () => {
    const listSchema = {
      type: 'object',
      properties: {
        files: {
          type: 'array',
          items: { type: 'string', contentMediaType: 'application/octet-stream' },
        },
      },
    };
    const parts = toMultipart(
      { files: [PDF_B64, PNG_BYTES.toString('base64')] },
      listSchema,
    ).getAll('files');
    expect(parts).toHaveLength(2);
    expect(parts.map((p) => (p as File).name)).toEqual(['upload.pdf', 'upload.png']);
  });

  it('leaves every field as text when no schema declares it binary', () => {
    const dataUrl = `data:application/pdf;base64,${PDF_B64}`;
    const untyped = toMultipart({ file: dataUrl, note: 'x' });
    expect(untyped.get('file')).toBe(dataUrl);
    const textSchema = { type: 'object', properties: { file: { type: 'string' } } };
    expect(toMultipart({ file: dataUrl }, textSchema).get('file')).toBe(dataUrl);
    expect(toMultipart({ file: PDF_B64 }, textSchema).get('file')).toBe(PDF_B64);
  });

  it('rejects a file argument that is not decodable, naming the field', () => {
    const bad: unknown[] = ['not base64!', '', '   ', 'data:application/pdf;base64,@@@', 'A', 42, { a: 1 }];
    for (const value of bad) {
      expect(() => toMultipart({ file: value }, schema)).toThrowError(
        /`file`/,
      );
    }
  });
});

describe('the generated v1_invoice_ocr tool', () => {
  it('declares `file` in a shape the proxy uploads as a file', async () => {
    const tool = MANIFEST.tools.find((t) => t.name === 'v1_invoice_ocr');
    expect(tool).toBeDefined();
    expect(tool!.endpoint.multipart).toBe(true);
    const part = toMultipart({ file: PDF_B64 }, tool!.inputSchema).get('file');
    expect(part).toBeInstanceOf(File);
    expect((part as File).name).toBe('upload.pdf');
  });

  it('is the only multipart tool, so no other tool changes encoding', () => {
    const multipart = MANIFEST.tools.filter((t) => t.endpoint.multipart);
    expect(multipart.map((t) => t.name)).toEqual(['v1_invoice_ocr']);
  });
});

describe('v1_invoice_ocr over the MCP protocol', () => {
  async function connect(baseUrl: string) {
    const server = createServer(
      configFromEnv({ SYNTHX_BASE_URL: baseUrl, SYNTHX_TIMEOUT_MS: '10000' }),
      'all',
    );
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'test-client', version: '1.0.0' });
    await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);
    return client;
  }

  it('tells the caller how to pass the file', async () => {
    const fixture = await startFixture();
    try {
      const client = await connect(fixture.url);
      const tools = (await client.listTools()).tools;
      const ocr = tools.find((t) => t.name === 'v1_invoice_ocr');
      const file = (ocr!.inputSchema.properties as Record<string, Record<string, unknown>>)['file']!;
      expect(file['contentMediaType']).toBe('application/octet-stream');
      expect(String(file['description'])).toMatch(/base64/);
      expect(String(file['description'])).toMatch(/data: URL/);
      // No non-multipart tool had its schema touched.
      for (const tool of tools) {
        const source = MANIFEST.tools.find((t) => t.name === tool.name);
        if (!source || source.endpoint.multipart) continue;
        expect(tool.inputSchema).toEqual(source.inputSchema);
      }
      await client.close();
    } finally {
      await fixture.close();
    }
  });

  it('uploads a base64 `file` argument to /v1/invoice-ocr as a file part', async () => {
    const fixture = await startFixture();
    try {
      const client = await connect(fixture.url);
      await client.callTool({ name: 'v1_invoice_ocr', arguments: { file: PDF_B64 } });
      expect(fixture.requests).toHaveLength(1);
      const request = fixture.requests[0]!;
      expect(request.url).toBe('/v1/invoice-ocr');
      const file = (await parseRecorded(request)).get('file');
      expect(file).toBeInstanceOf(File);
      expect((file as File).name).toBe('upload.pdf');
      expect(Buffer.from(await (file as File).arrayBuffer()).equals(PDF_BYTES)).toBe(true);
      await client.close();
    } finally {
      await fixture.close();
    }
  });

  it('answers isError, with no upstream request, for a file path', async () => {
    const fixture = await startFixture();
    try {
      const client = await connect(fixture.url);
      const result = await client.callTool({
        name: 'v1_invoice_ocr',
        arguments: { file: './invoice.pdf' },
      });
      expect(result.isError).toBe(true);
      expect(fixture.requests).toHaveLength(0);
      const text = (result.content as { text: string }[])[0]!.text;
      expect(JSON.parse(text).result.error).toBe('invalid_file_argument');
      await client.close();
    } finally {
      await fixture.close();
    }
  });
});
