import { SherpaTtsEngine } from './sherpa-engine';
import { TtsService } from './service';

export { SherpaTtsEngine } from './sherpa-engine';
export { TtsService } from './service';
export type { TtsEngine, TtsResult } from './engine';

let utteranceCounter = 0;

export function nextUtteranceId(): number {
  utteranceCounter += 1;
  return utteranceCounter;
}

export interface CreateTtsServiceOptions {
  voiceDir: string;
  disabled?: boolean;
  speed?: number;
  sendToNarration: (channel: string, payload: unknown) => void;
  sendToController: (channel: string, payload: unknown) => void;
}

export function createTtsService(opts: CreateTtsServiceOptions): TtsService {
  const engine = new SherpaTtsEngine({ voiceDir: opts.voiceDir, speed: opts.speed });
  const svc = new TtsService({
    engine,
    sendToNarration: opts.sendToNarration,
    sendToController: opts.sendToController,
    holdOnPauseRace: true,
  });
  if (opts.disabled) svc.disable('disabled via HUMANOIDE_TTS_DISABLED');
  return svc;
}
