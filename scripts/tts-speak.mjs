#!/usr/bin/env node
// Per-utterance TTS worker: loads sherpa-onnx-node, synthesizes a single
// utterance, writes a WAV to a temp file, plays it via `afplay`, then exits.
//
// Vanilla Node has no "External buffers are not allowed" issue; Electron's V8
// rejects the native Float32Array sherpa returns. Running sherpa in a vanilla
// Node subprocess sidesteps that entirely.
//
// CLI: node tts-speak.mjs --voice-dir <path> --text <text> [--rate <num>]
// Exits 0 on success, non-zero with a stderr message on failure.

import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawn } from 'node:child_process';

function parseArgs(argv) {
  const out = { voiceDir: '', text: '', rate: 1.0 };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--voice-dir') out.voiceDir = argv[++i] ?? '';
    else if (a === '--text') out.text = argv[++i] ?? '';
    else if (a === '--rate') out.rate = Number(argv[++i] ?? '1.0');
  }
  return out;
}

function fail(msg, code = 1) {
  process.stderr.write(`tts-speak: ${msg}\n`);
  process.exit(code);
}

const args = parseArgs(process.argv.slice(2));
if (!args.voiceDir) fail('missing --voice-dir');
if (!args.text) fail('missing --text');
if (!Number.isFinite(args.rate) || args.rate <= 0) args.rate = 1.0;

const model = join(args.voiceDir, 'model.onnx');
const tokens = join(args.voiceDir, 'tokens.txt');
const config = join(args.voiceDir, 'config.json');
const espeakDir = join(args.voiceDir, 'espeak-ng-data');
if (!existsSync(model) || !existsSync(tokens) || !existsSync(config) || !existsSync(espeakDir)) {
  fail(`TTS voice not found at ${args.voiceDir} (need model.onnx, tokens.txt, config.json, espeak-ng-data/)`);
}

let afplayChild = null;
let workDir = null;

function cleanup() {
  if (afplayChild && !afplayChild.killed) {
    try { afplayChild.kill('SIGTERM'); } catch { /* ignore */ }
  }
  if (workDir) {
    try { rmSync(workDir, { recursive: true, force: true }); } catch { /* ignore */ }
    workDir = null;
  }
}

// SIGTERM handler: cut audio cleanly and exit promptly. The parent uses this
// to abort mid-utterance on pause/stop.
process.on('SIGTERM', () => {
  cleanup();
  process.exit(143);
});
process.on('SIGINT', () => {
  cleanup();
  process.exit(130);
});

async function main() {
  const sherpa = await import('sherpa-onnx-node');
  const Ctor = sherpa.OfflineTts ?? sherpa.default?.OfflineTts;
  const writeWave = sherpa.writeWave ?? sherpa.default?.writeWave;
  if (!Ctor) fail('sherpa-onnx-node: OfflineTts constructor not found');
  if (typeof writeWave !== 'function') fail('sherpa-onnx-node: writeWave not found');

  const tts = new Ctor({
    model: {
      vits: { model, tokens, dataDir: espeakDir },
      debug: false,
      provider: 'cpu',
    },
    maxNumSentences: 1,
  });

  const out = tts.generate({ text: args.text, sid: 0, speed: args.rate });
  if (!out || !out.samples || !out.sampleRate) fail('sherpa generate() returned empty result');

  workDir = mkdtempSync(join(tmpdir(), 'humanoide-tts-'));
  const wavPath = join(workDir, 'utt.wav');
  const wrote = writeWave(wavPath, { samples: out.samples, sampleRate: out.sampleRate });
  if (!wrote) fail('writeWave returned false');

  await new Promise((resolve, reject) => {
    afplayChild = spawn('afplay', [wavPath], { stdio: 'ignore' });
    afplayChild.on('error', err => reject(err));
    afplayChild.on('exit', (code, signal) => {
      afplayChild = null;
      if (signal === 'SIGTERM' || signal === 'SIGINT') {
        // Parent aborted us; main's SIGTERM handler already called process.exit.
        // If somehow we get here, treat as success-ish.
        resolve();
        return;
      }
      if (code === 0) resolve();
      else reject(new Error(`afplay exited with code ${code}`));
    });
  });
}

main().then(
  () => {
    cleanup();
    process.exit(0);
  },
  err => {
    cleanup();
    const msg = err instanceof Error ? err.message : String(err);
    process.stderr.write(`tts-speak: ${msg}\n`);
    process.exit(1);
  },
);
