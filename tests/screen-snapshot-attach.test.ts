import { describe, it, expect, vi } from 'vitest';
import { browserTools } from '../src/main/mcp/tools/browser';
import { terminalTools } from '../src/main/mcp/tools/terminal';
import { surfaceTool } from '../src/main/mcp/tools/surface';
import type { ToolContext } from '../src/main/mcp/context';
import { CHANNELS } from '../src/shared/ipc-contracts';

const FAKE_SNAP = { surface: 'browser', at: 1, browser: { url: 'u', title: '', visible_text: '', interactive: [] } };

function makeCtx(): ToolContext {
  const performer = {
    browserClick: vi.fn().mockResolvedValue({ aborted: false }),
    browserType: vi.fn().mockResolvedValue({ aborted: false }),
    terminalType: vi.fn().mockResolvedValue({ aborted: false }),
  } as any;
  const browser = {
    goto: vi.fn().mockResolvedValue(undefined),
    injectCursorOverlay: vi.fn().mockResolvedValue(undefined),
    waitFor: vi.fn().mockResolvedValue(undefined),
    screenshot: vi.fn().mockResolvedValue(Buffer.from([1, 2, 3])),
    getWebContents: () => ({ executeJavaScript: vi.fn().mockResolvedValue('val') }) as any,
  } as any;
  const terminal = {
    write: vi.fn(),
    addSink: vi.fn(() => () => {}),
  } as any;
  return {
    performer, stateMachine: {} as any, browser, terminal,
    screen: { snapshot: vi.fn().mockResolvedValue(FAKE_SNAP), expect: vi.fn() } as any,
    sendToController: vi.fn(),
    sendToViewport: vi.fn(),
    sendToNarration: vi.fn(),
    switchSurface: vi.fn(),
    CHANNELS: CHANNELS as unknown as Record<string, string>,
    sleep: () => Promise.resolve(),
    tts: { speak: vi.fn(), pause: vi.fn(), resume: vi.fn(), stop: vi.fn(), disable: vi.fn(), warmup: vi.fn() } as any,
    nextUtteranceId: () => 1,
  };
}

describe('viewport-affecting tools attach a screen snapshot', () => {
  it('browser_goto, browser_click, browser_type, browser_wait, browser_screenshot, browser_eval', async () => {
    const ctx = makeCtx();
    const tools = browserTools(ctx);
    const byName = Object.fromEntries(tools.map(t => [t.name, t]));

    const r1 = await byName['browser_goto']!.handler({ url: 'https://x/' });
    const r2 = await byName['browser_click']!.handler({ selector: '#b' });
    const r3 = await byName['browser_type']!.handler({ selector: '#i', text: 'hi' });
    const r4 = await byName['browser_wait']!.handler({ selector: '#b', timeout_ms: 1000 });
    const r5 = await byName['browser_screenshot']!.handler({});
    const r6 = await byName['browser_eval']!.handler({ js: '1' });

    for (const r of [r1, r2, r3, r4, r5, r6]) {
      expect((r as any).screen).toEqual(FAKE_SNAP);
    }
  });

  it('switch_surface attaches a snapshot', async () => {
    const ctx = makeCtx();
    const tool = surfaceTool(ctx);
    const r = await tool.handler({ surface: 'browser' });
    expect((r as any).screen).toEqual(FAKE_SNAP);
  });

  it('terminal_type and terminal_send_keys (no wait) attach a snapshot', async () => {
    const ctx = makeCtx();
    const tools = terminalTools(ctx);
    const byName = Object.fromEntries(tools.map(t => [t.name, t]));

    const r1 = await byName['terminal_type']!.handler({ text: 'ls', with_enter: false });
    const r2 = await byName['terminal_send_keys']!.handler({ keys: 'x' });

    for (const r of [r1, r2]) {
      expect((r as any).screen).toEqual(FAKE_SNAP);
    }
  });
});
