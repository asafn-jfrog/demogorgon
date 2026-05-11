import { describe, it, expect, vi } from 'vitest';
import { TtsService } from '../src/main/tts/service';
import { FakeTtsEngine } from '../src/main/tts/fake-engine';
import { narrateTools } from '../src/main/mcp/tools/narrate';
import { CHANNELS } from '../src/shared/ipc-contracts';

describe('TTS fallback — narrate still works when engine fails on init', () => {
  it('caption is sent, audio is not, and one warn appears', async () => {
    const sendToNarration = vi.fn();
    const sendToController = vi.fn();
    const svc = new TtsService({
      engine: new FakeTtsEngine({ throwOnFirstSynthesize: true }),
      sendToNarration,
      sendToController,
    });
    let n = 0;
    const ctx: any = {
      sendToNarration,
      sendToController,
      sendToViewport: vi.fn(),
      switchSurface: vi.fn(),
      CHANNELS,
      sleep: () => Promise.resolve(),
      tts: svc,
      nextUtteranceId: () => ++n,
      performer: {}, stateMachine: {}, browser: {}, terminal: {},
    };
    const [narrate] = narrateTools(ctx);
    await narrate!.handler({ text: 'one' });
    await narrate!.handler({ text: 'two' });
    await new Promise(r => setTimeout(r, 20));

    const captionCalls = sendToNarration.mock.calls.filter(
      ([ch]) => ch === CHANNELS.NarrationCaption,
    );
    const audioCalls = sendToNarration.mock.calls.filter(
      ([ch]) => ch === CHANNELS.NarrationAudio,
    );
    expect(captionCalls).toHaveLength(2);
    expect(audioCalls).toHaveLength(0);

    const warns = sendToController.mock.calls.filter(
      ([_, p]: any[]) => typeof p?.text === 'string' && p.text.includes('TTS disabled'),
    );
    expect(warns).toHaveLength(1);
  });
});
