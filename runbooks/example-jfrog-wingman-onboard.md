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

## Step 1 — Land on the JFrog login screen
Call step_marker for this step. Wait a beat for the login page to finish painting so the audience sees the JFrog logo and the username / password fields.

```say
Here's a freshly deployed JFrog Platform. I'm going to walk through what a brand-new operator does on day one — sign in as the admin, mint an admin access token, and then hand that token to the Wingman MCP self-hosted onboarding endpoint over curl. The whole flow takes about a minute.
```

## Step 2 — Sign in as admin
Use browser_type to fill the username field `input[name='username']` with `{{username}}`, then the password field `input[name='password']` with `{{password}}`. Type at a human pace so the audience can read each character.

Once both fields are filled, submit the form via browser_eval:

```
document.querySelector("form").requestSubmit()
```

The login button in this build has no stable visible text or data-cy attribute, so do not attempt a browser_click — go straight to the form submit. Then browser_wait for the selector `button[data-cy='toggleMenuButton-administration']` (it only exists on the authenticated home view) to confirm the sign-in worked.

```say
I'm typing the admin username and password the same way a real operator would. Nothing fancy — just the bootstrap credentials this fresh instance was provisioned with. In a real environment you'd be using SSO or a vault-managed secret here.
```

## Step 3 — Open the Administration area
Call step_marker. The Administration nav is two-tier in this build:

1. Click `button[data-cy='toggleMenuButton-administration']` to select the Administration domain.
2. Then click `button[data-cy='toggleSideFrame']` to expand the side frame that contains the User Management / Access Tokens entries. Without this second click, the `sideFrameItem*` buttons are not mounted in the DOM.

```say
The Administration panel is where everything that's not day-to-day artifact work lives — users, permissions, repositories, and — what we want — access tokens.
```

## Step 4 — Drill into User Management → Access Tokens
Click `button[data-cy='sideFrameItemUserManagement']` to open the User Management group, then click `button[data-cy='sideFrameItemAccessTokens']` to navigate to the Access Tokens screen. Wait briefly for the access-tokens table to render before continuing.

If either `sideFrameItem*` selector is not found within a couple of seconds, the side frame may not have stayed open. Re-run Step 3's second click (`button[data-cy='toggleSideFrame']`) once and retry. As a last-resort discovery aid, you can enumerate the visible side-frame entries with:

```
Array.from(document.querySelectorAll('[data-cy^="sideFrameItem"]')).map(e => e.getAttribute('data-cy'))
```

and use the matching attribute — but only fall back to this if the named selectors above don't resolve.

```say
Access tokens are JFrog's first-class way to talk to the platform programmatically. Each token carries a scope and an expiry, and you can mint them, list them, and revoke them — all from this page. We need an admin-scoped one so the Wingman MCP onboarding endpoint will accept it.
```

## Step 5 — Generate an admin token
Call step_marker. Click `button[data-cy='generateAdminTokenBtn']`. A modal dialog titled "Generate token" appears.

In that dialog, click the primary confirm button: `div[aria-label="Generate token"] button.el-button--primary`.

Then wait for the freshly-minted token to render — the value lands inside `p[data-cy="scopedToken"]`. Use browser_wait with that selector before continuing.

```say
JFrog generates the token right here in the browser — it never round-trips through email or a separate provisioning UI. This is the one and only time we'll see the full value, so I'm going to grab it out of the DOM in the next step before it disappears.
```

## Step 6 — Capture the token
Use browser_eval with the expression:

```
document.querySelector('p[data-cy="scopedToken"]')?.innerText?.trim()
```

Read the returned value. It is the bearer token we will use against the Wingman MCP admin endpoint. Hold onto it for the next step — you will pass it into the terminal command verbatim. Do NOT narrate the token value out loud; it is a credential.

```say
Got it — I've pulled the token straight out of the page. I'm not going to read it on camera for obvious reasons, but it's now in hand and ready to be used as a bearer credential.
```

## Step 7 — Switch to the terminal surface
Call switch_surface with `{"surface":"terminal"}`. Pause a beat so the audience clearly registers the change of context from a browser window to a shell.

```say
Now I'm switching off the GUI and over to a terminal. From the audience's perspective the same operator is doing the same job — but instead of clicking through screens, we're going to make one single HTTPS call.
```

## Step 8 — Register the platform integration via curl
Call step_marker. Use terminal_run with the following command. Substitute the token you captured in Step 6 in place of `<TOKEN>` — keep the surrounding quotes intact.

```
PLATFORM_URL="{{platform_url}}" \
ADMIN_TOKEN="<TOKEN>" \
curl -sf -X POST "${PLATFORM_URL}/wingman/mcp/admin/platform-integrations/self-hosted" \
  -H "Authorization: Bearer ${ADMIN_TOKEN}" \
  -H "Content-Type: application/json" \
  -d "{\"platform_url\": \"${PLATFORM_URL}\"}"
```

Wait for the response. A 2xx with a JSON body means the self-hosted platform is now registered with Wingman MCP.

```say
And that's the entire registration handshake. One POST to the Wingman MCP admin endpoint, authenticated with the admin token we minted in the UI, telling Wingman the URL of this self-hosted platform. From this point on, the MCP server knows how to reach back into this JFrog instance whenever an agent asks it to.
```

## Step 9 — Launch the MCP Inspector
Call step_marker. The platform is registered, but registration alone is invisible — let's prove an MCP client can actually reach it.

Still on the terminal surface, use terminal_run to start Anthropic's official inspector in the background:

```
MCP_AUTO_OPEN_ENABLED=false DANGEROUSLY_OMIT_AUTH=true \
  npx -y @modelcontextprotocol/inspector > /tmp/mcp-inspector.log 2>&1 &
```

Then wait for the inspector's HTTP port to open before continuing:

```
until curl -sf {{inspector_url}} > /dev/null; do sleep 1; done && echo inspector-ready
```

`MCP_AUTO_OPEN_ENABLED=false` keeps the inspector from spawning a system browser (we want our embedded one). `DANGEROUSLY_OMIT_AUTH=true` skips the inspector's own proxy auth token — fine because this is a local-only demo.

```say
The MCP Inspector is Anthropic's official MCP debugger — one npx command, no install. I'm starting it in the background. In a few seconds we'll have a local UI on port 6274 that knows how to speak MCP to any compliant server.
```

## Step 10 — Open the Inspector in the embedded browser
switch_surface back to `{"surface":"browser"}`. Then browser_goto `{{inspector_url}}`. Wait for the inspector's UI to render — look for the visible text "MCP Inspector" or a "Connect" button.

```say
The audience is now looking at the Inspector itself. Empty state — no server connected yet. From its perspective, it has no idea Wingman MCP exists. I'm going to point it at our newly-registered self-hosted instance and watch the OAuth handshake play out.
```

## Step 11 — Point the Inspector at Wingman MCP
The Inspector UI presents a transport selector, a URL field, and a Connect button. Specifically:

1. Set transport to **"Streamable HTTP"** (it may be the default; if so, leave it). If a dropdown is present, click it and pick that option. The selector may be `select` or a custom combobox — use browser_eval to find an element with text matching `Streamable HTTP` if needed.
2. Locate the URL input and use browser_type to fill it with `{{mcp_endpoint}}`. The input typically has placeholder text "URL" or "Server URL"; if a selector isn't obvious, run:

```
Array.from(document.querySelectorAll('input')).map(e => ({name: e.name, ph: e.placeholder}))
```

and pick the one whose placeholder mentions URL or server.

3. Click the "Connect" button (visible text "Connect").

```say
Three things — pick the transport, paste the server URL, hit Connect. That URL is exactly what we registered with the admin endpoint a minute ago. The Inspector knows nothing else about this server, no credentials, no shared secret.
```

## Step 12 — Walk through the OAuth handshake
Wingman MCP will refuse the unauthenticated connection and respond with OAuth metadata pointing at JFrog as the identity provider. The Inspector then drives the OAuth dance: it navigates the embedded browser to JFrog's `/ui/authorization` (or similar) consent page.

Because we are already signed in as `admin` from Steps 1–2, JFrog should display a consent / approve screen rather than another login prompt. Click the approve / authorize button. If the page instead shows a login form, type `{{username}}` / `{{password}}` again and submit, then approve.

After approval, the browser is redirected back to the Inspector's callback URL with an authorization code. The Inspector exchanges that code for a bearer token and re-issues the MCP initialize handshake.

Use browser_wait for a selector that indicates a connected state — typically the appearance of a tool list, or visible text like "Tools" or "Connected".

```say
This is the moment the demo exists for. Wingman MCP just told the Inspector "you need to authenticate first, and here's where to go". The Inspector opened JFrog's OAuth consent page. We approve, JFrog hands back a token, and now the Inspector is holding a credential that's scoped to *us as a user*, not the admin token we used for registration. That's the whole OAuth-protected MCP story in about five seconds.
```

## Step 13 — Browse the tool list
Once connected, the Inspector renders the list of tools the server exposes. Pause on the tools panel so the audience can read a few names. Use browser_eval to read the visible tool names:

```
Array.from(document.querySelectorAll('[data-testid*="tool" i], button')).map(e => e.innerText).filter(Boolean).slice(0, 20)
```

Pick out two or three names with semantic meaning (anything obviously about repositories, artifacts, security, packages, or the like) and call them out by name in narration. Do not invent — only mention what the page actually shows.

```say
Every name in that list is a capability Wingman MCP is exposing to whatever client connects. An IDE, a chat client, a custom agent — they all see the same surface. This is what "MCP-compatible" actually means in practice.
```

## Step 14 — Call a tool to prove the wire works
Pick a clearly read-only tool from the list (something that lists or describes, not creates or deletes). Click it. The Inspector opens an arguments panel; for any required field, type a minimal valid value (an empty string or a sensible default). Then click the "Call Tool" or "Run" button (use visible-text matching).

Wait for the response panel to populate. Read enough of the response to confirm it's real data — not an error, not a 401.

```say
And that's the round-trip — Inspector to Wingman MCP, authenticated, tool call dispatched, response back. From here, anything that speaks MCP can do exactly the same handshake against this URL. That's the unlock — one OAuth dance, one tool list, every MCP client wins.
```

## Step 15 — Wrap up
Call end_demo with a one-sentence summary along the lines of: "We onboarded a fresh JFrog instance to Wingman MCP, then watched a real MCP client authenticate over OAuth and invoke a tool against it — end to end, in about three minutes."
