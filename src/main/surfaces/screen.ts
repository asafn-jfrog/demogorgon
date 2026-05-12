import type {
  ExpectSpec,
  ScreenSnapshot,
  ScreenSnapshotBrowser,
  ScreenSnapshotTerminal,
  Surface,
} from '../../shared/types';

export interface ScreenServiceOptions {
  captureBrowserSnapshot: () => Promise<ScreenSnapshotBrowser | null>;
  captureTerminalSnapshot: () => ScreenSnapshotTerminal | null;
  getCurrentSurface: () => Surface;
  /**
   * Live DOM existence probe for a CSS selector. Used by expect() to bypass
   * the snapshot's interactive[] heuristic (20-cap, visibility filter,
   * element-type whitelist) which produces false negatives for selectors
   * that nonetheless resolve via document.querySelector.
   */
  browserSelectorExists?: (selector: string) => Promise<boolean>;
  pollIntervalMs?: number;
}

export interface ExpectResult {
  ok: boolean;
  screen: ScreenSnapshot;
}

export class ScreenService {
  private captureBrowserSnapshot: ScreenServiceOptions['captureBrowserSnapshot'];
  private captureTerminalSnapshot: ScreenServiceOptions['captureTerminalSnapshot'];
  private getCurrentSurface: ScreenServiceOptions['getCurrentSurface'];
  private browserSelectorExists?: ScreenServiceOptions['browserSelectorExists'];
  private pollIntervalMs: number;

  constructor(opts: ScreenServiceOptions) {
    this.captureBrowserSnapshot = opts.captureBrowserSnapshot;
    this.captureTerminalSnapshot = opts.captureTerminalSnapshot;
    this.getCurrentSurface = opts.getCurrentSurface;
    this.browserSelectorExists = opts.browserSelectorExists;
    this.pollIntervalMs = opts.pollIntervalMs ?? 150;
  }

  async snapshot(): Promise<ScreenSnapshot> {
    const surface = this.getCurrentSurface();
    const at = Date.now();
    if (surface === 'browser') {
      const browser = await this.captureBrowserSnapshot();
      return browser ? { surface, at, browser } : { surface, at };
    }
    const terminal = this.captureTerminalSnapshot();
    return terminal ? { surface, at, terminal } : { surface, at };
  }

  async expect(spec: ExpectSpec): Promise<ExpectResult> {
    const timeout = spec.timeout_ms ?? 8000;
    const deadline = Date.now() + timeout;
    let lastSnapshot: ScreenSnapshot = await this.snapshot();
    while (true) {
      if (await this.matches(spec, lastSnapshot)) return { ok: true, screen: lastSnapshot };
      if (Date.now() > deadline) return { ok: false, screen: lastSnapshot };
      await new Promise(r => setTimeout(r, this.pollIntervalMs));
      lastSnapshot = await this.snapshot();
    }
  }

  private async matches(spec: ExpectSpec, snap: ScreenSnapshot): Promise<boolean> {
    if (spec.terminal_pattern) {
      const tail = snap.terminal?.tail ?? '';
      if (new RegExp(spec.terminal_pattern).test(tail)) return true;
      return false;
    }
    const b = snap.browser;
    if (!b) return false;
    if (spec.url_includes && !b.url.includes(spec.url_includes)) return false;
    if (spec.text) {
      if (!b.visible_text.toLowerCase().includes(spec.text.toLowerCase())) return false;
    }
    if (spec.selector) {
      // Prefer the live DOM probe — interactive[] is built from a snapshot
      // that caps at 20 elements, skips off-screen ones, and only enumerates
      // button/a/input/select/role=button/role=link. Selectors that resolve
      // via document.querySelector but fall outside those filters would
      // false-timeout on the snapshot-only check.
      if (this.browserSelectorExists) {
        const live = await this.browserSelectorExists(spec.selector);
        if (!live) return false;
      } else {
        const has = b.interactive.some(i => i.selector === spec.selector);
        if (!has) return false;
      }
    }
    if (!spec.url_includes && !spec.text && !spec.selector) return false;
    return true;
  }
}
