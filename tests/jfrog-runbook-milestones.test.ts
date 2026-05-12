import { describe, it, expect } from 'vitest';
import { join } from 'node:path';
import { readFile } from 'node:fs/promises';
import { parseRunbook } from '../src/main/runbook/parser';

const RUNBOOKS_DIR = join(import.meta.dirname ?? __dirname, '..', 'runbooks');

describe('JFrog runbook milestones', () => {
  it('has six expect blocks and six bound say blocks', async () => {
    const raw = await readFile(join(RUNBOOKS_DIR, 'example-jfrog-wingman-onboard.md'), 'utf8');
    const rb = parseRunbook(raw);
    const expects = rb.steps.flatMap(s => s.blocks.filter(b => b.kind === 'expect'));
    const boundSays = rb.steps.flatMap(s => s.blocks.filter(b => b.kind === 'say' && b.boundToExpect));
    expect(expects.length).toBe(6);
    expect(boundSays.length).toBe(6);
  });
});
