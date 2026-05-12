import { WorkerTtsEngine } from './worker-engine';
import { TtsService } from './service';

export { SherpaTtsEngine } from './sherpa-engine';
export { SubprocessTtsEngine } from './subprocess-engine';
export { WorkerTtsEngine } from './worker-engine';
export { TtsService } from './service';
export type { TtsEngine, TtsResult } from './engine';

let utteranceCounter = 0;

export function nextUtteranceId(): number {
  utteranceCounter += 1;
  return utteranceCounter;
}

export interface CreateTtsServiceOptions {
  voiceDir: string;
  /** Absolute path to scripts/tts-worker.mjs. */
  scriptPath: string;
  disabled?: boolean;
  speed?: number;
  sendToNarration: (channel: string, payload: unknown) => void;
  sendToController: (channel: string, payload: unknown) => void;
}

export function createTtsService(opts: CreateTtsServiceOptions): TtsService {
  const engine = new WorkerTtsEngine({
    voiceDir: opts.voiceDir,
    scriptPath: opts.scriptPath,
    speed: opts.speed,
    sendLog: opts.sendToController,
  });
  const svc = new TtsService({
    engine,
    sendToNarration: opts.sendToNarration,
    sendToController: opts.sendToController,
    // Worker engine plays audio as a side effect; no PCM to hold on pause.
    // Always abort in-flight on pause (matches today's SubprocessTtsEngine wiring).
    holdOnPauseRace: false,
  });
  if (opts.disabled) svc.disable('disabled via HUMANOIDE_TTS_DISABLED');
  return svc;
}
