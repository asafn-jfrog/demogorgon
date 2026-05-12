import { z } from 'zod';
import { DEMO_STATUSES, SURFACES } from './types';

export const SurfaceSchema = z.enum(SURFACES);
export const DemoStatusSchema = z.enum(DEMO_STATUSES);

export const ChatSendSchema = z.object({
  text: z.string().min(1),
});
export type ChatSend = z.infer<typeof ChatSendSchema>;

export const ChatAgentTextSchema = z.object({
  text: z.string(),
});
export type ChatAgentText = z.infer<typeof ChatAgentTextSchema>;

export const SystemEventSchema = z.object({
  text: z.string(),
  level: z.enum(['tool', 'state', 'error']).default('tool'),
});
export type SystemEvent = z.infer<typeof SystemEventSchema>;

export const StateUpdateSchema = z.object({
  status: DemoStatusSchema,
  currentStep: z.number().optional(),
  totalSteps: z.number().optional(),
  runbookId: z.string().optional(),
});
export type StateUpdate = z.infer<typeof StateUpdateSchema>;

export const NarrateEventSchema = z.object({
  text: z.string(),
  verbatim: z.boolean().default(false),
});
export type NarrateEvent = z.infer<typeof NarrateEventSchema>;

export const SurfaceSwitchSchema = z.object({
  surface: SurfaceSchema,
});
export type SurfaceSwitch = z.infer<typeof SurfaceSwitchSchema>;

export const TerminalDataSchema = z.object({
  chunk: z.string(),
});
export type TerminalData = z.infer<typeof TerminalDataSchema>;

export const TerminalInputSchema = z.object({
  chunk: z.string(),
});
export type TerminalInput = z.infer<typeof TerminalInputSchema>;

export const TerminalResizeSchema = z.object({
  cols: z.number().int().min(20).max(500),
  rows: z.number().int().min(5).max(200),
});
export type TerminalResize = z.infer<typeof TerminalResizeSchema>;

export const CursorMoveSchema = z.object({
  x: z.number(),
  y: z.number(),
});
export type CursorMove = z.infer<typeof CursorMoveSchema>;

export const ViewportUrlUpdateSchema = z.object({
  url: z.string(),
});
export type ViewportUrlUpdate = z.infer<typeof ViewportUrlUpdateSchema>;

export const RunbookListItemSchema = z.object({
  id: z.string(),
  title: z.string(),
  surface: SurfaceSchema,
  duration: z.string().optional(),
  path: z.string(),
});
export type RunbookListItem = z.infer<typeof RunbookListItemSchema>;

export const StartDemoSchema = z.object({
  runbookId: z.string(),
  overrides: z.record(z.string()).optional(),
});
export type StartDemo = z.infer<typeof StartDemoSchema>;

export const CHANNELS = {
  // Controller → main
  ChatSend: 'controller:chat:send',
  TransportStart: 'controller:transport:start',
  TransportPause: 'controller:transport:pause',
  TransportResume: 'controller:transport:resume',
  TransportStop: 'controller:transport:stop',
  ListRunbooks: 'controller:runbooks:list',
  // Main → controller
  ChatAgentText: 'controller:chat:agent-text',
  SystemEvent: 'controller:system-event',
  StateUpdate: 'controller:state-update',
  // Main → viewport
  SurfaceSwitch: 'viewport:surface:switch',
  TerminalData: 'viewport:terminal:data',
  CursorMove: 'viewport:cursor:move',
  ViewportUrlUpdate: 'viewport:url:update',
  // Main → narration
  NarrationCaption: 'narration:caption',
  NarrationAudio: 'narration:audio',
  // Viewport → main
  TerminalInput: 'viewport:terminal:input',
  TerminalResize: 'viewport:terminal:resize',
} as const;

export type NarrationAudioPayload =
  | { kind: 'play'; id: number; samples: Float32Array; sampleRate: number }
  | { kind: 'pause' }
  | { kind: 'resume' }
  | { kind: 'stop' };
