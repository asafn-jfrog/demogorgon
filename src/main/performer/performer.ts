import { typeWithPacing, tweenCursor, type TypePacingResult } from './pacing';

export interface BrowserLike {
  resolveTarget(target: { selector?: string; text?: string } | { visibleText: string } | { selector: string }): Promise<{ x: number; y: number }>;
  injectCursorOverlay(): Promise<void>;
  moveCursorTo(x: number, y: number): Promise<void>;
  dispatchClickAt(x: number, y: number): Promise<void>;
  focus(selector: string): Promise<void>;
  typeChar(char: string): Promise<void>;
}

export interface TerminalLike {
  write(chunk: string): void;
}

export interface PerformerOptions {
  browser?: BrowserLike;
  terminal?: TerminalLike;
  charDelayMs?: number;
  cursorDurationMs?: number;
}

export class Performer {
  private browser?: BrowserLike;
  private terminal?: TerminalLike;
  private charDelayMs: number;
  private cursorDurationMs: number;
  private abortController = new AbortController();
  private paused = false;
  private lastCursor = { x: 0, y: 0 };

  constructor(opts: PerformerOptions) {
    this.browser = opts.browser;
    this.terminal = opts.terminal;
    this.charDelayMs = opts.charDelayMs ?? 55;
    this.cursorDurationMs = opts.cursorDurationMs ?? 650;
  }

  get signal(): AbortSignal {
    return this.abortController.signal;
  }

  pause(): void {
    if (this.paused) return;
    this.paused = true;
    this.abortController.abort();
  }

  resume(): void {
    if (!this.paused) return;
    this.paused = false;
    this.abortController = new AbortController();
  }

  isPaused(): boolean {
    return this.paused;
  }

  async browserType(selector: string, text: string): Promise<TypePacingResult> {
    if (!this.browser) throw new Error('Performer: no browser surface configured');
    const browser = this.browser;
    await browser.focus(selector);
    return typeWithPacing(text, {
      delayMs: this.charDelayMs,
      signal: this.signal,
      onChar: c => browser.typeChar(c),
    });
  }

  async browserClick(target: { selector?: string; text?: string }): Promise<{ aborted: boolean }> {
    if (!this.browser) throw new Error('Performer: no browser surface configured');
    const browser = this.browser;
    await browser.injectCursorOverlay();
    const resolveArg = target.selector
      ? { selector: target.selector }
      : { visibleText: target.text ?? '' };
    const tgt = await browser.resolveTarget(resolveArg);
    const tween = await tweenCursor({
      fromX: this.lastCursor.x,
      fromY: this.lastCursor.y,
      toX: tgt.x,
      toY: tgt.y,
      durationMs: this.cursorDurationMs,
      signal: this.signal,
      onFrame: (x, y) => browser.moveCursorTo(x, y),
    });
    if (tween.aborted) return { aborted: true };
    this.lastCursor = tgt;
    await browser.dispatchClickAt(tgt.x, tgt.y);
    return { aborted: false };
  }

  async terminalType(text: string, withEnter: boolean): Promise<TypePacingResult> {
    if (!this.terminal) throw new Error('Performer: no terminal surface configured');
    const terminal = this.terminal;
    const result = await typeWithPacing(text, {
      delayMs: this.charDelayMs,
      signal: this.signal,
      onChar: c => terminal.write(c),
    });
    if (!result.aborted && withEnter) terminal.write('\r');
    return result;
  }
}
