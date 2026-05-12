---
id: example-narrator-intro
title: Example — Frog narrator introduction + Wingman demo preview
surface: browser
start_url: file:///path/to/agent_humanoide/runbooks/assets/narrator-intro.html
variables:
  intro_page: "file:///path/to/agent_humanoide/runbooks/assets/narrator-intro.html"
  preview_page: "file:///path/to/agent_humanoide/runbooks/assets/demo-preview.html"
duration: "~45s"
---

> **What this runbook does**
> Frog (the narrator) introduces himself, pauses to let the audience confirm they can see the screen, thanks the team, then switches to a preview slide and walks through what the next demo (`runbooks/example-jfrog-wingman-onboard.md`) is going to show.
>
> **Director's notes**
> - All `say` blocks in this runbook are **un-bound** (no preceding `expect`) — every say block fires via `narrate_verbatim`. The verbatim wording is intentional, especially the opener: do not paraphrase. **Read every say block to the end — do not truncate.**
> - The opening line is delivered **before** `browser_goto` so the audience hears "Hi there. Can everyone see my screen?" while the intro slide is still painting in. That's the desired live-demo feel.
> - The three Step 1 say blocks fire back-to-back — **no `pause` between them**. The agent's natural inter-tool latency plus the goto's load time already covers the "can everyone see me" beat; an explicit `pause` made the gap feel dead on stage.
> - This runbook ends after the preview narration. **Do not** call `end_demo` — the closing `narrate_verbatim` is still draining when the runbook returns control, and `end_demo` would cut it off. The presenter stops the demo manually from the UI once they hear the line finish.

## Step 1 — Greet the audience, introduce myself
Emit step_marker. **As the very next tool call**, `narrate_verbatim` the first say block below — this fires BEFORE `browser_goto` so the greeting lands while the intro slide is loading.

```say
Hi there. Can everyone see my screen?
```

Then `browser_goto {{intro_page}}` to bring the intro slide up on the viewport. **Do not insert a `pause` between any of the say blocks** — the agent's inter-tool latency plus the goto's load time already provides the audience-check beat. An explicit pause read as a dead gap on stage.

Immediately after the goto returns, `narrate_verbatim` the second say block — the self-introduction. This lands as the slide paints in with "Hi, I'm Boey" visible, so the audio and the visual hit together.

```say
Hi, I'm Joey. But my nickname is Boey.
```

Then `narrate_verbatim` the third say block. The audience is still looking at the intro slide while this plays; that's intentional — the slide is the visual anchor for the introduction. **Read this entire say block to the end — do not skip, truncate, or paraphrase any sentence.**

```say
Thank you so much for having me in the team, especially to my supreme leader Safi. He is such a nice guy, he's great! So this is my first demo and I am super excited.
```

## Step 2 — Switch to the demo preview slide and explain what's coming
Emit step_marker. **Your next three tool calls MUST be, in this exact order, AND THEN YOU STOP:**

1. `narrate_verbatim` with the un-bound say block below — fired first so the audience hears the preview narration while the preview slide is loading in.
2. `browser_goto {{preview_page}}` — the slide swaps in while the verbatim caption is still playing. The audio is asynchronous; the goto blocks until `did-finish-load`, which is exactly the cover we want.
3. Nothing — wait. Do not call `end_demo`. Do not narrate again. Do not pause.

```say
So here's what I'm about to walk you through. We're going to take a freshly deployed JFrog Platform, sign in as the admin, mint an admin access token, and use a single curl call to register the Wingman MCP server against that platform. Then we'll switch over to a generic MCP client — the MCP Inspector — and watch it authenticate to JFrog over OAuth and unlock the full automation surface. The whole thing takes about three minutes. Oh, and one heads-up — this is a real live demo, not a recording. You'll see a real browser and a real terminal on screen, and I'll be driving both of them live, right in front of you. Let's go.
```

**Why no `end_demo`:** the preview narration is still draining at TTS pace when `browser_goto` returns. `end_demo` would tear down the audio player mid-sentence and the audience would never hear "Let's go." The presenter stops the demo manually from the UI once they hear the line land, then launches `runbooks/example-jfrog-wingman-onboard.md` as the next demo.
