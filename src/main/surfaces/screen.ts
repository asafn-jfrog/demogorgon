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
  private pollIntervalMs: number;

  constructor(opts: ScreenServiceOptions) {
    this.captureBrowserSnapshot = opts.captureBrowserSnapshot;
    this.captureTerminalSnapshot = opts.captureTerminalSnapshot;
    this.getCurrentSurface = opts.getCurrentSurface;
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
      if (this.matches(spec, lastSnapshot)) return { ok: true, screen: lastSnapshot };
      if (Date.now() > deadline) return { ok: false, screen: lastSnapshot };
      await new Promise(r => setTimeout(r, this.pollIntervalMs));
      lastSnapshot = await this.snapshot();
    }
  }

  private matches(spec: ExpectSpec, snap: ScreenSnapshot): boolean {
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
      const has = b.interactive.some(i => i.selector === spec.selector);
      if (!has) return false;
    }
    if (!spec.url_includes && !spec.text && !spec.selector) return false;
    return true;
  }
}
