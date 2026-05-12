import { z } from 'zod';
import type { ToolContext } from '../context';
import type { ToolDefinition } from '../registry';

const IDLE_QUIET_MS = 200;
const IDLE_MAX_WAIT_MS = 5000;
const POLL_MS = 60;

export function terminalTools(ctx: ToolContext): ToolDefinition[] {
  return [
    {
      name: 'terminal_run',
      description: 'Run a shell command. Optionally wait for a regex pattern in output before returning.',
      inputSchema: z.object({
        command: z.string().min(1),
        wait_for_pattern: z.string().optional(),
        timeout_ms: z.number().int().min(100).max(120000).default(20000),
      }),
      handler: async ({ command, wait_for_pattern, timeout_ms }) => {
        // Attach the output sink BEFORE typing so output that arrives
        // during typing latency (or from a fast background command that
        // completes before the typer finishes) is never missed.
        const buf: string[] = [];
        let lastChunkAt = Date.now();
        const off = ctx.terminal.addSink(chunk => {
          buf.push(chunk);
          lastChunkAt = Date.now();
        });
        try {
          // Wait for the pty to look idle (no new output for IDLE_QUIET_MS)
          // before typing. Avoids typing into the stdin of a still-running
          // prior command. Capped so we never block indefinitely.
          const idleDeadline = Date.now() + IDLE_MAX_WAIT_MS;
          while (Date.now() < idleDeadline) {
            if (Date.now() - lastChunkAt >= IDLE_QUIET_MS) break;
            await ctx.sleep(POLL_MS);
          }

          const result = await ctx.performer.terminalType(command, true);
          if (result.aborted) return { ok: false, aborted: true };

          if (wait_for_pattern) {
            const pattern = new RegExp(wait_for_pattern);
            const patternDeadline = Date.now() + timeout_ms;
            while (true) {
              if (pattern.test(buf.join(''))) break;
              if (Date.now() > patternDeadline) {
                throw new Error('terminal_run: wait_for_pattern timed out');
              }
              await ctx.sleep(POLL_MS);
            }
          }

          ctx.sendToController(ctx.CHANNELS['SystemEvent']!, { text: `terminal_run(${command})`, level: 'tool' });
          return { ok: true };
        } finally {
          off();
        }
      },
    },
    {
      name: 'terminal_type',
      description: 'Type text into the active terminal (char-by-char). `with_enter: true` appends a carriage return.',
      inputSchema: z.object({ text: z.string(), with_enter: z.boolean().default(false) }),
      handler: async ({ text, with_enter }) => {
        const r = await ctx.performer.terminalType(text, with_enter);
        return { ok: !r.aborted, aborted: r.aborted };
      },
    },
    {
      name: 'terminal_send_keys',
      description: 'Send raw key sequences to the terminal (e.g. "\\u0003" for Ctrl-C). Optionally wait for a regex pattern in output before returning.',
      inputSchema: z.object({
        keys: z.string().min(1),
        wait_for_pattern: z.string().optional(),
        timeout_ms: z.number().int().min(100).max(120000).default(20000),
      }),
      handler: async ({ keys, wait_for_pattern, timeout_ms }) => {
        if (!wait_for_pattern) {
          ctx.terminal.write(keys);
          return { ok: true };
        }
        // Attach the sink BEFORE writing so we capture output from the
        // very first byte the pty emits — including fast commands whose
        // output would otherwise complete before we could observe it.
        const buf: string[] = [];
        const off = ctx.terminal.addSink(chunk => buf.push(chunk));
        try {
          ctx.terminal.write(keys);
          const pattern = new RegExp(wait_for_pattern);
          const deadline = Date.now() + timeout_ms;
          while (true) {
            if (pattern.test(buf.join(''))) break;
            if (Date.now() > deadline) {
              throw new Error('terminal_send_keys: wait_for_pattern timed out');
            }
            await ctx.sleep(POLL_MS);
          }
          return { ok: true };
        } finally {
          off();
        }
      },
    },
  ];
}
