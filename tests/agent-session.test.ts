import { describe, it, expect } from 'vitest';
import { parseRunbook } from '../src/main/runbook/parser';
import { renderPreamble, renderResolvedRunbook } from '../src/main/agent/prompts';

const SAMPLE = `---
id: x
title: T
surface: browser
variables:
  who: "World"
---

## Step 1 — Hi
Say hello.

\`\`\`say
Hi {{who}}.
\`\`\`
`;

describe('prompt rendering', () => {
  it('renders preamble counting say blocks', () => {
    const r = parseRunbook(SAMPLE);
    const p = renderPreamble(r);
    expect(p).toContain('1 say blocks');
  });

  it('renders resolved runbook with substituted variables', () => {
    const r = parseRunbook(SAMPLE);
    const out = renderResolvedRunbook(r);
    expect(out).toContain('Hi World.');
    expect(out).toContain('## Step 1 — Hi');
  });
});
