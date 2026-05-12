# Narration Frog Avatar — Design

**Date:** 2026-05-12
**Status:** Approved (brainstorming complete; implementation plan to follow)
**Scope:** Add a pixel-art frog avatar to the top of the Narration window. The frog cycles a mouth-flap animation while TTS audio is playing and shows an idle face otherwise. Renderer-only feature — no main-process or IPC changes.

---

## 1. Problem

The Narration window (`src/renderer/narration`) currently shows only a centered caption. There is no visual indicator that "the agent is speaking" beyond the caption text appearing. A presenter sharing the Narration window on Zoom/Meet has no animated focal point — the screen feels static even while audio plays.

We want a small character animation tied to TTS playback so the window feels alive during speech and quiet between utterances.

## 2. Desired state

The Narration window grows from 1280×260 to **1280×460**. The new top section (200px tall) hosts a centered, pixel-art frog face that:

- Shows an **idle** sprite when no TTS audio is playing.
- Cycles a **speaking** sprite sequence while audio is actively playing.
- Returns to idle within ~120ms after the audio queue drains.

The bottom 260px keeps the existing caption stage (unchanged styling, unchanged cross-fade behavior).

## 3. Architecture overview

Renderer-only. The Narration window already subscribes to `narrationApi.onAudio` for `play` / `pause` / `resume` / `stop` events (`src/preload/narration.ts:13-16`). We derive `speaking: boolean` from that same event stream and feed it into a new `<FrogAvatar>` component.

No new IPC channels. No main-process changes beyond bumping the window height. No changes to the `narrate` tool or to `TtsService`.

**Rejected alternatives:**

| Option | Why rejected |
|---|---|
| New `narration:speak-state` IPC channel emitted from main | Duplicates information already on the wire (`narration:audio`). Adds plumbing for no UX gain. |
| Modify `AudioQueue` to expose a `onStateChange` callback | More accurate (knows about gap between queued chunks ending vs. arriving) but couples audio plumbing with UI concern and risks regressing `audio-queue.test.ts`. The 120ms grace timer in the renderer is good enough in practice. |

## 4. Sprite asset

| Field | Value |
|---|---|
| Path | `resources/frog/frog-sprite.png` |
| Grid | 2 rows × 4 columns, equal-sized frames, transparent background |
| Frame indices | Left-to-right, top-to-bottom: `[0][1][2][3]` / `[4][5][6][7]` |
| Idle frame | `5` (slight smile, mouth slightly open) |
| Speak loop | `[0, 1, 6, 2, 0, 4]` cycled at 8 fps (~750ms per full cycle) |
| Unused frames | `3` (big laugh/wink), `7` (duplicate closed smile) — reserved for future moods |
| Bundling | Vite asset import: `import frogSprite from '../../../resources/frog/frog-sprite.png'`. Electron-vite handles renderer bundling. |
| Rendering | Single `<div>` with `background-image`, `background-position` updated per frame. `image-rendering: pixelated` to preserve pixel-art look. |
| Frame size derivation | Computed from the image's natural width/height divided by `cols`/`rows`. A higher-resolution sprite drops in without code changes. |

A `resources/frog/README.md` documents the frame map so future contributors can extend the state set without re-reading this spec.

## 5. File layout

```
src/renderer/narration/
  App.tsx                  ← modified: column layout, hosts <FrogAvatar>
  frog-avatar.tsx          ← new: sprite-sheet renderer, owns the frame interval
  use-speak-state.ts       ← new: hook deriving `speaking: boolean` from onAudio
  use-speak-state.test.ts  ← new: vitest unit tests with fake timers
resources/frog/
  frog-sprite.png          ← user-provided PNG (2×4 grid)
  README.md                ← documents grid dimensions and frame indices
src/main/index.ts          ← modified: narration window height 260 → 460
```

No other files change.

## 6. `useSpeakState()` — state machine

A renderer-side hook that subscribes to `narrationApi.onAudio` and returns the current speaking flag.

| Incoming event | Transition |
|---|---|
| `play` | `speaking = true`; clear pending idle-grace timer; start a new 120ms grace timer |
| Grace timer fires (no new `play` arrived within 120ms) | `speaking = false` |
| `pause` | `speaking = false` immediately; clear grace timer |
| `stop` | `speaking = false` immediately; clear grace timer |
| `resume` | no-op (the queue will emit a `play` next, which flips speaking back on) |

**Grace timer rationale:** the renderer sees when audio *chunks arrive*, not when they *finish playing*. Each `play` payload typically corresponds to one utterance's PCM, but TTS chunks for a single phrase may arrive back-to-back. The grace timer keeps the frog speaking across those small gaps. 120ms is short enough that natural between-utterance silences still flip to idle quickly.

**Cleanup:** the hook clears its timer and unsubscribes on unmount.

## 7. `<FrogAvatar>` component

Props: `{ speaking: boolean }`.

- Renders a `<div>` sized to one frame (computed from sprite natural dimensions).
- `background-image: url(frogSprite)`; `background-position` set by current frame index using `-x * frameWidth, -y * frameHeight`.
- When `!speaking`: shows `IDLE_FRAME` (5). No active interval.
- When `speaking`: starts a `setInterval` at 125ms (8 fps) that advances through `SPEAK_FRAMES`, looping. Cleared when `speaking` flips back to false or on unmount.
- Wraps the sprite in a centered flex container so it sits at the horizontal center of the 200px-tall top section, with ~16px top padding to keep it below the drag handle.
- `image-rendering: pixelated`; no scaling other than what the section height naturally allows.

## 8. `App.tsx` layout changes

Current structure (`src/renderer/narration/App.tsx:84-122`): a single `position: relative` container with the drag handle absolutely positioned at the top and the caption absolutely positioned to fill the viewport.

New structure:

```
<div style={{ position: 'relative', height: '100%', display: 'flex', flexDirection: 'column', background: '#0a0a0a' }}>
  <div className="humanoide-drag-handle" style={{ position: 'absolute', top: 0, left: 0, right: 0, height: 24, zIndex: 2 }} />
  <section style={{ height: 200, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
    <FrogAvatar speaking={speaking} />
  </section>
  <section style={{ flex: 1, position: 'relative' }}>
    {/* existing caption stage — previous + current with cross-fade, unchanged */}
  </section>
</div>
```

The drag handle is absolutely positioned over the top 24px of the window (overlaying the upper edge of the frog section), full-width, `z-index: 2`. The frog section is 200px tall in the flex flow; the frog itself is vertically centered around the 100px mark, well below the drag handle's 24px strip. The caption section flexes to fill the remaining 260px (window height 460 − frog 200), preserving the existing caption layout area exactly.

## 9. Main-process change

`src/main/index.ts:97`:

```ts
// before
width: 1280, height: 260,
// after
width: 1280, height: 460,
```

That is the only main-process change.

## 10. Missing-asset fallback

The Vite import resolves at build time, so a missing `frog-sprite.png` will hard-fail the build (catch the problem early, not in front of a presenter). For dev convenience, if the image loads but fails to decode at runtime (truncated file, broken alpha, etc.), the `<FrogAvatar>` component renders an empty `<div>` of the same dimensions so the layout doesn't reflow. No error overlay, no fallback emoji. Caption keeps working unchanged.

## 11. Testing

**Unit (`use-speak-state.test.ts`):**

Drives the hook with a manually wired fake `narrationApi.onAudio` and `vitest`'s fake timers. Asserts:

- Initial state: `speaking === false`.
- `play` arrives → `speaking === true`.
- 120ms passes with no new event → `speaking === false`.
- Two `play` events 50ms apart → `speaking` stays true through both, flips to false 120ms after the second.
- `pause` flips immediately, even with timer pending.
- `stop` flips immediately, even with timer pending.
- `resume` is a no-op (does not flip speaking on by itself).
- Unmounting clears any pending timer (no late state update).

**No tests for `<FrogAvatar>`:** the visual sprite swap is a CSS background-position update; jsdom doesn't render it meaningfully and Playwright doesn't add value here.

**Manual smoke (PR test plan):** run a runbook, confirm the frog cycles while audio plays, returns to idle between utterances, and stays idle when TTS is disabled (`HUMANOIDE_TTS_ENGINE=fake`).

## 12. Out of scope

- Additional sprite states (blink, error, surprise, etc.). Hooks for adding them live in `resources/frog/README.md`.
- Volume-aware mouth shape (loud syllable → wider open).
- Frog click interactions or pointer handling.
- Frog visibility toggle / user preference.
- Sprite swap between different characters.

## 13. Open risks

- **Sprite frame meanings are guessed.** The mapping `[5]=idle, [0,1,6,2,0,4]=speak` reflects best-guess interpretation of the source image. If the speaking cycle looks wrong in practice, the fix is a one-line constant change in `frog-avatar.tsx`.
- **120ms grace is heuristic.** If real-world TTS chunk arrival has longer inter-chunk gaps, the frog will visibly blink to idle mid-utterance. Mitigation: bump the constant, or fall back to AudioQueue-state exposure (rejected option).
