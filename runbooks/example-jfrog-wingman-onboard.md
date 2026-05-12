---
id: example-jfrog-wingman-onboard
title: Example — JFrog Wingman MCP self-hosted onboarding
surface: browser
start_url: http://your-jfrog-platform-host.example.com/ui/login
variables:
  platform_url: "http://your-jfrog-platform-host.example.com"
  username: "admin"
  password: "Password1"
duration: "~90s"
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

## Step 9 — Wrap up
Call end_demo with a one-sentence summary along the lines of: "We signed into JFrog as admin, minted an admin access token from the UI, and used it to register this self-hosted platform with the Wingman MCP server in a single curl call."
