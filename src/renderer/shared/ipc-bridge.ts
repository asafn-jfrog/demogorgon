// Typed accessors for the contextBridge-exposed APIs. Renderer components
// should import these helpers rather than touching window.*Api directly.
import type { NarrationAudioPayload, RunbookListItem } from '../../shared/ipc-contracts';

export type Unsubscribe = () => void;

export interface ControllerApi {
  sendChat: (text: string) => Promise<void>;
  start: (runbookId?: string) => Promise<void>;
  pause: () => Promise<void>;
  resume: () => Promise<void>;
  stop: () => Promise<void>;
  listRunbooks: () => Promise<RunbookListItem[]>;
  onAgentText: (cb: (text: string) => void) => Unsubscribe;
  onSystemEvent: (cb: (e: { text: string; level: string }) => void) => Unsubscribe;
  onStateUpdate: (cb: (s: unknown) => void) => Unsubscribe;
}

export interface ViewportApi {
  onSurfaceSwitch: (cb: (s: 'browser' | 'terminal') => void) => Unsubscribe;
  onTerminalData: (cb: (chunk: string) => void) => Unsubscribe;
  onUrlUpdate: (cb: (url: string) => void) => Unsubscribe;
  sendTerminalInput: (chunk: string) => void;
  sendTerminalResize: (cols: number, rows: number) => void;
}

export function getControllerApi(): ControllerApi {
  const w = window as unknown as { controllerApi?: ControllerApi };
  if (!w.controllerApi) throw new Error('controllerApi not exposed on this window');
  return w.controllerApi;
}

export function getViewportApi(): ViewportApi {
  const w = window as unknown as { viewportApi?: ViewportApi };
  if (!w.viewportApi) throw new Error('viewportApi not exposed on this window');
  return w.viewportApi;
}

export interface NarrationApi {
  onNarrate: (cb: (text: string, verbatim: boolean) => void) => Unsubscribe;
  onAudio: (cb: (payload: NarrationAudioPayload) => void) => Unsubscribe;
}

export function getNarrationApi(): NarrationApi {
  const w = window as unknown as { narrationApi?: NarrationApi };
  if (!w.narrationApi) throw new Error('narrationApi not exposed on this window');
  return w.narrationApi;
}
