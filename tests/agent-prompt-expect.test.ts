import { describe, it, expect } from 'vitest';
import { renderPreamble, renderResolvedRunbook } from '../src/main/agent/prompts';
import type { ParsedRunbook } from '../src/main/runbook/types';

const RUNBOOK: ParsedRunbook = {
  frontmatter: { id: 't', title: 'T', surface: 'browser' },
  resolvedVariables: {},
  steps: [
    {
      index: 0,
      title: 'One',
      blocks: [
        { kind: 'expect', stepIndex: 0, spec: { selector: '#go', timeout_ms: 5000 } },
        { kind: 'say', stepIndex: 0, text: 'Welcome.', boundToExpect: true },
        { kind: 'instruction', stepIndex: 0, text: 'Click go.' },
      ],
    },
    {
      index: 1,
      title: 'Two',
      blocks: [
        { kind: 'say', stepIndex: 1, text: 'Legacy.', boundToExpect: false },
        { kind: 'instruction', stepIndex: 1, text: 'Done.' },
      ],
    },
  ],
};

describe('renderPreamble — expect_screen wiring', () => {
  it('lists expect_screen in the tool catalog', () => {
    const p = renderPreamble(RUNBOOK);
    expect(p).toMatch(/expect_screen/);
    expect(p).toMatch(/selector\?/);
    expect(p).toMatch(/terminal_pattern\?/);
    expect(p).toMatch(/on_timeout\?/);
  });

  it('contains a rule that bound say blocks must use expect_screen', () => {
    const p = renderPreamble(RUNBOOK);
    expect(p).toMatch(/bound `say` blocks?.*expect_screen/i);
  });

  it('contains the snapshot-grounded narrate rule', () => {
    const p = renderPreamble(RUNBOOK);
    expect(p).toMatch(/screen.*snapshot/i);
    expect(p).toMatch(/most recent tool/i);
  });
});

describe('renderResolvedRunbook — expect blocks', () => {
  it('emits expect fenced blocks before bound say blocks', () => {
    const r = renderResolvedRunbook(RUNBOOK);
    expect(r).toMatch(/```expect[\s\S]*selector:\s*'#go'[\s\S]*```[\s\S]*```say[\s\S]*Welcome\.[\s\S]*```/);
  });

  it('omits expect for legacy steps', () => {
    const r = renderResolvedRunbook(RUNBOOK);
    const step2 = r.split('## Step 2 — Two')[1] ?? '';
    expect(step2).not.toMatch(/```expect/);
    expect(step2).toMatch(/```say[\s\S]*Legacy\./);
  });
});
