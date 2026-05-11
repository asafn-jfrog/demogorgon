import { describe, it, expect } from 'vitest';
import { Performer, type BrowserLike } from '../src/main/performer/performer';

interface BrowserStub extends BrowserLike {
  typed: string[];
  moves: Array<[number, number]>;
  clicks: number;
}

function makeBrowserStub(): BrowserStub {
  const typed: string[] = [];
  const moves: Array<[number, number]> = [];
  let clicks = 0;
  return {
    typed,
    moves,
    get clicks() { return clicks; },
    async resolveTarget() { return { x: 100, y: 100 }; },
    async injectCursorOverlay() {},
    async moveCursorTo(x, y) { moves.push([x, y]); },
    async dispatchClickAt() { clicks++; },
    async focus() {},
    async typeChar(c) { typed.push(c); },
  };
}

describe('Performer', () => {
  it('paces typing one char at a time', async () => {
    const browser = makeBrowserStub();
    const p = new Performer({ browser, charDelayMs: 0, cursorDurationMs: 0 });
    await p.browserType('input', 'hi');
    expect(browser.typed).toEqual(['h', 'i']);
  });

  it('tweens cursor before click', async () => {
    const browser = makeBrowserStub();
    const p = new Performer({ browser, charDelayMs: 0, cursorDurationMs: 30 });
    await p.browserClick({ selector: 'button' });
    expect(browser.moves.length).toBeGreaterThan(1);
    const last = browser.moves[browser.moves.length - 1]!;
    expect(last).toEqual([100, 100]);
    expect(browser.clicks).toBe(1);
  });

  it('halts typing when paused', async () => {
    const browser = makeBrowserStub();
    const p = new Performer({ browser, charDelayMs: 5, cursorDurationMs: 0 });
    setTimeout(() => p.pause(), 8);
    const result = await p.browserType('input', 'abcdefghij');
    expect(result.aborted).toBe(true);
    expect(browser.typed.length).toBeLessThan(10);
  });

  it('does not dispatch click when tween is aborted', async () => {
    const browser = makeBrowserStub();
    const p = new Performer({ browser, charDelayMs: 0, cursorDurationMs: 100 });
    setTimeout(() => p.pause(), 10);
    const result = await p.browserClick({ selector: 'button' });
    expect(result.aborted).toBe(true);
    expect(browser.clicks).toBe(0);
  });

  it('resume() creates a fresh signal so subsequent operations succeed', async () => {
    const browser = makeBrowserStub();
    const p = new Performer({ browser, charDelayMs: 0, cursorDurationMs: 0 });
    p.pause();
    expect(p.isPaused()).toBe(true);
    p.resume();
    expect(p.isPaused()).toBe(false);
    await p.browserType('input', 'ok');
    expect(browser.typed).toEqual(['o', 'k']);
  });
});
