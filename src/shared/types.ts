// NOTE: This module is included by BOTH tsconfig.json (DOM lib) and tsconfig.node.json
// (no DOM lib). Do NOT use DOM types here (no `Event`, `MessageEvent`, etc.).

export const SURFACES = ['terminal', 'browser'] as const;
export type Surface = (typeof SURFACES)[number];

export const DEMO_STATUSES = [
  'idle',
  'starting',
  'running',
  'paused',
  'stopped',
  'done',
  'errored',
] as const;
export type DemoStatus = (typeof DEMO_STATUSES)[number];

export interface RunbookFrontmatter {
  id: string;
  title: string;
  surface: Surface;
  start_url?: string;
  start_command?: string;
  variables?: Record<string, string>;
  duration?: string;
  pacing?: 'human' | 'fast';
}

export interface ExpectSpec {
  selector?: string;
  text?: string;
  url_includes?: string;
  terminal_pattern?: string;
  timeout_ms?: number;
  /**
   * Tool-layer policy for what to do when the expectation times out.
   * Consumed only by the `expect_screen` tool handler — `ScreenService.expect()`
   * ignores this field. Lives on `ExpectSpec` so the runbook parser can pass
   * the whole `expect` block through to the tool without splitting it.
   */
  on_timeout?: 'narrate_recovery' | 'skip_say' | 'fail_step';
}

export type RunbookBlock =
  | { kind: 'instruction'; stepIndex: number; text: string }
  | { kind: 'say'; stepIndex: number; text: string; boundToExpect: boolean }
  | { kind: 'expect'; stepIndex: number; spec: ExpectSpec };

export interface InteractiveElement {
  role: 'button' | 'link' | 'input' | 'select';
  label: string;
  /**
   * Preferred order when populated: data-cy attribute → id → empty string.
   * Empty string means no stable selector was available for this element.
   */
  selector: string;
}

export interface ScreenSnapshotBrowser {
  url: string;
  title: string;
  visible_text: string;
  interactive: InteractiveElement[];
}

export interface ScreenSnapshotTerminal {
  cols: number;
  rows: number;
  cursor: { row: number; col: number };
  tail: string;
  last_line: string;
}

export interface ScreenSnapshot {
  surface: Surface;
  /** Unix timestamp in milliseconds (`Date.now()`) when the snapshot was taken. */
  at: number;
  browser?: ScreenSnapshotBrowser;
  terminal?: ScreenSnapshotTerminal;
}

export interface ParsedRunbook {
  frontmatter: RunbookFrontmatter;
  steps: Array<{ index: number; title: string; blocks: RunbookBlock[] }>;
  resolvedVariables: Record<string, string>;
}

export type IpcTarget = 'controller' | 'viewport';
