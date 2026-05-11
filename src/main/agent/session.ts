import { mkdir, writeFile, rm, chmod } from 'node:fs/promises';
import { join } from 'node:path';
import type { ParsedRunbook } from '../runbook/types';
import { renderPreamble, renderResolvedRunbook } from './prompts';

export interface SessionPaths {
  dir: string;
  preamblePath: string;
  runbookPath: string;
  binDir: string;
  wrapperPath: string;
}

const WRAPPER_SCRIPT = `#!/bin/bash
# agent_humanoide tool wrapper.
# Usage:  humanoide <tool_name> '<json-args>'
# Sends POST http://127.0.0.1:$HUMANOIDE_PORT/tool/<tool_name> with the JSON body
# and prints the JSON response.
set -u
if [ -z "\${HUMANOIDE_PORT:-}" ]; then
  echo '{"ok":false,"error":"HUMANOIDE_PORT not set in environment"}' >&2
  exit 2
fi
if [ "$#" -lt 1 ]; then
  echo '{"ok":false,"error":"usage: humanoide <tool_name> [json_args]"}' >&2
  exit 2
fi
TOOL="$1"
# NOTE: deliberately avoid \${2:-{}} — bash terminates the parameter expansion
# at the first \`}\`, which would append a stray \`}\` to the args.
if [ "$#" -ge 2 ]; then
  ARGS="$2"
else
  ARGS='{}'
fi
exec curl -sS -X POST \\
  -H 'content-type: application/json' \\
  --data "$ARGS" \\
  "http://127.0.0.1:\${HUMANOIDE_PORT}/tool/\${TOOL}"
`;

export async function writeSession(
  rootDir: string,
  runbook: ParsedRunbook,
): Promise<SessionPaths> {
  const dir = join(rootDir, '.demo-session');
  await rm(dir, { recursive: true, force: true });
  await mkdir(dir, { recursive: true });
  const binDir = join(dir, 'bin');
  await mkdir(binDir, { recursive: true });

  const preamble = renderPreamble(runbook);
  const resolved = renderResolvedRunbook(runbook);
  const preamblePath = join(dir, 'CLAUDE.md');
  const runbookPath = join(dir, 'runbook.md');
  const wrapperPath = join(binDir, 'humanoide');

  await writeFile(preamblePath, preamble, 'utf8');
  await writeFile(runbookPath, resolved, 'utf8');
  await writeFile(wrapperPath, WRAPPER_SCRIPT, 'utf8');
  await chmod(wrapperPath, 0o755);

  return { dir, preamblePath, runbookPath, binDir, wrapperPath };
}
