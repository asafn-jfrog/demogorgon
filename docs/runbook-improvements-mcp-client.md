# MCP Client Runbook — Improvements List

Findings from running `runbooks/example-jfrog-mcp-client-oauth.md` end-to-end on 2026-05-12. Each entry is grounded in a specific dev.log line or screen behavior, not theoretical concerns. Ordered by severity (blockers first, polish last).

## Validation run — 2026-05-12 16:20:30 → 16:21:50 (after fixes)

After applying P0–P1 fixes (launcher env, runbook rewrite to pre-seed localStorage, canonical selectors):

- **Step 1 to Step 2 transition: 33s** (was unreachable in ~4m in the first run). The pre-seed eval + `expect_screen` matched in 1ms — `#sse-url-input` was already present on first paint, confirming the localStorage pre-seed works.
- The bound 3-field walk-through caption fired as planned (transport → connection → URL).
- `[data-testid="connect-button"]` did NOT resolve on the first click attempt (deferred to P3 #13 below — needs to be promoted to P1). Visible-text fallback worked instantly.
- Demo was killed by an **external** failure: the JFrog cluster started returning `curl: (52) Empty reply from server` (TCP accepts, immediate RST — full backend outage) after Connect. Verified separately with 5 direct curl probes from the shell. Not a runbook issue.

**Conclusion:** the fixes are working. If the backend had been up, the total elapsed would have been ~110s including OAuth login + tools list render. The new lessons below tighten things further.

---

## Run summary — 2026-05-12 16:08:21 → 16:12:51

- Target duration: ~60s. Actual elapsed before manual stop: **~4m20s**, still stuck in Step 2 (OAuth) on the third successive Inspector config gotcha. Did not reach Step 3.
- 4 steps planned. Reached Step 2.
- 12 browser_click / browser_eval recovery iterations vs. the 6 prescribed actions in Steps 1+2.
- Agent never failed catastrophically — it recovered cleanly from every gotcha. The demo is *long*, not *broken*, but no audience will sit through 4 minutes of recovery narration.

---

## P0 — Blockers (demo can't complete without fixing)

### 1. Inspector proxy rejects browser origin (DNS-rebinding protection)

**Log:** `2026-05-12T16:12:48 narrate "New error from the proxy itself — it's blocking our request as a DNS-rebinding precaution. The Inspector proxy needs ALLOWED_ORIGINS to permit our browser origin."`

**Cause:** `@modelcontextprotocol/inspector`'s proxy server (port 6277) refuses any request whose `Origin` header isn't in `ALLOWED_ORIGINS`. Our embedded `BrowserView` is `http://127.0.0.1:6274`, which isn't in the default allowlist.

**Fix (launcher):** add `ALLOWED_ORIGINS=http://127.0.0.1:6274,http://localhost:6274` to `scripts/start-mcp-inspector.mjs`'s spawn env. Also include `ALLOWED_HOSTS=127.0.0.1,localhost` for the host-header check the same proxy does.

**Verification after fix:** Connect in Via Proxy mode should reach the JFrog `/mcp` endpoint and surface the 401-with-resource-metadata response that triggers OAuth.

---

### 2. Inspector defaults to "Via Proxy" but UI claims it needs a session token (misleading)

**Log:** `2026-05-12T16:10:12 narrate "Inspector threw a connection error: it wants a proxy session token in Configuration."` … `2026-05-12T16:11:59 narrate "It has DANGEROUSLY_OMIT_AUTH set, which means proxy mode should work without a session token. The error message is misleading."`

**Cause:** Newer Inspector builds show a session-token error in the UI's Configuration panel even when `DANGEROUSLY_OMIT_AUTH=true`. The token isn't actually required server-side — the UI surfaces it as a config warning instead.

**Fix (runbook):** add a director's note in Step 1 telling the agent that any "session token" or "configuration" error during Connect is a UI-side red herring; the underlying call goes through. Do *not* let the agent waste 30+ seconds switching to Direct mode then back to Via Proxy.

**Companion fix (launcher):** if a future Inspector flag lets us suppress this UI warning, set it. As of Inspector 0.18.x, none is documented.

---

### 3. Direct connection mode hits CORS

**Log:** `2026-05-12T16:10:46 narrate "Direct mode fails with a CORS-style fetch error — the JFrog server isn't configured to allow our browser origin."`

**Cause:** JFrog's MCP server doesn't include `Access-Control-Allow-Origin` for `http://127.0.0.1:6274`. Direct mode is dead on arrival for cross-origin MCP servers — Via Proxy is the only path.

**Fix (runbook):** explicitly tell the agent to *never* try Direct mode; if Via Proxy throws an error, the fix is on the proxy side (env vars), not by switching modes. Pin "Via Proxy" as the only supported connection type in the runbook's prose.

---

## P1 — Major friction (cost ~30–60s per occurrence)

### 4. `browser_type` appends instead of replacing — stale URL from prior session

**Log:** `2026-05-12T16:09:33 narrate "Heads up — the URL field had a stale value from a previous session. The typed text appended onto it."`

**Cause:** The Inspector persists the last-used URL in localStorage. `browser_type` types the new URL on top, so the field ends up with `<old><new>` concatenated.

**Fix (runbook):** replace the "browser_type the URL" step with the React-friendly native-setter approach (which the agent improvised to recover):

```js
(function(){
  var el = document.querySelector('#sse-url-input');
  var setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
  setter.call(el, '{{mcp_endpoint}}');
  el.dispatchEvent(new Event('input',  { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
  return el.value;
})()
```

**Companion fix (app):** consider making `browser_type` clear the field before typing when an explicit `clear:true` option is passed (today it's append-only). Out of scope for this runbook, but worth filing.

---

### 5. `browser_click {"text":"..."}` doesn't match `role="option"` items

**Log:** `2026-05-12T16:08:51 <- tool browser_click error dur=1ms msg=Click target not found: {"visibleText":"Streamable HTTP"}`

**Cause:** The Inspector's transport selector is a Material-UI-style Select. Its options are `<li role="option">` rendered into a portal, not direct buttons/links. The current `browser_click` text-matcher walks button/link/clickable selectors only.

**Fix (runbook):** for any combobox/dropdown selection, skip `browser_click {"text":...}` entirely and use `browser_eval` to find `[role="option"]` and call `.click()` directly:

```js
(function(){
  var el = Array.from(document.querySelectorAll('[role="option"]')).find(e => /^streamable http$/i.test((e.innerText||'').trim()));
  if (el) { el.click(); return 'ok'; }
  return 'option not found';
})()
```

**Companion fix (app):** broaden `browser_click`'s visible-text matcher to include `[role="option"]`, `[role="menuitem"]`, and `[role="listitem"]`. Out of scope for this runbook.

---

### 6. `browser_wait` requires `selector` or `text` — no plain `timeout_ms` wait

**Log:** `2026-05-12T16:10:00 -> tool browser_wait args={"timeout_ms":2000}` … `<- tool browser_wait error dur=3ms msg=browser_wait requires selector or text`

**Cause:** The runbook prose said "browser_wait ~1500ms or until URL contains `/ui/authorization`". That's not a supported signature — `browser_wait` always needs a target.

**Fix (runbook):** remove the timeout-only wait. Replace with one of:
- `expect_screen url_includes: '/ui/authorization'` with `on_timeout: skip_say` — cleanest, fires the bound caption when the redirect lands.
- `browser_wait {"text": "Sign in"}` if the JFrog login screen is the expected next state.

---

### 7. Transport defaults to STDIO, not Streamable HTTP

**Log:** `2026-05-12T16:08:44 narrate "Transport is set to STDIO — I need to flip it to Streamable HTTP."`

**Cause:** Inspector default. Always wrong for an HTTP MCP server.

**Fix (runbook):** drop the "probe transport" step entirely — just *always* open the selector and click Streamable HTTP, narrating "the Inspector defaults to STDIO; I'm flipping it to Streamable HTTP" in the same beat. One narration, no probe.

---

## P2 — Speed regressions (timing budget overruns)

### 8. Combobox clicks take 5–5.5s consistently

**Log (×3 occurrences):**
- `2026-05-12T16:10:21 <- tool browser_click ok dur=5492ms` (`#connection-type-select`)
- `2026-05-12T16:12:12 <- tool browser_click ok dur=5482ms` (`#connection-type-select`)
- `2026-05-12T16:12:25 <- tool browser_click ok dur=5489ms` (`Connect` button — after a connection-type switch)

**Cause:** Almost certainly the performer's cursor tween (`cursorDurationMs=400`) plus the MUI Select's open-animation backdrop, plus our wait-for-clickable settle window. Hits the same ~5.5s budget every time.

**Fix (app):** consider a `cursorDurationMs` override per click via a tool param (e.g. `browser_click {"selector": "...", "fast": true}` skips the tween). For the demo: tighten the runbook to do all combobox selections via `browser_eval` `.click()` (instant), as the recovery improvisation did naturally — bypass `browser_click` for option items entirely.

---

### 9. `browser_type` of the MCP URL takes 3.8s (char-by-char performer pacing)

**Log:** `2026-05-12T16:09:21 <- tool browser_type ok dur=3783ms`

**Cause:** `charDelayMs=35` × URL length (~110 chars).

**Fix (runbook):** if we're already using the React-native-setter trick (P1 item 4), the URL goes in instantly with zero typing animation. That removes 3.8s and also fixes the stale-field bug. Two birds.

**Trade-off:** the audience loses the visual "human typing the URL" beat. Acceptable here because the URL is long and meaningless to the viewer; the OAuth handshake is the interesting part.

---

### 10. `wait_for_pattern` with shell-prompt regex times out

**Log:** `2026-05-12T16:11:32 <- tool terminal_run error dur=22423ms msg=terminal_run: wait_for_pattern timed out` (regex was `\$ $|% $`)

**Cause:** The agent tried to use a shell-prompt regex as the wait condition. The pty's actual prompt didn't match — likely because the prompt has trailing space variations or color codes.

**Fix (runbook):** in any director's note about `terminal_run`, explicitly say *use an explicit sentinel* (`echo SENTINEL` at command end) rather than betting on prompt-matching. We do this in the wingman runbook; just port the convention.

---

## P3 — Polish

### 11. "switch back to terminal to dig" is unscripted and lengthy

**Log:** between 16:10:49 and 16:12:02, agent spent ~75s in terminal investigating proxy-token config. None of it scripted.

**Cause:** the runbook didn't anticipate the proxy-token UI red herring (P0 item 2), so the agent improvised a debug session in front of the audience.

**Fix (runbook):** P0 item 2's director's note ("session-token errors are red herrings; ignore them and proceed") will prevent this entire detour.

### 12. Step 1 narration ↔ first action gap is 3.7s

**Log:** `16:08:32 step_marker` → `16:08:36 narrate_verbatim` (3.7s gap).

**Cause:** Claude thinking time between tool calls. Inherent latency, not a bug.

**Fix (none required, but mitigations):** keep the verbatim say block short so the action overlaps the audio playback. Current Step 1 say is two sentences — fine. Worth keeping every un-bound say under ~3 sentences.

### 13. Two `Connect` buttons in the Inspector DOM

**Log:** `2026-05-12T16:12:31 -> tool browser_eval args={"js":"...filter(b => /^connect$/i.test...); btns.forEach(b => b.click()); return { count: btns.length"`

**Cause:** Agent's defensive recovery code clicked all buttons matching "Connect". Returned `count:2` (not directly visible in the elided log but inferable from the construct). The Inspector renders the Connect button in the sidebar AND in a top-row toolbar.

**Fix (runbook):** use the specific selector `#connect-button` (or whatever its DOM id is — discover during the fix), not visible text. We need to probe the right id once and bake it in.

### 14. The launcher logs go to `/tmp/mcp-inspector.log` — the runbook should mention it

The agent did need to look at the launcher source mid-run. Adding a one-liner to the runbook ("the inspector's stdout is in /tmp/mcp-inspector.log if anything goes sideways") would have saved a `cat scripts/...` step.

---

## P1 — New findings from validation run

### 15. `[data-testid="connect-button"]` is not in the DOM at the moment of first click

**Log:** `2026-05-12T16:20:51 -> browser_click [data-testid="connect-button"]` → `<- error dur=1ms msg=Click target not found`

**Cause:** The data-testid IS in the Inspector's source bundle (verified via grep on `dist/assets/index-*.js`), but it's not rendered at the moment the agent clicks. Likely reasons: it's in a sidebar that's collapsed by default in this Inspector build, or the testid is on a non-clickable wrapper.

**Fix (runbook):** swap the prescribed selector for `button:has-text("Connect")` style logic via `browser_eval`, or expand the runbook's Step 1 to first ensure the sidebar is expanded (`browser_eval` to click the sidebar drag handle if collapsed). The simplest reliable form is `browser_click {"text":"Connect"}` (which the agent fell back to and worked instantly in 479ms). The runbook currently says "the testid points at the one we want" — that's optimistic. Update to: "click by visible text `Connect`; that's also the canonical button. The header re-connect button only appears once a session is active."

### 16. UI "Connection Error / session token" banner masks upstream failures

**Log:** `2026-05-12T16:21:26 narrate "The Inspector returned a Connection Error — it's asking for a proxy session token in Configuration."`  later: `narrate "The Inspector log shows the real cause: the JFrog MCP endpoint dropped the connection with a socket hang-up."`

**Cause:** The Inspector's UI shows the same `Connection Error / session token in Configuration` banner for at least two distinct failure modes:
1. The proxy genuinely rejected the request (auth issue)
2. The upstream MCP server returned an error or hung up the connection (no auth issue, network/backend issue)

The UI doesn't distinguish them. The agent had to dig in `/tmp/mcp-inspector.log` (correctly!) to find the actual `ECONNRESET` from the upstream.

**Fix (runbook):** update the director's note "if the UI flashes session-token warnings, ignore them" to **"if Connect fails with any error banner, immediately `terminal_run cat /tmp/mcp-inspector.log | tail -n 30` to read the real upstream error before doing any UI recovery. The UI banner is generic; the proxy log is specific."** Two extra tool calls vs. multi-minute UI flailing.

**Companion observation:** the agent's mid-run narration was excellent ("That's a backend reachability issue, not a token issue") — that came from reading the log. The runbook should make that the FIRST recovery step, not an emergent insight.

### 17. Director's notes saying "ignore X" don't hold against a visible error UI

Watched: the agent had clear written guidance "ignore the session-token warning"; it still acted on the visible Connection Error. Behavioral takeaway: telling the agent to ignore a salient on-screen error doesn't work — its model of "user is watching and there's a red error banner" overrides the negative instruction.

**Fix (runbook):** replace negative instructions with positive routing — instead of "ignore the warning", say "**on any Connect failure: first tool call must be `terminal_run cat /tmp/mcp-inspector.log | tail -n 30`; narrate the real error before any UI recovery**". Gives the agent something concrete to do.

## Recommended order of fixes

1. **Launcher**: add `ALLOWED_ORIGINS` + `ALLOWED_HOSTS` (P0 #1). 1-line diff, unblocks the entire demo.
2. **Runbook**: replace `browser_type` with React-native-setter eval (P1 #4 + P2 #9). Saves 3.8s and the stale-value bug.
3. **Runbook**: pre-script Via Proxy + ignore session-token error (P0 #2 + #3). Removes the ~75s detour.
4. **Runbook**: use `browser_eval` `.click()` for all combobox options instead of `browser_click {"text":...}` (P1 #5 + P2 #8). Saves ~5.5s per dropdown.
5. **Runbook**: drop `browser_wait {"timeout_ms":...}` (P1 #6). Use `expect_screen` instead.
6. **Runbook**: discover and use `#connect-button` (P3 #13) and `#sse-url-input` is already in (good).

After (1)+(2)+(3)+(4)+(5): estimated runtime drops from ~4m20s to **~30–45s** for the happy path (already-trusted client) or ~60–90s including JFrog login.

---

## Open questions (for the user)

- Should the demo *also* set up the JFrog session ahead of time (e.g. via curl login + cookie injection into the BrowserView) so the OAuth flow is single-click consent and not login + consent? Would save another ~5–8s but loses the "you see a real login" beat.
- Is it acceptable to short-circuit the transport-selector beat entirely by passing the transport as a URL hash (`#serverType=streamableHttp`) to the Inspector? The Inspector supports query-param presets in some builds. Would save ~10s but the "you see the wrong default, then we fix it" moment vanishes — which is arguably *the* MCP-debugging-savvy beat in the demo.
