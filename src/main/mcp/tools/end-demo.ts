import { z } from 'zod';
import type { ToolContext } from '../context';
import type { ToolDefinition } from '../registry';

export function endDemoTool(ctx: ToolContext): ToolDefinition {
  return {
    name: 'end_demo',
    description: 'Finish the demo and return to idle. Accepts an optional summary shown in chat.',
    inputSchema: z.object({ summary: z.string().optional() }),
    handler: async ({ summary }) => {
      if (summary) ctx.sendToController(ctx.CHANNELS['ChatAgentText']!, { text: summary });
      ctx.stateMachine.dispatch({ type: 'end' });
      ctx.sendToController(ctx.CHANNELS['SystemEvent']!, { text: 'demo ended', level: 'state' });
      return { ok: true };
    },
  };
}
