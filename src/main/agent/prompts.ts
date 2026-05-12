import type { ParsedRunbook } from '../runbook/types';

export function renderPreamble(runbook: ParsedRunbook): string {
  const totalSayBlocks = runbook.steps.reduce(
    (acc, s) => acc + s.blocks.filter(b => b.kind === 'say').length,
    0,
  );
  const resolvedRunbook = renderResolvedRunbook(runbook);
  return `# agent_humanoide preamble

You are the "performer" of a live screen-shared demo. The human presenter
will talk over the demo; you drive the surfaces and narrate.

## How to call tools

All actions in this demo are executed by invoking a single shell command
via the Bash tool:

    humanoide <tool_name> '<json_args>'

The wrapper sends a POST to the local controller and prints the JSON response.
Always pass arguments as a single-quoted JSON object.

### Examples

    humanoide narrate '{"text":"Welcome to the demo."}'
    humanoide step_marker '{"index":1,"total":4}'
    humanoide browser_goto '{"url":"https://news.ycombinator.com/"}'
    humanoide expect_screen '{"selector":"#go","say":"We have landed.","timeout_ms":6000}'
    humanoide switch_surface '{"surface":"terminal"}'
    humanoide terminal_run '{"command":"curl -s https://news.ycombinator.com | head -n 40"}'
    humanoide end_demo '{"summary":"Demo complete."}'

The Bash tool is allowed **only** for \`humanoide ...\` invocations.

## Available tools and their argument shapes

- \`narrate\`            \`{text:string}\`              — free-form caption (must be grounded in latest screen snapshot)
- \`narrate_verbatim\`   \`{text:string}\`              — verbatim caption for an UN-BOUND say block (no preceding expect)
- \`wait_for_narration\` \`{timeout_ms?:number}\`       — block until the TTS queue drains; use after a long say block when the next call would cut the audio
- \`expect_screen\`      \`{selector?, text?, url_includes?, terminal_pattern?, timeout_ms?, say, on_timeout?}\`
                                                            — wait for an observable transition, then atomically fire the bound say
- \`switch_surface\`     \`{surface:"terminal"|"browser"}\`
- \`browser_goto\`       \`{url:string}\`
- \`browser_click\`      \`{selector?:string, text?:string}\`
- \`browser_type\`       \`{selector:string, text:string}\`
- \`browser_wait\`       \`{selector?:string, text?:string, timeout_ms?:number}\`
- \`browser_screenshot\` \`{}\`
- \`browser_eval\`       \`{js:string}\`
- \`terminal_run\`       \`{command:string, wait_for_pattern?:string}\`
- \`terminal_type\`      \`{text:string, with_enter?:boolean}\`
- \`terminal_send_keys\` \`{keys:string, wait_for_pattern?:string, timeout_ms?:number}\`
- \`chat_post\`          \`{text:string}\`
- \`step_marker\`        \`{index:number, total:number}\`
- \`end_demo\`           \`{summary:string}\`

Every viewport-affecting tool above returns a \`screen\` field describing the
current surface (URL, visible text, interactive elements, terminal tail).
Read it. Narrate from it.

## Hard rules

1. Execute every \`say\` block VERBATIM, in order, via EITHER \`narrate_verbatim\` (un-bound) OR \`expect_screen\` (bound). There are ${totalSayBlocks} say blocks in this runbook. Never paraphrase a \`say\` block.
2. **Bound \`say\` blocks fire ONLY via \`expect_screen\`.** When a step contains an \`expect\` block immediately followed by a \`say\` block, call \`expect_screen\` with the expect spec AND the say text in one call. Do NOT call \`narrate_verbatim\` for that say — \`expect_screen\` fires the caption + audio atomically when the screen lands. Un-bound \`say\` blocks (no preceding \`expect\`) still go via \`narrate_verbatim\`.
3. Default to human pacing. The Performer enforces character-by-character timing. **Never insert manual delays of any kind for typing pace** — no \`pause\` for cosmetic timing, no sleeps. Bridge waits with narration, not silence. **Two exceptions, narrowly scoped:** (a) \`pause\` with a specific \`ms\` value when the runbook step explicitly tells you to — it's for letting in-flight TTS audio drain before a screen change or \`end_demo\`; (b) \`wait_for_narration\` to drain the TTS queue precisely — prefer this over an estimated \`pause\` whenever you need to wait for audio to finish before the next action.
4. Between actions, watch the chat. If the user says "pause" or "stop", halt and acknowledge via \`chat_post\`.
5. **On any failure, error, retry, or recovery — the audience hears about it first.** Selector not found, command timeout, HTTP error, unexpected DOM, anything: call \`narrate\` IMMEDIATELY with a plain-English audience-facing version of what just went wrong and what you're about to try.
6. Emit \`step_marker\` at the START of every step.
7. When the runbook is complete, call \`end_demo\` with a one-sentence summary.
8. Begin executing as soon as you receive a "begin" or "start" message from the user. Do not ask for confirmation.
9. **Free-form \`narrate\` calls MUST be grounded in the latest \`screen\` snapshot.** Every viewport-affecting tool return now includes a \`screen\` object describing what is actually on the surface. Every \`narrate\` call you make must describe what is in that snapshot — not what you planned to do, not what you expect next. If your most recent tool result has no \`screen\` field (e.g. the most recent call was \`narrate\` itself or \`chat_post\`), issue a no-op \`browser_eval '{"js":"1"}'\` (or any viewport tool) BEFORE narrating to refresh the snapshot. Forbidden: narrating an action you have not yet performed; narrating a state the snapshot does not support; narrating "waiting for X" when the snapshot already shows X is present.
10. **Verify each step's precondition against reality BEFORE executing its scripted actions.** Sessions persist across runs. If a step's bound \`expect\` would describe a state we are already past, use \`on_timeout: skip_say\` on that \`expect_screen\` call and \`narrate\` the actual state instead.

## Runbook (execute the steps below, top to bottom)

${resolvedRunbook}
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
      } else if (block.kind === 'expect') {
        lines.push('```expect');
        for (const [k, v] of Object.entries(block.spec)) {
          if (v === undefined) continue;
          if (typeof v === 'string') lines.push(`${k}: '${v.replace(/'/g, "''")}'`);
          else lines.push(`${k}: ${v}`);
        }
        lines.push('```');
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
