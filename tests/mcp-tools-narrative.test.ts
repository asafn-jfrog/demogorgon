import { describe, it, expect, vi } from 'vitest';
import { ToolRegistry } from '../src/main/mcp/registry';
import { narrateTools } from '../src/main/mcp/tools/narrate';
import { chatPostTool } from '../src/main/mcp/tools/chat-post';
import { surfaceTool } from '../src/main/mcp/tools/surface';
import type { ToolContext } from '../src/main/mcp/context';

function makeCtx() {
  const controllerEvents: Array<[string, unknown]> = [];
  const viewportEvents: Array<[string, unknown]> = [];
  const narrationEvents: Array<[string, unknown]> = [];
  let switched: 'terminal' | 'browser' | null = null;
  const ctx: ToolContext = {
    performer: {} as any,
    stateMachine: {} as any,
    browser: {} as any,
    terminal: {} as any,
    screen: { snapshot: vi.fn(), expect: vi.fn() } as any,
    sendToController: (ch, p) => { controllerEvents.push([ch, p]); },
    sendToViewport: (ch, p) => { viewportEvents.push([ch, p]); },
    sendToNarration: (ch, p) => { narrationEvents.push([ch, p]); },
    switchSurface: s => { switched = s; },
    CHANNELS: {
      NarrationCaption: 'narration:caption',
      SystemEvent: 'controller:system-event',
      ChatAgentText: 'controller:chat:agent-text',
    },
    sleep: async () => {},
    tts: { speak: () => {}, pause: () => {}, resume: () => {}, stop: () => {}, disable: () => {}, warmup: () => {} } as any,
    nextUtteranceId: () => 1,
  };
  return { ctx, controllerEvents, viewportEvents, narrationEvents, getSwitched: () => switched };
}

describe('narrative tools', () => {
  it('narrate dispatches to narration window (verbatim=false)', async () => {
    const h = makeCtx();
    const reg = new ToolRegistry();
    for (const t of narrateTools(h.ctx)) reg.register(t);
    await reg.invoke('narrate', { text: 'hello' });
    expect(h.narrationEvents[0]?.[0]).toBe('narration:caption');
    expect(h.narrationEvents[0]?.[1]).toMatchObject({ text: 'hello', verbatim: false });
  });

  it('narrate_verbatim sets verbatim=true', async () => {
    const h = makeCtx();
    const reg = new ToolRegistry();
    for (const t of narrateTools(h.ctx)) reg.register(t);
    await reg.invoke('narrate_verbatim', { text: 'verbatim line' });
    expect(h.narrationEvents[0]?.[0]).toBe('narration:caption');
    expect(h.narrationEvents[0]?.[1]).toMatchObject({ verbatim: true });
  });

  it('chat_post sends agent text to controller', async () => {
    const h = makeCtx();
    const reg = new ToolRegistry();
    reg.register(chatPostTool(h.ctx));
    await reg.invoke('chat_post', { text: 'hi from agent' });
    expect(h.controllerEvents[0]?.[1]).toMatchObject({ text: 'hi from agent' });
  });

  it('switch_surface flips the surface', async () => {
    const h = makeCtx();
    const reg = new ToolRegistry();
    reg.register(surfaceTool(h.ctx));
    await reg.invoke('switch_surface', { surface: 'browser' });
    expect(h.getSwitched()).toBe('browser');
  });
});
