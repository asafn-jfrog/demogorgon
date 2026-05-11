#!/usr/bin/env node
import { mkdirSync, createWriteStream, existsSync, statSync, renameSync, rmSync, mkdtempSync, readdirSync, lstatSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { execFileSync } from 'node:child_process';

const __dirname = dirname(fileURLToPath(import.meta.url));

// sherpa-onnx's bundled Piper voice. Includes the model with sherpa-required
// ONNX metadata, the canonical tokens.txt, and the espeak-ng-data directory
// needed for English text → phoneme conversion at runtime.
const BUNDLE_URL = 'https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/vits-piper-en_US-amy-medium.tar.bz2';
const BUNDLE_MIN_BYTES = 60 * 1024 * 1024;
const ARCHIVE_TOP = 'vits-piper-en_US-amy-medium';
const DEST = join(__dirname, '..', 'resources', 'voices', 'en_US-amy-medium');

interface DestFile {
  name: string;
  minBytes: number;
  fromArchiveName: string;
}

const DEST_FILES: DestFile[] = [
  { name: 'model.onnx',  fromArchiveName: 'en_US-amy-medium.onnx',       minBytes: 40 * 1024 * 1024 },
  { name: 'config.json', fromArchiveName: 'en_US-amy-medium.onnx.json',  minBytes: 1024 },
  { name: 'tokens.txt',  fromArchiveName: 'tokens.txt',                  minBytes: 100 },
];

function isFileOk(p: string, minBytes: number): boolean {
  if (!existsSync(p)) return false;
  return statSync(p).size >= minBytes;
}

function isDirOk(p: string): boolean {
  if (!existsSync(p)) return false;
  return lstatSync(p).isDirectory() && readdirSync(p).length > 0;
}

function destAlreadyComplete(): boolean {
  for (const f of DEST_FILES) {
    if (!isFileOk(join(DEST, f.name), f.minBytes)) return false;
  }
  if (!isDirOk(join(DEST, 'espeak-ng-data'))) return false;
  return true;
}

async function fetchTo(url: string, outPath: string): Promise<void> {
  process.stdout.write(`fetching ${url}\n  → ${outPath}\n`);
  const res = await fetch(url);
  if (!res.ok || !res.body) throw new Error(`HTTP ${res.status} for ${url}`);
  const body = Readable.fromWeb(res.body as any);
  mkdirSync(dirname(outPath), { recursive: true });
  await pipeline(body, createWriteStream(outPath));
}

async function main(): Promise<void> {
  if (destAlreadyComplete()) {
    process.stdout.write('skip (voice already complete): resources/voices/en_US-amy-medium/\n');
    return;
  }

  const work = mkdtempSync(join(tmpdir(), 'humanoide-voice-'));
  const tarPath = join(work, 'voice.tar.bz2');
  try {
    await fetchTo(BUNDLE_URL, tarPath);
    if (!isFileOk(tarPath, BUNDLE_MIN_BYTES)) throw new Error('downloaded archive is too small');

    process.stdout.write(`extracting via tar -xjf …\n`);
    execFileSync('tar', ['-xjf', tarPath, '-C', work], { stdio: 'inherit' });

    const extractedRoot = join(work, ARCHIVE_TOP);
    if (!existsSync(extractedRoot)) throw new Error(`expected ${extractedRoot} after extraction`);

    mkdirSync(DEST, { recursive: true });

    // Move and rename voice files into DEST.
    for (const f of DEST_FILES) {
      const from = join(extractedRoot, f.fromArchiveName);
      const to = join(DEST, f.name);
      if (existsSync(to)) rmSync(to, { force: true });
      renameSync(from, to);
    }

    // Move espeak-ng-data dir wholesale.
    const espeakFrom = join(extractedRoot, 'espeak-ng-data');
    const espeakTo = join(DEST, 'espeak-ng-data');
    if (existsSync(espeakTo)) rmSync(espeakTo, { recursive: true, force: true });
    renameSync(espeakFrom, espeakTo);

    // Sanity-check the destination layout.
    for (const f of DEST_FILES) {
      if (!isFileOk(join(DEST, f.name), f.minBytes)) {
        throw new Error(`post-move check failed: ${f.name}`);
      }
    }
    if (!isDirOk(join(DEST, 'espeak-ng-data'))) {
      throw new Error('post-move check failed: espeak-ng-data dir');
    }

    process.stdout.write('✓ voice ready\n');
  } finally {
    // Best-effort cleanup of the temp dir.
    try { rmSync(work, { recursive: true, force: true }); } catch {}
  }
}

main().catch((err: unknown) => {
  const msg = err instanceof Error ? err.message : String(err);
  process.stderr.write(`✗ setup-voice failed: ${msg}\n`);
  process.exit(1);
});
