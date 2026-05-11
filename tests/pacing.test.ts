import { describe, it, expect } from 'vitest';
import { typeWithPacing, sleep } from '../src/main/performer/pacing';

describe('typeWithPacing', () => {
  it('emits each character via callback', async () => {
    const chars: string[] = [];
    await typeWithPacing('abc', { delayMs: 0, onChar: c => { chars.push(c); } });
    expect(chars).toEqual(['a', 'b', 'c']);
  });

  it('respects AbortSignal mid-stream', async () => {
    const ctrl = new AbortController();
    const chars: string[] = [];
    const promise = typeWithPacing('abcdef', {
      delayMs: 5,
      signal: ctrl.signal,
      onChar: c => {
        chars.push(c);
        if (chars.length === 2) ctrl.abort();
      },
    });
    const result = await promise;
    expect(chars.length).toBeLessThan(6);
    expect(result.aborted).toBe(true);
    expect(result.typedCount).toBe(chars.length);
  });

  it('delays between characters when delayMs > 0', async () => {
    const start = Date.now();
    await typeWithPacing('abcd', { delayMs: 20, onChar: () => {} });
    const elapsed = Date.now() - start;
    expect(elapsed).toBeGreaterThanOrEqual(60);
  });
});

describe('sleep', () => {
  it('resolves after the given ms', async () => {
    const start = Date.now();
    await sleep(30);
    expect(Date.now() - start).toBeGreaterThanOrEqual(20);
  });

  it('rejects when aborted', async () => {
    const ctrl = new AbortController();
    setTimeout(() => ctrl.abort(), 5);
    await expect(sleep(500, ctrl.signal)).rejects.toThrow(/aborted/i);
  });
});
