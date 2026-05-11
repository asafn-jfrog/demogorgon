# Narration Window Split — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Move the agent's `narrate` / `narrate_verbatim` captions off the Viewport (where they're hidden behind the BrowserView) into a dedicated, frameless Narration window. Strip the Viewport caption strip. Make the in-page browser cursor overlay larger and persistent across navigations.

**Architecture:** Add a third Electron window (`narrationWin`) with its own preload + renderer pair. Introduce a `NarrationCaption` IPC channel and a `sendToNarration` helper on the main process and `ToolContext`. Re-route the narrate tools to dispatch only to that window. Auto-recreate the window if it's closed mid-demo. Enlarge the cursor overlay to 44px with a pulse ring and re-inject it on every browser navigation.

**Tech Stack:** Electron 32, React 18, Vite, electron-vite, vitest, zod, TypeScript.

**Spec:** `docs/superpowers/specs/2026-05-11-narration-window-design.md`

---

## File Map

**Create (5 files):**
- `src/preload/narration.ts` — context-bridge `narrationApi.onNarrate`.
- `src/renderer/narration/index.html` — Vite entry.
- `src/renderer/narration/main.tsx` — React root mount.
- `src/renderer/narration/App.tsx` — full-bleed cross-fade caption component.
- `tests/narration-routing.test.ts` — unit test for narrate tool dispatch.

**Modify (9 files):**
- `src/shared/ipc-contracts.ts` — remove `Narrate`, add `NarrationCaption`.
- `src/main/mcp/context.ts` — add `sendToNarration` to `ToolContext`.
- `src/main/mcp/tools/narrate.ts` — switch dispatch target.
- `src/main/index.ts` — `narrationWin`, `createNarrationWindow`, `sendToNarration`, three-window startup, autostart wait, `loadRenderer` widening, drop redundant `injectCursorOverlay` call.
- `src/main/surfaces/browser.ts` — `did-finish-load` re-inject listener; 44px overlay with pulse ring.
- `src/preload/viewport.ts` — drop `onNarrate`.
- `src/renderer/viewport/App.tsx` — drop caption state/effect/div.
- `src/renderer/shared/ipc-bridge.ts` — drop `onNarrate` from `ViewportApi`; add `NarrationApi` + `getNarrationApi`.
- `electron.vite.config.ts` — add narration to preload + renderer inputs.

---

## Task 1: Plumb the new channel and `ToolContext` field (no behavior change yet)

**Why first:** The narrate-routing test in Task 2 needs `NarrationCaption` and `sendToNarration` to exist. We add them first as inert plumbing, keep `Narrate` alive temporarily so the existing narrate tool still compiles, and verify typecheck stays green.

**Files:**
- Modify: `src/shared/ipc-contracts.ts`
- Modify: `src/main/mcp/context.ts`

### Steps

- [ ] **Step 1.1: Add `NarrationCaption` to `CHANNELS`**

In `src/shared/ipc-contracts.ts`, in the `CHANNELS` object, add the new key just below `CursorMove`:

```ts
export const CHANNELS = {
  // Controller → main
  ChatSend: 'controller:chat:send',
  TransportStart: 'controller:transport:start',
  TransportPause: 'controller:transport:pause',
  TransportResume: 'controller:transport:resume',
  TransportStop: 'controller:transport:stop',
  ListRunbooks: 'controller:runbooks:list',
  // Main → controller
  ChatAgentText: 'controller:chat:agent-text',
  SystemEvent: 'controller:system-event',
  StateUpdate: 'controller:state-update',
  // Main → viewport
  Narrate: 'viewport:narrate',
  SurfaceSwitch: 'viewport:surface:switch',
  TerminalData: 'viewport:terminal:data',
  CursorMove: 'viewport:cursor:move',
  // Main → narration
  NarrationCaption: 'narration:caption',
  // Viewport → main
  TerminalInput: 'viewport:terminal:input',
} as const;
```

(`Narrate` stays for now — we remove it in Task 4.)

- [ ] **Step 1.2: Add `sendToNarration` to `ToolContext`**

In `src/main/mcp/context.ts`, add the field after `sendToViewport`:

```ts
import type { Performer } from '../performer/performer';
import type { DemoStateMachine } from '../performer/state';
import type { BrowserController } from '../surfaces/browser';
import type { TerminalController } from '../surfaces/terminal';

export interface ToolContext {
  performer: Performer;
  stateMachine: DemoStateMachine;
  browser: BrowserController;
  terminal: TerminalController;
  sendToController: (channel: string, payload: unknown) => void;
  sendToViewport: (channel: string, payload: unknown) => void;
  sendToNarration: (channel: string, payload: unknown) => void;
  switchSurface: (s: 'terminal' | 'browser') => void;
  CHANNELS: Record<string, string>;
  sleep: (ms: number) => Promise<void>;
}
```

- [ ] **Step 1.3: Add a temporary no-op `sendToNarration` to `buildToolContext`**

In `src/main/index.ts`, find `buildToolContext()`. Add a temporary no-op stub so the codebase typechecks before the real wiring lands in Task 3:

```ts
function buildToolContext(): ToolContext {
  return {
    performer, stateMachine, browser, terminal,
    sendToController, sendToViewport,
    sendToNarration: () => { /* wired in Task 3 */ },
    switchSurface,
    CHANNELS, sleep,
  };
}
```

- [ ] **Step 1.4: Verify typecheck and existing tests still pass**

Run: `pnpm typecheck && pnpm test`
Expected: typecheck clean; all 65 tests pass.

- [ ] **Step 1.5: Commit**

```bash
git add src/shared/ipc-contracts.ts src/main/mcp/context.ts src/main/index.ts
git commit -m "feat(ipc): add NarrationCaption channel and ToolContext.sendToNarration"
```

---

## Task 2: Re-route narrate tools to `sendToNarration` (TDD)

**Files:**
- Create: `tests/narration-routing.test.ts`
- Modify: `src/main/mcp/tools/narrate.ts`

### Steps

- [ ] **Step 2.1: Write the failing test**

Create `tests/narration-routing.test.ts`:

```ts
import { describe, it, expect, vi } from 'vitest';
import { narrateTools } from '../src/main/mcp/tools/narrate';
import type { ToolContext } from '../src/main/mcp/context';

function makeCtx() {
  const sendToController = vi.fn();
  const sendToViewport = vi.fn();
  const sendToNarration = vi.fn();
  const ctx = {
    performer: {},
    stateMachine: {},
    browser: {},
    terminal: {},
    sendToController,
    sendToViewport,
    sendToNarration,
    switchSurface: () => { /* noop */ },
    CHANNELS: {
      Narrate: 'viewport:narrate',
      NarrationCaption: 'narration:caption',
      SystemEvent: 'controller:system-event',
    },
    sleep: async () => { /* noop */ },
  } as unknown as ToolContext;
  return { ctx, sendToController, sendToViewport, sendToNarration };
}

describe('narrate tools', () => {
  it('dispatches narrate via sendToNarration on the NarrationCaption channel', async () => {
    const { ctx, sendToViewport, sendToNarration } = makeCtx();
    const tools = narrateTools(ctx);
    const narrate = tools.find(t => t.name === 'narrate');
    if (!narrate) throw new Error('narrate tool not registered');

    await narrate.handler({ text: 'hello' });

    expect(sendToNarration).toHaveBeenCalledWith('narration:caption', { text: 'hello', verbatim: false });
    expect(sendToViewport).not.toHaveBeenCalled();
  });

  it('dispatches narrate_verbatim via sendToNarration with verbatim=true', async () => {
    const { ctx, sendToViewport, sendToNarration } = makeCtx();
    const tools = narrateTools(ctx);
    const verbatim = tools.find(t => t.name === 'narrate_verbatim');
    if (!verbatim) throw new Error('narrate_verbatim tool not registered');

    await verbatim.handler({ text: 'world' });

    expect(sendToNarration).toHaveBeenCalledWith('narration:caption', { text: 'world', verbatim: true });
    expect(sendToViewport).not.toHaveBeenCalled();
  });

  it('still posts a controller SystemEvent for each narration', async () => {
    const { ctx, sendToController } = makeCtx();
    const tools = narrateTools(ctx);
    const narrate = tools.find(t => t.name === 'narrate');
    if (!narrate) throw new Error('narrate tool not registered');

    await narrate.handler({ text: 'event log entry' });

    expect(sendToController).toHaveBeenCalled();
    const [channel, payload] = sendToController.mock.calls[0]!;
    expect(channel).toBe('controller:system-event');
    expect((payload as { text: string }).text).toContain('narrate(');
  });
});
```

- [ ] **Step 2.2: Run the test and verify it fails**

Run: `pnpm test -- narration-routing`
Expected: tests fail — `sendToNarration` never called; `sendToViewport` called with `'viewport:narrate'`.

- [ ] **Step 2.3: Switch the dispatch target**

In `src/main/mcp/tools/narrate.ts`, replace both `sendToViewport` calls with `sendToNarration` and the channel constant with `NarrationCaption`:

```ts
import { z } from 'zod';
import type { ToolContext } from '../context';
import type { ToolDefinition } from '../registry';

function truncate(s: string, n = 80): string {
  return s.length > n ? s.slice(0, n) + '…' : s;
}

export function narrateTools(ctx: ToolContext): ToolDefinition[] {
  return [
    {
      name: 'narrate',
      description: 'Show a free-form narration caption on the Narration window and log it to chat.',
      inputSchema: z.object({ text: z.string().min(1) }),
      handler: async ({ text }) => {
        ctx.sendToNarration(ctx.CHANNELS['NarrationCaption']!, { text, verbatim: false });
        ctx.sendToController(ctx.CHANNELS['SystemEvent']!, { text: `narrate("${truncate(text)}")`, level: 'tool' });
        return { ok: true };
      },
    },
    {
      name: 'narrate_verbatim',
      description: 'Show a verbatim caption from a `say` block. Must be used in order for each `say` block.',
      inputSchema: z.object({ text: z.string().min(1) }),
      handler: async ({ text }) => {
        ctx.sendToNarration(ctx.CHANNELS['NarrationCaption']!, { text, verbatim: true });
        ctx.sendToController(ctx.CHANNELS['SystemEvent']!, { text: `narrate_verbatim("${truncate(text)}")`, level: 'tool' });
        return { ok: true };
      },
    },
  ];
}
```

- [ ] **Step 2.4: Run the test and verify it passes**

Run: `pnpm test -- narration-routing`
Expected: 3 tests pass.

- [ ] **Step 2.5: Run the full suite + typecheck**

Run: `pnpm typecheck && pnpm test`
Expected: typecheck clean; 68 tests pass (65 existing + 3 new).

- [ ] **Step 2.6: Commit**

```bash
git add src/main/mcp/tools/narrate.ts tests/narration-routing.test.ts
git commit -m "feat(narrate): dispatch to narration window via NarrationCaption channel"
```

---

## Task 3: Create the Narration window (scaffolding + main-process wiring)

**Files:**
- Create: `src/preload/narration.ts`
- Create: `src/renderer/narration/index.html`
- Create: `src/renderer/narration/main.tsx`
- Create: `src/renderer/narration/App.tsx`
- Modify: `src/renderer/shared/ipc-bridge.ts`
- Modify: `electron.vite.config.ts`
- Modify: `src/main/index.ts`

### Steps

- [ ] **Step 3.1: Add the narration preload**

Create `src/preload/narration.ts`:

```ts
import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import { CHANNELS } from '../shared/ipc-contracts';

type Unsubscribe = () => void;

contextBridge.exposeInMainWorld('narrationApi', {
  onNarrate: (cb: (text: string, verbatim: boolean) => void): Unsubscribe => {
    const handler = (_e: IpcRendererEvent, p: { text: string; verbatim: boolean }) =>
      cb(p.text, p.verbatim);
    ipcRenderer.on(CHANNELS.NarrationCaption, handler);
    return () => ipcRenderer.removeListener(CHANNELS.NarrationCaption, handler);
  },
});
```

- [ ] **Step 3.2: Add the narration renderer HTML**

Create `src/renderer/narration/index.html`:

```html
<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <title>agent_humanoide — Narration</title>
    <style>html, body, #root { height: 100%; margin: 0; background: #0a0a0a; color: #f3f4f6; font-family: -apple-system, system-ui, sans-serif; overflow: hidden; }</style>
  </head>
  <body>
    <div id="root"></div>
    <script type="module" src="./main.tsx"></script>
  </body>
</html>
```

- [ ] **Step 3.3: Add the renderer root**

Create `src/renderer/narration/main.tsx`:

```tsx
import React from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';

const rootEl = document.getElementById('root');
if (!rootEl) throw new Error('Missing #root');
createRoot(rootEl).render(<App />);
```

- [ ] **Step 3.4: Add the cross-fade caption component**

Create `src/renderer/narration/App.tsx`:

```tsx
import React, { useEffect, useState } from 'react';
import { getNarrationApi } from '../shared/ipc-bridge';

interface Caption {
  text: string;
  verbatim: boolean;
  id: number;
}

const FADE_MS = 300;

export function App() {
  const [current, setCurrent] = useState<Caption | null>(null);
  const [previous, setPrevious] = useState<Caption | null>(null);

  useEffect(() => {
    let counter = 0;
    const api = getNarrationApi();
    return api.onNarrate((text, verbatim) => {
      counter += 1;
      const next: Caption = { text, verbatim, id: counter };
      setCurrent(prev => {
        setPrevious(prev);
        window.setTimeout(() => {
          setPrevious(p => (p && p.id === prev?.id ? null : p));
        }, FADE_MS);
        return next;
      });
    });
  }, []);

  const baseStyle: React.CSSProperties = {
    position: 'absolute',
    inset: 0,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    textAlign: 'center',
    padding: '0 5vw',
    fontSize: 'clamp(32px, 4.5vw, 48px)',
    lineHeight: 1.3,
    color: '#f3f4f6',
    transition: `opacity ${FADE_MS}ms ease-in-out`,
    whiteSpace: 'pre-wrap',
  };

  return (
    <div style={{ position: 'relative', height: '100%', background: '#0a0a0a' }}>
      {previous && (
        <div
          key={`prev-${previous.id}`}
          style={{ ...baseStyle, opacity: 0, fontWeight: previous.verbatim ? 700 : 500 }}
        >
          {previous.text}
        </div>
      )}
      {current && (
        <div
          key={`cur-${current.id}`}
          style={{ ...baseStyle, opacity: 1, fontWeight: current.verbatim ? 700 : 500 }}
        >
          {current.text}
        </div>
      )}
    </div>
  );
}
```

- [ ] **Step 3.5: Add `NarrationApi` + `getNarrationApi` to the IPC bridge**

In `src/renderer/shared/ipc-bridge.ts`, append:

```ts
export interface NarrationApi {
  onNarrate: (cb: (text: string, verbatim: boolean) => void) => Unsubscribe;
}

export function getNarrationApi(): NarrationApi {
  const w = window as unknown as { narrationApi?: NarrationApi };
  if (!w.narrationApi) throw new Error('narrationApi not exposed on this window');
  return w.narrationApi;
}
```

Do not change `ViewportApi` yet — Task 5 strips `onNarrate` from it.

- [ ] **Step 3.6: Register narration in the Vite config**

In `electron.vite.config.ts`, add `narration` to both `preload.rollupOptions.input` and `renderer.rollupOptions.input`:

```ts
import { defineConfig, externalizeDepsPlugin } from 'electron-vite';
import react from '@vitejs/plugin-react';
import { resolve } from 'node:path';

export default defineConfig({
  main: {
    plugins: [externalizeDepsPlugin()],
    build: {
      rollupOptions: {
        input: {
          index: resolve('src/main/index.ts'),
        },
      },
    },
  },
  preload: {
    plugins: [externalizeDepsPlugin()],
    build: {
      rollupOptions: {
        input: {
          controller: resolve('src/preload/controller.ts'),
          viewport: resolve('src/preload/viewport.ts'),
          narration: resolve('src/preload/narration.ts'),
        },
      },
    },
  },
  renderer: {
    root: resolve('src/renderer'),
    resolve: { alias: { '@shared': resolve('src/shared') } },
    build: {
      rollupOptions: {
        input: {
          controller: resolve('src/renderer/controller/index.html'),
          viewport: resolve('src/renderer/viewport/index.html'),
          narration: resolve('src/renderer/narration/index.html'),
        },
      },
    },
    plugins: [react()],
  },
});
```

- [ ] **Step 3.7: Wire `createNarrationWindow` + `sendToNarration` in main**

In `src/main/index.ts`:

1. Add `narrationWin` next to `viewportWin`:

```ts
let controllerWin: BrowserWindow | null = null;
let viewportWin: BrowserWindow | null = null;
let narrationWin: BrowserWindow | null = null;
let toolServer: HttpToolServer | null = null;
```

2. Widen the `loadRenderer` `name` parameter:

```ts
function loadRenderer(win: BrowserWindow, name: 'controller' | 'viewport' | 'narration') {
  const devUrl = process.env['ELECTRON_RENDERER_URL'];
  if (devUrl) win.loadURL(`${devUrl}/${name}/index.html`);
  else win.loadFile(resolve(__dirname, `../renderer/${name}/index.html`));
}
```

3. Replace the temporary stub from Task 1.3 with the real helper, and add `createNarrationWindow`. Place these next to the existing `sendToViewport` / `createViewportWindow`:

```ts
function sendToNarration<T>(channel: string, payload: T): void {
  if (!narrationWin || narrationWin.isDestroyed()) {
    narrationWin = createNarrationWindow();
    narrationWin.webContents.once('did-finish-load', () => {
      if (narrationWin && !narrationWin.isDestroyed()) {
        narrationWin.webContents.send(channel, payload);
      }
    });
    return;
  }
  narrationWin.webContents.send(channel, payload);
}

function createNarrationWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1280, height: 260,
    title: 'agent_humanoide — Narration',
    backgroundColor: '#0a0a0a',
    frame: false,
    webPreferences: {
      preload: resolve(__dirname, '../preload/narration.mjs'),
      contextIsolation: true,
      sandbox: false,
    },
  });
  win.on('closed', () => { if (narrationWin === win) narrationWin = null; });
  if (!app.isPackaged) win.webContents.openDevTools({ mode: 'detach' });
  loadRenderer(win, 'narration');
  narrationWin = win;
  return win;
}
```

4. Update `buildToolContext` to use the real helper:

```ts
function buildToolContext(): ToolContext {
  return {
    performer, stateMachine, browser, terminal,
    sendToController, sendToViewport, sendToNarration,
    switchSurface,
    CHANNELS, sleep,
  };
}
```

5. Inside `app.whenReady().then(async () => { … })`, add `createNarrationWindow()` next to the existing window creators:

```ts
app.whenReady().then(async () => {
  createControllerWindow();
  createViewportWindow();
  createNarrationWindow();
  // ...rest unchanged...
});
```

6. Extend the autostart `Promise.all` to wait for all three renderers:

```ts
Promise.all([
  whenWebContentsReady(controllerWin),
  whenWebContentsReady(viewportWin),
  whenWebContentsReady(narrationWin),
])
```

7. Add the narration window to the `activate` recreation block:

```ts
app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) {
    createControllerWindow();
    createViewportWindow();
    createNarrationWindow();
  }
});
```

- [ ] **Step 3.8: Verify typecheck and tests**

Run: `pnpm typecheck && pnpm test`
Expected: typecheck clean; 68 tests pass.

- [ ] **Step 3.9: Smoke test in dev**

Run: `pnpm dev`
Expected: three windows open. The narration window is frameless, dark, blank. (No narrate has fired yet.)

Stop with `Ctrl+C`.

- [ ] **Step 3.10: Commit**

```bash
git add src/preload/narration.ts src/renderer/narration src/renderer/shared/ipc-bridge.ts electron.vite.config.ts src/main/index.ts
git commit -m "feat(narration): add frameless narration window with cross-fade captions"
```

---

## Task 4: Verify end-to-end narration via autostart loop

**Files:** (no changes — verification only)

### Steps

- [ ] **Step 4.1: Run the autostart loop**

```bash
rm -f /tmp/humanoide-dev.log
HUMANOIDE_AUTOSTART=1 pnpm dev > /tmp/humanoide-dev.log 2>&1 &
until grep -qE 'end_demo|CLI exited|timed out' /tmp/humanoide-dev.log; do sleep 5; done
grep '\[http\] -> tool narrate' /tmp/humanoide-dev.log | wc -l
```

Expected: ≥ 1 narrate hit. The dev log reaches `end_demo` without errors.

- [ ] **Step 4.2: Manual smoke**

While the run is live (or rerun without redirection), confirm visually:

- Captions appear in the Narration window (large, centered text).
- Cross-fades between successive narrations are smooth.
- The viewport still shows the bottom caption strip (it'll be removed in Task 5). This is expected at this stage.

- [ ] **Step 4.3: Stop the dev server**

```bash
pkill -f electron-vite || true
```

No commit — verification only. Proceed to Task 5 if both expectations held; otherwise stop and debug.

---

## Task 5: Remove the Viewport caption strip and retire `Narrate` channel

**Files:**
- Modify: `src/preload/viewport.ts`
- Modify: `src/renderer/viewport/App.tsx`
- Modify: `src/renderer/shared/ipc-bridge.ts`
- Modify: `src/shared/ipc-contracts.ts`

### Steps

- [ ] **Step 5.1: Drop `onNarrate` from the viewport preload**

In `src/preload/viewport.ts`, remove the `onNarrate` entry:

```ts
import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import { CHANNELS } from '../shared/ipc-contracts';

type Unsubscribe = () => void;

function on<P>(channel: string, cb: (payload: P) => void): Unsubscribe {
  const handler = (_e: IpcRendererEvent, payload: P) => cb(payload);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
}

contextBridge.exposeInMainWorld('viewportApi', {
  onSurfaceSwitch: (cb: (surface: 'browser' | 'terminal') => void): Unsubscribe =>
    on<{ surface: 'browser' | 'terminal' }>(CHANNELS.SurfaceSwitch, p => cb(p.surface)),
  onTerminalData: (cb: (chunk: string) => void): Unsubscribe =>
    on<{ chunk: string }>(CHANNELS.TerminalData, p => cb(p.chunk)),
  sendTerminalInput: (chunk: string) => ipcRenderer.send(CHANNELS.TerminalInput, { chunk }),
});
```

- [ ] **Step 5.2: Drop the caption from the viewport renderer**

Rewrite `src/renderer/viewport/App.tsx`:

```tsx
import React, { useEffect, useState } from 'react';
import { TerminalView } from './components/Terminal';
import { getViewportApi } from '../shared/ipc-bridge';

export function App() {
  const [surface, setSurface] = useState<'terminal' | 'browser'>('terminal');

  useEffect(() => {
    const api = getViewportApi();
    return api.onSurfaceSwitch(s => setSurface(s));
  }, []);

  return (
    <div style={{ height: '100%', position: 'relative', background: '#0a0a0a' }}>
      {surface === 'terminal' ? (
        <TerminalView />
      ) : (
        <div style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#666' }}>
          Browser surface — host BrowserView is overlaid by main process.
        </div>
      )}
    </div>
  );
}
```

- [ ] **Step 5.3: Drop `onNarrate` from `ViewportApi`**

In `src/renderer/shared/ipc-bridge.ts`, remove `onNarrate` from the `ViewportApi` interface:

```ts
export interface ViewportApi {
  onSurfaceSwitch: (cb: (s: 'browser' | 'terminal') => void) => Unsubscribe;
  onTerminalData: (cb: (chunk: string) => void) => Unsubscribe;
  sendTerminalInput: (chunk: string) => void;
}
```

(Leave `NarrationApi` + `getNarrationApi` from Task 3 in place.)

- [ ] **Step 5.4: Remove the `Narrate` channel constant**

In `src/shared/ipc-contracts.ts`, delete the `Narrate: 'viewport:narrate',` line. Result:

```ts
export const CHANNELS = {
  // Controller → main
  ChatSend: 'controller:chat:send',
  TransportStart: 'controller:transport:start',
  TransportPause: 'controller:transport:pause',
  TransportResume: 'controller:transport:resume',
  TransportStop: 'controller:transport:stop',
  ListRunbooks: 'controller:runbooks:list',
  // Main → controller
  ChatAgentText: 'controller:chat:agent-text',
  SystemEvent: 'controller:system-event',
  StateUpdate: 'controller:state-update',
  // Main → viewport
  SurfaceSwitch: 'viewport:surface:switch',
  TerminalData: 'viewport:terminal:data',
  CursorMove: 'viewport:cursor:move',
  // Main → narration
  NarrationCaption: 'narration:caption',
  // Viewport → main
  TerminalInput: 'viewport:terminal:input',
} as const;
```

- [ ] **Step 5.5: Update the routing test to drop the now-bogus `Narrate` channel**

In `tests/narration-routing.test.ts`, remove the `Narrate` entry from the test's `CHANNELS` mock (the test should not reference channels that no longer exist on `CHANNELS`):

```ts
    CHANNELS: {
      NarrationCaption: 'narration:caption',
      SystemEvent: 'controller:system-event',
    },
```

- [ ] **Step 5.6: Verify typecheck and tests**

Run: `pnpm typecheck && pnpm test`
Expected: typecheck clean (any stray reference to `CHANNELS.Narrate` would fail here); 68 tests pass.

- [ ] **Step 5.7: Commit**

```bash
git add src/preload/viewport.ts src/renderer/viewport/App.tsx src/renderer/shared/ipc-bridge.ts src/shared/ipc-contracts.ts tests/narration-routing.test.ts
git commit -m "refactor(viewport): drop caption strip and Narrate channel"
```

---

## Task 6: Persistent + larger browser cursor overlay

**Files:**
- Modify: `src/main/surfaces/browser.ts`
- Modify: `src/main/index.ts` (drop redundant manual injection)

### Steps

- [ ] **Step 6.1: Enlarge the overlay and add the pulse ring**

In `src/main/surfaces/browser.ts`, replace `injectCursorOverlay`'s `js` string with:

```ts
  async injectCursorOverlay(): Promise<void> {
    if (!this.view) throw new Error('Browser surface not attached');
    const js = `
      (function() {
        if (window.__humanoideCursor && document.documentElement.contains(window.__humanoideCursor)) return;
        const el = document.createElement('div');
        el.id = '__humanoide_cursor';
        Object.assign(el.style, {
          position: 'fixed', width: '44px', height: '44px', pointerEvents: 'none',
          zIndex: '2147483647', transform: 'translate(-22px, -22px)',
          left: '0px', top: '0px',
        });
        el.innerHTML = ''
          + '<div style="position:absolute;inset:0;border-radius:50%;'
          +   'background:radial-gradient(circle, rgba(91,141,239,1) 0%, rgba(91,141,239,0.35) 55%, transparent 70%);"></div>'
          + '<div style="position:absolute;inset:0;border-radius:50%;'
          +   'border:2px solid rgba(91,141,239,0.8);'
          +   'animation: __humanoide_pulse 1.4s ease-out infinite;"></div>'
          + '<style>@keyframes __humanoide_pulse {'
          +   '0% { transform: scale(0.6); opacity: 0.9; }'
          +   '100% { transform: scale(1.6); opacity: 0; }'
          + '}</style>';
        document.documentElement.appendChild(el);
        window.__humanoideCursor = el;
        window.__humanoideCursorMove = (x, y) => { el.style.left = x + 'px'; el.style.top = y + 'px'; };
      })();
    `;
    await this.view.webContents.executeJavaScript(js, true);
  }
```

(String-concat avoids escaping pitfalls in the nested template literal.)

- [ ] **Step 6.2: Re-inject on every `did-finish-load`**

In the same file, in `attach(host)`, after `this.view = new BrowserView(...)` and the user-agent block (which ends with the `try/catch` that attaches the debugger), wire a load listener:

```ts
    this.view.webContents.on('did-finish-load', () => {
      this.injectCursorOverlay().catch(() => { /* page may have unloaded */ });
    });
```

The existing idempotency guard (`if (window.__humanoideCursor && ...) return;`) makes the first injection a no-op when paired with the explicit one currently in `startDemo`.

- [ ] **Step 6.3: Drop the now-redundant explicit injection from `index.ts`**

In `src/main/index.ts`, `startDemo`, remove the `await browser.injectCursorOverlay();` line. The block becomes:

```ts
    if (parsed.frontmatter.surface === 'browser' && parsed.frontmatter.start_url) {
      try {
        await browser.goto(parsed.frontmatter.start_url);
      } catch (navErr) {
        sendToController(CHANNELS.SystemEvent, {
          text: `start_url navigation failed: ${String(navErr)} — the agent can retry from chat`,
          level: 'error',
        });
      }
    } else if (parsed.frontmatter.surface === 'terminal' && parsed.frontmatter.start_command) {
      terminal.write(parsed.frontmatter.start_command + '\r');
    }
```

(The `did-finish-load` listener wired in Step 6.2 now handles overlay injection for both the initial `start_url` load and every subsequent `browser_goto`.)

- [ ] **Step 6.4: Verify typecheck and tests**

Run: `pnpm typecheck && pnpm test`
Expected: typecheck clean; 68 tests pass.

- [ ] **Step 6.5: Smoke test cursor persistence**

```bash
rm -f /tmp/humanoide-dev.log
HUMANOIDE_AUTOSTART=1 pnpm dev > /tmp/humanoide-dev.log 2>&1 &
until grep -qE 'end_demo|CLI exited|timed out' /tmp/humanoide-dev.log; do sleep 5; done
```

Expected: the run reaches `end_demo`. Visually (replay): the cursor is a ~44px glowing dot with a slow pulse ring, and it remains visible after any `browser_goto` in the runbook (look for multiple `[http] -> tool browser_goto` lines and confirm the cursor reappears each time during a manual rerun).

```bash
pkill -f electron-vite || true
```

- [ ] **Step 6.6: Commit**

```bash
git add src/main/surfaces/browser.ts src/main/index.ts
git commit -m "feat(browser): enlarge cursor overlay and persist it across navigations"
```

---

## Task 7: Final verification

**Files:** (no changes — verification only)

### Steps

- [ ] **Step 7.1: Typecheck**

Run: `pnpm typecheck`
Expected: clean.

- [ ] **Step 7.2: Tests**

Run: `pnpm test`
Expected: 68/68 pass (65 pre-existing + 3 narration routing).

- [ ] **Step 7.3: Autostart end-to-end**

```bash
rm -f /tmp/humanoide-dev.log
HUMANOIDE_AUTOSTART=1 pnpm dev > /tmp/humanoide-dev.log 2>&1 &
until grep -qE 'end_demo|CLI exited|timed out' /tmp/humanoide-dev.log; do sleep 5; done
grep '\[http\]' /tmp/humanoide-dev.log | tail -50
```

Expected: the log reaches `end_demo`. The tail of `[http]` lines shows narrate, browser/terminal tool calls all returning `ok`, ending with `end_demo`.

- [ ] **Step 7.4: Manual smoke checklist**

While the run is live, confirm:

1. Three windows open on startup.
2. Narration window is frameless, dark, blank initially.
3. First narrate fires → text appears with no flash.
4. Subsequent narrates cross-fade smoothly (~300ms).
5. Close the Narration window → next narrate reopens it and shows the caption.
6. Viewport has zero caption strip during both browser and terminal phases.
7. Browser cursor overlay is large + pulsing; survives `browser_goto` to a new page.

- [ ] **Step 7.5: Stop the dev server**

```bash
pkill -f electron-vite || true
```

- [ ] **Step 7.6: Acceptance criteria sign-off (from the spec)**

Verify each:

1. ✅ Three windows on `pnpm dev` startup.
2. ✅ `HUMANOIDE_AUTOSTART=1 pnpm dev` reaches `end_demo` with zero errors.
3. ✅ Narrations visible in the Narration window throughout the entire demo.
4. ✅ Viewport shows ONLY the surface; large pulsing cursor overlay on the browser surface.
5. ✅ 65 existing tests still pass; ≥1 new test (we have 3) exercises narration routing.
6. ✅ `pnpm typecheck` clean.

If any criterion fails, stop and debug.

---

## Out of scope (reminder; do not implement)

- Reintroducing MCP, `mcp-stdio-runner`, or `--mcp-config` flags.
- `cursor-agent` (Cursor CLI) support.
- Touching the runbook YAML schema or `ToolRegistry`.
- Voice/TTS, recording, multi-window arrangements.
- New IPC channels beyond `NarrationCaption`.
