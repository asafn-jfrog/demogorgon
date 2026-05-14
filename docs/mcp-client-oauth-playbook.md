# MCP Client OAuth Playbook — JFrog MCP

How to activate a JFrog-hosted MCP server (Streamable HTTP) from a client over OAuth 2.1 + PKCE.

This playbook captures what an MCP client actually does on the wire — the handshake the `@modelcontextprotocol/inspector` UI hides behind one "Connect" button. Useful when:

- Debugging why Inspector / Claude Desktop / Cursor can't reach an MCP server
- Writing your own MCP client
- Explaining the OAuth flow on a demo
- Reproducing the runbook in `runbooks/example-jfrog-mcp-client-oauth.md`

## TL;DR — five wire steps

1. **POST `/mcp`** unauthenticated → `401` with a `WWW-Authenticate: Bearer ... resource_metadata="..."` header.
2. **GET that `resource_metadata` URL** → returns the list of `authorization_servers`.
3. **GET `/.well-known/oauth-authorization-server/mcp`** on the AS → returns `authorization_endpoint`, `token_endpoint`, `registration_endpoint`.
4. **POST the `registration_endpoint`** (Dynamic Client Registration, RFC 7591) → returns a `client_id`. PKCE is mandatory (S256).
5. Open the `authorization_endpoint` URL in a browser → user signs in to JFrog → consent → redirect back to the client's `redirect_uri` with `?code=…&state=…` → **POST `/mcp/token`** with `code` + `code_verifier` → access token → set `Authorization: Bearer …` on `/mcp` and start sending JSON-RPC.

## The endpoints, concretely

Anchor URL for this deployment (replace with your own):

```
http://<your-jfrog-platform-host>
```

| Purpose | Method + Path |
|---|---|
| MCP transport (Streamable HTTP) | `POST /mcp` |
| Protected-resource metadata | `GET /.well-known/oauth-protected-resource/mcp` |
| Authorization-server metadata | `GET /.well-known/oauth-authorization-server/mcp` |
| Dynamic Client Registration | `POST /mcp/register/vscode` |
| Authorize (PKCE) | `GET /mcp/authorize` |
| Token exchange | `POST /mcp/token` |
| Token revoke | `POST /mcp/revoke` |
| AS-side OAuth callback (internal) | `GET /mcp/callback` |

## Step-by-step

### 1. Probe `/mcp` and read the `WWW-Authenticate` header

```bash
curl -sS -i -X POST "$BASE/mcp" \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"my-client","version":"0.0.1"}}}'
```

Expected: `HTTP/1.1 401` with

```
Www-Authenticate: Bearer error="invalid_token", error_description="Unauthorized: No valid authentication credentials found", resource_metadata="http://.../.well-known/oauth-protected-resource/mcp"
```

This is **RFC 9728** — the spec for MCP authorization discovery. The `resource_metadata` URL is the *only* well-known location an MCP client is required to find on its own.

### 2. Fetch protected-resource metadata

```bash
curl -sS "$BASE/.well-known/oauth-protected-resource/mcp"
```

```json
{
  "resource": "http://.../mcp",
  "authorization_servers": ["http://.../mcp"],
  "scopes_supported": ["applied-permissions/user"],
  "bearer_methods_supported": ["header"],
  "resource_name": "JFrog MCP Server"
}
```

Pin `scopes_supported` — you'll need `applied-permissions/user` in the authorize call. `bearer_methods_supported: ["header"]` means you must use `Authorization: Bearer …`, never a query-string token.

### 3. Fetch authorization-server metadata

```bash
curl -sS "$BASE/.well-known/oauth-authorization-server/mcp"
```

Key fields:

```json
{
  "issuer": ".../mcp",
  "authorization_endpoint": ".../mcp/authorize",
  "token_endpoint": ".../mcp/token",
  "registration_endpoint": ".../mcp/register/vscode",
  "response_types_supported": ["code"],
  "grant_types_supported": ["authorization_code", "refresh_token", "urn:ietf:params:oauth:grant-type:token-exchange"],
  "code_challenge_methods_supported": ["S256"],
  "token_endpoint_auth_method": "none"
}
```

Read these explicitly:

- **`code_challenge_methods_supported: ["S256"]`** — PKCE is required, plain is not allowed.
- **`token_endpoint_auth_method: "none"`** — the client is *public*. No client secret; PKCE is the only proof-of-possession.
- **`registration_endpoint` ends in `/register/vscode`** — JFrog templates DCR by client type. The `/vscode` suffix is a JFrog server-side naming quirk; any client can post to it.

### 4. Dynamic Client Registration

```bash
curl -sS -X POST "$BASE/mcp/register/vscode" \
  -H "Content-Type: application/json" \
  -d '{
    "client_name": "my-mcp-client",
    "redirect_uris": ["http://127.0.0.1:6274/oauth/callback/debug"],
    "grant_types": ["authorization_code", "refresh_token"],
    "response_types": ["code"],
    "token_endpoint_auth_method": "none",
    "scope": "applied-permissions/user"
  }'
```

Returns `{"client_id":"<uuid>", ...}` — **no `client_secret`**. Save the `client_id`. DCR is open here (no bearer required), which is normal for public clients per RFC 7591.

The `redirect_uri` you register MUST be one your client can actually receive a callback on. The Inspector uses `http://127.0.0.1:6274/oauth/callback/debug` (and a sibling `http://localhost:6274/oauth/callback/debug`). For Cursor / Claude Desktop the redirect target is platform-specific.

### 5. Build the PKCE authorize URL

```python
import secrets, hashlib, base64, urllib.parse

verifier  = base64.urlsafe_b64encode(secrets.token_bytes(64)).decode().rstrip("=")
challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).decode().rstrip("=")
state     = secrets.token_urlsafe(16)

params = {
  "response_type": "code",
  "client_id":     client_id,
  "redirect_uri":  "http://127.0.0.1:6274/oauth/callback/debug",
  "scope":         "applied-permissions/user",
  "state":         state,
  "code_challenge": challenge,
  "code_challenge_method": "S256",
}
url = f"{BASE}/mcp/authorize?" + urllib.parse.urlencode(params)
```

**Stash `verifier` and `state` somewhere durable** — you need them at token-exchange time.

### 6. Open the authorize URL in a browser

The user side. Three things happen, and it's useful to know all three because each can fail:

1. **`GET /mcp/authorize`** → `302` to `/ui/authorization?...` with the client_id **rewritten** to a JFrog-internal app id (e.g. `app@01krdn8pab209h01c89k0y0j79`) and the `redirect_uri` **rewritten** to `<host>/mcp/callback`. PKCE is dropped from the redirected URL — the AS proxy keeps `code_challenge`, `state`, and the original `redirect_uri` server-side keyed by state.
2. **JFrog UI consent screen** — SPA, no curlable approve endpoint. If the user has no active JFrog session they log in first (`admin` / `Password1` on the demo box). If they're already signed in the consent renders directly. The user clicks **Approve** (button text).
3. **`GET /mcp/callback?code=<jfrog_code>&state=<state>`** — JFrog UI redirects here. The AS proxy looks up state, swaps the JFrog-internal code for an MCP code (preserving the original PKCE binding), and `302`s to the *original* `redirect_uri`:

   ```
   http://127.0.0.1:6274/oauth/callback/debug?code=<mcp_code>&state=<state>
   ```

The client extracts `code` (validating `state` matches).

### 7. Exchange code → access token

```bash
curl -sS -X POST "$BASE/mcp/token" \
  -H "Content-Type: application/x-www-form-urlencoded" \
  --data-urlencode "grant_type=authorization_code" \
  --data-urlencode "code=$CODE" \
  --data-urlencode "redirect_uri=http://127.0.0.1:6274/oauth/callback/debug" \
  --data-urlencode "client_id=$CLIENT_ID" \
  --data-urlencode "code_verifier=$VERIFIER"
```

Standard OAuth response shape — `access_token`, `token_type: Bearer`, `expires_in`, `refresh_token`, `scope`. The token is JFrog-scoped to the user who completed consent — **not** the admin token used during the platform-integration registration.

### 8. Speak MCP, authenticated

`initialize` first:

```bash
curl -sS -X POST "$BASE/mcp" \
  -H "Authorization: Bearer $ACCESS_TOKEN" \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"my-client","version":"0.0.1"}}}'
```

If `Accept: text/event-stream` is included, the server may respond with a `text/event-stream` chunked SSE response (JSON-RPC frames inside SSE events). The Inspector does that. For one-shot curl probes you can also pass `Accept: application/json` only — many MCP servers will downgrade to plain JSON.

Then list tools, then call one:

```bash
curl -sS -X POST "$BASE/mcp" -H "Authorization: Bearer $ACCESS_TOKEN" \
  -H "Content-Type: application/json" -H "Accept: application/json" \
  -d '{"jsonrpc":"2.0","id":2,"method":"tools/list"}'

curl -sS -X POST "$BASE/mcp" -H "Authorization: Bearer $ACCESS_TOKEN" \
  -H "Content-Type: application/json" -H "Accept: application/json" \
  -d '{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"<tool_name>","arguments":{}}}'
```

## Using the Inspector (the easy path)

The whole sequence above is what the Inspector does inside one "Connect" button.

For ad-hoc use:

```bash
HOST=0.0.0.0 MCP_AUTO_OPEN_ENABLED=false DANGEROUSLY_OMIT_AUTH=true \
  npx -y @modelcontextprotocol/inspector
```

For the demo runbook, use the bundled launchers (added in this repo):

- **`pnpm start-mcp-inspector`** — idempotent: if the Inspector is already listening on :6274 it exits 0; otherwise it spawns a detached `npx` with the right env vars and polls readiness for up to 90s.
- **`pnpm demo:mcp-client`** — runs the launcher then `electron-vite dev` with `HUMANOIDE_AUTOSTART=example-jfrog-mcp-client-oauth`. One command from cold to demo-on-screen.

Either way, `open http://127.0.0.1:6274` (or let the demo's `start_url` do it), set **Transport = Streamable HTTP**, paste the MCP URL, hit **Connect**.

Important flags:

- **`HOST=0.0.0.0`** — without this the inspector binds to `localhost`/`::1` only. Fine for Safari/Chrome on the same Mac. Required when the consuming browser is in another process namespace (e.g. an Electron `BrowserView` like the demo app's), where `localhost` resolution from the renderer is unreliable.
- **`MCP_AUTO_OPEN_ENABLED=false`** — stops the inspector from spawning a system browser tab on startup. You want this off when you're embedding the Inspector UI into another surface.
- **`DANGEROUSLY_OMIT_AUTH=true`** — skips the inspector's own proxy auth token. Fine for a local-only demo; *do not* set this on a multi-tenant host. Caveat: even with this set, the Inspector UI may still flash a "session token" / "Configuration" warning on first Connect — it's UI noise, the underlying request goes through.
- **`ALLOWED_ORIGINS=http://127.0.0.1:6274,http://localhost:6274`** — REQUIRED. The proxy (port 6277) enforces a DNS-rebinding origin allowlist; without this every request the UI makes is rejected with a generic proxy error that easily reads as "auth failed". The launchers in this repo set it; if you spin the Inspector yourself, include it.
- **Logs**: `> /tmp/mcp-inspector.log 2>&1 < /dev/null`. The `</dev/null` matters — otherwise npx inherits the pty and a pasted Enter will wedge it.
- **Readiness**: poll `curl -sf http://127.0.0.1:6274` in a loop; first run takes ~30–60s on a cold npx cache.

## Common failures (and what they actually mean)

| Symptom | Wire-level cause |
|---|---|
| `401` from `/mcp` and your client doesn't redirect to OAuth | Client is ignoring the `WWW-Authenticate.resource_metadata` parameter. Read RFC 9728 §5. |
| Authorize page loads but Approve button does nothing | The page is a SPA; if you're behind a CSP-restrictive proxy or have `script-src` blocked, JS can't submit. Open devtools, check the console. |
| Callback fires but `/mcp/token` returns `400 invalid_grant` | `code_verifier` mismatch with the original `code_challenge`. Common cause: the code was generated in a different process than the one calling `/mcp/token` and the verifier wasn't carried over. |
| Callback fires but `/mcp/token` returns `400 invalid_request: redirect_uri mismatch` | The `redirect_uri` in your token POST is not byte-identical to the one used in `/mcp/authorize`. Compare them character-by-character — trailing slash, port form, `127.0.0.1` vs `localhost`. |
| Token works but `tools/list` returns `403` | The user who consented doesn't have the platform permission the tool requires. The token is scoped to the *user*, not the admin who minted the platform registration. |
| Inspector connects but tool list is empty | Server returned an empty `tools` array. Usually means the underlying JFrog integration registration (`/wingman/mcp/admin/platform-integrations/self-hosted`) hasn't been done, or hasn't propagated. Check `runbooks/example-jfrog-wingman-onboard.md` Step 8. |
| Inspector says "session not found" mid-flow | The AS-side state TTL (a few minutes) expired between authorize and callback. Click Connect again. |
| Inspector silently refuses `http://` URLs | Some Inspector builds enforce HTTPS unless `localhost`. Use the LB hostname as-is; if the build refuses, set `MCP_INSPECTOR_ALLOW_INSECURE=true` or pin an older Inspector. |
| Inspector UI returns a generic proxy error on Connect, says "session token" or "Configuration" | The proxy is rejecting the request due to its origin allowlist — not actually an auth issue. Restart the Inspector with `ALLOWED_ORIGINS=http://127.0.0.1:6274,http://localhost:6274` in env. Switching the connection type to Direct *will not help* if your MCP server doesn't return CORS for your browser origin (JFrog doesn't) — stay on Via Proxy. |
| Direct connection type fails with CORS | Expected for any cross-origin MCP server that doesn't include your browser's origin in `Access-Control-Allow-Origin`. The Inspector's proxy mode exists exactly to bridge this — switch back to Via Proxy. |
| Chrome blocks the popup window | The Inspector opens consent in a popup. Allow popups from `127.0.0.1:6274`. |
| Two tabs simultaneously trying to Connect | The Inspector's OAuth state machine is per-tab and per-port. Closing the first tab mid-flow leaves a stale `state` cookie. Reload the new tab cleanly before retrying. |

## What's *NOT* visible from the client

A few things the client never sees but matter for end-to-end demos:

- **Platform-integration registration** (`POST /wingman/mcp/admin/platform-integrations/self-hosted`) happens once per JFrog deployment, with the *admin* access token, and is unrelated to the per-user OAuth flow. See `runbooks/example-jfrog-wingman-onboard.md` for that side. The MCP-client runbook (`runbooks/example-jfrog-mcp-client-oauth.md`) assumes that registration is already done.
- **Token introspection** — the AS metadata doesn't advertise one. Use `/mcp/revoke` to invalidate explicitly if you need to.
- **The internal app_id rewrite** (`app@01krdn8…`) is server-side bookkeeping. Clients should never see, parse, or depend on it.

## Refresh

When the access token expires, exchange the refresh token (the AS metadata advertises `refresh_token` as a supported grant):

```bash
curl -sS -X POST "$BASE/mcp/token" \
  -H "Content-Type: application/x-www-form-urlencoded" \
  --data-urlencode "grant_type=refresh_token" \
  --data-urlencode "refresh_token=$REFRESH_TOKEN" \
  --data-urlencode "client_id=$CLIENT_ID"
```

No code_verifier on refresh — that's only for the initial code exchange.

## Revoke (cleanup)

```bash
curl -sS -X POST "$BASE/mcp/revoke" \
  -H "Content-Type: application/x-www-form-urlencoded" \
  --data-urlencode "token=$ACCESS_TOKEN" \
  --data-urlencode "client_id=$CLIENT_ID"
```

## Related docs

- `runbooks/example-jfrog-mcp-client-oauth.md` — the screen-share demo runbook for this flow.
- `runbooks/example-jfrog-wingman-onboard.md` — the *prerequisite* admin-side onboarding runbook (registers JFrog with the Wingman MCP server).
- [MCP authorization spec](https://modelcontextprotocol.io/specification/2025-06-18/basic/authorization)
- [RFC 9728 — OAuth 2.0 Protected Resource Metadata](https://datatracker.ietf.org/doc/html/rfc9728)
- [RFC 7591 — OAuth 2.0 Dynamic Client Registration](https://datatracker.ietf.org/doc/html/rfc7591)
- [RFC 7636 — PKCE](https://datatracker.ietf.org/doc/html/rfc7636)
