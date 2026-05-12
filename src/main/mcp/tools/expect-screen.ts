import { z } from 'zod';
import type { ToolContext } from '../context';
import type { ToolDefinition } from '../registry';
import { log } from '../../log';

const ExpectScreenInputSchema = z.object({
  selector: z.string().optional(),
  text: z.string().optional(),
  url_includes: z.string().optional(),
  terminal_pattern: z.string().optional(),
  timeout_ms: z.number().int().positive().max(120000).default(8000),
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

// Dedupe window for bound say re-fire. If the same caption text is fired
// twice within this window (e.g. agent re-issues expect_screen for the same
// step after a probe), the second fire is dropped — the audience hears the
// line once, not N times. 30s comfortably covers a single step's recovery
// loop while still allowing the same caption to repeat across steps that
// span minutes (which never happens in well-formed runbooks anyway).
const SAY_DEDUPE_WINDOW_MS = 30_000;
const recentSayFires = new Map<string, number>();
function shouldFireSay(text: string): boolean {
  const now = Date.now();
  const prev = recentSayFires.get(text);
  for (const [k, ts] of recentSayFires) {
    if (now - ts > SAY_DEDUPE_WINDOW_MS) recentSayFires.delete(k);
  }
  if (prev !== undefined && now - prev < SAY_DEDUPE_WINDOW_MS) return false;
  recentSayFires.set(text, now);
  return true;
}

export function expectScreenTool(ctx: ToolContext): ToolDefinition {
  return {
    name: 'expect_screen',
    description:
      'Wait for an observable screen transition, then atomically fire the bound say caption + TTS when matched.',
    inputSchema: ExpectScreenInputSchema,
    handler: async (input: ExpectScreenInput) => {
      const t0 = Date.now();
      const target = input.selector ?? input.text ?? input.url_includes ?? input.terminal_pattern ?? '?';
      log('expect', `start target=${truncate(target, 80)} timeout=${input.timeout_ms}ms on_timeout=${input.on_timeout}`);
      const observed = await ctx.screen.expect({
        selector: input.selector,
        text: input.text,
        url_includes: input.url_includes,
        terminal_pattern: input.terminal_pattern,
        timeout_ms: input.timeout_ms,
      });
      log('expect', `${observed.ok ? 'match' : 'timeout'} target=${truncate(target, 80)} elapsed=${Date.now() - t0}ms`);
      if (observed.ok) {
        if (!shouldFireSay(input.say)) {
          log('expect', `dedupe say="${truncate(input.say, 60)}" — already fired within ${SAY_DEDUPE_WINDOW_MS}ms`);
          ctx.sendToController(ctx.CHANNELS['SystemEvent']!, {
            text: `expect_screen → dedupe say (already fired)`,
            level: 'tool',
          });
          return { ok: true, deduped: true, screen: observed.screen };
        }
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
