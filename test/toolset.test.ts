/**
 * The default toolset: a short, graded list that still reaches every route.
 */

import { describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import {
  buildToolList,
  createServer,
  MANIFEST,
  toolsetFromEnv,
  type Toolset,
} from '../src/server.js';
import { configFromEnv } from '../src/proxy.js';
import { FLAGSHIPS } from '../src/flagships.js';
import { resolveService, searchServices } from '../src/gateway.js';
import { startFixture } from './fixtures/x402-server.js';

async function connect(baseUrl: string, toolset: Toolset) {
  const config = configFromEnv({ SYNTHX_BASE_URL: baseUrl, SYNTHX_TIMEOUT_MS: '10000' });
  const server = createServer(config, toolset);
  const [c, s] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'test-client', version: '1.0.0' });
  await Promise.all([client.connect(c), server.connect(s)]);
  return client;
}

const textOf = (r: unknown): string =>
  ((r as { content: Array<{ text: string }> }).content[0]?.text) ?? '';

describe('toolset selection', () => {
  it('defaults to the short list and honours SYNTHX_TOOLSET=all', () => {
    expect(toolsetFromEnv({})).toBe('default');
    expect(toolsetFromEnv({ SYNTHX_TOOLSET: 'all' })).toBe('all');
    expect(toolsetFromEnv({ SYNTHX_TOOLSET: 'FULL' })).toBe('all');
    expect(toolsetFromEnv({ SYNTHX_TOOLSET: 'nonsense' })).toBe('default');
  });

  it('keeps the default list inside the 3-15 band', () => {
    const tools = buildToolList(MANIFEST, 'default');
    expect(tools.length).toBeGreaterThanOrEqual(3);
    expect(tools.length).toBeLessThanOrEqual(15);
    expect(tools.map((t) => t.name)).toEqual(
      expect.arrayContaining(['search_services', 'describe_service', 'call_service']),
    );
  });

  it('reads SYNTHX_TOOLSET=premium', () => {
    expect(toolsetFromEnv({ SYNTHX_TOOLSET: 'premium' })).toBe('premium');
    expect(toolsetFromEnv({ SYNTHX_TOOLSET: ' Premium ' })).toBe('premium');
  });

  it('premium is the three gateway tools plus six verb-first Counterparty-Check tools', () => {
    const names = buildToolList(MANIFEST, 'premium').map((x) => x.name);
    expect(names).toEqual([
      'search_services', 'describe_service', 'call_service',
      'screen_sanctions', 'check_company', 'check_x402_seller',
      'check_wallet_risk', 'check_token_pretrade', 'check_mcp_server',
    ]);
    const def = buildToolList(MANIFEST, 'default').map((x) => x.name);
    expect(def.length).toBe(13);
    for (const n of names.slice(3)) expect(def).not.toContain(n);
  });

  it('each premium tool proxies its route and a premium name resolves in call_service', () => {
    const routes: Record<string, string> = {
      screen_sanctions: '/v1/screen/party', check_company: '/v1/company/check',
      check_x402_seller: '/v1/x402/seller-check', check_wallet_risk: '/v1/wallet/risk',
      check_token_pretrade: '/v1/token/pretrade', check_mcp_server: '/v1/mcp/server-check',
    };
    for (const [name, path] of Object.entries(routes)) {
      const t = resolveService(MANIFEST, name);
      expect(t?.remotePath, name).toBe(path);
    }
  });

  it('lists every route in the full set, so nothing is removed', () => {
    const tools = buildToolList(MANIFEST, 'all');
    expect(tools).toHaveLength(MANIFEST.paidToolCount + 1);
  });

  it('binds every flagship to a real catalogue route', () => {
    for (const f of FLAGSHIPS) {
      const t = resolveService(MANIFEST, f.route);
      expect(t, f.route).toBeDefined();
    }
  });

  it('reaches every catalogue route by id, alias and "METHOD /path"', () => {
    for (const t of MANIFEST.tools) {
      expect(resolveService(MANIFEST, t.name)).toBe(t);
      expect(resolveService(MANIFEST, `${t.endpoint.method} ${t.remotePath}`)).toBe(t);
      if (t.alias) expect(resolveService(MANIFEST, t.alias)).toBeDefined();
    }
  });
});

describe('gateway tools', () => {
  it('search_services finds a route by need', () => {
    const hits = searchServices(MANIFEST, 'verify an email address', 5);
    expect(hits[0]?.id).toBe('v1_email_verify');
  });

  it('search_services over MCP returns structured hits and respects max_price_usd', async () => {
    const fixture = await startFixture();
    try {
      const client = await connect(fixture.url, 'default');
      const r = await client.callTool({
        name: 'search_services',
        arguments: { query: 'token safety', max_price_usd: 0.05 },
      });
      expect(r.isError).toBeFalsy();
      const sc = r.structuredContent as { hits: Array<{ price_usd: number }> };
      expect(sc.hits.length).toBeGreaterThan(0);
      for (const h of sc.hits) expect(h.price_usd).toBeLessThanOrEqual(0.05);
      await client.close();
    } finally {
      await fixture.close();
    }
  });

  it('describe_service returns the schema and an example for any route', async () => {
    const fixture = await startFixture();
    try {
      const client = await connect(fixture.url, 'default');
      const r = await client.callTool({ name: 'describe_service', arguments: { id: 'v1_email_verify' } });
      const sc = r.structuredContent as { example_arguments: Record<string, unknown>; price_usd: number };
      expect(sc.example_arguments['email']).toBeTruthy();
      expect(sc.price_usd).toBeCloseTo(0.002);
      const miss = await client.callTool({ name: 'describe_service', arguments: { id: 'nope_nope' } });
      expect(miss.isError).toBe(true);
      await client.close();
    } finally {
      await fixture.close();
    }
  });

  it('call_service refuses a route above max_price_usd before any request is made', async () => {
    const fixture = await startFixture({ record: true });
    try {
      const client = await connect(fixture.url, 'default');
      const r = await client.callTool({
        name: 'call_service',
        arguments: { id: 'api_ebook_download', arguments: {} },
      });
      expect(r.isError).toBe(true);
      expect(JSON.parse(textOf(r))['error']).toBe('price_above_cap');
      expect(fixture.requests).toHaveLength(0);
      await client.close();
    } finally {
      await fixture.close();
    }
  });

  it('call_service and a flagship return the payment requirement when no key is set', async () => {
    const fixture = await startFixture();
    try {
      const client = await connect(fixture.url, 'default');
      for (const call of [
        { name: 'call_service', arguments: { id: 'v1_email_verify', arguments: { email: 'a@b.co' } } },
        { name: 'verify_email', arguments: { email: 'a@b.co' } },
      ]) {
        const r = await client.callTool(call);
        expect(r.isError).toBe(true);
        const parsed = JSON.parse(textOf(r)) as Record<string, unknown>;
        expect(parsed['status']).toBe(402);
        expect(parsed['remote']).toBe('POST /v1/email/verify');
      }
      await client.close();
    } finally {
      await fixture.close();
    }
  });
});

describe('structured output', () => {
  it('every tool in both sets declares an outputSchema whose `result` accepts any JSON value', () => {
    for (const set of ['default', 'all'] as const) {
      for (const t of buildToolList(MANIFEST, set)) {
        if (t.name === 'catalogue') continue;
        expect(t.outputSchema, t.name).toBeDefined();
      }
    }
    const flagship = buildToolList(MANIFEST, 'default').find((t) => t.name === 'verify_email');
    const result = (flagship?.outputSchema?.['properties'] as Record<string, Record<string, unknown>>)['result'];
    expect(result?.['type']).toBeUndefined();
  });
});

describe('required query parameters', () => {
  it('keeps OpenAPI-required query parameters required (a GET without them is a 422 that still got paid for)', () => {
    const gas = MANIFEST.tools.find((t) => t.name === 'v1_base_gas_estimate');
    expect(gas?.inputSchema['required']).toEqual(['gas_limit']);
    const bridge = MANIFEST.tools.find((t) => t.name === 'v1_bridge_quote');
    expect(bridge?.inputSchema['required']).toEqual(['from_chain', 'to_chain', 'token', 'amount']);
    const flagship = buildToolList(MANIFEST, 'default').find((t) => t.name === 'estimate_gas');
    expect(flagship?.inputSchema.required).toEqual(['gas_limit']);
  });
});
