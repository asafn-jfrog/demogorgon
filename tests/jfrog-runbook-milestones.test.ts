import { describe, it, expect } from 'vitest';
import { join } from 'node:path';
import { readFile } from 'node:fs/promises';
import { parseRunbook } from '../src/main/runbook/parser';

const RUNBOOKS_DIR = join(import.meta.dirname ?? __dirname, '..', 'runbooks');

describe('JFrog runbook milestones', () => {
  it('has five expect blocks and five bound say blocks', async () => {
    // Step 5's expect_screen + bound say was removed in favor of a silent
    // browser_wait so Step 6's narration owns the token-rendered moment.
    const raw = await readFile(join(RUNBOOKS_DIR, 'example-jfrog-wingman-onboard.md'), 'utf8');
    const rb = parseRunbook(raw);
    const expects = rb.steps.flatMap(s => s.blocks.filter(b => b.kind === 'expect'));
    const boundSays = rb.steps.flatMap(s => s.blocks.filter(b => b.kind === 'say' && b.boundToExpect));
    expect(expects.length).toBe(5);
    expect(boundSays.length).toBe(5);
  });
});
