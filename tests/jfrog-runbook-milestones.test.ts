import { describe, it, expect } from 'vitest';
import { join } from 'node:path';
import { readFile } from 'node:fs/promises';
import { parseRunbook } from '../src/main/runbook/parser';

const RUNBOOKS_DIR = join(import.meta.dirname ?? __dirname, '..', 'runbooks');

describe('JFrog runbook milestones', () => {
  it('has four expect blocks each paired with a bound say', async () => {
    // Milestones (in step order): Access Tokens page, Inspector URL field
    // pre-seeded, OAuth callback returns to Inspector, tools list rendered.
    // The Step 4 "login form visible" expect was removed once startDemo
    // started clearing browser storage on every run — the form is always
    // rendered at that point, so the probe (and its skip-if-authenticated
    // branch) became dead weight.
    const raw = await readFile(join(RUNBOOKS_DIR, 'example-jfrog-wingman-onboard.md'), 'utf8');
    const rb = parseRunbook(raw);
    const expects = rb.steps.flatMap(s => s.blocks.filter(b => b.kind === 'expect'));
    const boundSays = rb.steps.flatMap(s => s.blocks.filter(b => b.kind === 'say' && b.boundToExpect));
    expect(expects.length).toBe(4);
    expect(boundSays.length).toBe(4);
  });
});
