Objective: give the personal assistant a mangui MCP server (OAuth, claude.ai connector) so the daily Galicia reconciliation writes to the VPS database instead of Supabase.
Branch: feat/mcp (from main e696573). Delivery: ask-on-risk. Test runner: vitest (`npm test`), plus `tsc` and `eslint`.
Model: trazio's MCP (`~/Documentos/Proyectos/trazio-worktrees/vps`, Better Auth + `@better-auth/mcp`, `mcp-handler`).

## Specs

- **S1** — The user's request (verbatim): "mientras esperamos que cloudflare impacte todo habria que hacer un mcp para mangui para el asistente."
- **S2** — The MCP lives inside the mangui app at `/api/mcp` (streamable HTTP, `mcp-handler`), on the same deploy as the app. It is protected by OAuth 2.1 issued by mangui's own Better Auth, with dynamic client registration, so it can be added as a custom connector in claude.ai. The RFC 9728 protected-resource and RFC 8414 authorization-server metadata are served under `/.well-known/`. A request without a valid token gets 401 plus `WWW-Authenticate`, and no tool runs.
- **S3** — Every tool runs as the user who authorized the connection: a short PostgREST token for that user, so RLS applies exactly as in the app. Never `service_role`. A revoked or expired authorization stops working on the next request.
- **S4** — Read tools cover what the reconciliation reads today:
  - accounts with their current balance (`account_balances`);
  - categories;
  - movements filtered by account, date range, tag and text, paginated;
  - transfers filtered by account and date range, paginated;
  - `category_learning` and `auto_rules`.
- **S5** — The batch write tool records an approved batch in one call: movements (each carrying the tag `galicia` when the caller asks for it, plus a note), transfers, and the `category_learning` bumps for the approved categorizations. It is all-or-nothing: either the whole batch is written or nothing is.
- **S6** — The correction tool changes one row by id, only when asked: on `movements`, only `account_id`, `category_id`, `note`, `date` and `amount`; on `transfers`, only `from_account_id`, `to_account_id`, `from_amount`, `to_amount`, `note` and `date`.
- **S7** — The MCP offers no delete, and no tool can change plan or billing fields. The demo account cannot write.
- **S8** — Deployed on the VPS (`www.mangui.com.ar/api/mcp`), and verified end to end with a real OAuth client: register, authorize, call a read tool and a write tool against isolated data.
- **S9** — The reconciliation skill on vps-asistente switches from the Supabase `execute_sql` connector to the mangui connector, and the guard rules are updated to match. This needs the owner to add the connector in claude.ai and access to vps-asistente.

## Tasks

| ID | Specs | Route | Status | Evidence |
| --- | --- | --- | --- | --- |
| T1 | S2, S3, S7 | delegated (context backstop) | done | 00f0112, 550c0a4; smoke-mcp.mjs all checks passed locally; unit tests in src/lib/mcp/auth.test.ts |
| T2 | S4 | delegated, with T1 | done | 550c0a4; src/lib/mcp/tools/read.test.ts; read tools exercised by smoke-mcp.mjs |
| T3 | S5, S6, S7 | delegated, with T1 | done | 4d182fa, 550c0a4; batch.test.ts, correct.test.ts, server.test.ts; atomicity and no-delete checked against a real Postgres + PostgREST |
| T4 | S3, S7 | independent verifier (Risk item 2: auth and OAuth) | done | S2–S7 pass, no blockers; probes added as tests (0235477, 134b283) |
| T5 | S8 | parent | done (connector pending) | main c270d32, Coolify deploy s13msv79z4fk5bd8gtc5tm4w |
| T6 | S9 | parent plus the owner | pending | |

## Log

- **L1 (2026-12-19, user request, verbatim):** "ok si solo se perdieron sesiones no pasa nada. mientras esperamos que cloudflare impacte todo habria que hacer un mcp para mangui para el asistente."
- **L2 (2026-12-19):** Context.
  - After the mangui 5 cutover, the app writes to the VPS, but the assistant's reconciliation still writes through the Supabase `execute_sql` connector, which now points to the old database.
  - Scope was taken from `~/Documentos/Proyectos/asistente/openspec/specs/bank-reconciliation/spec.md`.
  - Decision: the tools are domain tools, not free SQL. There is no delete, following the owner's note "Nunca DELETE ni DDL: borrar lo hago yo en la app", and as in trazio.
  - Reaching vps-asistente over SSH timed out on 2026-12-19, so T6 is pending access.

### 2026-12-19 — T1-T3 implemented (branch feat/mcp, not pushed)

Commits: 00f0112 (auth provider, metadata routes, consent page, auth tables), 4d182fa (mcp_apply_batch, delete guard, smoke script, compose job), 550c0a4 (MCP endpoint, grant check, tools).

Evidence: `npx tsc --noEmit` clean; `npm run lint` no issues; `npm test` 53 files / 634 tests passed (80 new, under src/lib/mcp). `scripts/vps/smoke-mcp.mjs` against a local Postgres 17 + PostgREST + `next dev`: 401 with WWW-Authenticate and metadata, DCR, authorize with PKCE, consent, token (aud = /api/mcp), tools/list, reads, batch, DB-level atomicity, filters and pagination, correction (allowed and forbidden columns), cross-user isolation, MCP-tagged token cannot DELETE while an app token can, demo write refusal, revocation (delete-consent) gives 401 on the next request.

Decisions: the consent screen lives at /api/mcp/consent (inside the allowed surfaces; trazio uses /oauth/consent). access tokens stay the Better Auth default (1 h); the PostgREST token per tool call lives 5 min (iat shifted back inside src/lib/mcp/client.ts because postgrest.ts is outside the surface and fixes a 1 h ttl). Revocation is a per-request lookup of auth."oauthConsent" (no cache). Correction keeps is_future in step with a corrected date, as the app does.

Open: login-form.tsx redirects to /inicio after sign-in and is outside the surfaces, so a user who is NOT signed in when the connector starts must sign in and then restart the connection (already-signed-in users go straight to consent). No UI to revoke a connection yet (endpoint exists: POST /api/auth/oauth2/delete-consent). Production SQL, in order: scripts/vps/mcp-oauth-tables.sql, scripts/vps/mcp-batch.sql, optionally scripts/vps/mcp-delete-guard.sql; all before deploying.

### 2026-12-19 — Follow-up: OAuth login flow and PostgREST ttl (branch feat/mcp, not pushed)

Login: a user who is not signed in when the connector starts now comes back into the authorization flow. authorize sends the browser to `/login?<signed query>`; the form (via `oauthProviderClient`) sends that query with the credentials, and the sign-in response already carries the next step (`{redirect: true, url}`: the consent page, or the client's redirect if already consented). `src/lib/auth/post-login.ts` decides where to go: that URL only when the page carried a signed OAuth query (`sig`) and it is not a script/data/file URL; otherwise `redirectTo` (the login page now passes the proxy's `redirectTo` through) or `/inicio`. `redirectTo` goes through `safeAppPath`, the same same-app-path rule as `/auth/callback` (external, `//`, backslash and encoded variants are rejected; tests pin it). Google uses the same page: `signIn.social` carries the signed query and the server resumes the authorization after the Google callback; `callbackURL` is now `safeAppPath(redirectTo)`. Decision: the consent page stays at `/api/mcp/consent` (the mcp plugin accepts any `consentPage`; moving it gains nothing and keeps the feature in one place).

ttl: `signPostgrestToken(claims, now, ttlSeconds = 3600)`; `client_id` is now a declared claim. `src/lib/mcp/client.ts` passes 300 s instead of shifting `iat`.

Evidence: red first for both (post-login module missing; ttl test got 4600 not 1300). `smoke-mcp.mjs` gained "not signed in: authorize -> login -> consent -> code -> working token" and passes with all other checks against a local Postgres 17 + PostgREST + `next dev`.

Not exercised: Google end to end (needs real Google credentials); an already-signed-in user opening `/login?<oauth query>` (e.g. prompt=login) is sent to `/inicio` by `src/lib/supabase/middleware.ts`, outside the allowed surfaces.


### 2026-12-19 — Verifier follow-ups (branch feat/mcp, not pushed)

The independent security verifier found no blockers. Its probes are now regression tests: `corregir_fila` with a `__proto__` key carrying `user_id` changes nothing but `note` (correct.test.ts; it already held, so there was no red step); in `scripts/vps/smoke-mcp.mjs`, a Better Auth session JWT (`GET /api/auth/token`) and the token response's `id_token` are both 401 as bearers, and a sign-in with a tampered `sig` is 400 `invalid_signature`.

Consent phishing mitigation: the consent page shows the host of the redirect URI of the request (from the signed query; falls back to the client's registered URIs) and the line "Solo autorizá si reconocés esta dirección (para Claude: claude.ai).". Logic in `src/lib/mcp/consent.ts` (`redirectHosts`, tested red first in consent.test.ts); the smoke script checks the rendered consent page contains `claude.ai` and the warning.

### 2026-12-19 — T5 deployed to production

- Snapshot `vps-sp-1-pre-mangui-mcp-2026-12-19`.
- `mcp-oauth-tables.sql` lacked grants: on the VPS the app connects as `mangui_auth`, which cannot create tables in `auth` and had DML only on the 4 Better Auth tables. A grant block was added (c270d32), and `mangui_auth` now has DML on all 12 auth tables.
- Ran on `mangui-db`, in order: `mcp-oauth-tables.sql`, `mcp-batch.sql`, `mcp-delete-guard.sql` (`mcp_no_delete` on 27 tables). No errors; movements unchanged at 1387.
- `main` fast-forwarded to `feat/mcp` (c270d32), pushed, and deployed.
- Verified in production:
  - home 200;
  - protected-resource metadata `resource = https://www.mangui.com.ar/api/mcp`, and issuer `https://www.mangui.com.ar/api/auth` with registration, authorize and token endpoints;
  - `POST /api/mcp` with no token → 401 with `WWW-Authenticate` `resource_metadata`;
  - DCR registration works (the test client was deleted afterwards);
  - demo sign-in, `/inicio` 200, and `/rest/v1/movements` still return 430 rows;
  - no errors in the app logs.
- Still pending for S8: the owner adds the connector in claude.ai (`https://www.mangui.com.ar/api/mcp`), signs in and authorizes, and then a read and a write tool are run through it.
