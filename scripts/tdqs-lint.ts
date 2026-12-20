#!/usr/bin/env tsx
/**
 * Deterministic TDQS-style lint for the tool definitions this package serves.
 *
 *   npm run tdqs:lint            default toolset (warnings fail) + full set (errors fail)
 *   TDQS_BIN=tdqs npm run tdqs:lint
 *                                additionally run the official `tdqs lint` CLI
 *                                (glama-ai/tdqs, `npx mcp-tdqs`) against the stdio server
 *
 * This is NOT the grader. The published grade comes from an LLM judge that
 * reads each description. These rules check the things that judge rewards and
 * that are checkable offline: verb_noun names, a front-loaded purpose, a
 * "Use it when / prefer X" sentence, a "Paid:" behaviour sentence, every
 * parameter documented with a format or example, an outputSchema, and truthful
 * annotations. A tool that fails them cannot score A; passing them is
 * necessary, not sufficient.
 */

import { spawnSync } from 'node:child_process';
import { buildToolList, MANIFEST, type Toolset } from '../src/server.js';
import { isGenericParamDoc, VERBS } from '../src/describe.js';
import type { Tool } from '@modelcontextprotocol/sdk/types.js';


interface Finding {
  readonly tool: string;
  readonly level: 'error' | 'warn';
  readonly message: string;
}

const words = (s: string): number => s.trim().split(/\s+/).length;

function lintTool(tool: Tool, opts: { strictNames: boolean }): Finding[] {
  const out: Finding[] = [];
  const add = (level: 'error' | 'warn', message: string): void => {
    out.push({ tool: tool.name, level, message });
  };
  const d = tool.description ?? '';
  const n = words(d);

  if (!/^[a-z][a-z0-9]*(_[a-z0-9]+)+$/.test(tool.name)) {
    add(opts.strictNames ? 'error' : 'warn', 'name is not snake_case verb_noun');
  } else if (opts.strictNames && !VERBS.has(tool.name.split('_')[0] ?? '')) {
    add('error', `name does not start with a verb (${tool.name.split('_')[0]})`);
  }
  if (n < 40) add('error', `description too thin (${n} words, want 40-130)`);
  if (n > 130) add('error', `description too long (${n} words, want 40-130)`);
  if (!VERBS.has((d.split(/\s+/)[0] ?? '').toLowerCase())) {
    add('warn', 'description should open with a capitalised verb phrase, not a question');
  }
  if (!/(Paid:|Free:)/.test(d)) add('error', 'missing "Paid:"/"Free:" behaviour sentence');
  if (!/Use it when/.test(d)) add('error', 'missing "Use it when ..." usage sentence');
  if (/Paid:/.test(d) && !/not charged if the call fails/.test(d)) add('error', 'missing the no-charge-on-failure sentence');
  if (/Paid:/.test(d) && !/synchronous/.test(d)) add('error', 'missing the synchronous/latency sentence');
  if (opts.strictNames && !/prefer /.test(d)) add('error', 'default-set tool names no sibling to prefer ("prefer X when ...")');
  if (!/Returns /.test(d)) add('error', 'missing "Returns ..." output sentence');
  if (/payTo|PRICE:|HOW TO PAY|0x[0-9a-fA-F]{40}/.test(d)) add('error', 'payment boilerplate or address in description');

  const a = tool.annotations;
  if (!a || ['readOnlyHint', 'destructiveHint', 'idempotentHint', 'openWorldHint'].some((k) => typeof (a as Record<string, unknown>)[k] !== 'boolean')) {
    add('error', 'annotations missing one of readOnlyHint/destructiveHint/idempotentHint/openWorldHint');
  } else if (a.readOnlyHint && a.destructiveHint) {
    add('error', 'annotations contradict: readOnlyHint and destructiveHint both true');
  } else if (a.readOnlyHint && !/(read-only|Free:)/.test(d)) {
    add('warn', 'readOnlyHint true but description never says read-only');
  }
  if (!tool.outputSchema) add('error', 'no outputSchema');

  const props = (tool.inputSchema.properties ?? {}) as Record<string, Record<string, unknown>>;
  for (const [k, v] of Object.entries(props)) {
    const pd = v['description'];
    if (typeof pd !== 'string' || isGenericParamDoc(pd)) {
      add('error', `param ${k}: missing or generic description`);
      continue;
    }
    if (pd.length < 20) add('warn', `param ${k}: description under 20 chars`);
    if (!/(e\.g\.|Example|Default|One of|Optional|format|ISO|JSON|hex|integer|array|string|number|object)/i.test(pd)) {
      add('warn', `param ${k}: no format, example or default stated`);
    }
  }
  return out;
}

function lintSet(toolset: Toolset, strictNames: boolean): { findings: Finding[]; tools: Tool[] } {
  const tools = buildToolList(MANIFEST, toolset);
  const findings: Finding[] = [];
  const seen = new Set<string>();
  for (const t of tools) {
    if (seen.has(t.name)) findings.push({ tool: t.name, level: 'error', message: 'duplicate tool name' });
    seen.add(t.name);
    // The legacy free `catalogue` tool is kept only in the full set, for compatibility.
    if (t.name === 'catalogue') continue;
    findings.push(...lintTool(t, { strictNames }));
  }
  return { findings, tools };
}

function report(label: string, tools: Tool[], findings: Finding[]): { errors: number; warns: number } {
  const errors = findings.filter((f) => f.level === 'error');
  const warns = findings.filter((f) => f.level === 'warn');
  const dw = tools.map((t) => words(t.description ?? ''));
  const mean = dw.reduce((a, b) => a + b, 0) / Math.max(1, dw.length);
  process.stdout.write(
    `[${label}] ${tools.length} tools, mean ${mean.toFixed(0)} words, ${errors.length} errors, ${warns.length} warnings\n`,
  );
  for (const f of [...errors, ...warns].slice(0, 40)) {
    process.stdout.write(`  ${f.level.toUpperCase()} ${f.tool}: ${f.message}\n`);
  }
  if (errors.length + warns.length > 40) process.stdout.write(`  ... ${errors.length + warns.length - 40} more\n`);
  return { errors: errors.length, warns: warns.length };
}

function main(): void {
  let failed = false;

  const d = lintSet('default', true);
  const dr = report('default toolset', d.tools, d.findings);
  if (d.tools.length > 15) {
    process.stdout.write(`  ERROR default toolset has ${d.tools.length} tools; the band is 3-15\n`);
    failed = true;
  }
  if (dr.errors + dr.warns > 0) failed = true; // warnings fail for the default set

  const pr = lintSet('premium', true);
  const prr = report('premium toolset (SYNTHX_TOOLSET=premium)', pr.tools, pr.findings);
  if (pr.tools.length > 15) {
    process.stdout.write(`  ERROR premium toolset has ${pr.tools.length} tools; the band is 3-15\n`);
    failed = true;
  }
  if (prr.errors + prr.warns > 0) failed = true;

  const a = lintSet('all', false);
  const ar = report('full toolset (SYNTHX_TOOLSET=all)', a.tools, a.findings);
  if (ar.errors > 0) failed = true; // errors only for the full set

  const bin = process.env['TDQS_BIN'];
  if (bin) {
    const run = spawnSync(bin, ['lint', 'node', 'dist/cli.js'], { stdio: 'inherit', env: { ...process.env, SYNTHX_TOOLSET: 'default' } });
    if (run.status !== 0) failed = true;
  }

  process.stdout.write(failed ? 'tdqs:lint FAIL\n' : 'tdqs:lint PASS\n');
  process.exit(failed ? 1 : 0);
}

main();
