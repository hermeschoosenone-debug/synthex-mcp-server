#!/usr/bin/env node
/**
 * Call paid tools THROUGH the built MCP server (stdio, no payer key) and print
 * the payment requirement each one advertises, as JSON lines.
 *
 *   node scripts/mcp-probe.mjs <tool> [<tool> ...]   (JSON args via PROBE_ARGS_<tool>)
 *
 * With no key the server must answer isError + payment_required. Anything else
 * (a stubbed success, a transport error) is reported as {"ok":false}.
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { resolve } from 'node:path';

const tools = process.argv.slice(2);
const transport = new StdioClientTransport({
  command: process.execPath,
  args: [resolve('dist/cli.js')],
  env: { ...process.env, SYNTHX_PAYER_PRIVATE_KEY: '', SYNTHX_ALLOW_LIVE_SPEND: '', SYNTHX_TOOLSET: 'all' },
  stderr: 'ignore',
});
const client = new Client({ name: 'autopublish-probe', version: '1.0.0' });
let code = 0;
try {
  await client.connect(transport);
  for (const name of tools) {
    let args = {};
    try { args = JSON.parse(process.env[`PROBE_ARGS_${name}`] ?? '{}'); } catch { /* keep {} */ }
    try {
      const res = await client.callTool({ name, arguments: args });
      const text = (res.content ?? []).map((c) => c.text ?? '').join('');
      let body = {};
      try { body = JSON.parse(text); } catch { /* not JSON */ }
      let pr = body.payment_required ?? body.body?.payment_required ?? body.result?.payment_required;
      // The server reports the x402 `accepts` array; autopublish.py reads one
      // requirement with snake_case keys. Normalise so both shapes work.
      if (Array.isArray(pr)) pr = pr[0];
      if (pr && typeof pr === 'object') {
        pr = {
          ...pr,
          pay_to: pr.pay_to ?? pr.payTo,
          amount_atomic: pr.amount_atomic ?? pr.amount ?? pr.maxAmountRequired,
        };
      }
      if (res.isError && pr) {
        console.log(JSON.stringify({ tool: name, ok: true, payment_required: pr }));
      } else {
        code = 1;
        console.log(JSON.stringify({ tool: name, ok: false, reason: 'no payment_required in result', isError: !!res.isError, excerpt: text.slice(0, 200) }));
      }
    } catch (e) {
      code = 1;
      console.log(JSON.stringify({ tool: name, ok: false, reason: String(e?.message ?? e).slice(0, 200) }));
    }
  }
} catch (e) {
  code = 1;
  console.log(JSON.stringify({ ok: false, reason: `connect: ${String(e?.message ?? e).slice(0, 200)}` }));
} finally {
  await client.close().catch(() => {});
}
process.exit(code);
