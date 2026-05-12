import { z } from 'zod';
import type { ToolContext } from '../context';
import type { ToolDefinition } from '../registry';

export function surfaceTool(ctx: ToolContext): ToolDefinition {
  return {
    name: 'switch_surface',
    description: 'Swap the viewport between terminal and browser.',
    inputSchema: z.object({ surface: z.enum(['terminal', 'browser']) }),
    handler: async ({ surface }) => {
      ctx.switchSurface(surface);
      ctx.sendToController(ctx.CHANNELS['SystemEvent']!, { text: `switch_surface(${surface})`, level: 'tool' });
      const screen = await ctx.screen.snapshot();
      return { ok: true, screen };
    },
  };
}
