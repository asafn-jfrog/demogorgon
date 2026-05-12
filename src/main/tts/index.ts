import { WorkerTtsEngine } from './worker-engine';
import { SayTtsEngine } from './say-engine';
import { TtsService } from './service';
import { log } from '../log';
import type { TtsEngine } from './engine';

export { SherpaTtsEngine } from './sherpa-engine';
export { SubprocessTtsEngine } from './subprocess-engine';
export { WorkerTtsEngine } from './worker-engine';
export { SayTtsEngine } from './say-engine';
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

function pickEngine(opts: CreateTtsServiceOptions): TtsEngine {
  // Default to macOS `say` when available — Daniel (Enhanced) sounds
  // dramatically better than the bundled Piper/sherpa voice and starts
  // speaking with near-zero latency. Fall back to the sherpa worker engine
  // on non-macOS platforms (CI/Linux dev) where `/usr/bin/say` does not exist.
  const defaultChoice = process.platform === 'darwin' ? 'say' : 'worker';
  const choice = (process.env['HUMANOIDE_TTS_ENGINE'] ?? defaultChoice).toLowerCase();
  if (choice === 'say') {
    const voice = process.env['HUMANOIDE_TTS_VOICE_SAY'] ?? 'Daniel (Enhanced)';
    log('tts', `engine=say voice="${voice}" speed=${opts.speed ?? 1.0}`);
    return new SayTtsEngine({ voice, speed: opts.speed });
  }
  log('tts', `engine=worker voiceDir=${opts.voiceDir} speed=${opts.speed ?? 1.0}`);
  return new WorkerTtsEngine({
    voiceDir: opts.voiceDir,
    scriptPath: opts.scriptPath,
    speed: opts.speed,
    sendLog: opts.sendToController,
  });
}

export function createTtsService(opts: CreateTtsServiceOptions): TtsService {
  const engine = pickEngine(opts);
  const svc = new TtsService({
    engine,
    sendToNarration: opts.sendToNarration,
    sendToController: opts.sendToController,
    // Worker/Say engines play audio as a side effect; no PCM to hold on pause.
    // Always abort in-flight on pause.
    holdOnPauseRace: false,
  });
  if (opts.disabled) svc.disable('disabled via HUMANOIDE_TTS_DISABLED');
  return svc;
}
