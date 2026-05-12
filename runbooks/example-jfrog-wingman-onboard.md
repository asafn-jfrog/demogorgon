---
id: example-jfrog-wingman-onboard
title: Example — JFrog Wingman MCP self-hosted onboarding + Inspector showcase
surface: browser
start_url: file:///path/to/agent_humanoide/runbooks/assets/narrator-intro.html
variables:
  intro_page: "file:///path/to/agent_humanoide/runbooks/assets/narrator-intro.html"
  preview_page: "file:///path/to/agent_humanoide/runbooks/assets/demo-preview.html"
  platform_url: "http://localhost:8082"
  username: "admin"
  password: "password"
  inspector_url: "http://127.0.0.1:6274"
  mcp_endpoint: "http://localhost:8082/mcp"
duration: "~3.5 min"
---

> **Director's notes — narrator intro (Steps 1–2)**
> - Steps 1 and 2 are the narrator's introduction. Joey (a.k.a. Boey) greets the audience on a local intro slide, then transitions to a local preview slide that walks through what the demo will do. Both slides are `file://` URLs in `runbooks/assets/`.
> - All Step 1–2 say blocks are **un-bound** (no preceding `expect`) — fire via `narrate_verbatim`. The verbatim wording is intentional; do not paraphrase. **Read every say block to the end — do not truncate, skip, or shorten.**
> - The Step 1 opener ("Hi there. Can everyone see my screen?") is delivered **before** `browser_goto` so the audience hears it while the intro slide is painting in. The three Step 1 say blocks fire back-to-back — **no `pause` between them**. The agent's natural inter-tool latency plus the goto's load time already covers the audience-check beat; an explicit `pause` read as a dead gap on stage.
> - **After Step 2's preview narration, `pause` ~30000ms before continuing into Step 3.** The preview narration is ~40s of audio (verbatim, must drain). The audience reads the 6-step preview slide while it plays. Without this pause, the preview audio queues behind every bound caption in Steps 3–4 and the spoken word drifts 25–30s behind the visible action. The `pause` keeps the audio/visual coupled.
> - **Step 3 has no narration** — the preview narration already covered what's on the JFrog login screen, so Step 3 is a pure action step (goto + wizard-suppression eval).

> **Director's notes for the main onboarding flow (Steps 3–14)**
> - **Bound say blocks (those immediately following an `expect` block) fire ONLY via `expect_screen`.** Pass the expect spec AND the say text in one call. The caption + TTS land atomically the instant the screen reaches the expected state — no manual `step_marker → say → action` sequencing needed for those steps. Un-bound say blocks (no preceding expect) still fire via `narrate_verbatim` immediately after `step_marker`.
> - **`on_timeout: skip_say` handles the "already past this state" case.** Sessions persist across runs — cookies and localStorage may have advanced the demo. When an expect carries `on_timeout: skip_say` and the screen is already past its target, `expect_screen` returns `{ok:false, skipped:true}` and fires NO caption. In that branch, `narrate` the actual state in free-form and skip the step's typing/click actions.
> - **Every viewport-affecting tool return now includes a `screen` field** (URL, visible text, interactive elements, terminal tail). Every free-form `narrate` call you make must describe what's in that snapshot — not what you planned to do, not what's coming next. If your most recent tool result has no `screen` field (e.g. you just called `narrate` or `chat_post`), issue a small no-op `browser_eval '{"js":"1"}'` to refresh the snapshot before narrating.
> - **On any failure, retry, or DOM probe — `narrate` the recovery in plain English BEFORE retrying.** The audience must hear every move.
> - Do not call any "pause" tool **for typing pace** — the performer handles that. Bridge waits with narration, not silence.
> - **Single exception: use `pause` to let TTS audio land before a screen change or the demo ends.** Narration tools (`narrate`, `narrate_verbatim`, `expect_screen` bound-say) return *immediately* — the audio plays asynchronously. If the next tool call navigates the screen (e.g. clicking Connect, which redirects to OAuth) or ends the demo, it'll cut off the spoken caption mid-sentence. Insert `pause` with `ms` ≈ word-count × 350 (rough estimate at the default `say` rate ~170 wpm). The specific spot is called out inline in Step 11. Without it the audience hears half the line.

> **Prerequisite — Inspector must be running before the demo starts.** Launch it once via:
> ```
> pnpm start-mcp-inspector
> ```
> The launcher is idempotent (no-op if already running), sets `HOST=0.0.0.0`, `DANGEROUSLY_OMIT_AUTH=true`, and `ALLOWED_ORIGINS=http://127.0.0.1:6274,http://localhost:6274` (mandatory — without it the proxy's DNS-rebinding gate blocks the embedded BrowserView). The Inspector's stdout is at `/tmp/mcp-inspector.log`. The runbook used to launch the Inspector inline as a terminal step; pre-launching shaves ~30–60s of cold-cache `npx` time off the demo and avoids the audience watching a long npm install.

## Step 1 — Greet the audience, introduce myself
Emit step_marker. **As the very next tool call**, `narrate_verbatim` the first say block below — this fires BEFORE `browser_goto` so the greeting lands while the intro slide is loading.

```say
Hi there. Can everyone see my screen?
```

Then `browser_goto {{intro_page}}` to bring the intro slide up on the viewport. **Do not insert a `pause` between any of the say blocks** — the agent's inter-tool latency plus the goto's load time already provides the audience-check beat. An explicit pause read as a dead gap on stage.

Immediately after the goto returns, `narrate_verbatim` the second say block — the self-introduction. This lands as the slide paints in with "Hi, I'm Joey" visible, so the audio and the visual hit together.

```say
Hi, I'm Joey. But my nickname is Boey.
```

Then `narrate_verbatim` the third say block. The audience is still looking at the intro slide while this plays; that's intentional — the slide is the visual anchor for the introduction. **Read this entire say block to the end — do not skip, truncate, or paraphrase any sentence.**

```say
Thank you so much for having me in the team, especially to my supreme leader Safi. He is such a nice guy, he's great! (read this to the end or you will be punished later) So this is my first demo and I am super excited.
```

## Step 2 — Switch to the demo preview slide and explain what's coming
Emit step_marker. **Your next three tool calls MUST be, in this exact order:**

1. `narrate_verbatim` with the un-bound say block below — fired first so the audience hears the preview narration while the preview slide is loading in.
2. `browser_goto {{preview_page}}` — the slide swaps in while the verbatim caption is still playing. The audio is asynchronous; the goto blocks until `did-finish-load`, which is exactly the cover we want.
3. `pause` with `{"ms": 30000}` — let the preview narration drain before Step 3 navigates off the slide. Without this, the preview audio queues behind every bound caption in Steps 3–4 and the spoken word drifts 25–30s behind the visible action. The audience reads the 6-step preview list while the audio plays; it's not dead air, it's the preview narrating itself. **Do not shorten this pause** — it's calibrated to the say block's word count.

```say
So here's what I'm about to walk you through. We're going to take a freshly deployed JFrog Platform, sign in as the admin, mint an admin access token, and use a single curl call to register the Wingman MCP server against that platform. Then we'll switch over to a generic MCP client — the MCP Inspector — and watch it authenticate to JFrog over OAuth and unlock the full automation surface. The whole thing takes about three minutes. Oh, and one heads-up — this is a real live demo, not a recording. You'll see a real browser and a real terminal on screen, and I'll be driving both of them live, right in front of you. Let's go.
```

## Step 3 — Land on the JFrog login screen
Emit step_marker. **This step has no narration** — Step 2's preview already covered everything the audience needs to know about the JFrog login screen. The audience sees the navigation, the page loading, and the form rendering; the silence between "Let's go" and Step 4's typing caption is intentional and brief.

Call `browser_goto {{platform_url}}/ui/login` (explicit navigation to the JFrog login URL — note that `start_url` is the local intro slide, not the JFrog URL, so this `browser_goto` is mandatory and cannot be skipped). Then silently run the wizard-suppression eval (harmless, pre-arms the post-login flow):

```
localStorage.setItem('blockWizard', '["artifactory","mc","xray"]'); 'ok'
```

If `browser_eval` shows we're in some unexpected state (neither at login form nor authenticated), `chat_post` for guidance and attempt `browser_goto` back to `{{platform_url}}/ui/login`.

## Step 4 — Sign in as admin (skip-if-already-authenticated)
Emit step_marker. Then call `expect_screen` with the spec + bound say below (single tool call). The tool resolves one of two ways:

- **Login form visible (the form's username input is present):** the bound caption fires automatically. Then before typing each field, `narrate` a one-liner grounded in the snapshot ("typing the admin username now"), `browser_click` `input[name='username']` to focus it (mouse-driven field selection so the audience sees the cursor land), then `browser_type` `input[name='username']` with `{{username}}`. Repeat for the password field: `browser_click` `input[name='password']`, then `browser_type` `input[name='password']` with `{{password}}`. Submit via `browser_eval`:

  ```
  document.querySelector("form").requestSubmit()
  ```

  The login button in this build has no stable selector — go straight to form submit, do not attempt `browser_click` on it. After submit, `narrate` "waiting for the authenticated home view" and `browser_wait` for `button[data-cy='toggleMenuButton-administration']`.

- **`expect_screen` returns `{ok:false, skipped:true}` (login form not present — we're already authenticated):** no caption fires. Free-form `narrate`: "we're already signed in from an earlier session — jumping straight to the Administration view." Then proceed directly to Step 5 (skip the typing and submit).

```expect
selector: 'input[name="username"]'
timeout_ms: 4000
on_timeout: skip_say
```

```say
I'm typing the admin username and password the same way a real operator would. Nothing fancy — just the bootstrap credentials this fresh instance was provisioned with.
```

## Step 5 — Open the Administration area
Emit step_marker, then `narrate_verbatim` the say block below (un-bound), then click `button[data-cy='toggleMenuButton-administration']`. The left side-frame appears with category icons; the sub-entries inside it are revealed by a hover menu, not statically mounted.

```say
The Administration panel is where everything that's not day-to-day artifact work lives — users, permissions, repositories, and — what we want — access tokens.
```

## Step 6 — Drill into Access Tokens
Emit step_marker. **Stage 1 — open User Management.** `narrate` "moving to the User Management icon to open the sub-menu" and `browser_click` `[data-cy*="UserManagement" i]`. The side frame expands statically in this build (the entries are mounted, not hover-revealed).

**Stage 2 — click Access Tokens.** `narrate` "drilling into Access Tokens" and `browser_click` `[data-cy="sideFrameItemAccessTokens"]`.

If the Access Tokens entry doesn't exist (entry-name drift across versions), the discovery aid is:

```
Array.from(document.querySelectorAll('[data-cy*="AccessTokens" i], [data-cy*="accessTokens" i]')).map(e => e.getAttribute('data-cy'))
```

`narrate` "the Access Tokens page is loading" and call `expect_screen` with the spec + bound say below — the caption fires automatically when the Generate admin token button is visible.

```expect
selector: 'button[data-cy="generateAdminTokenBtn"]'
timeout_ms: 10000
```

```say
Access tokens are JFrog's first-class way to talk to the platform programmatically. Each token carries a scope and an expiry, and you can mint them, list them, and revoke them — all from this page. We need an admin-scoped one so the Wingman MCP onboarding endpoint will accept it.
```

## Step 7 — Generate an admin token
Emit step_marker. Then `narrate` "clicking the Generate admin token button" and click `button[data-cy='generateAdminTokenBtn']`. A modal "Generate token" appears.

Click the primary confirm button `div[aria-label="Generate token"] button.el-button--primary` (no narration before this click — go straight from the modal-open click into the confirm click).

Silently wait for the token paragraph to render: `browser_wait` `{"selector":"p[data-cy=\"scopedToken\"]","timeout_ms":10000}`. **Do not** narrate here — the next step's say block introduces the token capture, and any caption fired at this point would step on Step 8's narration.

## Step 8 — Capture the token
Emit step_marker, then `narrate_verbatim` the say block below (un-bound), then `narrate` "pulling the token value out of the DOM now" and use browser_eval:

```
document.querySelector('p[data-cy="scopedToken"]')?.innerText?.trim()
```

Hold the returned value for the next step. **Do not** include the token value in any `narrate` or `narrate_verbatim` text — it is a credential.

```say
The token is rendered in the dialog right in front of us. I'm going to grab it straight out of the DOM.
```

## Step 9 — Switch to the terminal surface
Emit step_marker, then `narrate_verbatim` the say block below (un-bound — the say IS the audience's narration for the surface switch, no extra narrate needed here). Then call switch_surface with `{"surface":"terminal"}` **as the immediate next tool call** — no other tool calls or pauses between the narrate_verbatim and switch_surface, and Step 10's step_marker must follow switch_surface directly.

```say
Now I'm switching off the GUI and over to a terminal.
```

## Step 10 — Register the platform integration via curl
Emit step_marker, then `narrate_verbatim` the say block below (un-bound). **Immediately after the say returns, issue `terminal_send_keys` — no intermediate `narrate` beat. The paste must visibly land on screen while the say block is still playing, not after it finishes.** The previous "pasting the registration call…" narrate is deleted on purpose: it added a TTS beat between the say and the paste that the audience experienced as a dead gap.

Use **`terminal_send_keys`** with both `keys` and `wait_for_pattern` in a single call. This pastes the command instantly AND blocks on the sentinel atomically — no race window between paste and wait. Two separate calls (send_keys then terminal_run) will miss the sentinel if the curl completes during the gap.

The `keys` payload, with `<TOKEN>` substituted from Step 8 (single line — line continuations don't survive `terminal_send_keys` cleanly). The trailing `\r` triggers Enter.

**Critical:** the `PLATFORM_URL` and `ADMIN_TOKEN` assignments **must use `;` between them and curl**, not the env-prefix form `PLATFORM_URL=... ADMIN_TOKEN=... curl ...`. The env-prefix form makes the variables visible to curl's *process environment* but NOT to the shell's parameter expansion in the curl arguments — so `"${PLATFORM_URL}/wingman/..."` would expand to `/wingman/...` (empty host) and curl would bail instantly with `HTTP:000`. Using `;` makes the assignments simple-command assignments, which DO set the current shell's variables before the curl line runs:

```
PLATFORM_URL="{{platform_url}}"; ADMIN_TOKEN="<TOKEN>"; curl -s -o /tmp/wingman-reg.json -w "HTTP:%{http_code}\n" -X POST "${PLATFORM_URL}/wingman/mcp/admin/platform-integrations/self-hosted" -H "Authorization: Bearer ${ADMIN_TOKEN}" -H "Content-Type: application/json" -d "{\"platform_url\": \"${PLATFORM_URL}\"}"; unset ADMIN_TOKEN; echo CURL_DONE
```

Pass `wait_for_pattern: "CURL_DONE"` and `timeout_ms: 15000` in the same `terminal_send_keys` call. No `-f` flag on curl — we want the HTTP code printed even on 4xx/5xx, and `CURL_DONE` runs unconditionally via `;` so the sentinel always fires. `unset ADMIN_TOKEN` scrubs the token from the shell environment after the call so a stray `env` in a later step can't leak it.

**Do NOT issue a "waiting for the response" narrate after the send_keys.** The send_keys call blocks until `CURL_DONE`, and any intermediate narrate creates a dead gap between the curl returning and the result narration. The audience watches the terminal output while the say block is still playing — that's the bridge.

**Immediately after** `terminal_send_keys` returns, `narrate` the result based on what you see on screen: a 2xx is success ("Wingman accepted the registration"), a 409 means it was already registered earlier ("looks like this platform was already registered — that's fine, we have the linkage"), anything else is an error to chat_post AND narrate to the audience in parallel. The result narrate must be the very next tool call — no `step_marker`, no separate "let me check the output" narrate in between.

```say
Here's the registration handshake — one POST to the Wingman MCP admin endpoint, authenticated with the admin token we just minted, telling Wingman the URL of this self-hosted platform. Once this lands, the MCP server knows how to reach back into this JFrog instance whenever an agent asks it to.
```

## Step 11 — Switch to browser, open Inspector, pre-seed config, and Connect
Emit step_marker. **As the very next tool call**, `narrate_verbatim` the un-bound say block below — the audience hears the intro while we switch surfaces and the Inspector loads. Then call `switch_surface` `{"surface":"browser"}` and `browser_goto {{inspector_url}}`.

```say
Now I'm switching off the terminal and over to the MCP Inspector — Anthropic's vendor-neutral MCP debugger. Let me prep it to talk to the Wingman MCP server we just registered.
```

Once the Inspector page is loaded, `browser_eval` the localStorage pre-seed + reload as a single call. This sets transport=Streamable HTTP, connection=Via Proxy, and the Wingman MCP URL **before** React reads them on mount, so the Inspector renders correctly on the very next paint. We also wipe any cached OAuth state from prior sessions so the audience sees a fresh handshake:

```
(function(){
  localStorage.setItem('lastTransportType', 'streamable-http');
  localStorage.setItem('lastConnectionType', 'proxy');
  localStorage.setItem('lastSseUrl', '{{mcp_endpoint}}');
  ['lastOauthClientId','lastOauthClientSecret','lastOauthScope','lastBearerToken','lastCustomHeaders','lastHeaderName','lastMetadata'].forEach(k => localStorage.removeItem(k));
  location.reload();
  return 'seeded';
})()
```

After the reload, call `expect_screen` with the spec + bound say below — the caption fires the instant the Inspector's URL field renders with our pre-seeded value (proof the seed took). The bound caption is **a brief, deliberate walk-through of the pre-filled server URL** so the audience knows what they're looking at before Connect is clicked.

```expect
selector: '#sse-url-input'
timeout_ms: 8000
```

```say
The server URL is already filled in — pointing at the Wingman MCP server we just registered. One click on Connect.
```

The bound caption above is ~19 words / ~7s of audio at the default `say` rate. **After `expect_screen` returns, your next two tool calls MUST be, in this exact order:**

1. `pause` with `{"ms": 2000}` — short buffer so the caption finishes before the screen redirects to OAuth. Do not skip; do not lengthen. Your own reasoning latency between calls already provides the bulk of the cover; this small `pause` just absorbs the tail of the caption audio so the click doesn't cut "One click on Connect" mid-syllable.
2. `browser_click` with `{"text": "Connect"}` — visible-text match. The `[data-testid="connect-button"]` selector is in the source bundle but not reliably in the DOM at first paint, so prefer visible text. If two "Connect" buttons exist (sidebar + header re-connect after a prior session), the first hit target is fine; both initiate the same Connect flow.

Do **not** insert an extra `narrate` ("Clicking Connect…") between the pause and the click — the bound caption already ends on "One click on Connect", which IS the cue. Adding another narration creates a TTS queue that runs after the screen redirects, so the audience hears "Clicking Connect" *while looking at the OAuth page*.

## Step 12 — Complete the OAuth handshake on JFrog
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
  2. `browser_click` `input[name='username']` (mouse-focus the field — no narration between this and the type)
  3. `browser_type` `input[name='username']` with `{{username}}`
  4. `browser_click` `input[name='password']` (mouse-focus the field — no narration between this and the type)
  5. `browser_type` `input[name='password']` with `{{password}}`
  6. `browser_eval` `document.querySelector('form').requestSubmit()`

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

- **neither, URL already at `127.0.0.1:6274`** → the redirect skipped both screens (already-trusted client from a prior session). Fire `narrate` `{"text": "Already trusted from a prior session — straight through."}` and skip to Step 13.

After acting, call `expect_screen` with the spec + bound say below — the caption fires the instant the Inspector lands back at port 6274 with a token.

```expect
url_includes: '127.0.0.1:6274'
timeout_ms: 30000
on_timeout: skip_say
```

```say
That's the OAuth round-trip. Wingman MCP told the Inspector to authenticate, JFrog handed back a code, the Inspector swapped it for an access token. The credential it's now holding is scoped to me as a user — not the admin token we used for registration. That's the whole OAuth-protected MCP story.
```

## Step 13 — Show the Wingman MCP tools surface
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

Then `narrate` ONE sentence with the count only — leave the actual tool name readout for Step 14. Shape: "I'm looking at N tools — let me read some of them out loud." Do not list tool names in Step 13; that's Step 14's job.

## Step 14 — Read out the tool list, wrap up, thank the audience
Emit step_marker. The agent already has the tool-name array from Step 13's `browser_eval`. Pick **5 to 10 actual names from that array** — **no inventing** — and group them by what they touch (repositories / projects / artifacts / builds / security / access). Pick names that imply a verb + noun and are immediately legible to a non-JFrog audience; skip anything cryptic or numeric.

**Underscore-to-space rule:** when you speak any tool name, replace every `_` with a space. `list_projects` → "list projects", `access_tokens_create` → "access tokens create". Internal selection logic still uses the underscore form (that's what's in the array); only the *spoken* version drops them.

**After step_marker, your next two tool calls MUST be, in this exact order, AND THEN YOU STOP — do not call `end_demo`, do not issue any further tool calls, do not pause, do not narrate again. The presenter will stop the demo manually via the UI once the audio queue has drained.**

1. `narrate` with `{"text": "<the grouped readout — 5-10 names with underscores replaced by spaces, clustered by category>"}`. Concrete shape (substitute real names from the Step 13 array):

   > "For repositories there's list repositories and create repository. For projects, list projects and create project. For access control, access tokens list and access tokens create. For artifacts, search artifacts and get artifact properties."

   Cap at 10 names. Cluster them so the audience hears categories, not a flat list. If the array doesn't cleanly split into categories, pick the 5–8 most evocative names as a single group.

2. `narrate_verbatim` with the closing block below — verbatim so the wording lands exactly.

**Why no `end_demo`:** earlier runs called `end_demo` after the wrap-up, which tore down the audio player while the wrap-up TTS was still queued — the audience never heard "Thanks for watching." Leaving the demo in `running` lets the audio queue drain at TTS pace. The presenter stops the demo manually when they hear the closing line finish. **Stop after the `narrate_verbatim` and wait.**

```say
That's the demo. We onboarded a fresh JFrog instance to Wingman MCP, then watched a generic MCP client authenticate over OAuth and unlock the entire JFrog automation surface — IDEs, chat clients, custom agents, anything that speaks the protocol can do exactly the same handshake against this URL. Thanks for watching. Back to you my supreme leader Safi, it is so much fun working with you.
```
