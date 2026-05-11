import { mkdir, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { ParsedRunbook } from '../runbook/types';
import { renderPreamble, renderResolvedRunbook } from './prompts';

export interface SessionPaths {
  dir: string;
  preamblePath: string;
  runbookPath: string;
}

export async function writeSession(
  rootDir: string,
  runbook: ParsedRunbook,
  provider: 'claude' | 'cursor',
): Promise<SessionPaths> {
  const dir = join(rootDir, '.demo-session');
  await rm(dir, { recursive: true, force: true });
  await mkdir(dir, { recursive: true });
  const preamble = renderPreamble(runbook);
  const resolved = renderResolvedRunbook(runbook);
  const preambleName = provider === 'claude' ? 'CLAUDE.md' : 'AGENTS.md';
  const preamblePath = join(dir, preambleName);
  const runbookPath = join(dir, 'runbook.md');
  await writeFile(preamblePath, preamble, 'utf8');
  await writeFile(runbookPath, resolved, 'utf8');
  return { dir, preamblePath, runbookPath };
}
