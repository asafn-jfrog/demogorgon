# Narration Frog Avatar Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a pixel-art frog avatar to the top of the Narration window that mouth-flaps while TTS audio plays and idles when silent.

**Architecture:** Renderer-only. A pure state machine derives a `speaking` flag from the existing `narration:audio` event stream the Narration window already receives. A small React component renders one frame of a 2×4 sprite sheet, cycling speak frames on a `setInterval` while `speaking` is true. App.tsx switches to a column layout with the frog section above the existing caption stage. The main process change is a one-line window height bump (260 → 460).

**Tech Stack:** Electron 32 + electron-vite, React 18, TypeScript (strict, `noUncheckedIndexedAccess`), Vitest 2.x (node environment), Vite asset import for the PNG.

**Spec:** [`docs/superpowers/specs/2026-05-12-narration-frog-avatar-design.md`](../specs/2026-05-12-narration-frog-avatar-design.md)

---

## Files

**Create:**
- `resources/frog/frog-sprite.png` — user-provided 2×4 sprite (PNG, transparent bg)
- `resources/frog/README.md` — documents frame map
- `src/renderer/narration/assets.d.ts` — TS module declaration for `*.png` imports
- `src/renderer/narration/speak-state-machine.ts` — pure logic deriving `speaking` from audio events
- `src/renderer/narration/speak-state-machine.test.ts` — vitest unit tests with fake timers
- `src/renderer/narration/use-speak-state.ts` — thin React hook wrapping the state machine
- `src/renderer/narration/frog-avatar.tsx` — sprite-sheet renderer + frame cycler

**Modify:**
- `src/renderer/narration/App.tsx` — column layout, mounts `<FrogAvatar>` and `useSpeakState`
- `src/main/index.ts:97` — narration window height 260 → 460

---

### Task 1: Place sprite asset and document the frame map

**Files:**
- Create: `resources/frog/frog-sprite.png`
- Create: `resources/frog/README.md`

- [ ] **Step 1: Save the sprite PNG**

Save the user-provided sprite (2 rows × 4 columns, transparent background) as `resources/frog/frog-sprite.png`. The file must exist before Task 5's typecheck/build will succeed.

Run: `mkdir -p resources/frog && ls resources/frog/frog-sprite.png`
Expected: file exists. If you don't have the source PNG yet, place any 8-frame placeholder PNG with the same 2×4 layout so the build stays green; the constants don't change.

- [ ] **Step 2: Write the README documenting the frame map**

Create `resources/frog/README.md`:

```markdown
# Frog sprite

`frog-sprite.png` is a 2-row × 4-column grid of pixel-art frog faces, transparent background.

Frame indices (left-to-right, top-to-bottom):

```
[0] [1] [2] [3]
[4] [5] [6] [7]
```

| Index | Pose                       | Used by              |
|-------|----------------------------|----------------------|
| 0     | closed-mouth smile         | speak loop           |
| 1     | small open-mouth smile     | speak loop           |
| 2     | round-O open mouth         | speak loop           |
| 3     | big laugh / wink           | reserved (future)    |
| 4     | wide-open mouth (shock)    | speak loop           |
| 5     | slight smile, mouth open   | idle                 |
| 6     | neutral open mouth         | speak loop           |
| 7     | closed-mouth smile (alt)   | reserved (future)    |

Constants live in `src/renderer/narration/frog-avatar.tsx`:
- `IDLE_FRAME = 5`
- `SPEAK_FRAMES = [0, 1, 6, 2, 0, 4]` cycled at 8 fps
```

- [ ] **Step 3: Commit**

```bash
git add resources/frog/frog-sprite.png resources/frog/README.md
git commit -m "feat(narration): add frog sprite asset and frame-map docs"
```

---

### Task 2: Add a `*.png` TypeScript module declaration

**Files:**
- Create: `src/renderer/narration/assets.d.ts`

The renderer is built by Vite which resolves PNG imports to URLs, but TypeScript needs a module declaration to accept `import frog from '...png'`. Adding it scoped to the narration folder keeps the surface tight.

- [ ] **Step 1: Create the declaration file**

Create `src/renderer/narration/assets.d.ts`:

```ts
declare module '*.png' {
  const src: string;
  export default src;
}
```

- [ ] **Step 2: Run typecheck**

Run: `npm run typecheck`
Expected: PASS (no new errors). This step is a precondition; it should already pass with the existing code.

- [ ] **Step 3: Commit**

```bash
git add src/renderer/narration/assets.d.ts
git commit -m "chore(renderer): allow PNG imports in narration window"
```

---

### Task 3: Build the speak-state machine (TDD)

**Files:**
- Create: `src/renderer/narration/speak-state-machine.ts`
- Test: `src/renderer/narration/speak-state-machine.test.ts`

The state machine consumes `NarrationAudioPayload` events and calls `onChange(speaking)` whenever the flag flips. It is pure (no React) and accepts an injectable `timers` object so vitest fake timers control it cleanly. The hook in Task 4 wires it to React state.

- [ ] **Step 1: Write the failing test**

Create `src/renderer/narration/speak-state-machine.test.ts`:

```ts
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createSpeakStateMachine, SPEAK_GRACE_MS } from './speak-state-machine';

function setup() {
  const onChange = vi.fn<(s: boolean) => void>();
  const machine = createSpeakStateMachine(onChange);
  return { onChange, machine };
}

describe('speak-state-machine', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
  });

  it('does not invoke onChange before any event arrives', () => {
    const { onChange } = setup();
    expect(onChange).not.toHaveBeenCalled();
  });

  it('flips to speaking=true on play', () => {
    const { onChange, machine } = setup();
    machine.handle({ kind: 'play', id: 1, samples: new Float32Array(), sampleRate: 22050 });
    expect(onChange).toHaveBeenLastCalledWith(true);
  });

  it('flips to speaking=false after SPEAK_GRACE_MS of silence', () => {
    const { onChange, machine } = setup();
    machine.handle({ kind: 'play', id: 1, samples: new Float32Array(), sampleRate: 22050 });
    onChange.mockClear();
    vi.advanceTimersByTime(SPEAK_GRACE_MS - 1);
    expect(onChange).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(onChange).toHaveBeenLastCalledWith(false);
  });

  it('stays speaking across two play events within the grace window', () => {
    const { onChange, machine } = setup();
    machine.handle({ kind: 'play', id: 1, samples: new Float32Array(), sampleRate: 22050 });
    vi.advanceTimersByTime(50);
    machine.handle({ kind: 'play', id: 2, samples: new Float32Array(), sampleRate: 22050 });
    // Only the initial true should have been emitted; no false in between.
    expect(onChange.mock.calls.map(c => c[0])).toEqual([true, true]);
    vi.advanceTimersByTime(SPEAK_GRACE_MS - 1);
    expect(onChange).toHaveBeenLastCalledWith(true);
    vi.advanceTimersByTime(1);
    expect(onChange).toHaveBeenLastCalledWith(false);
  });

  it('flips to speaking=false immediately on pause', () => {
    const { onChange, machine } = setup();
    machine.handle({ kind: 'play', id: 1, samples: new Float32Array(), sampleRate: 22050 });
    onChange.mockClear();
    machine.handle({ kind: 'pause' });
    expect(onChange).toHaveBeenLastCalledWith(false);
    // Grace timer must have been cancelled — no late flip.
    vi.advanceTimersByTime(SPEAK_GRACE_MS * 2);
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it('flips to speaking=false immediately on stop', () => {
    const { onChange, machine } = setup();
    machine.handle({ kind: 'play', id: 1, samples: new Float32Array(), sampleRate: 22050 });
    onChange.mockClear();
    machine.handle({ kind: 'stop' });
    expect(onChange).toHaveBeenLastCalledWith(false);
    vi.advanceTimersByTime(SPEAK_GRACE_MS * 2);
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it('treats resume as a no-op (does not flip speaking on by itself)', () => {
    const { onChange, machine } = setup();
    machine.handle({ kind: 'resume' });
    expect(onChange).not.toHaveBeenCalled();
  });

  it('dispose() cancels any pending grace timer', () => {
    const { onChange, machine } = setup();
    machine.handle({ kind: 'play', id: 1, samples: new Float32Array(), sampleRate: 22050 });
    onChange.mockClear();
    machine.dispose();
    vi.advanceTimersByTime(SPEAK_GRACE_MS * 2);
    expect(onChange).not.toHaveBeenCalled();
  });
});
```

- [ ] **Step 2: Run the test and verify it fails**

Run: `npx vitest run src/renderer/narration/speak-state-machine.test.ts`
Expected: FAIL with `Cannot find module './speak-state-machine'` or similar.

- [ ] **Step 3: Implement the state machine**

Create `src/renderer/narration/speak-state-machine.ts`:

```ts
import type { NarrationAudioPayload } from '../../shared/ipc-contracts';

export const SPEAK_GRACE_MS = 120;

export interface SpeakStateTimers {
  setTimeout: (cb: () => void, ms: number) => ReturnType<typeof setTimeout>;
  clearTimeout: (id: ReturnType<typeof setTimeout>) => void;
}

const defaultTimers: SpeakStateTimers = {
  setTimeout: (cb, ms) => globalThis.setTimeout(cb, ms),
  clearTimeout: id => globalThis.clearTimeout(id),
};

export interface SpeakStateMachine {
  handle(event: NarrationAudioPayload): void;
  dispose(): void;
}

export function createSpeakStateMachine(
  onChange: (speaking: boolean) => void,
  timers: SpeakStateTimers = defaultTimers,
): SpeakStateMachine {
  let timer: ReturnType<typeof setTimeout> | null = null;

  const clearGrace = (): void => {
    if (timer !== null) {
      timers.clearTimeout(timer);
      timer = null;
    }
  };

  const armGrace = (): void => {
    clearGrace();
    timer = timers.setTimeout(() => {
      timer = null;
      onChange(false);
    }, SPEAK_GRACE_MS);
  };

  return {
    handle(event) {
      switch (event.kind) {
        case 'play':
          onChange(true);
          armGrace();
          return;
        case 'pause':
        case 'stop':
          clearGrace();
          onChange(false);
          return;
        case 'resume':
          return;
      }
    },
    dispose() {
      clearGrace();
    },
  };
}
```

- [ ] **Step 4: Run the test and verify it passes**

Run: `npx vitest run src/renderer/narration/speak-state-machine.test.ts`
Expected: PASS, 8 tests.

- [ ] **Step 5: Run the full test suite to confirm no regressions**

Run: `npm test`
Expected: All existing tests still pass, new tests included.

- [ ] **Step 6: Commit**

```bash
git add src/renderer/narration/speak-state-machine.ts src/renderer/narration/speak-state-machine.test.ts
git commit -m "feat(narration): add speak-state machine driven by audio events"
```

---

### Task 4: Add the `useSpeakState` React hook

**Files:**
- Create: `src/renderer/narration/use-speak-state.ts`

The hook bridges the pure state machine to React. It subscribes to `narrationApi.onAudio`, forwards events to the machine, and exposes the current `speaking` flag. No unit test — the logic under test lives entirely in `speak-state-machine.ts`.

- [ ] **Step 1: Create the hook**

Create `src/renderer/narration/use-speak-state.ts`:

```ts
import { useEffect, useState } from 'react';
import type { NarrationApi } from '../shared/ipc-bridge';
import { createSpeakStateMachine } from './speak-state-machine';

export function useSpeakState(api: NarrationApi): boolean {
  const [speaking, setSpeaking] = useState(false);

  useEffect(() => {
    const machine = createSpeakStateMachine(setSpeaking);
    const off = api.onAudio(payload => machine.handle(payload));
    return () => {
      off();
      machine.dispose();
    };
  }, [api]);

  return speaking;
}
```

- [ ] **Step 2: Run typecheck**

Run: `npm run typecheck`
Expected: PASS.

- [ ] **Step 3: Commit**

```bash
git add src/renderer/narration/use-speak-state.ts
git commit -m "feat(narration): add useSpeakState hook"
```

---

### Task 5: Build the `<FrogAvatar>` component

**Files:**
- Create: `src/renderer/narration/frog-avatar.tsx`

The component renders one frame of the sprite sheet via `background-image` + `background-position`. When `speaking` is true, a `setInterval` cycles `SPEAK_FRAMES`. The frame box dimensions are derived from the image's natural width/height divided by `(cols, rows)`. Image load state is tracked so layout doesn't reflow if the asset fails to decode.

- [ ] **Step 1: Create the component**

Create `src/renderer/narration/frog-avatar.tsx`:

```tsx
import React, { useEffect, useRef, useState } from 'react';
import frogSprite from '../../../resources/frog/frog-sprite.png';

const COLS = 4;
const ROWS = 2;
const IDLE_FRAME = 5;
const SPEAK_FRAMES: readonly number[] = [0, 1, 6, 2, 0, 4];
const SPEAK_FPS = 8;
const SPEAK_INTERVAL_MS = Math.round(1000 / SPEAK_FPS);
// Fallback dimensions used before the image has loaded its natural size.
const FALLBACK_FRAME_PX = 128;

interface FrogAvatarProps {
  speaking: boolean;
}

interface Dimensions {
  width: number;
  height: number;
}

function frameToPosition(frame: number, dims: Dimensions): string {
  const col = frame % COLS;
  const row = Math.floor(frame / COLS);
  return `${-col * dims.width}px ${-row * dims.height}px`;
}

export function FrogAvatar({ speaking }: FrogAvatarProps) {
  const [dims, setDims] = useState<Dimensions | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [speakIndex, setSpeakIndex] = useState(0);
  const intervalRef = useRef<ReturnType<typeof setInterval> | null>(null);

  // Probe the sprite's natural dimensions once on mount.
  useEffect(() => {
    const img = new Image();
    img.onload = () => {
      if (img.naturalWidth > 0 && img.naturalHeight > 0) {
        setDims({
          width: Math.round(img.naturalWidth / COLS),
          height: Math.round(img.naturalHeight / ROWS),
        });
      } else {
        setLoadFailed(true);
      }
    };
    img.onerror = () => setLoadFailed(true);
    img.src = frogSprite;
  }, []);

  // Drive the speak-frame interval only while speaking.
  useEffect(() => {
    if (!speaking) {
      if (intervalRef.current !== null) {
        clearInterval(intervalRef.current);
        intervalRef.current = null;
      }
      setSpeakIndex(0);
      return;
    }
    intervalRef.current = setInterval(() => {
      setSpeakIndex(i => (i + 1) % SPEAK_FRAMES.length);
    }, SPEAK_INTERVAL_MS);
    return () => {
      if (intervalRef.current !== null) {
        clearInterval(intervalRef.current);
        intervalRef.current = null;
      }
    };
  }, [speaking]);

  const frameDims: Dimensions = dims ?? { width: FALLBACK_FRAME_PX, height: FALLBACK_FRAME_PX };
  const currentFrame = speaking
    ? (SPEAK_FRAMES[speakIndex] ?? IDLE_FRAME)
    : IDLE_FRAME;

  const containerStyle: React.CSSProperties = {
    width: frameDims.width,
    height: frameDims.height,
    backgroundImage: loadFailed ? 'none' : `url(${frogSprite})`,
    backgroundRepeat: 'no-repeat',
    backgroundPosition: frameToPosition(currentFrame, frameDims),
    imageRendering: 'pixelated',
  };

  return <div role="img" aria-label="agent frog" style={containerStyle} />;
}
```

Notes:
- `noUncheckedIndexedAccess` means `SPEAK_FRAMES[speakIndex]` is `number | undefined`. The `?? IDLE_FRAME` fallback satisfies the type checker; the modulo guarantees it will never actually be undefined.
- The image is loaded twice in the renderer (once via the `<Image>` probe, once via `background-image`), but the browser cache deduplicates the network/disk hit.

- [ ] **Step 2: Run typecheck**

Run: `npm run typecheck`
Expected: PASS.

- [ ] **Step 3: Commit**

```bash
git add src/renderer/narration/frog-avatar.tsx
git commit -m "feat(narration): add FrogAvatar sprite component"
```

---

### Task 6: Wire the frog into `App.tsx`

**Files:**
- Modify: `src/renderer/narration/App.tsx`

Replace the single full-bleed caption container with a column layout: drag handle (absolute overlay), 200px frog section, flex-1 caption section that reuses the existing previous/current cross-fade. The caption's positioning context becomes the inner `<section>` rather than the outer container.

- [ ] **Step 1: Replace the file contents**

Overwrite `src/renderer/narration/App.tsx` with:

```tsx
import React, { useEffect, useState } from 'react';
import { getNarrationApi } from '../shared/ipc-bridge';
import { AudioQueue } from './audio-queue';
import { FrogAvatar } from './frog-avatar';
import { useSpeakState } from './use-speak-state';
import type { NarrationAudioPayload } from '../../shared/ipc-contracts';

interface Caption {
  text: string;
  verbatim: boolean;
  id: number;
}

const FADE_MS = 300;
const FROG_SECTION_HEIGHT = 200;

const animationStyles = `
@keyframes humanoide_caption_fade_in {
  from { opacity: 0; }
  to   { opacity: 1; }
}
@keyframes humanoide_caption_fade_out {
  from { opacity: 1; }
  to   { opacity: 0; }
}
.humanoide-drag-handle { -webkit-app-region: drag; }
`;

export function App() {
  const [current, setCurrent] = useState<Caption | null>(null);
  const [previous, setPrevious] = useState<Caption | null>(null);
  const api = getNarrationApi();
  const speaking = useSpeakState(api);

  useEffect(() => {
    let counter = 0;

    const AudioContextCtor =
      window.AudioContext ??
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioContextCtor) {
      return api.onNarrate(handleNarrate);
    }
    const audioCtx = new AudioContextCtor();
    const queue = new AudioQueue(audioCtx);

    function handleNarrate(text: string, verbatim: boolean) {
      counter += 1;
      const next: Caption = { text, verbatim, id: counter };
      setCurrent(prev => {
        setPrevious(prev);
        window.setTimeout(() => {
          setPrevious(p => (p && p.id === prev?.id ? null : p));
        }, FADE_MS);
        return next;
      });
    }

    const offNarrate = api.onNarrate(handleNarrate);
    const offAudio = api.onAudio((payload: NarrationAudioPayload) => {
      switch (payload.kind) {
        case 'play':
          queue.enqueue({ id: payload.id, samples: payload.samples, sampleRate: payload.sampleRate });
          break;
        case 'pause':
          queue.pause();
          break;
        case 'resume':
          queue.resume();
          break;
        case 'stop':
          queue.clear();
          break;
      }
    });

    return () => {
      offNarrate();
      offAudio();
      void audioCtx.close();
    };
  }, [api]);

  const captionBaseStyle: React.CSSProperties = {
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
    whiteSpace: 'pre-wrap',
  };

  return (
    <div
      style={{
        position: 'relative',
        height: '100%',
        display: 'flex',
        flexDirection: 'column',
        background: '#0a0a0a',
      }}
    >
      <style>{animationStyles}</style>
      <div
        className="humanoide-drag-handle"
        style={{ position: 'absolute', top: 0, left: 0, right: 0, height: 24, zIndex: 2 }}
      />
      <section
        style={{
          height: FROG_SECTION_HEIGHT,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          flexShrink: 0,
        }}
      >
        <FrogAvatar speaking={speaking} />
      </section>
      <section style={{ flex: 1, position: 'relative' }}>
        {previous && (
          <div
            key={`prev-${previous.id}`}
            style={{
              ...captionBaseStyle,
              fontWeight: previous.verbatim ? 700 : 500,
              opacity: 0,
              animation: `humanoide_caption_fade_out ${FADE_MS}ms ease-in-out forwards`,
            }}
          >
            {previous.text}
          </div>
        )}
        {current && (
          <div
            key={`cur-${current.id}`}
            style={{
              ...captionBaseStyle,
              fontWeight: current.verbatim ? 700 : 500,
              opacity: 1,
              animation: `humanoide_caption_fade_in ${FADE_MS}ms ease-in-out`,
            }}
          >
            {current.text}
          </div>
        )}
      </section>
    </div>
  );
}
```

Key changes vs. the previous version:
- `api` is read once at component top so both `useSpeakState(api)` and the audio-handling `useEffect` share the same instance.
- Outer container is now a flex column.
- New 200px `<section>` hosts `<FrogAvatar speaking={speaking} />`.
- Caption stage moved inside a flex-1 `<section>` whose `position: relative` becomes the positioning context for the absolutely-positioned captions (previously the outer container served that role).
- Drag handle stays absolutely positioned over the top 24px of the window.

- [ ] **Step 2: Run typecheck**

Run: `npm run typecheck`
Expected: PASS.

- [ ] **Step 3: Run all tests**

Run: `npm test`
Expected: PASS. The existing `audio-queue.test.ts` and the new `speak-state-machine.test.ts` both run.

- [ ] **Step 4: Commit**

```bash
git add src/renderer/narration/App.tsx
git commit -m "feat(narration): mount FrogAvatar above caption stage"
```

---

### Task 7: Bump the narration window height

**Files:**
- Modify: `src/main/index.ts` (line 97)

- [ ] **Step 1: Edit the line**

In `src/main/index.ts`, find:

```ts
  const win = new BrowserWindow({
    width: 1280, height: 260,
```

Change to:

```ts
  const win = new BrowserWindow({
    width: 1280, height: 460,
```

Use Edit to change the single occurrence; the only `width: 1280, height: 260,` in the file is the narration window (the viewport is `width: 1280, height: 720`).

- [ ] **Step 2: Run typecheck**

Run: `npm run typecheck`
Expected: PASS.

- [ ] **Step 3: Build to verify wiring**

Run: `npm run build`
Expected: build succeeds — confirms the Vite PNG import resolves end-to-end (i.e., the sprite file is present at the expected path).

- [ ] **Step 4: Commit**

```bash
git add src/main/index.ts
git commit -m "feat(narration): grow window to 1280x460 for frog section"
```

---

### Task 8: Manual smoke verification

No automated test covers the visual sprite output. This task confirms the feature works end-to-end.

- [ ] **Step 1: Launch the app in dev mode**

Run: `npm run dev`
Expected: three windows open (Controller, Viewport, Narration). The Narration window is now visibly taller (460 px) with the frog visible at the top in its idle pose (`[5]`).

- [ ] **Step 2: Trigger a narration with TTS enabled**

In the Controller window, start any runbook that calls `narrate` (e.g., the JFrog Wingman runbook). Confirm:
- While audio plays through the speakers, the frog cycles through speak frames (closed/open mouth variations).
- When the audio queue drains, the frog returns to the idle frame within roughly 120 ms.
- The caption stage below the frog still cross-fades as before; layout looks correct.

- [ ] **Step 3: Verify behavior with TTS disabled**

Stop the app. Set `HUMANOIDE_TTS_ENGINE=fake` and run `npm run dev` again. Trigger a narrate. Confirm the frog stays idle (no speak animation), because the fake engine emits no audio `play` events.

- [ ] **Step 4: Verify pause/resume**

With TTS enabled and a multi-utterance runbook running, use the Controller's Pause button mid-narration. Confirm the frog immediately returns to idle. Press Resume; the frog returns to the speak cycle as the next audio chunk plays.

If any of these don't behave as expected, return to the relevant task and revise. No further commit needed unless changes are made.

---

## Self-Review Notes

Spec section coverage:

| Spec section                         | Implementing task |
|--------------------------------------|-------------------|
| §3 Renderer-only, no IPC changes     | Tasks 3–6 stay in `src/renderer/narration`; Task 7 is the only main-process change (height) |
| §4 Sprite asset, frame indices       | Task 1 (asset + README) + Task 5 (constants in FrogAvatar) |
| §5 File layout                       | Tasks 3–5 (creates), Task 6 (App.tsx modify), Task 7 (main/index.ts modify) |
| §6 `useSpeakState` semantics         | Tasks 3 (state machine + tests) + 4 (hook) |
| §7 `<FrogAvatar>` rendering          | Task 5 |
| §8 App.tsx layout                    | Task 6 |
| §9 Window height bump                | Task 7 |
| §10 Missing-asset fallback           | Task 5 (`loadFailed` branch); Task 1 step 1 also covers build-time presence |
| §11 Unit tests + manual smoke        | Task 3 (8 tests) + Task 8 (smoke) |
| §12 Out-of-scope items               | Not implemented — confirmed absent from all tasks |
