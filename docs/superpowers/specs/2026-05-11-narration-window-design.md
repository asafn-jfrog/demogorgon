# Narration Window Split — Design

**Date:** 2026-05-11
**Status:** Approved (brainstorming complete; implementation plan to follow)
**Scope:** Move the agent's `narrate`/`narrate_verbatim` output off the Viewport and into its own dedicated Electron window. Strip the caption strip from the Viewport. Make the in-page browser cursor overlay more prominent and persistent across navigations.

---

## 1. Problem

`agent_humanoide` runs live demos through a Claude Code agent that calls tools (`narrate`, `browser_goto`, `terminal_run`, etc.) via a bash wrapper that POSTs to a local HTTP tool server in the Electron main process.

Today there are two windows:

- **Controller** — chat + state + event log.
- **Viewport** — full-bleed surface (browser BrowserView or terminal xterm) with a caption overlay at the bottom. The Viewport is what the presenter shares on Zoom/Meet.

The caption overlay does not display on top of the browser surface. Electron's `BrowserView` is a native subview overlaid on the entire host renderer; any React-DOM overlay (`src/renderer/viewport/App.tsx:25-28`, `zIndex: 10`) ends up *behind* the BrowserView. Captions are only visible during the terminal phase.

## 2. Desired state

Three windows on app launch:

1. **Controller** — unchanged.
2. **Viewport** — shows ONLY the surface (browser BrowserView or terminal xterm). No caption strip. A large, pulsing cursor overlay (injected into the page) marks the agent's click location during the browser phase.
3. **Narration (new)** — full-bleed, dark, frameless. Shows ONLY the agent's current narration as large readable text, cross-fading between captions. This is a second window the presenter shares (alongside the Viewport).

## 3. Architecture overview

| Window | Purpose | Preload | Renderer |
|---|---|---|---|
| Controller | Demo controls, chat, event log | `controller.ts` | `renderer/controller` |
| Viewport | Surface only (BrowserView or xterm), plus in-page cursor overlay | `viewport.ts` (trimmed) | `renderer/viewport` (caption removed) |
| **Narration (new)** | Full-bleed centered caption text | `narration.ts` (new) | `renderer/narration` (new) |

Main process gains:

- `narrationWin: BrowserWindow | null`
- `createNarrationWindow()` (analogous to existing creators)
- `sendToNarration<T>(channel, payload)` helper

The `narrate` tool dispatches **only** to the Narration window via a new IPC channel `narration:caption`. Viewport loses its narrate handling and its caption div.

## 4. Key design decisions

| Decision | Choice | Rationale |
|---|---|---|
| Narration window framing | **Frameless, 1280×260, dark, no `alwaysOnTop`** | Clean for sharing on Zoom/Meet; wide-and-short shape sits naturally below the Viewport. No floating-above-everything surprise. |
| Caption lifecycle | **Stay until next narrate, ~300ms cross-fade** | No blank screen during long tool calls. Matches presenter intuition: nothing ever unexpectedly disappears. |
| Close behavior | **Auto-recreate on next narrate** | Robust against accidental close; demo never silently loses narration. |
| Cursor overlay | **44px glowing dot + pulse ring** | Single most-visible element on the browser surface (no caption strip now). Pure DOM, no new assets. |
| Routing | **Dedicated `sendToNarration` + `NarrationCaption` channel** | Clean separation; viewport no longer receives narrate at all. Avoids the misnomer trap of keeping `viewport:narrate` for the narration window. |
| Cursor re-injection | **`did-finish-load` listener in `BrowserController.attach()`** | Persistent across `browser_goto` and any other in-page navigation. The existing `injectCursorOverlay()` JS is idempotent. |

## 5. IPC contract changes

In `src/shared/ipc-contracts.ts`:

```ts
export const CHANNELS = {
  // ... existing ...
  // Main → viewport
- Narrate: 'viewport:narrate',
  SurfaceSwitch: 'viewport:surface:switch',
  TerminalData: 'viewport:terminal:data',
  CursorMove: 'viewport:cursor:move',
  // Main → narration
+ NarrationCaption: 'narration:caption',
  // Viewport → main
  TerminalInput: 'viewport:terminal:input',
} as const;
```

`NarrateEventSchema` (`{ text: string; verbatim: boolean }`) is reused as-is — the payload doesn't change, only the channel.

## 6. Main-process changes (`src/main/index.ts`)

```ts
let narrationWin: BrowserWindow | null = null;

function sendToNarration<T>(channel: string, payload: T): void {
  if (!narrationWin || narrationWin.isDestroyed()) {
    narrationWin = createNarrationWindow();
    narrationWin.webContents.once('did-finish-load', () =>
      narrationWin?.webContents.send(channel, payload),
    );
    return;
  }
  narrationWin.webContents.send(channel, payload);
}

function createNarrationWindow() {
  narrationWin = new BrowserWindow({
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
  narrationWin.on('closed', () => { narrationWin = null; });
  if (!app.isPackaged) narrationWin.webContents.openDevTools({ mode: 'detach' });
  loadRenderer(narrationWin, 'narration');
  return narrationWin;
}
```

Additional wiring:

- `loadRenderer` widens its `name` param to `'controller' | 'viewport' | 'narration'`.
- `app.whenReady()` calls `createNarrationWindow()` alongside the existing creators.
- `app.on('activate')` recreation block creates all three windows.
- Autostart `Promise.all` waits for all three renderers' `did-finish-load`.

In `src/main/mcp/context.ts`, `ToolContext` gains `sendToNarration: <T>(channel: string, payload: T) => void`. `buildToolContext()` wires it through.

In `src/main/mcp/tools/narrate.ts`, replace `ctx.sendToViewport(ctx.CHANNELS.Narrate, …)` with `ctx.sendToNarration(ctx.CHANNELS.NarrationCaption, …)`.

## 7. New files

### `src/preload/narration.ts`

Minimal preload, exposes `narrationApi.onNarrate` only:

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

### `src/renderer/shared/ipc-bridge.ts`

Add `NarrationApi { onNarrate }` and `getNarrationApi()` (mirroring `getViewportApi()`). Remove `onNarrate` from `ViewportApi`.

### `src/renderer/narration/index.html`

Minimal HTML; `body { margin: 0; background: #0a0a0a; }`; mounts `<div id="root">` and loads `main.tsx`.

### `src/renderer/narration/main.tsx`

Standard React 18 entry:

```tsx
import { createRoot } from 'react-dom/client';
import { App } from './App';
createRoot(document.getElementById('root')!).render(<App />);
```

### `src/renderer/narration/App.tsx`

Full-bleed caption component. Behavior:

- Subscribes to `narrationApi.onNarrate`.
- Two pieces of state: `currentCaption` (rendered with opacity 1) and `previousCaption` (rendered with opacity 0, fading out).
- On each new narrate: `previousCaption = currentCaption; currentCaption = new;` 300ms CSS transition cross-fades them. `previousCaption` clears after 300ms.
- Layout: `display: flex; align-items: center; justify-content: center; height: 100vh;`
- Text: `font-size: clamp(32px, 4.5vw, 48px); line-height: 1.3; max-width: 90vw; text-align: center; color: #f3f4f6;`
- Verbatim narrations: `font-weight: 700`. Non-verbatim: `font-weight: 500`.
- No surface, no controls, no scrollbars. Empty (dark) until the first narrate fires.

## 8. Viewport renderer cleanup (`src/renderer/viewport/App.tsx`)

Strip narrate state, effect subscription, and the caption `<div>`. Result is roughly:

```tsx
export function App() {
  const [surface, setSurface] = useState<'terminal' | 'browser'>('terminal');
  useEffect(() => {
    const api = getViewportApi();
    return api.onSurfaceSwitch(s => setSurface(s));
  }, []);
  return (
    <div style={{ height: '100%', position: 'relative', background: '#0a0a0a' }}>
      {surface === 'terminal' ? <TerminalView /> : (
        <div style={{ position: 'absolute', inset: 0, display: 'flex',
                      alignItems: 'center', justifyContent: 'center', color: '#666' }}>
          Browser surface — host BrowserView is overlaid by main process.
        </div>
      )}
    </div>
  );
}
```

`src/preload/viewport.ts` drops `onNarrate`. Remaining: `onSurfaceSwitch`, `onTerminalData`, `sendTerminalInput`.

## 9. Cursor overlay changes (`src/main/surfaces/browser.ts`)

### 9.1 Persistent re-injection across navigations

In `attach(host)`, after creating the BrowserView, wire a listener:

```ts
this.view.webContents.on('did-finish-load', () => {
  this.injectCursorOverlay().catch(() => { /* page may be gone */ });
});
```

The existing `injectCursorOverlay()` JS is idempotent (guards on `window.__humanoideCursor`). Re-injection on the first load is a no-op.

Remove the explicit `await browser.injectCursorOverlay()` call after the initial `goto` in `src/main/index.ts` — the listener is now authoritative.

### 9.2 Bigger overlay with pulse ring

Replace the inline JS in `injectCursorOverlay()` so the visible element is 44px, with a radial-glow inner dot and an animated 1.4s pulse ring:

```ts
const el = document.createElement('div');
el.id = '__humanoide_cursor';
Object.assign(el.style, {
  position: 'fixed', width: '44px', height: '44px', pointerEvents: 'none',
  zIndex: '2147483647', transform: 'translate(-22px, -22px)',
  left: '0px', top: '0px',
});
el.innerHTML = `
  <div style="position:absolute;inset:0;border-radius:50%;
    background:radial-gradient(circle, rgba(91,141,239,1) 0%, rgba(91,141,239,0.35) 55%, transparent 70%);"></div>
  <div style="position:absolute;inset:0;border-radius:50%;
    border:2px solid rgba(91,141,239,0.8);
    animation: __humanoide_pulse 1.4s ease-out infinite;"></div>
  <style>
    @keyframes __humanoide_pulse {
      0%   { transform: scale(0.6); opacity: 0.9; }
      100% { transform: scale(1.6); opacity: 0; }
    }
  </style>
`;
document.documentElement.appendChild(el);
window.__humanoideCursor = el;
window.__humanoideCursorMove = (x, y) => { el.style.left = x + 'px'; el.style.top = y + 'px'; };
```

`translate(-22px, -22px)` centers the 44px element on the click point (was `-2px, -2px` for the 20px version).

## 10. Build config (`electron.vite.config.ts`)

```ts
preload: {
  build: { rollupOptions: { input: {
    controller: resolve('src/preload/controller.ts'),
    viewport:   resolve('src/preload/viewport.ts'),
    narration:  resolve('src/preload/narration.ts'),
  } } },
},
renderer: {
  build: { rollupOptions: { input: {
    controller: resolve('src/renderer/controller/index.html'),
    viewport:   resolve('src/renderer/viewport/index.html'),
    narration:  resolve('src/renderer/narration/index.html'),
  } } },
},
```

## 11. Testing

### Static

- `pnpm typecheck` clean (catches the `ToolContext` field addition + channel rename everywhere).

### Unit tests

- `tests/narration-routing.test.ts` (new) — spy on `sendToNarration` / `sendToViewport`; call the narrate tool with `{ text, verbatim }`; assert `sendToNarration` was invoked with `CHANNELS.NarrationCaption` and `sendToViewport` was **not** invoked with any narrate channel.
- `tests/narration-window-recreate.test.ts` (optional, light-touch) — verify `sendToNarration` triggers `createNarrationWindow()` when `narrationWin === null`. If mocking Electron's `BrowserWindow` cleanly proves painful, replace with a manual checklist item and skip.

### Integration (existing autostart loop)

```bash
rm -f /tmp/humanoide-dev.log
HUMANOIDE_AUTOSTART=1 pnpm dev > /tmp/humanoide-dev.log 2>&1 &
until grep -qE 'end_demo|CLI exited|timed out' /tmp/humanoide-dev.log; do sleep 5; done
grep '\[http\]' /tmp/humanoide-dev.log
```

Expected: each tool call appears as `[http] -> tool <name>` / `[http] <- tool <name> ok`. The full agent flow completes through `end_demo`.

### Manual smoke checklist

1. Three windows open on `pnpm dev` startup.
2. Narration window is frameless, dark, blank.
3. First narrate fires → text appears with no flash.
4. Subsequent narrates cross-fade smoothly (~300ms).
5. Close Narration window → next narrate reopens it and shows the caption.
6. Viewport has zero caption strip during both browser and terminal phases.
7. Browser cursor overlay is large + pulsing; survives `browser_goto` to a new page.

## 12. Acceptance criteria

1. Three windows on `pnpm dev` startup.
2. `HUMANOIDE_AUTOSTART=1 pnpm dev` reaches `end_demo` with zero errors.
3. Narrations visible in the Narration window throughout the entire demo — browser phase, terminal phase, transitions.
4. Viewport shows ONLY the surface (no caption strip). In browser surface, a large pulsing cursor overlay marks the click target.
5. Existing 65 tests still pass; ≥1 new test exercises narration routing.
6. `pnpm typecheck` clean.

## 13. Out of scope

- Reintroducing MCP, `mcp-stdio-runner`, or `--mcp-config` flags. HTTP + bash wrapper transport stays.
- Adding `cursor-agent` (Cursor CLI) support — claude-only.
- Touching the runbook YAML schema or `ToolRegistry`. Only narrate dispatch + window plumbing.
- Voice/TTS, recording, multi-window arrangements, or any feature beyond what's enumerated.
- New IPC channels beyond `NarrationCaption`. The existing `Narrate` constant is renamed/replaced, not duplicated.

## 14. Files touched (summary)

**Modify:**
- `src/shared/ipc-contracts.ts` — remove `Narrate`, add `NarrationCaption`.
- `src/main/index.ts` — `narrationWin`, `createNarrationWindow`, `sendToNarration`, three-window startup, autostart wait, `loadRenderer` widening.
- `src/main/mcp/context.ts` — `ToolContext.sendToNarration`.
- `src/main/mcp/tools/narrate.ts` — switch dispatch target.
- `src/main/surfaces/browser.ts` — `did-finish-load` re-inject listener; 44px overlay with pulse ring.
- `src/preload/viewport.ts` — drop `onNarrate`.
- `src/renderer/viewport/App.tsx` — drop caption state/effect/div.
- `src/renderer/shared/ipc-bridge.ts` — drop `onNarrate` from `ViewportApi`; add `NarrationApi` + `getNarrationApi`.
- `electron.vite.config.ts` — add narration to preload + renderer inputs.

**Add:**
- `src/preload/narration.ts`
- `src/renderer/narration/index.html`
- `src/renderer/narration/main.tsx`
- `src/renderer/narration/App.tsx`
- `tests/narration-routing.test.ts`
- `tests/narration-window-recreate.test.ts` (optional)
