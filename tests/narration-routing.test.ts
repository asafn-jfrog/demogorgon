import { describe, it, expect, vi } from 'vitest';
import { narrateTools } from '../src/main/mcp/tools/narrate';
import type { ToolContext } from '../src/main/mcp/context';

function makeCtx() {
  const sendToController = vi.fn();
  const sendToViewport = vi.fn();
  const sendToNarration = vi.fn();
  const ctx = {
    performer: {},
    stateMachine: {},
    browser: {},
    terminal: {},
    sendToController,
    sendToViewport,
    sendToNarration,
    switchSurface: () => { /* noop */ },
    CHANNELS: {
      NarrationCaption: 'narration:caption',
      SystemEvent: 'controller:system-event',
    },
    sleep: async () => { /* noop */ },
    tts: { speak: () => {}, pause: () => {}, resume: () => {}, stop: () => {}, disable: () => {}, warmup: () => {} },
    nextUtteranceId: () => 1,
  } as unknown as ToolContext;
  return { ctx, sendToController, sendToViewport, sendToNarration };
}

describe('narrate tools', () => {
  it('dispatches narrate via sendToNarration on the NarrationCaption channel', async () => {
    const { ctx, sendToViewport, sendToNarration } = makeCtx();
    const tools = narrateTools(ctx);
    const narrate = tools.find(t => t.name === 'narrate');
    if (!narrate) throw new Error('narrate tool not registered');

    await narrate.handler({ text: 'hello' });

    expect(sendToNarration).toHaveBeenCalledWith('narration:caption', { text: 'hello', verbatim: false });
    expect(sendToViewport).not.toHaveBeenCalled();
  });

  it('dispatches narrate_verbatim via sendToNarration with verbatim=true', async () => {
    const { ctx, sendToViewport, sendToNarration } = makeCtx();
    const tools = narrateTools(ctx);
    const verbatim = tools.find(t => t.name === 'narrate_verbatim');
    if (!verbatim) throw new Error('narrate_verbatim tool not registered');

    await verbatim.handler({ text: 'world' });

    expect(sendToNarration).toHaveBeenCalledWith('narration:caption', { text: 'world', verbatim: true });
    expect(sendToViewport).not.toHaveBeenCalled();
  });

  it('still posts a controller SystemEvent for each narration', async () => {
    const { ctx, sendToController } = makeCtx();
    const tools = narrateTools(ctx);
    const narrate = tools.find(t => t.name === 'narrate');
    if (!narrate) throw new Error('narrate tool not registered');

    await narrate.handler({ text: 'event log entry' });

    expect(sendToController).toHaveBeenCalled();
    const [channel, payload] = sendToController.mock.calls[0]!;
    expect(channel).toBe('controller:system-event');
    expect((payload as { text: string }).text).toContain('narrate(');
  });
});
