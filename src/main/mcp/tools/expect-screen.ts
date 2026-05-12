import { z } from 'zod';
import type { ToolContext } from '../context';
import type { ToolDefinition } from '../registry';

const ExpectScreenInputSchema = z.object({
  selector: z.string().optional(),
  text: z.string().optional(),
  url_includes: z.string().optional(),
  terminal_pattern: z.string().optional(),
  timeout_ms: z.number().int().positive().max(60000).default(8000),
  say: z.string().min(1),
  on_timeout: z.enum(['narrate_recovery', 'skip_say', 'fail_step']).default('narrate_recovery'),
}).refine(
  v => !!(v.selector || v.text || v.url_includes || v.terminal_pattern),
  { message: 'expect_screen requires at least one of selector/text/url_includes/terminal_pattern' },
);

type ExpectScreenInput = z.infer<typeof ExpectScreenInputSchema>;

function truncate(s: string, n = 60): string {
  return s.length > n ? s.slice(0, n) + '…' : s;
}

export function expectScreenTool(ctx: ToolContext): ToolDefinition {
  return {
    name: 'expect_screen',
    description:
      'Wait for an observable screen transition, then atomically fire the bound say caption + TTS when matched.',
    inputSchema: ExpectScreenInputSchema,
    handler: async (input: ExpectScreenInput) => {
      const observed = await ctx.screen.expect({
        selector: input.selector,
        text: input.text,
        url_includes: input.url_includes,
        terminal_pattern: input.terminal_pattern,
        timeout_ms: input.timeout_ms,
      });
      if (observed.ok) {
        const id = ctx.nextUtteranceId();
        ctx.sendToNarration(ctx.CHANNELS['NarrationCaption']!, { text: input.say, verbatim: true });
        ctx.sendToController(ctx.CHANNELS['SystemEvent']!, {
          text: `expect_screen → say("${truncate(input.say)}")`,
          level: 'tool',
        });
        ctx.tts.speak(id, input.say);
        return { ok: true, screen: observed.screen };
      }
      ctx.sendToController(ctx.CHANNELS['SystemEvent']!, {
        text: `expect_screen timed out (${input.on_timeout})`,
        level: 'tool',
      });
      if (input.on_timeout === 'skip_say') {
        return { ok: false, reason: 'timeout', skipped: true, screen: observed.screen };
      }
      if (input.on_timeout === 'fail_step') {
        return { ok: false, reason: 'timeout', fail_step: true, screen: observed.screen };
      }
      return { ok: false, reason: 'timeout', screen: observed.screen };
    },
  };
}
