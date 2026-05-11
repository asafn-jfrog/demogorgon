import { describe, it, expect } from 'vitest';
import { ChatSendSchema, NarrateEventSchema, StateUpdateSchema } from '@shared/ipc-contracts';

describe('ipc-contracts', () => {
  it('accepts a valid chat:send payload', () => {
    const ok = ChatSendSchema.safeParse({ text: 'hello' });
    expect(ok.success).toBe(true);
  });

  it('rejects an empty chat:send payload', () => {
    const bad = ChatSendSchema.safeParse({ text: '' });
    expect(bad.success).toBe(false);
  });

  it('accepts a narration event with verbatim flag', () => {
    const ok = NarrateEventSchema.safeParse({ text: 'hi', verbatim: true });
    expect(ok.success).toBe(true);
  });

  it('accepts a state update with all known states', () => {
    for (const status of ['idle', 'starting', 'running', 'paused', 'stopped', 'done', 'errored'] as const) {
      const ok = StateUpdateSchema.safeParse({ status });
      expect(ok.success).toBe(true);
    }
  });
});
