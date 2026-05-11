#!/usr/bin/env node
import { mkdirSync, createWriteStream, existsSync, readFileSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

const __dirname = dirname(fileURLToPath(import.meta.url));

const BASE = 'https://huggingface.co/rhasspy/piper-voices/resolve/main/en/en_US/amy/medium';

interface Asset {
  url: string;
  filename: string;
  minBytes: number;
  optional?: boolean;
}

const ASSETS: Asset[] = [
  { url: `${BASE}/en_US-amy-medium.onnx`,      filename: 'model.onnx',  minBytes: 40 * 1024 * 1024 },
  { url: `${BASE}/en_US-amy-medium.onnx.json`, filename: 'config.json', minBytes: 1024 },
];

const DEST = join(__dirname, '..', 'resources', 'voices', 'en_US-amy-medium');

async function fetchTo(url: string, outPath: string): Promise<boolean> {
  process.stdout.write(`fetching ${url}\n  → ${outPath}\n`);
  const res = await fetch(url);
  if (res.status === 404) {
    process.stdout.write(`  (not found on server — will derive locally if needed)\n`);
    return false;
  }
  if (!res.ok || !res.body) throw new Error(`HTTP ${res.status} for ${url}`);
  const body = Readable.fromWeb(res.body as any);
  mkdirSync(dirname(outPath), { recursive: true });
  await pipeline(body, createWriteStream(outPath));
  return true;
}

function isOk(outPath: string, minBytes: number): boolean {
  if (!existsSync(outPath)) return false;
  return statSync(outPath).size >= minBytes;
}

async function deriveTokens(configPath: string, tokensPath: string): Promise<void> {
  const cfg = JSON.parse(readFileSync(configPath, 'utf8')) as {
    phoneme_id_map?: Record<string, number[] | number>;
  };
  const map = cfg.phoneme_id_map ?? {};
  const lines: string[] = [];
  for (const [tok, idOrIds] of Object.entries(map)) {
    const id = Array.isArray(idOrIds) ? idOrIds[0] : idOrIds;
    if (id === undefined) continue;
    lines.push(`${tok} ${id}`);
  }
  if (lines.length === 0) {
    throw new Error('config.json missing phoneme_id_map — cannot derive tokens.txt');
  }
  mkdirSync(dirname(tokensPath), { recursive: true });
  await pipeline(Readable.from([lines.join('\n') + '\n']), createWriteStream(tokensPath));
  process.stdout.write(`derived tokens.txt → ${tokensPath}\n`);
}

async function main(): Promise<void> {
  for (const a of ASSETS) {
    const out = join(DEST, a.filename);
    if (isOk(out, a.minBytes)) {
      process.stdout.write(`skip (already present): ${a.filename}\n`);
      continue;
    }
    await fetchTo(a.url, out);
    if (!isOk(out, a.minBytes)) throw new Error(`downloaded ${a.filename} too small`);
  }

  // tokens.txt: try the remote first (some voices ship it), else derive from config.json
  const tokensPath = join(DEST, 'tokens.txt');
  if (!existsSync(tokensPath)) {
    const remote = `${BASE}/tokens.txt`;
    const fetched = await fetchTo(remote, tokensPath).catch(() => false);
    if (!fetched || !existsSync(tokensPath)) {
      await deriveTokens(join(DEST, 'config.json'), tokensPath);
    }
  } else {
    process.stdout.write(`skip (already present): tokens.txt\n`);
  }

  process.stdout.write('✓ voice ready\n');
}

main().catch((err: unknown) => {
  const msg = err instanceof Error ? err.message : String(err);
  process.stderr.write(`✗ setup-voice failed: ${msg}\n`);
  process.exit(1);
});
