import type { Performer } from '../performer/performer';
import type { DemoStateMachine } from '../performer/state';
import type { BrowserController } from '../surfaces/browser';
import type { TerminalController } from '../surfaces/terminal';
import type { TtsService } from '../tts';

export interface ToolContext {
  performer: Performer;
  stateMachine: DemoStateMachine;
  browser: BrowserController;
  terminal: TerminalController;
  sendToController: (channel: string, payload: unknown) => void;
  sendToViewport: (channel: string, payload: unknown) => void;
  sendToNarration: (channel: string, payload: unknown) => void;
  switchSurface: (s: 'terminal' | 'browser') => void;
  CHANNELS: Record<string, string>;
  sleep: (ms: number) => Promise<void>;
  tts: TtsService;
  nextUtteranceId: () => number;
}
