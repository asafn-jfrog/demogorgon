---
id: example-jfrog-mcp-client-oauth
title: Example — Authenticate an MCP client with OAuth (JFrog tools surface)
surface: browser
start_url: http://127.0.0.1:6274
variables:
  mcp_endpoint: "http://localhost:8082/mcp"
  username: "admin"
  password: "password"
duration: "~45s"
---

> **What this demo proves**
> A generic MCP client (Anthropic's Inspector) signs in to a JFrog-hosted MCP server with OAuth — no preshared keys, no admin tokens — and immediately sees the full JFrog tools surface.
>
> **Prerequisite — Inspector must be running.** Start it once before launching the demo:
> ```
> pnpm start-mcp-inspector
> ```
> or use the bundled wrapper that does both: `pnpm demo:mcp-client`. The launcher sets `HOST=0.0.0.0`, `DANGEROUSLY_OMIT_AUTH=true`, and `ALLOWED_ORIGINS=http://127.0.0.1:6274,http://localhost:6274` — the last is mandatory or the proxy's DNS-rebinding gate blocks every request the UI makes. The Inspector's stdout is at `/tmp/mcp-inspector.log`.
>
> **Director's notes**
> - Bound `say` blocks (immediately after an `expect`) fire ONLY via `expect_screen`. Pass the expect spec AND the say text in one call.
> - Un-bound `say` blocks fire via `narrate_verbatim` immediately after `step_marker`.
> - `on_timeout: skip_say` handles the "already past this state" case — sessions persist across runs.
> - Every viewport-affecting tool return includes a `screen` field. Free-form `narrate` must describe what's in that snapshot.
> - On failure or DOM probe — `narrate` the recovery in plain English BEFORE retrying.
> - **Never narrate the actual access token, code, or password.**
> - **Use `pause` to let TTS audio land before a screen change or `end_demo`.** Narration tools (`narrate`, `narrate_verbatim`, `expect_screen` bound-say) return *immediately* — the audio plays asynchronously. If the next tool call navigates the screen (e.g. clicking Connect, which redirects to OAuth) or ends the demo, it'll cut off the spoken caption mid-sentence. Insert `pause` with `ms` ≈ word-count × 350 (rough estimate at the default `say` rate ~170 wpm) right after the audio-bearing call. Specifically: in Step 1 after the bound walk-through caption fires, `pause` ~6000ms before clicking Connect; in Step 4 after the verbatim wrap-up, `pause` ~13000ms before `end_demo`. Without these the audience hears half the line.
> - **Inspector quirks the demo assumes are pre-handled** (do NOT spend tool calls on these): (1) The Inspector defaults to STDIO transport and "Via Proxy" connection mode — both correct for what we want, but the URL field and transport are pre-seeded by Step 1's `browser_eval` so no dropdown clicks are needed. (2) If the UI flashes any "session token" or "Configuration" warning at any point, **ignore it** — the underlying call goes through anyway when `DANGEROUSLY_OMIT_AUTH=true` is set on the proxy (which our launcher does). Do not switch to Direct mode and do not try to find a token. (3) `browser_type` on the URL input appends to existing content; we don't use it — Step 1's eval sets the value via the React-native setter trick instead.

## Step 1 — Land on the Inspector, pre-seed config, and connect
Emit step_marker. **As the very next tool call**, `narrate_verbatim` the un-bound say block below — the audience hears the intro while the Inspector's empty-state UI is on screen from `start_url`.

```say
This is the MCP Inspector — a generic, vendor-neutral MCP debugger. Let me prep it to talk to a JFrog server.
```

Then `browser_eval` the localStorage pre-seed + reload as a single call. This sets transport=Streamable HTTP, connection=proxy, and the JFrog MCP URL **before** React reads them on mount, so the Inspector renders correctly on the very next paint:

```
(function(){
  localStorage.setItem('lastTransportType', 'streamable-http');
  localStorage.setItem('lastConnectionType', 'proxy');
  localStorage.setItem('lastSseUrl', '{{mcp_endpoint}}');
  // Clear any cached OAuth state from a prior session against a different MCP
  // server — otherwise the Inspector reuses a stale client_id / bearer token
  // and Connect fails with an opaque 400 instead of running a fresh OAuth.
  ['lastOauthClientId','lastOauthClientSecret','lastOauthScope','lastBearerToken','lastCustomHeaders','lastHeaderName','lastMetadata'].forEach(k => localStorage.removeItem(k));
  location.reload();
  return 'seeded';
})()
```

After the reload, call `expect_screen` with the spec + bound say below — the caption fires when the Inspector's URL field is populated with our pre-seeded value. The bound caption is **a brief, deliberate walk-through of the three pre-filled fields** so the audience sees what's already configured before the Connect click. Keep your eyes on the screen while it plays — the audience is reading along.

```expect
selector: '#sse-url-input'
timeout_ms: 8000
```

```say
The server URL is already filled in — pointing at our JFrog environment on localhost, port 8082. One click on Connect.
```

The bound caption above is ~19 words / ~7s of audio at the default `say` rate. **After `expect_screen` returns, your next two tool calls MUST be, in this exact order:**

1. `pause` with `{"ms": 2000}` — short buffer so the caption finishes before the screen redirects. Do not skip; do not lengthen. Your own reasoning latency between calls already provides the bulk of the cover; this small `pause` just absorbs the tail of the caption audio so the click doesn't cut "One click on Connect" mid-syllable.
2. `browser_click` with `{"text": "Connect"}` — visible-text match. The `[data-testid="connect-button"]` selector is in the source bundle but not reliably in the DOM at first paint, so prefer visible text. If two "Connect" buttons exist (sidebar + header re-connect after a prior session), the first hit target is fine; both initiate the same Connect flow.

Do **not** insert an extra `narrate` ("Clicking Connect…") between the pause and the click — the bound caption already ends on "One click on Connect", which IS the cue. Adding another narration creates a TTS queue that runs after the screen redirects, so the audience hears "Clicking Connect" *while looking at the OAuth page*.

## Step 2 — Complete the OAuth handshake on JFrog
Emit step_marker. **Do not narrate "JFrog took over the window" — the audience can see it.** Every line of free-form `narrate` in this step queues behind the prior step's TTS, so observational lines drift 10+ seconds behind the visible state. The agent's natural reasoning latency already provides the pacing — narrate ONLY proactive cues that pair with an action.

Probe state with `browser_eval` (no narration before this — straight probe):

```
(function(){
  return {
    url: location.href,
    hasLogin: !!document.querySelector('input[name="username"]'),
    hasApprove: !!document.querySelector('button[data-cy*="approve" i], button[data-cy*="authorize" i]') || /approve|authorize|allow/i.test(document.body.innerText)
  };
})()
```

Branch on the probe result. Each branch fires **exactly one** `narrate` tightly paired with its action — no narration before the action, no narration after.

- **hasLogin: true** → narration + action pair, in order:
  1. `narrate` `{"text": "Signing in as admin — username and password."}` (one line, covers both fields; do NOT also narrate "and the password" between fields)
  2. `browser_type` `input[name='username']` with `{{username}}`
  3. `browser_type` `input[name='password']` with `{{password}}`
  4. `browser_eval` `document.querySelector('form').requestSubmit()`

  **Do not** `browser_click` any "Login" / "Sign in" button — the login button in this JFrog build has no stable selector, and any extra button click after `form.requestSubmit()` races the submission and clears the password field. Go *straight* to `form.requestSubmit()`. After submit, re-probe state with the same `browser_eval` — do NOT narrate "waiting for consent screen"; if consent renders next, fall into the `hasApprove` branch below.

- **hasApprove: true** → narration + action pair, in order:
  1. `narrate` `{"text": "Approving access for the MCP client."}`
  2. `browser_click` the approve button. Try visible-text `{"text": "Allow"}` first (works in this JFrog build); if that misses, fall back to `browser_eval`:

     ```
     (function(){
       var btn = Array.from(document.querySelectorAll('button')).find(b => /^(approve|authorize|allow|grant)$/i.test((b.innerText||'').trim()));
       if (btn) { btn.click(); return 'clicked:'+btn.innerText; }
       return 'no approve button found';
     })()
     ```

- **neither, URL already at `127.0.0.1:6274`** → the redirect skipped both screens. Fire `narrate` `{"text": "Already trusted from a prior session — straight through."}` and skip to Step 3.

After acting, call `expect_screen` with the spec + bound say below — the caption fires the instant the Inspector lands back at port 6274 with a token.

```expect
url_includes: '127.0.0.1:6274'
timeout_ms: 30000
on_timeout: skip_say
```

```say
That's the OAuth round-trip. JFrog handed back a code, the Inspector swapped it for an access token, and now it's holding a credential scoped to me as a user — not an admin token, not a shared secret.
```

## Step 3 — Show the JFrog tools surface
Emit step_marker. `narrate` "switching to the Tools tab". `browser_click` the Tools tab; if the visible-text matcher misses, fall back to clicking the Radix tab trigger (`[id^="radix-"][id$="-trigger-tools"]`) found via `browser_eval`. Once the tab panel is up, `browser_click` "List Tools" (the button that actually fires the JSON-RPC `tools/list`).

The list items are not direct `data-testid="tool"` nodes — that selector heuristic times out in this Inspector build. Use a text-based `expect_screen` instead, anchored on a known JFrog tool name; `list_projects` and `create_repository` are both stable across builds.

```expect
text: 'list_projects'
timeout_ms: 15000
```

```say
This is the entire JFrog automation surface — gated behind a single OAuth login. Every name here is a capability any MCP-compatible client can invoke once it's authenticated.
```

After the bound caption fires, read the full tool name array with `browser_eval` — use the snake_case heuristic (Inspector renders tool names as plain text spans):

```
(function(){
  var names = [];
  document.querySelectorAll('span, div, button').forEach(function(el){
    var t = (el.textContent || '').trim();
    if (/^[a-z][a-z0-9_]{2,40}$/.test(t) && t.includes('_')) names.push(t);
  });
  return Array.from(new Set(names));
})()
```

Then `narrate` ONE sentence with the count only — leave the actual tool name readout for Step 4. Shape: "I'm looking at N tools — let me read some of them out loud." Do not list tool names in Step 3; that's Step 4's job.

## Step 4 — Read out the tool list, wrap up, thank the audience
Emit step_marker. The agent already has the tool-name array from Step 3's `browser_eval`. Pick **5 to 10 actual names from that array** — **no inventing** — and group them by what they touch (repositories / projects / artifacts / builds / security / access). Pick names that imply a verb + noun and are immediately legible to a non-JFrog audience; skip anything cryptic or numeric.

**Underscore-to-space rule:** when you speak any tool name, replace every `_` with a space. `list_projects` → "list projects", `access_tokens_create` → "access tokens create". Internal selection logic still uses the underscore form (that's what's in the array); only the *spoken* version drops them.

**After step_marker, your next two tool calls MUST be, in this exact order, AND THEN YOU STOP — do not call `end_demo`, do not issue any further tool calls, do not pause, do not narrate again. The presenter will stop the demo manually via the UI once the audio queue has drained.**

1. `narrate` with `{"text": "<the grouped readout — 5-10 names with underscores replaced by spaces, clustered by category>"}`. Concrete shape (substitute real names from the Step 3 array):

   > "For repositories there's list repositories and create repository. For projects, list projects and create project. For access control, access tokens list and access tokens create. For artifacts, search artifacts and get artifact properties."

   Cap at 10 names. Cluster them so the audience hears categories, not a flat list. If the array doesn't cleanly split into categories, pick the 5–8 most evocative names as a single group.

2. `narrate_verbatim` with the closing block below — verbatim so the wording lands exactly.

**Why no `end_demo`:** earlier runs called `end_demo` after the wrap-up, which tore down the audio player while the wrap-up TTS was still queued — the audience never heard "Thanks for watching." Leaving the demo in `running` lets the audio queue drain at TTS pace. The presenter stops the demo manually when they hear the closing line finish. **Stop after the `narrate_verbatim` and wait.**

```say
That's the demo. One OAuth handshake, one tool catalog, and the entire JFrog automation surface is unlocked for any MCP-compatible client — IDEs, chat clients, custom agents, anything that speaks the protocol. Thanks for watching.
```
