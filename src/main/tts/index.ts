import { SubprocessTtsEngine } from './subprocess-engine';
import { TtsService } from './service';

export { SherpaTtsEngine } from './sherpa-engine';
export { SubprocessTtsEngine } from './subprocess-engine';
export { TtsService } from './service';
export type { TtsEngine, TtsResult } from './engine';

let utteranceCounter = 0;

export function nextUtteranceId(): number {
  utteranceCounter += 1;
  return utteranceCounter;
}

export interface CreateTtsServiceOptions {
  voiceDir: string;
  /** Absolute path to scripts/tts-speak.mjs. */
  scriptPath: string;
  disabled?: boolean;
  speed?: number;
  sendToNarration: (channel: string, payload: unknown) => void;
  sendToController: (channel: string, payload: unknown) => void;
}

export function createTtsService(opts: CreateTtsServiceOptions): TtsService {
  const engine = new SubprocessTtsEngine({
    voiceDir: opts.voiceDir,
    scriptPath: opts.scriptPath,
    speed: opts.speed,
  });
  const svc = new TtsService({
    engine,
    sendToNarration: opts.sendToNarration,
    sendToController: opts.sendToController,
    // Subprocess engine plays audio as a side effect; there is no PCM to hold.
    // Always abort in-flight on pause.
    holdOnPauseRace: false,
  });
  if (opts.disabled) svc.disable('disabled via HUMANOIDE_TTS_DISABLED');
  return svc;
}
