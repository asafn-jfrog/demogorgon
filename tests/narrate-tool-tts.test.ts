import { describe, it, expect, vi } from 'vitest';
import { narrateTools } from '../src/main/mcp/tools/narrate';
import type { ToolContext } from '../src/main/mcp/context';
import { CHANNELS } from '../src/shared/ipc-contracts';

function makeCtx(overrides: Partial<ToolContext> = {}): ToolContext {
  const ttsSpeak = vi.fn();
  const sendToNarration = vi.fn();
  const sendToController = vi.fn();
  return {
    performer: {} as any,
    stateMachine: {} as any,
    browser: {} as any,
    terminal: {} as any,
    screen: { snapshot: vi.fn(), expect: vi.fn() } as any,
    sendToController,
    sendToViewport: vi.fn(),
    sendToNarration,
    switchSurface: vi.fn(),
    CHANNELS: CHANNELS as unknown as Record<string, string>,
    sleep: () => Promise.resolve(),
    tts: { speak: ttsSpeak, pause: vi.fn(), resume: vi.fn(), stop: vi.fn(), disable: vi.fn(), warmup: vi.fn() } as any,
    nextUtteranceId: (() => { let n = 0; return () => ++n; })(),
    ...overrides,
  };
}

describe('narrate tool — TTS integration', () => {
  it('narrate emits NarrationCaption and tts.speak with the same id', async () => {
    const ctx = makeCtx();
    const [narrate] = narrateTools(ctx);
    await narrate!.handler({ text: 'hello world' });

    expect(ctx.sendToNarration).toHaveBeenCalledWith(
      CHANNELS.NarrationCaption,
      { text: 'hello world', verbatim: false },
    );
    expect((ctx.tts.speak as any)).toHaveBeenCalledWith(1, 'hello world');
  });

  it('narrate_verbatim emits caption with verbatim=true and tts.speak', async () => {
    const ctx = makeCtx();
    const tools = narrateTools(ctx);
    const verbatim = tools.find(t => t.name === 'narrate_verbatim')!;
    await verbatim.handler({ text: 'scripted line' });

    expect(ctx.sendToNarration).toHaveBeenCalledWith(
      CHANNELS.NarrationCaption,
      { text: 'scripted line', verbatim: true },
    );
    expect((ctx.tts.speak as any)).toHaveBeenCalledWith(1, 'scripted line');
  });
});
