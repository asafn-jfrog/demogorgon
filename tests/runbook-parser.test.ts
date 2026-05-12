import { describe, it, expect } from 'vitest';
import { parseRunbook } from '../src/main/runbook/parser';

const SAMPLE = `---
id: auth-flow
title: Signup
surface: browser
start_url: https://example.com
variables:
  email: "user@example.com"
  org: "Acme"
---

## Step 1 — Land
Open the homepage.

\`\`\`say
Welcome to {{org}}.
\`\`\`

## Step 2 — Submit
Type {{email}}.

\`\`\`say
Watch this.
\`\`\`

Submit the form.

\`\`\`say
Done.
\`\`\`
`;

describe('parseRunbook', () => {
  it('parses frontmatter', () => {
    const r = parseRunbook(SAMPLE);
    expect(r.frontmatter.id).toBe('auth-flow');
    expect(r.frontmatter.surface).toBe('browser');
    expect(r.frontmatter.start_url).toBe('https://example.com');
  });

  it('splits into two steps', () => {
    const r = parseRunbook(SAMPLE);
    expect(r.steps).toHaveLength(2);
    expect(r.steps[0]!.title).toBe('Land');
    expect(r.steps[1]!.title).toBe('Submit');
  });

  it('separates instruction and say blocks in order', () => {
    const r = parseRunbook(SAMPLE);
    const s1 = r.steps[0]!.blocks;
    expect(s1[0]).toMatchObject({ kind: 'instruction' });
    expect(s1[1]).toMatchObject({ kind: 'say' });
    const s2 = r.steps[1]!.blocks;
    expect(s2.map(b => b.kind)).toEqual(['instruction', 'say', 'instruction', 'say']);
  });

  it('substitutes variables in say blocks', () => {
    const r = parseRunbook(SAMPLE);
    const sayBlocks = r.steps.flatMap(s => s.blocks).filter(b => b.kind === 'say') as Array<{ kind: 'say'; text: string }>;
    expect(sayBlocks[0]!.text).toContain('Acme');
    expect(sayBlocks[0]!.text).not.toContain('{{org}}');
  });

  it('substitutes variables in instruction blocks', () => {
    const r = parseRunbook(SAMPLE);
    const step2first = r.steps[1]!.blocks[0]!;
    if (step2first.kind !== 'instruction') throw new Error('expected instruction block');
    expect(step2first.text).toContain('user@example.com');
  });

  it('applies overrides on top of frontmatter variables', () => {
    const r = parseRunbook(SAMPLE, { email: 'override@x.com' });
    expect(r.resolvedVariables.email).toBe('override@x.com');
    const step2first = r.steps[1]!.blocks[0]!;
    if (step2first.kind !== 'instruction') throw new Error('expected instruction block');
    expect(step2first.text).toContain('override@x.com');
  });

  it('preserves unknown variables verbatim as {{name}}', () => {
    const src = `---
id: x
title: T
surface: browser
---

## Step 1 — Hi
Hello {{missing}}.
`;
    const r = parseRunbook(src);
    const first = r.steps[0]!.blocks[0]!;
    if (first.kind !== 'instruction') throw new Error('expected instruction block');
    expect(first.text).toContain('{{missing}}');
  });

  it('handles a step with no say blocks (pure instruction)', () => {
    const src = `---
id: x
title: T
surface: terminal
---

## Step 1 — Pure
Run a command. No verbatim narration here.
`;
    const r = parseRunbook(src);
    expect(r.steps).toHaveLength(1);
    expect(r.steps[0]!.blocks).toHaveLength(1);
    expect(r.steps[0]!.blocks[0]!.kind).toBe('instruction');
  });

  it('rejects malformed frontmatter (missing id)', () => {
    const src = `---
title: T
surface: browser
---

## Step 1 — Hi
Hello.
`;
    expect(() => parseRunbook(src)).toThrow();
  });
});
