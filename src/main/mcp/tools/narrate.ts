import { z } from 'zod';
import type { ToolContext } from '../context';
import type { ToolDefinition } from '../registry';

function truncate(s: string, n = 80): string {
  return s.length > n ? s.slice(0, n) + '…' : s;
}

export function narrateTools(ctx: ToolContext): ToolDefinition[] {
  return [
    {
      name: 'narrate',
      description: 'Show a free-form narration caption on the Narration window and log it to chat.',
      inputSchema: z.object({ text: z.string().min(1) }),
      handler: async ({ text }) => {
        const id = ctx.nextUtteranceId();
        ctx.sendToNarration(ctx.CHANNELS['NarrationCaption']!, { text, verbatim: false });
        ctx.sendToController(ctx.CHANNELS['SystemEvent']!, { text: `narrate("${truncate(text)}")`, level: 'tool' });
        ctx.tts.speak(id, text);
        return { ok: true };
      },
    },
    {
      name: 'narrate_verbatim',
      description: 'Show a verbatim caption from a `say` block. Must be used in order for each `say` block.',
      inputSchema: z.object({ text: z.string().min(1) }),
      handler: async ({ text }) => {
        const id = ctx.nextUtteranceId();
        ctx.sendToNarration(ctx.CHANNELS['NarrationCaption']!, { text, verbatim: true });
        ctx.sendToController(ctx.CHANNELS['SystemEvent']!, { text: `narrate_verbatim("${truncate(text)}")`, level: 'tool' });
        ctx.tts.speak(id, text);
        return { ok: true };
      },
    },
    {
      name: 'wait_for_narration',
      description:
        'Block until the TTS queue is fully drained (every enqueued narration has finished playing). ' +
        'Use this instead of estimating an audio-length `pause` after a long `narrate_verbatim` when the next tool call would navigate the screen, switch surfaces, or end the demo. ' +
        'Accurate to the audio (no word-count math), and resolves immediately if nothing is in flight. ' +
        '`timeout_ms` is a safety cap that returns `{ok:true, timed_out:true}` if drain takes longer than expected (default 60000, max 120000).',
      inputSchema: z.object({
        timeout_ms: z.number().int().positive().max(120000).optional(),
      }),
      handler: async ({ timeout_ms }) => {
        const cap = timeout_ms ?? 60000;
        let timedOut = false;
        let timer: NodeJS.Timeout | undefined;
        const timeoutPromise = new Promise<void>(resolve => {
          timer = setTimeout(() => {
            timedOut = true;
            resolve();
          }, cap);
        });
        try {
          await Promise.race([ctx.tts.whenIdle(), timeoutPromise]);
        } finally {
          if (timer) clearTimeout(timer);
        }
        ctx.sendToController(ctx.CHANNELS['SystemEvent']!, {
          text: `wait_for_narration(${timedOut ? 'timed_out' : 'drained'})`,
          level: 'tool',
        });
        return { ok: true, timed_out: timedOut };
      },
    },
  ];
}
