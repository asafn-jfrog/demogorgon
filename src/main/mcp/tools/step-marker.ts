import { z } from 'zod';
import type { ToolContext } from '../context';
import type { ToolDefinition } from '../registry';

export function stepMarkerTool(ctx: ToolContext): ToolDefinition {
  return {
    name: 'step_marker',
    description: 'Mark the start of a step. Used to drive the "Step N of M" indicator.',
    inputSchema: z.object({ index: z.number().int().min(0), total: z.number().int().min(1) }),
    handler: async ({ index, total }) => {
      ctx.stateMachine.dispatch({ type: 'step', index, total });
      ctx.sendToController(ctx.CHANNELS['SystemEvent']!, { text: `step ${index + 1}/${total}`, level: 'state' });
      return { ok: true };
    },
  };
}
