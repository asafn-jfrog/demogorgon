import { describe, it, expect, vi } from 'vitest';
import { TtsService } from '../src/main/tts/service';

describe('TtsService queue depth', () => {
  it('caps queue + in-flight at 2 — third utterance drops the oldest pending', async () => {
    // Use an engine that NEVER resolves so utterances accumulate.
    const engine = {
      synthesize: (_t: string, signal: AbortSignal) =>
        new Promise<{ samples: Float32Array; sampleRate: number }>((_, reject) => {
          signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
        }),
    };
    const sendToController = vi.fn();
    const sendToNarration = vi.fn();
    const svc = new TtsService({
      engine: engine as any,
      sendToNarration,
      sendToController,
    });

    svc.speak(1, 'a'); // becomes in-flight
    svc.speak(2, 'b'); // pending
    svc.speak(3, 'c'); // should drop id=2

    // The "dropped utterance" log message is emitted via sendToController.
    expect(sendToController).toHaveBeenCalledWith(
      'controller:system-event',
      expect.objectContaining({ text: expect.stringContaining('dropped utterance 2') }),
    );
  });
});
