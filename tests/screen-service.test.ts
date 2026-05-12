import { describe, it, expect, vi } from 'vitest';
import { ScreenService } from '../src/main/surfaces/screen';
import type { ScreenSnapshotBrowser, ScreenSnapshotTerminal } from '../src/shared/types';

function makeBrowserSource(state: { url?: string; visible_text?: string; selector_present?: string }) {
  const snap: ScreenSnapshotBrowser = {
    url: state.url ?? 'about:blank',
    title: 't',
    visible_text: state.visible_text ?? '',
    interactive: state.selector_present
      ? [{ role: 'button', label: 'go', selector: state.selector_present }]
      : [],
  };
  return {
    captureBrowserSnapshot: vi.fn().mockResolvedValue(snap),
    matchesSelector: (sel: string) => snap.interactive.some(i => i.selector === sel),
  };
}

function makeTerminalSource(initialTail: string) {
  let tail = initialTail;
  const snap = (): ScreenSnapshotTerminal => ({
    cols: 80, rows: 24, cursor: { row: 0, col: 0 }, tail, last_line: tail.split('\n').pop() ?? '',
  });
  return {
    captureTerminalSnapshot: vi.fn(() => snap()),
    push: (s: string) => { tail = (tail + '\n' + s).split('\n').slice(-40).join('\n'); },
  };
}

describe('ScreenService.snapshot', () => {
  it('returns the current surface snapshot only', async () => {
    const browser = makeBrowserSource({ url: 'https://x/y', visible_text: 'hi' });
    const terminal = makeTerminalSource('');
    const svc = new ScreenService({
      captureBrowserSnapshot: () => browser.captureBrowserSnapshot(),
      captureTerminalSnapshot: () => terminal.captureTerminalSnapshot(),
      getCurrentSurface: () => 'browser',
      pollIntervalMs: 5,
    });
    const snap = await svc.snapshot();
    expect(snap.surface).toBe('browser');
    expect(snap.browser?.url).toBe('https://x/y');
    expect(snap.terminal).toBeUndefined();
  });
});

describe('ScreenService.expect', () => {
  it('resolves ok when selector appears within timeout', async () => {
    let present = false;
    const svc = new ScreenService({
      captureBrowserSnapshot: async () => ({
        url: 'about:blank', title: '', visible_text: '',
        interactive: present ? [{ role: 'button', label: 'g', selector: '#go' }] : [],
      }),
      captureTerminalSnapshot: () => null,
      getCurrentSurface: () => 'browser',
      pollIntervalMs: 5,
    });
    setTimeout(() => { present = true; }, 20);
    const r = await svc.expect({ selector: '#go', timeout_ms: 200 });
    expect(r.ok).toBe(true);
    expect(r.screen.surface).toBe('browser');
  });

  it('matches by text against visible_text', async () => {
    let text = '';
    const svc = new ScreenService({
      captureBrowserSnapshot: async () => ({
        url: 'about:blank', title: '', visible_text: text, interactive: [],
      }),
      captureTerminalSnapshot: () => null,
      getCurrentSurface: () => 'browser',
      pollIntervalMs: 5,
    });
    setTimeout(() => { text = 'Connected to server'; }, 15);
    const r = await svc.expect({ text: 'connected', timeout_ms: 200 });
    expect(r.ok).toBe(true);
  });

  it('matches by url_includes', async () => {
    let url = 'https://login.example.com/';
    const svc = new ScreenService({
      captureBrowserSnapshot: async () => ({
        url, title: '', visible_text: '', interactive: [],
      }),
      captureTerminalSnapshot: () => null,
      getCurrentSurface: () => 'browser',
      pollIntervalMs: 5,
    });
    setTimeout(() => { url = 'https://app.example.com/inbox'; }, 15);
    const r = await svc.expect({ url_includes: '/inbox', timeout_ms: 200 });
    expect(r.ok).toBe(true);
  });

  it('matches by terminal_pattern against tail', async () => {
    let tail = 'starting';
    const svc = new ScreenService({
      captureBrowserSnapshot: async () => null,
      captureTerminalSnapshot: () => ({
        cols: 80, rows: 24, cursor: { row: 0, col: 0 },
        tail, last_line: tail.split('\n').pop() ?? '',
      }),
      getCurrentSurface: () => 'terminal',
      pollIntervalMs: 5,
    });
    setTimeout(() => { tail = 'starting\nINSPECTOR_READY'; }, 15);
    const r = await svc.expect({ terminal_pattern: 'INSPECTOR_READY', timeout_ms: 200 });
    expect(r.ok).toBe(true);
  });

  it('returns ok=false on timeout', async () => {
    const svc = new ScreenService({
      captureBrowserSnapshot: async () => ({
        url: 'about:blank', title: '', visible_text: '', interactive: [],
      }),
      captureTerminalSnapshot: () => null,
      getCurrentSurface: () => 'browser',
      pollIntervalMs: 5,
    });
    const r = await svc.expect({ selector: '#never', timeout_ms: 30 });
    expect(r.ok).toBe(false);
    expect(r.screen.surface).toBe('browser');
  });
});
