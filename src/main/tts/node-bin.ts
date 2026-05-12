import { existsSync } from 'node:fs';
import { delimiter, join } from 'node:path';

/**
 * Locate a vanilla Node.js binary on the system.
 *
 * Why not `process.execPath`? Inside Electron, that points at the Electron
 * binary itself, whose V8 build rejects external buffers (the Float32Array
 * sherpa-onnx-node returns). ELECTRON_RUN_AS_NODE=1 does NOT help — the V8
 * guard is baked in regardless of whether Chromium boots. We need an actual
 * Node binary installed alongside Electron.
 *
 * Lookup order: HUMANOIDE_NODE_BIN env override → common Mac install paths
 * → PATH-relative `node`. Throws if nothing is found.
 */
export function findNodeBin(): string {
  const override = process.env['HUMANOIDE_NODE_BIN'];
  if (override) {
    if (!existsSync(override)) {
      throw new Error(`HUMANOIDE_NODE_BIN points at non-existent path: ${override}`);
    }
    return override;
  }
  const candidates = [
    '/opt/homebrew/bin/node',
    '/usr/local/bin/node',
    '/usr/bin/node',
  ];
  for (const c of candidates) {
    if (existsSync(c)) return c;
  }
  const pathEnv = process.env['PATH'] ?? '';
  for (const dir of pathEnv.split(delimiter)) {
    if (!dir) continue;
    const candidate = join(dir, 'node');
    if (existsSync(candidate)) return candidate;
  }
  throw new Error(
    'Could not find a Node.js binary. Install Node 20+ (e.g. `brew install node`) or set HUMANOIDE_NODE_BIN.',
  );
}
