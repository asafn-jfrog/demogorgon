import matter from 'gray-matter';
import { z } from 'zod';
import { SURFACES } from '../../shared/types';
import type { ParsedRunbook, RunbookBlock, RunbookFrontmatter, ExpectSpec } from './types';

const RunbookFrontmatterSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  surface: z.enum(SURFACES),
  start_url: z.string().optional(),
  start_command: z.string().optional(),
  variables: z.record(z.string()).optional(),
  duration: z.string().optional(),
  pacing: z.enum(['human', 'fast']).optional(),
});

const ExpectSpecSchema = z.object({
  selector: z.string().optional(),
  text: z.string().optional(),
  url_includes: z.string().optional(),
  terminal_pattern: z.string().optional(),
  timeout_ms: z.number().int().positive().optional(),
  on_timeout: z.enum(['narrate_recovery', 'skip_say', 'fail_step']).optional(),
}).refine(
  v => !!(v.selector || v.text || v.url_includes || v.terminal_pattern),
  { message: 'expect block requires at least one of selector/text/url_includes/terminal_pattern' },
);

// Parses YAML-ish body of an ```expect fence. Uses gray-matter's loader on a
// synthetic frontmatter document so we don't add another YAML dependency.
function parseExpectBody(body: string): ExpectSpec {
  const parsed = matter(`---\n${body}\n---\n`).data;
  return ExpectSpecSchema.parse(parsed) as ExpectSpec;
}

export function parseRunbook(
  source: string,
  overrides: Record<string, string> = {},
): ParsedRunbook {
  const { data, content } = matter(source);
  const frontmatter = RunbookFrontmatterSchema.parse(data) as RunbookFrontmatter;
  const resolvedVariables: Record<string, string> = {
    ...(frontmatter.variables ?? {}),
    ...overrides,
  };

  const sections = splitBySteps(content);
  const steps = sections.map((sec, i) => ({
    index: i,
    title: sec.title,
    blocks: parseBlocks(sec.body, i, resolvedVariables),
  }));

  return { frontmatter, steps, resolvedVariables };
}

function splitBySteps(body: string): Array<{ title: string; body: string }> {
  const lines = body.split('\n');
  const out: Array<{ title: string; body: string }> = [];
  let current: { title: string; body: string[] } | null = null;
  for (const line of lines) {
    const m = line.match(/^##\s+Step\s+\d+\s*[—-]\s*(.+?)\s*$/);
    if (m) {
      if (current) out.push({ title: current.title, body: current.body.join('\n') });
      current = { title: m[1]!, body: [] };
    } else if (current) {
      current.body.push(line);
    }
  }
  if (current) out.push({ title: current.title, body: current.body.join('\n') });
  return out;
}

interface RawBlock { kind: 'instruction' | 'say' | 'expect'; raw: string; start: number; end: number; }

function parseBlocks(
  body: string,
  stepIndex: number,
  vars: Record<string, string>,
): RunbookBlock[] {
  const raw: RawBlock[] = [];
  const fenceRe = /```(say|expect)\s*\n([\s\S]*?)\n?```/g;
  let lastIndex = 0;
  for (const match of body.matchAll(fenceRe)) {
    const before = body.slice(lastIndex, match.index).trim();
    if (before) raw.push({ kind: 'instruction', raw: before, start: lastIndex, end: match.index ?? 0 });
    const kind = match[1] === 'expect' ? 'expect' : 'say';
    raw.push({ kind, raw: match[2]!.trim(), start: match.index ?? 0, end: (match.index ?? 0) + match[0].length });
    lastIndex = (match.index ?? 0) + match[0].length;
  }
  const tail = body.slice(lastIndex).trim();
  if (tail) raw.push({ kind: 'instruction', raw: tail, start: lastIndex, end: body.length });

  const blocks: RunbookBlock[] = [];
  for (let i = 0; i < raw.length; i++) {
    const b = raw[i]!;
    if (b.kind === 'instruction') {
      blocks.push({ kind: 'instruction', stepIndex, text: substitute(b.raw, vars) });
    } else if (b.kind === 'expect') {
      blocks.push({ kind: 'expect', stepIndex, spec: parseExpectBody(b.raw) });
    } else {
      // say
      const prev = raw[i - 1];
      const boundToExpect = !!prev && prev.kind === 'expect';
      const sayText = substitute(b.raw, vars);
      if (sayText) blocks.push({ kind: 'say', stepIndex, text: sayText, boundToExpect });
    }
  }
  return blocks;
}

function substitute(text: string, vars: Record<string, string>): string {
  return text.replace(/\{\{(\w+)\}\}/g, (_, key) => vars[key] ?? `{{${key}}}`);
}
