import { describe, it, expect, vi } from 'vitest';
import { expectScreenTool } from '../src/main/mcp/tools/expect-screen';
import type { ToolContext } from '../src/main/mcp/context';
import { CHANNELS } from '../src/shared/ipc-contracts';

function makeCtx(screenExpect: (spec: any) => Promise<any>): ToolContext {
  return {
    performer: {} as any,
    stateMachine: {} as any,
    browser: {} as any,
    terminal: {} as any,
    screen: { snapshot: vi.fn(), expect: screenExpect } as any,
    sendToController: vi.fn(),
    sendToViewport: vi.fn(),
    sendToNarration: vi.fn(),
    switchSurface: vi.fn(),
    CHANNELS: CHANNELS as unknown as Record<string, string>,
    sleep: () => Promise.resolve(),
    tts: { speak: vi.fn(), pause: vi.fn(), resume: vi.fn(), stop: vi.fn(), disable: vi.fn(), warmup: vi.fn() } as any,
    nextUtteranceId: (() => { let n = 0; return () => ++n; })(),
  };
}

describe('expect_screen tool', () => {
  it('on match: fires caption + tts atomically and returns ok with screen', async () => {
    const screen = { surface: 'browser', at: 1, browser: { url: 'x', title: '', visible_text: '', interactive: [] } };
    const ctx = makeCtx(async () => ({ ok: true, screen }));
    const tool = expectScreenTool(ctx);

    const r = await tool.handler({ selector: '#go', say: 'hello world' });

    expect(ctx.sendToNarration).toHaveBeenCalledWith(
      CHANNELS.NarrationCaption,
      { text: 'hello world', verbatim: true },
    );
    expect((ctx.tts.speak as any)).toHaveBeenCalledWith(1, 'hello world');
    expect(r).toMatchObject({ ok: true, screen });
  });

  it('on timeout (narrate_recovery default): no dispatch, returns ok:false', async () => {
    const screen = { surface: 'browser', at: 1 };
    const ctx = makeCtx(async () => ({ ok: false, screen }));
    const tool = expectScreenTool(ctx);

    const r = await tool.handler({ selector: '#go', say: 'unused' });

    expect(ctx.sendToNarration).not.toHaveBeenCalled();
    expect((ctx.tts.speak as any)).not.toHaveBeenCalled();
    expect(r).toMatchObject({ ok: false, reason: 'timeout', screen });
    expect((r as any).skipped).toBeUndefined();
    expect((r as any).fail_step).toBeUndefined();
  });

  it('on timeout with skip_say: returns ok:false with skipped:true', async () => {
    const screen = { surface: 'browser', at: 1 };
    const ctx = makeCtx(async () => ({ ok: false, screen }));
    const tool = expectScreenTool(ctx);

    const r = await tool.handler({ selector: '#go', say: 'unused', on_timeout: 'skip_say' });

    expect(ctx.sendToNarration).not.toHaveBeenCalled();
    expect(r).toMatchObject({ ok: false, reason: 'timeout', skipped: true, screen });
  });

  it('on timeout with fail_step: returns ok:false with fail_step:true', async () => {
    const screen = { surface: 'terminal', at: 1 };
    const ctx = makeCtx(async () => ({ ok: false, screen }));
    const tool = expectScreenTool(ctx);

    const r = await tool.handler({ terminal_pattern: 'NEVER', say: 'unused', on_timeout: 'fail_step' });

    expect(r).toMatchObject({ ok: false, reason: 'timeout', fail_step: true, screen });
  });

  it('rejects input with no expectation fields', async () => {
    const ctx = makeCtx(async () => ({ ok: true, screen: {} }));
    const tool = expectScreenTool(ctx);
    await expect(
      tool.inputSchema.parseAsync({ say: 'x' }),
    ).rejects.toThrow();
  });
});
