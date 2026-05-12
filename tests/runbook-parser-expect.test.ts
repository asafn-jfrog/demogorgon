import { describe, it, expect } from 'vitest';
import { parseRunbook } from '../src/main/runbook/parser';

const BOUND = `---
id: t
title: T
surface: browser
---

## Step 1 — One
\`\`\`expect
selector: 'button#go'
timeout_ms: 5000
\`\`\`

\`\`\`say
Welcome.
\`\`\`

Click the button.
`;

const ORPHAN = `---
id: t
title: T
surface: browser
---

## Step 1 — Orphan
\`\`\`expect
selector: 'button#go'
\`\`\`

Click first.

\`\`\`say
Now this fires un-bound.
\`\`\`
`;

const LEGACY = `---
id: t
title: T
surface: browser
---

## Step 1 — Legacy
\`\`\`say
No expect here.
\`\`\`

Do the thing.
`;

describe('parseRunbook — expect blocks', () => {
  it('binds a say immediately following an expect', () => {
    const r = parseRunbook(BOUND);
    const blocks = r.steps[0]!.blocks;
    expect(blocks[0]).toMatchObject({ kind: 'expect' });
    expect((blocks[0] as { spec: { selector: string } }).spec.selector).toBe('button#go');
    expect((blocks[0] as { spec: { timeout_ms: number } }).spec.timeout_ms).toBe(5000);
    expect(blocks[1]).toMatchObject({ kind: 'say', boundToExpect: true });
  });

  it('does not bind a say when an instruction sits between expect and say', () => {
    const r = parseRunbook(ORPHAN);
    const blocks = r.steps[0]!.blocks;
    const sayBlock = blocks.find(b => b.kind === 'say')!;
    expect(sayBlock).toMatchObject({ kind: 'say', boundToExpect: false });
  });

  it('legacy runbook (no expect blocks) parses with boundToExpect=false on all says', () => {
    const r = parseRunbook(LEGACY);
    const sayBlock = r.steps[0]!.blocks.find(b => b.kind === 'say')!;
    expect(sayBlock).toMatchObject({ kind: 'say', boundToExpect: false });
  });
});
