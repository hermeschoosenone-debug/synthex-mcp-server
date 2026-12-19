#!/usr/bin/env node
/**
 * Real MCP handshake proof.
 *
 * Drives the built CLI over stdio with the official MCP SDK client:
 *   initialize  ->  notifications/initialized  ->  tools/list
 *
 * Prints the tool count returned by the server so it can be compared with
 * the manifest the CLI serves (`--count`).
 *
 * Usage:
 *   node scripts/handshake.mjs                 # uses dist/cli.js
 *   node scripts/handshake.mjs /path/to/cli.js
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { resolve } from 'node:path';
import { existsSync } from 'node:fs';

const cli = resolve(process.argv[2] ?? 'dist/cli.js');
if (!existsSync(cli)) {
  console.error(`FAIL: ${cli} not found — run \`npm run build\` first`);
  process.exit(1);
}

const transport = new StdioClientTransport({
  command: process.execPath,
  args: [cli],
  env: { ...process.env, SYNTHX_PAYER_PRIVATE_KEY: '', SYNTHX_ALLOW_LIVE_SPEND: '', SYNTHX_TOOLSET: 'all' },
  stderr: 'inherit',
});

const client = new Client({ name: 'handshake-proof', version: '1.0.0' });

let result = 1;
try {
  await client.connect(transport);
  // Server info and capabilities are only populated AFTER the handshake.
  const caps = client.getServerCapabilities();
  const info = client.getServerVersion();
  const list = await client.listTools();
  const names = list.tools.map((t) => t.name);
  console.log(`HANDSHAKE_OK server=${info?.name} version=${info?.version}`);
  console.log(`HANDSHAKE_OK capabilities.tools=${caps?.tools ? 'yes' : 'no'}`);
  console.log(`HANDSHAKE_OK tool_count=${names.length}`);
  console.log(`HANDSHAKE_OK first_tools=${names.slice(0, 3).join(',')}`);
  console.log(`HANDSHAKE_OK free_tool_present=${names.includes('catalogue')}`);
  result = 0;
} catch (error) {
  console.error(`HANDSHAKE_FAIL ${error instanceof Error ? error.message : String(error)}`);
  result = 1;
} finally {
  await client.close().catch(() => {});
}
process.exit(result);
