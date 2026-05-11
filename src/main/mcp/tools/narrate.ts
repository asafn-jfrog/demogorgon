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
  ];
}
