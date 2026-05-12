#!/usr/bin/env node
// Long-lived TTS worker. Loads sherpa-onnx-node once, then accepts newline-
// delimited JSON commands on stdin:
//   {cmd:"synth", id, text, rate}  → synthesize + play; emits {kind:"done", id, ok, err?}
//   {cmd:"abort", id}              → kills in-flight afplay for that id
//   {cmd:"quit"}                   → drains current synth, exits 0
// On startup emits {kind:"ready", sampleRate}.
// stderr is reserved for unrecoverable startup errors only.

import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';

function parseArgs(argv) {
  const out = { voiceDir: '' };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--voice-dir') out.voiceDir = argv[++i] ?? '';
  }
  return out;
}

function fail(msg, code = 1) {
  process.stderr.write(`tts-worker: ${msg}\n`);
  process.exit(code);
}

const args = parseArgs(process.argv.slice(2));
if (!args.voiceDir) fail('missing --voice-dir');

const model = join(args.voiceDir, 'model.onnx');
const tokens = join(args.voiceDir, 'tokens.txt');
const config = join(args.voiceDir, 'config.json');
const espeakDir = join(args.voiceDir, 'espeak-ng-data');
if (!existsSync(model) || !existsSync(tokens) || !existsSync(config) || !existsSync(espeakDir)) {
  fail(`TTS voice not found at ${args.voiceDir} (need model.onnx, tokens.txt, config.json, espeak-ng-data/)`);
}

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

const sampleRate = tts.sampleRate ?? 22050;

let currentSynthId = null;
let currentAfplay = null;
let synthChain = Promise.resolve();
let shuttingDown = false;

function emit(obj) {
  process.stdout.write(JSON.stringify(obj) + '\n');
}

function safeShutdown(code) {
  shuttingDown = true;
  if (currentAfplay && !currentAfplay.killed) {
    try { currentAfplay.kill('SIGTERM'); } catch { /* ignore */ }
  }
  process.exit(code);
}

process.on('SIGTERM', () => safeShutdown(143));
process.on('SIGINT',  () => safeShutdown(130));
process.stdin.on('close', () => safeShutdown(0));

async function handleSynth({ id, text, rate }) {
  if (shuttingDown) {
    emit({ kind: 'done', id, ok: false, err: 'shutting-down' });
    return;
  }
  currentSynthId = id;
  let workDir = null;
  try {
    const out = tts.generate({ text, sid: 0, speed: rate });
    if (!out || !out.samples || !out.sampleRate) {
      emit({ kind: 'done', id, ok: false, err: 'sherpa generate() returned empty result' });
      return;
    }
    workDir = mkdtempSync(join(tmpdir(), 'humanoide-tts-'));
    const wavPath = join(workDir, 'utt.wav');
    const wrote = writeWave(wavPath, { samples: out.samples, sampleRate: out.sampleRate });
    if (!wrote) {
      emit({ kind: 'done', id, ok: false, err: 'writeWave returned false' });
      return;
    }
    await new Promise((resolve, reject) => {
      currentAfplay = spawn('afplay', [wavPath], { stdio: 'ignore' });
      currentAfplay.on('error', err => reject(err));
      currentAfplay.on('exit', (code, signal) => {
        currentAfplay = null;
        if (signal === 'SIGTERM' || signal === 'SIGINT') {
          // Aborted by us via abort cmd.
          resolve('aborted');
          return;
        }
        if (code === 0) resolve('ok');
        else reject(new Error(`afplay exited with code ${code}`));
      });
    }).then(outcome => {
      if (outcome === 'aborted') {
        emit({ kind: 'done', id, ok: false, err: 'aborted' });
      } else {
        emit({ kind: 'done', id, ok: true });
      }
    }, err => {
      emit({ kind: 'done', id, ok: false, err: err?.message ?? String(err) });
    });
  } catch (err) {
    emit({ kind: 'done', id, ok: false, err: err?.message ?? String(err) });
  } finally {
    currentSynthId = null;
    if (workDir) {
      try { rmSync(workDir, { recursive: true, force: true }); } catch { /* ignore */ }
    }
  }
}

function handleAbort({ id }) {
  if (currentSynthId !== id) return;     // not the current synth — drop
  if (currentAfplay && !currentAfplay.killed) {
    try { currentAfplay.kill('SIGTERM'); } catch { /* ignore */ }
  }
}

function handleQuit() {
  // Wait for the current synth chain to settle, then exit 0.
  synthChain.finally(() => process.exit(0));
}

const rl = createInterface({ input: process.stdin });
rl.on('line', line => {
  let cmd;
  try { cmd = JSON.parse(line); }
  catch { return; }
  if (cmd.cmd === 'synth') {
    synthChain = synthChain.then(() => handleSynth(cmd));
  } else if (cmd.cmd === 'abort') {
    handleAbort(cmd);
  } else if (cmd.cmd === 'quit') {
    handleQuit();
  }
});

emit({ kind: 'ready', sampleRate });
