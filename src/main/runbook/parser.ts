import matter from 'gray-matter';
import { z } from 'zod';
import { SURFACES } from '../../shared/types';
import type { ParsedRunbook, RunbookBlock, RunbookFrontmatter } from './types';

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
    // Accept em-dash (spec convention) or ASCII hyphen (authoring convenience).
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

function parseBlocks(
  body: string,
  stepIndex: number,
  vars: Record<string, string>,
): RunbookBlock[] {
  const blocks: RunbookBlock[] = [];
  let lastIndex = 0;
  // The optional `\n?` before the closing fence tolerates code blocks whose last
  // line has no trailing newline before the closing ``` — some editors do this.
  for (const match of body.matchAll(/```say\s*\n([\s\S]*?)\n?```/g)) {
    const before = body.slice(lastIndex, match.index).trim();
    if (before) {
      blocks.push({ kind: 'instruction', stepIndex, text: substitute(before, vars) });
    }
    const sayText = substitute(match[1]!.trim(), vars);
    if (sayText) {
      blocks.push({ kind: 'say', stepIndex, text: sayText });
    }
    lastIndex = (match.index ?? 0) + match[0].length;
  }
  const tail = body.slice(lastIndex).trim();
  if (tail) blocks.push({ kind: 'instruction', stepIndex, text: substitute(tail, vars) });
  return blocks;
}

function substitute(text: string, vars: Record<string, string>): string {
  return text.replace(/\{\{(\w+)\}\}/g, (_, key) => vars[key] ?? `{{${key}}}`);
}
