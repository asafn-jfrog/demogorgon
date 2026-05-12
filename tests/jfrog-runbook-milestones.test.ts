import { describe, it, expect } from 'vitest';
import { join } from 'node:path';
import { readFile } from 'node:fs/promises';
import { parseRunbook } from '../src/main/runbook/parser';

const RUNBOOKS_DIR = join(import.meta.dirname ?? __dirname, '..', 'runbooks');

describe('JFrog runbook milestones', () => {
  it('has five expect blocks each paired with a bound say', async () => {
    // Milestones (in step order): login form, Access Tokens page, Inspector
    // URL field pre-seeded, OAuth callback returns to Inspector, tools list
    // rendered. The original Inspector-launch terminal step was removed in
    // favor of pre-launching via `pnpm start-mcp-inspector`, which dropped
    // the INSPECTOR_READY terminal-pattern expect.
    const raw = await readFile(join(RUNBOOKS_DIR, 'example-jfrog-wingman-onboard.md'), 'utf8');
    const rb = parseRunbook(raw);
    const expects = rb.steps.flatMap(s => s.blocks.filter(b => b.kind === 'expect'));
    const boundSays = rb.steps.flatMap(s => s.blocks.filter(b => b.kind === 'say' && b.boundToExpect));
    expect(expects.length).toBe(5);
    expect(boundSays.length).toBe(5);
  });
});
