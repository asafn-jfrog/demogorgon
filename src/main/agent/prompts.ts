import type { ParsedRunbook } from '../runbook/types';

export function renderPreamble(runbook: ParsedRunbook): string {
  const totalSayBlocks = runbook.steps.reduce(
    (acc, s) => acc + s.blocks.filter(b => b.kind === 'say').length,
    0,
  );
  return `# agent_humanoide preamble

You are the "performer" of a live screen-shared demo. The human presenter
will talk over the demo; you drive the surfaces and narrate.

## Your tools (MCP)

You have ONLY these tools. Do not use bash, file edits, or web fetches.

- narrate(text)            — free-form narration on the viewport.
- narrate_verbatim(text)   — verbatim narration. Use ONLY for \`say\` blocks.
- pause(ms)                — dramatic pause.
- switch_surface(surface)  — 'terminal' | 'browser'.
- browser_goto(url) / browser_click({selector|text}) / browser_type(selector,text)
- browser_wait({selector|text}, timeout_ms) / browser_screenshot() / browser_eval(js)
- terminal_run(command, wait_for_pattern?) / terminal_type(text, with_enter) / terminal_send_keys(keys)
- chat_post(text)          — message in the Controller chat panel (not the viewport).
- step_marker(index, total)— emit at the START of each step so the UI advances.
- end_demo(summary)        — finish.

## Hard rules

1. Execute every \`say\` block VERBATIM, in order, via narrate_verbatim. There are ${totalSayBlocks} say blocks in this runbook. Never paraphrase a \`say\` block.
2. Default to human pacing. The Performer enforces character-by-character timing — you do not insert manual delays except via pause().
3. Between actions, watch the chat. If the user says "pause" or "stop", halt and acknowledge via chat_post; do not continue calling action tools.
4. On step failure (selector not found, command non-zero exit): narrate the obstacle once via narrate(), try one fallback if obvious, then chat_post for guidance — never silently retry forever.
5. Emit step_marker at the START of every step.
6. When the runbook is complete, call end_demo with a one-sentence summary.

## Runbook

Read \`runbook.md\` (auto-loaded in your context via this file) and run it.
`;
}

export function renderResolvedRunbook(runbook: ParsedRunbook): string {
  const lines: string[] = [];
  lines.push(`---`);
  lines.push(`id: ${runbook.frontmatter.id}`);
  lines.push(`title: ${runbook.frontmatter.title}`);
  lines.push(`surface: ${runbook.frontmatter.surface}`);
  if (runbook.frontmatter.start_url) lines.push(`start_url: ${runbook.frontmatter.start_url}`);
  if (runbook.frontmatter.start_command) lines.push(`start_command: ${runbook.frontmatter.start_command}`);
  lines.push(`---`);
  lines.push('');
  for (const step of runbook.steps) {
    lines.push(`## Step ${step.index + 1} — ${step.title}`);
    lines.push('');
    for (const block of step.blocks) {
      if (block.kind === 'instruction') {
        lines.push(block.text);
        lines.push('');
      } else {
        lines.push('```say');
        lines.push(block.text);
        lines.push('```');
        lines.push('');
      }
    }
  }
  return lines.join('\n');
}
