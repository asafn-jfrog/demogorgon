---
id: example-jfrog-wingman-onboard
title: Example — JFrog Wingman MCP self-hosted onboarding + Inspector showcase
surface: browser
start_url: http://your-jfrog-platform-host.example.com/ui/login
variables:
  platform_url: "http://your-jfrog-platform-host.example.com"
  username: "admin"
  password: "Password1"
  inspector_url: "http://127.0.0.1:6274"
  mcp_endpoint: "http://your-jfrog-platform-host.example.com/wingman/mcp"
duration: "~3 min"
---

> **Director's notes for this runbook**
> - **Bound say blocks (those immediately following an `expect` block) fire ONLY via `expect_screen`.** Pass the expect spec AND the say text in one call. The caption + TTS land atomically the instant the screen reaches the expected state — no manual `step_marker → say → action` sequencing needed for those steps. Un-bound say blocks (no preceding expect) still fire via `narrate_verbatim` immediately after `step_marker`.
> - **`on_timeout: skip_say` handles the "already past this state" case.** Sessions persist across runs — cookies and localStorage may have advanced the demo. When an expect carries `on_timeout: skip_say` and the screen is already past its target, `expect_screen` returns `{ok:false, skipped:true}` and fires NO caption. In that branch, `narrate` the actual state in free-form and skip the step's typing/click actions.
> - **Every viewport-affecting tool return now includes a `screen` field** (URL, visible text, interactive elements, terminal tail). Every free-form `narrate` call you make must describe what's in that snapshot — not what you planned to do, not what's coming next. If your most recent tool result has no `screen` field (e.g. you just called `narrate` or `chat_post`), issue a small no-op `browser_eval '{"js":"1"}'` to refresh the snapshot before narrating.
> - **On any failure, retry, or DOM probe — `narrate` the recovery in plain English BEFORE retrying.** The audience must hear every move.
> - Do not call any "pause" tool. The performer's typing pace handles human-readable timing. Bridge waits with narration, not silence.

## Step 1 — Land on the JFrog login screen
Emit step_marker, then `narrate_verbatim` the say block below (un-bound — fires at step start). Then silently run the wizard-suppression eval (it's harmless and pre-arms the post-login flow):

```
localStorage.setItem('blockWizard', '["artifactory","mc","xray"]'); 'ok'
```

If `browser_eval` shows we're in some unexpected state (neither at login form nor authenticated), `chat_post` for guidance and attempt `browser_goto` back to the start_url.

```say
Here's a freshly deployed JFrog Platform. I'm going to walk through what a brand-new operator does on day one — sign in as the admin, mint an admin access token, and then hand that token to the Wingman MCP self-hosted onboarding endpoint over curl. The whole flow takes about a minute.
```

## Step 2 — Sign in as admin (skip-if-already-authenticated)
Emit step_marker. Then call `expect_screen` with the spec + bound say below (single tool call). The tool resolves one of two ways:

- **Login form visible (the form's username input is present):** the bound caption fires automatically. Then before typing each field, `narrate` a one-liner grounded in the snapshot ("typing the admin username now"). `browser_type` on `input[name='username']` with `{{username}}`, then `input[name='password']` with `{{password}}`. Submit via `browser_eval`:

  ```
  document.querySelector("form").requestSubmit()
  ```

  The login button in this build has no stable selector — go straight to form submit, do not attempt `browser_click` on it. After submit, `narrate` "waiting for the authenticated home view" and `browser_wait` for `button[data-cy='toggleMenuButton-administration']`.

- **`expect_screen` returns `{ok:false, skipped:true}` (login form not present — we're already authenticated):** no caption fires. Free-form `narrate`: "we're already signed in from an earlier session — jumping straight to the Administration view." Then proceed directly to Step 3 (skip the typing and submit).

```expect
selector: 'input[name="username"]'
timeout_ms: 4000
on_timeout: skip_say
```

```say
I'm typing the admin username and password the same way a real operator would. Nothing fancy — just the bootstrap credentials this fresh instance was provisioned with. In a real environment you'd be using SSO or a vault-managed secret here.
```

## Step 3 — Open the Administration area
Emit step_marker, then `narrate_verbatim` the say block below (un-bound), then click `button[data-cy='toggleMenuButton-administration']`. The left side-frame appears with category icons; the sub-entries inside it are revealed by a hover menu, not statically mounted.

```say
The Administration panel is where everything that's not day-to-day artifact work lives — users, permissions, repositories, and — what we want — access tokens.
```

## Step 4 — Drill into Access Tokens
Emit step_marker. The Access Tokens entry lives inside the User Management hover menu — its data-cy is `sideFrameHoverMenuItemAccessTokens` (note the **HoverMenu** prefix). The audience should **see** the side menu open before we click — so we deliberately visually-hover the User Management icon first, wait for the popup to render, then JS-click the entry (the popup's hit box is positioned, so cursor-tween clicks on the entry itself miss).

**Stage 1 — visible cursor hover on User Management.** `narrate` "moving to the User Management icon to open its side menu". Call `browser_click` on the icon selector `[data-cy*="UserManagement" i]`. The click itself is a no-op for opening the menu (the menu is hover-driven), but the cursor-tween puts the cursor visually on the icon, which is what the audience needs to see.

**Stage 2 — force the menu open + click Access Tokens.** `narrate` "the side menu is opening, drilling into Access Tokens". Then `browser_eval` the combined hover-and-click — the inline 400ms wait gives the menu's CSS transition time to play out so the audience sees it slide in:

```
(async function(){
  var um = document.querySelector('[data-cy*="UserManagement" i]');
  if (um) um.dispatchEvent(new MouseEvent('mouseenter', {bubbles:true, cancelable:true}));
  await new Promise(r => setTimeout(r, 400));
  var at = document.querySelector('[data-cy="sideFrameHoverMenuItemAccessTokens"]');
  if (!at) return 'not-found';
  at.click();
  return 'clicked';
})()
```

If the result is `not-found`, the hover menu hasn't mounted at all. **Narrate the recovery** ("the menu didn't pop up — let me probe what's actually there"), then as a discovery aid:

```
Array.from(document.querySelectorAll('[data-cy*="HoverMenu" i]')).map(e => e.getAttribute('data-cy'))
```

After clicking succeeds, `narrate` "the Access Tokens page is loading" and call `expect_screen` with the spec + bound say below — the caption fires automatically when the Generate admin token button is visible.

```expect
selector: 'button[data-cy="generateAdminTokenBtn"]'
timeout_ms: 10000
```

```say
Access tokens are JFrog's first-class way to talk to the platform programmatically. Each token carries a scope and an expiry, and you can mint them, list them, and revoke them — all from this page. We need an admin-scoped one so the Wingman MCP onboarding endpoint will accept it.
```

## Step 5 — Generate an admin token
Emit step_marker. Then `narrate` "clicking the Generate admin token button" and click `button[data-cy='generateAdminTokenBtn']`. A modal "Generate token" appears.

`narrate` "confirming generation in the modal" and click the primary confirm button `div[aria-label="Generate token"] button.el-button--primary`.

`narrate` "waiting for the token to render in the dialog" and call `expect_screen` with the spec + bound say below — the caption fires when the token paragraph renders.

```expect
selector: 'p[data-cy="scopedToken"]'
timeout_ms: 10000
```

```say
JFrog generates the token right here in the browser — it never round-trips through email or a separate provisioning UI. This is the one and only time we'll see the full value, so I'm going to grab it out of the DOM in the next step before it disappears.
```

## Step 6 — Capture the token
Emit step_marker, then `narrate_verbatim` the say block below (un-bound), then `narrate` "pulling the token value out of the DOM now" and use browser_eval:

```
document.querySelector('p[data-cy="scopedToken"]')?.innerText?.trim()
```

Hold the returned value for the next step. **Do not** include the token value in any `narrate` or `narrate_verbatim` text — it is a credential.

```say
The token is rendered in the dialog right in front of us. I'm going to grab it straight out of the DOM — no email, no clipboard, just a single read. The value never leaves this machine, and I won't read it on camera for obvious reasons.
```

## Step 7 — Switch to the terminal surface
Emit step_marker, then `narrate_verbatim` the say block below (un-bound — the say IS the audience's narration for the surface switch, no extra narrate needed here). Then call switch_surface with `{"surface":"terminal"}`.

```say
Now I'm switching off the GUI and over to a terminal. From the audience's perspective the same operator is doing the same job — but instead of clicking through screens, we're going to make one single HTTPS call.
```

## Step 8 — Register the platform integration via curl
Emit step_marker, then `narrate_verbatim` the say block below (un-bound). **Do NOT** issue a pre-paste `narrate` like "pasting the registration call now" — constructing the `terminal_send_keys` args (with the long JWT) takes the model 20–30 seconds, so a pre-paste narrate would finish playing long before the paste actually lands on screen, leaving an audible gap and a desynced demo. Go straight from the bound say block into `terminal_send_keys`.

Use **`terminal_send_keys`** with both `keys` and `wait_for_pattern` in a single call. This pastes the command instantly AND blocks on the sentinel atomically — no race window between paste and wait. Two separate calls (send_keys then terminal_run) will miss the sentinel if the curl completes during the gap.

The `keys` payload, with `<TOKEN>` substituted from Step 6 (single line — line continuations don't survive `terminal_send_keys` cleanly). The trailing `\r` triggers Enter.

**Critical:** the `PLATFORM_URL` and `ADMIN_TOKEN` assignments **must use `;` between them and curl**, not the env-prefix form `PLATFORM_URL=... ADMIN_TOKEN=... curl ...`. The env-prefix form makes the variables visible to curl's *process environment* but NOT to the shell's parameter expansion in the curl arguments — so `"${PLATFORM_URL}/wingman/..."` would expand to `/wingman/...` (empty host) and curl would bail instantly with `HTTP:000`. Using `;` makes the assignments simple-command assignments, which DO set the current shell's variables before the curl line runs:

```
PLATFORM_URL="{{platform_url}}"; ADMIN_TOKEN="<TOKEN>"; curl -s -o /tmp/wingman-reg.json -w "HTTP:%{http_code}\n" -X POST "${PLATFORM_URL}/wingman/mcp/admin/platform-integrations/self-hosted" -H "Authorization: Bearer ${ADMIN_TOKEN}" -H "Content-Type: application/json" -d "{\"platform_url\": \"${PLATFORM_URL}\"}"; unset ADMIN_TOKEN; echo CURL_DONE
```

Pass `wait_for_pattern: "CURL_DONE"` and `timeout_ms: 15000` in the same `terminal_send_keys` call. No `-f` flag on curl — we want the HTTP code printed even on 4xx/5xx, and `CURL_DONE` runs unconditionally via `;` so the sentinel always fires. `unset ADMIN_TOKEN` scrubs the token from the shell environment after the call so a stray `env` in a later step can't leak it.

`narrate` "the request is on the wire — waiting for the response" right after issuing the send_keys (the tool blocks until CURL_DONE or timeout — the narration runs over that wait, in sync with the paste that just appeared on screen).

When the call returns, the line just above `CURL_DONE` in the terminal shows `HTTP:NNN`. `narrate` the result based on what you see on screen: a 2xx is success ("Wingman accepted the registration"), a 409 means it was already registered earlier ("looks like this platform was already registered — that's fine, we have the linkage"), anything else is an error to chat_post AND narrate to the audience in parallel.

```say
Here's the registration handshake — one POST to the Wingman MCP admin endpoint, authenticated with the admin token we just minted, telling Wingman the URL of this self-hosted platform. Once this lands, the MCP server knows how to reach back into this JFrog instance whenever an agent asks it to.
```

## Step 9 — Launch the MCP Inspector
Emit step_marker. Before the launch commands run, `narrate` a one-sentence intro grounded in the snapshot (e.g. 'we're now in the terminal, about to start the Inspector in the background — npx may take 30 to 60 seconds on a cold cache'). Then proceed with the two-stage launch below; the bound say block fires only when `INSPECTOR_READY` is detected.

Two-stage launch. **Every** `terminal_run` in this step must pass an explicit `wait_for_pattern` arg — the default prompt-wait gets confused by long-running and background commands.

**Stage 1: launch detached.** Run the inspector inside a subshell so the parent pty returns to its prompt immediately. The `< /dev/null` is essential to prevent the npx child from inheriting the pty's stdin (which would wedge the terminal). Use `terminal_run` with `wait_for_pattern: "INSPECTOR_LAUNCHED"`:

```
(MCP_AUTO_OPEN_ENABLED=false DANGEROUSLY_OMIT_AUTH=true npx -y @modelcontextprotocol/inspector > /tmp/mcp-inspector.log 2>&1 < /dev/null &) ; echo INSPECTOR_LAUNCHED
```

**Stage 2: poll for readiness.** `narrate` "polling for the Inspector's port to come up — could take up to a minute on first run". Then `terminal_run` with `wait_for_pattern: "INSPECTOR_READY"` and `timeout_ms: 90000`:

```
for i in $(seq 1 90); do
  if curl -sf {{inspector_url}} > /dev/null 2>&1; then echo INSPECTOR_READY; break; fi
  sleep 1
done
```

If `INSPECTOR_READY` never appears, **narrate** the failure ("the inspector didn't come up — let me peek at its log") then dump the log via a third `terminal_run` with `wait_for_pattern: "---END---"`:

```
tail -n 40 /tmp/mcp-inspector.log 2>&1 ; echo ---END---
```

`MCP_AUTO_OPEN_ENABLED=false` stops the inspector from spawning a system browser. `DANGEROUSLY_OMIT_AUTH=true` skips its proxy auth token (fine for a local-only demo).

```expect
terminal_pattern: 'INSPECTOR_READY'
timeout_ms: 90000
```

```say
The MCP Inspector is now reachable on port 6274 — Anthropic's official MCP debugger, one npx away, no install. From here the audience can watch any MCP client speak the protocol against a real server.
```

## Step 10 — Open the Inspector in the embedded browser
Emit step_marker, then `narrate_verbatim` the say block below (un-bound), then `narrate` "switching back to the browser surface and loading the Inspector UI on port 6274". Then switch_surface to `{"surface":"browser"}` and browser_goto `{{inspector_url}}`. browser_wait for visible text "MCP Inspector" or a "Connect" button.

```say
The audience is now looking at the Inspector itself. Empty state — no server connected yet. From its perspective, it has no idea Wingman MCP exists. I'm going to point it at our newly-registered self-hosted instance and watch the OAuth handshake play out.
```

## Step 11 — Point the Inspector at Wingman MCP
Emit step_marker, then `narrate_verbatim` the say block below (un-bound). The Inspector UI has a transport selector, a URL field, and a Connect button.

`narrate` "checking the transport selector" and ensure transport is **"Streamable HTTP"**. If a dropdown shows a different value, click it and pick that option. If selectors aren't obvious, browser_eval to find an element with text matching `Streamable HTTP`.

`narrate` "pasting the Wingman MCP URL into the server-URL field" and use browser_type on the URL input with `{{mcp_endpoint}}`. If the input selector isn't obvious, probe with:

```
Array.from(document.querySelectorAll('input')).map(e => ({name: e.name, ph: e.placeholder}))
```

and pick the one whose placeholder mentions URL or server. `narrate` what you found ("input number two has placeholder 'Server URL', that's the one").

`narrate` "clicking Connect now" and click the "Connect" button (visible text "Connect").

```say
Three things — pick the transport, paste the server URL, hit Connect. That URL is exactly what we registered with the admin endpoint a minute ago. The Inspector knows nothing else about this server, no credentials, no shared secret.
```

## Step 12 — Walk through the OAuth handshake
Emit step_marker. Then `narrate` "Wingman just responded with OAuth metadata — the Inspector is redirecting us to JFrog's consent page".

**Precondition check** — the OAuth flow has two possible landing states (the already-connected case is handled automatically by `expect_screen` with `text: 'Tools'`). Probe with browser_eval **after the redirect settles**:

```
(function(){
  return {
    url: location.href,
    hasLogin: !!document.querySelector('input[name="username"]'),
    hasApprove: !!document.querySelector('button[data-cy*="approve" i], button[data-cy*="authorize" i]') || /approve|authorize/i.test(document.body.innerText)
  };
})()
```

Branch based on the result, narrating which path you're taking BEFORE acting:

- **hasLogin: true** — JFrog wants us to sign in. `narrate` "JFrog is asking us to sign in again for the OAuth flow — typing the credentials". browser_type the username / password and submit via form.requestSubmit(). After login, the consent page should appear; fall through to the `hasApprove` branch.
- **hasApprove: true** — consent page. `narrate` "JFrog is showing the consent screen — clicking approve to grant the Inspector access". Click the approve button.

After the appropriate branch action, `narrate` "OAuth callback redirecting back to the Inspector — exchanging the code for a token", then call `expect_screen` with the spec + bound say below — the caption fires when the tools list appears.

```expect
text: 'Tools'
timeout_ms: 30000
```

```say
This is the moment the demo exists for. Wingman MCP just told the Inspector "you need to authenticate first, and here's where to go". The Inspector opened JFrog's OAuth consent page. We approve, JFrog hands back a token, and now the Inspector is holding a credential that's scoped to *us as a user*, not the admin token we used for registration. That's the whole OAuth-protected MCP story in about five seconds.
```

## Step 13 — Browse the tool list
Emit step_marker. The expect spec + bound say below fire when the Inspector's tool list renders. AFTER the caption lands, `narrate` "the Inspector is now showing the list of tools Wingman exposes — let me read what's actually there" and use `browser_eval` to read visible tool names:

```
Array.from(document.querySelectorAll('[data-testid*="tool" i], button')).map(e => e.innerText).filter(Boolean).slice(0, 20)
```

Pick two or three names with semantic meaning (repositories, artifacts, security, packages, etc.) and `narrate` them by name — only ones that actually appear in the returned array. Do not invent.

```expect
selector: '[data-testid*="tool"]'
timeout_ms: 10000
```

```say
Every name in that list is a capability Wingman MCP is exposing to whatever client connects. An IDE, a chat client, a custom agent — they all see the same surface. This is what "MCP-compatible" actually means in practice.
```

## Step 14 — Call a tool to prove the wire works
Emit step_marker, then `narrate_verbatim` the say block below (un-bound), then `narrate` "picking a read-only tool to call — something safe that just lists or describes". Click a clearly read-only tool name. The Inspector opens an arguments panel.

`narrate` "filling in the minimum required args" and browser_type a minimal valid value (empty string or sensible default) into any required field. Then `narrate` "calling the tool now" and click the "Call Tool" / "Run" button (visible text).

`narrate` "waiting for the response" and browser_wait for the response panel to populate. Once a response is visible, `narrate` whether it's real data or an error — describe what you see, do not invent.

```say
This is the round-trip we've been building toward — Inspector to Wingman MCP, authenticated, tool call about to fire, response coming back live. From here, anything that speaks MCP can do exactly the same handshake against this URL. That's the unlock — one OAuth dance, one tool list, every MCP client wins.
```

## Step 15 — Wrap up
Call end_demo with a one-sentence summary along the lines of: "We onboarded a fresh JFrog instance to Wingman MCP, then watched a real MCP client authenticate over OAuth and invoke a tool against it — end to end, in about three minutes."
