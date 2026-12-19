// End-to-end smoke test of the MCP connector against a running app and a LOCAL
// database (never a real one: it refuses non-local DATABASE_URLs).
//
//   BASE_URL=http://localhost:3000 \
//   DATABASE_URL=postgres://postgres:postgres@127.0.0.1:5437/mangui \
//   OWNER_ID=<uuid of an existing user with accounts> \
//   DEMO_ID=<uuid of a user with auth.users."isDemo" = true> \
//   OTHER_ID=<uuid of another user, to check isolation> \
//   node scripts/vps/smoke-mcp.mjs
//
// It gives the owner and demo users a throwaway password, signs in, registers
// an OAuth client, authorizes (PKCE + consent), then drives /api/mcp with the
// real access token: tools/list, reads, an atomic batch (and one that must
// roll back), a correction, the demo refusal, and revocation. Rows it writes
// carry the tag "smoke-mcp" and are removed at the end, as are the OAuth
// clients; the users' own password hashes are restored.

import { createHash, createHmac, randomBytes } from "node:crypto";
import assert from "node:assert/strict";
import { hashPassword } from "better-auth/crypto";
import pg from "pg";

const BASE = (process.env.BASE_URL ?? "http://localhost:3000").replace(/\/$/, "");
const DATABASE_URL = process.env.DATABASE_URL ?? "";
const { OWNER_ID, DEMO_ID, OTHER_ID } = process.env;
if (!/@(localhost|127\.0\.0\.1)[:/]/.test(DATABASE_URL)) throw new Error("Refusing: DATABASE_URL must be local.");
if (!OWNER_ID || !DEMO_ID || !OTHER_ID) throw new Error("Set OWNER_ID, DEMO_ID and OTHER_ID.");

const pool = new pg.Pool({ connectionString: DATABASE_URL });
const RESOURCE = `${BASE}/api/mcp`;
const REDIRECT_URI = "https://claude.ai/api/mcp/auth_callback";
const PASSWORD = `smoke-${randomBytes(6).toString("hex")}`;
const b64url = (b) => b.toString("base64url");
const clients = [];
const originalPasswords = new Map(); // userId -> the password hash to restore
let failures = 0;

async function check(name, fn) {
  try {
    await fn();
    console.log(`ok   ${name}`);
  } catch (error) {
    failures++;
    console.log(`FAIL ${name}: ${error.message}`);
  }
}

class Jar {
  cookies = new Map();
  store(response) {
    for (const line of response.headers.getSetCookie()) {
      const [pair] = line.split(";");
      const i = pair.indexOf("=");
      const value = pair.slice(i + 1);
      if (value === "" || /max-age=0/i.test(line)) this.cookies.delete(pair.slice(0, i));
      else this.cookies.set(pair.slice(0, i), value);
    }
  }
  header() {
    return [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; ");
  }
}

async function call(path, { method = "GET", json, form, jar, headers = {} } = {}) {
  const init = { method, redirect: "manual", headers: { origin: BASE, ...headers } };
  if (json) {
    init.body = JSON.stringify(json);
    init.headers["content-type"] = "application/json";
  }
  if (form) {
    init.body = new URLSearchParams(form).toString();
    init.headers["content-type"] = "application/x-www-form-urlencoded";
  }
  if (jar?.cookies.size) init.headers.cookie = jar.header();
  const response = await fetch(`${BASE}${path}`, init);
  jar?.store(response);
  const text = await response.text();
  let body = text;
  try {
    body = JSON.parse(text);
  } catch {}
  return { status: response.status, body, headers: response.headers, location: response.headers.get("location") };
}

/** One JSON-RPC call to /api/mcp (the response may be JSON or an SSE stream). */
async function rpc(token, method, params, id = 1) {
  const response = await fetch(RESOURCE, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
  });
  const text = await response.text();
  const data = text.split("\n").find((l) => l.startsWith("data:"))?.slice(5) ?? text;
  let body;
  try {
    body = JSON.parse(data);
  } catch {
    body = data;
  }
  return { status: response.status, body, headers: response.headers };
}

async function tool(token, name, args) {
  const r = await rpc(token, "tools/call", { name, arguments: args });
  assert.equal(r.status, 200, `${name}: HTTP ${r.status} ${JSON.stringify(r.body)}`);
  const result = r.body.result;
  assert.ok(result, `${name}: ${JSON.stringify(r.body)}`);
  const text = result.content?.[0]?.text ?? "";
  let parsed = text;
  try {
    parsed = JSON.parse(text);
  } catch {}
  return { isError: result.isError === true, data: parsed, text };
}

/** PostgREST token, signed like src/lib/supabase/postgrest.ts does (local secret only). */
function signPostgrestJwt(claims) {
  const now = Math.floor(Date.now() / 1000);
  const h = b64url(Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })));
  const p = b64url(Buffer.from(JSON.stringify({ ...claims, iat: now, exp: now + 300 })));
  const secret = process.env.POSTGREST_JWT_SECRET ?? "local-postgrest-jwt-secret-not-for-production";
  return `${h}.${p}.${createHmac("sha256", secret).update(`${h}.${p}`).digest("base64url")}`;
}

async function signIn(userId) {
  const { rows } = await pool.query(`select email from auth.users where id = $1`, [userId]);
  const email = rows[0].email;
  const existing = await pool.query(`select id, password from auth.account where "userId" = $1 and "providerId" = 'credential'`, [userId]);
  const hash = await hashPassword(PASSWORD);
  if (existing.rows[0]) {
    originalPasswords.set(userId, existing.rows[0].password);
    await pool.query(`update auth.account set password = $2 where id = $1`, [existing.rows[0].id, hash]);
  } else {
    await pool.query(
      `insert into auth.account ("accountId","providerId","userId",password,"createdAt","updatedAt") values ($1::text,'credential',$1::uuid,$2,now(),now())`,
      [userId, hash]
    );
  }
  const jar = new Jar();
  const r = await call("/api/auth/sign-in/email", { method: "POST", json: { email, password: PASSWORD }, jar });
  assert.equal(r.status, 200, `sign-in ${r.status} ${JSON.stringify(r.body)}`);
  return jar;
}

/** Registers a client, authorizes with the user's session and returns the tokens. */
async function connect(jar) {
  const reg = await call("/api/auth/oauth2/register", {
    method: "POST",
    json: {
      client_name: "Smoke MCP",
      redirect_uris: [REDIRECT_URI],
      token_endpoint_auth_method: "none",
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
    },
  });
  assert.ok([200, 201].includes(reg.status), `register ${reg.status} ${JSON.stringify(reg.body)}`);
  const clientId = reg.body.client_id;
  clients.push(clientId);

  const verifier = b64url(randomBytes(32));
  const query = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: REDIRECT_URI,
    code_challenge: b64url(createHash("sha256").update(verifier).digest()),
    code_challenge_method: "S256",
    state: "s",
    scope: "openid offline_access",
    resource: RESOURCE,
  });
  const authorize = await call(`/api/auth/oauth2/authorize?${query}`, { jar });
  const consentUrl = new URL(authorize.location ?? authorize.body?.url ?? "", BASE);
  assert.equal(consentUrl.pathname, "/api/mcp/consent", `authorize ${authorize.status} ${authorize.location}`);
  const consent = await call("/api/auth/oauth2/consent", {
    method: "POST",
    jar,
    json: { accept: true, oauth_query: consentUrl.search.slice(1) },
  });
  assert.equal(consent.status, 200, JSON.stringify(consent.body));
  const code = new URL(consent.body.url ?? consent.body.redirect_uri).searchParams.get("code");
  assert.ok(code, "no authorization code");
  const token = await call("/api/auth/oauth2/token", {
    method: "POST",
    form: { grant_type: "authorization_code", code, redirect_uri: REDIRECT_URI, client_id: clientId, code_verifier: verifier, resource: RESOURCE },
  });
  assert.equal(token.status, 200, JSON.stringify(token.body));
  return { clientId, ...token.body };
}

// --- Setup -------------------------------------------------------------------
const ownerJar = await signIn(OWNER_ID);
const demoJar = await signIn(DEMO_ID);
let owner;
let demo;

await check("a request without a token is 401 with a WWW-Authenticate challenge, and no tool runs", async () => {
  const r = await rpc(null, "tools/list", {});
  assert.equal(r.status, 401);
  assert.match(r.headers.get("www-authenticate") ?? "", /resource_metadata="[^"]*\/\.well-known\/oauth-protected-resource\/api\/mcp"/);
  const meta = await call("/.well-known/oauth-protected-resource/api/mcp");
  assert.equal(meta.status, 200);
  assert.equal(meta.body.resource, RESOURCE);
  const as = await call("/.well-known/oauth-authorization-server/api/auth");
  assert.equal(as.status, 200);
  assert.equal(as.body.issuer, `${BASE}/api/auth`);
});

await check("a garbage bearer token is 401", async () => {
  assert.equal((await rpc("not.a.jwt", "tools/list", {})).status, 401);
});

await check("OAuth: register, authorize, consent, token (audience-bound)", async () => {
  owner = await connect(ownerJar);
  demo = await connect(demoJar);
  const claims = JSON.parse(Buffer.from(owner.access_token.split(".")[1], "base64url").toString());
  assert.equal(claims.sub, OWNER_ID);
  assert.ok([claims.aud].flat().includes(RESOURCE), JSON.stringify(claims.aud));
});

await check("a Better Auth session JWT and an id_token are not accepted as MCP bearers", async () => {
  const session = await call("/api/auth/token", { jar: ownerJar });
  assert.equal(session.status, 200, JSON.stringify(session.body));
  assert.ok(session.body.token, "expected a session JWT from /api/auth/token");
  assert.equal((await rpc(session.body.token, "tools/list", {})).status, 401, "session JWT must not work as a bearer");
  assert.ok(owner.id_token, "the token response should carry an id_token (scope openid)");
  assert.equal((await rpc(owner.id_token, "tools/list", {})).status, 401, "id_token must not work as a bearer");
});

await check("tools/list: reads and the two write tools, nothing that deletes", async () => {
  const r = await rpc(owner.access_token, "tools/list", {});
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const names = r.body.result.tools.map((t) => t.name).sort();
  assert.deepEqual(names, [
    "consultar_movimientos",
    "consultar_transferencias",
    "corregir_fila",
    "listar_aprendizaje_categorias",
    "listar_categorias",
    "listar_cuentas",
    "listar_reglas",
    "registrar_lote",
  ]);
});

let accounts;
let categories;
await check("reads: accounts with balance, categories, and no other user's data", async () => {
  accounts = (await tool(owner.access_token, "listar_cuentas", {})).data;
  assert.ok(accounts.length >= 2);
  assert.ok(accounts.every((a) => "current_balance" in a));
  categories = (await tool(owner.access_token, "listar_categorias", {})).data;
  assert.ok(categories.length > 0);
  const movements = (await tool(owner.access_token, "consultar_movimientos", { limit: 200 })).data;
  const { rows } = await pool.query(`select count(*)::int as n from public.movements where user_id = $1`, [OTHER_ID]);
  assert.ok(rows[0].n >= 0);
  const otherIds = (await pool.query(`select id from public.movements where user_id = $1`, [OTHER_ID])).rows.map((r) => r.id);
  assert.ok(movements.items.every((m) => !otherIds.includes(m.id)), "saw another user's movement");
});

const ars = () => accounts.find((a) => a.currency === "ARS" && a.type !== "tarjeta_credito");
const expenseCat = () => categories.find((c) => c.type === "expense");
const usedTag = "smoke-mcp";
let movementId;

await check("batch: movement + transfer + learning are written atomically, tags and note as given", async () => {
  const [a, b] = accounts.filter((x) => x.currency === "ARS" && x.type !== "tarjeta_credito");
  const r = await tool(owner.access_token, "registrar_lote", {
    movements: [{ type: "expense", amount: 1234.5, account_id: ars().id, category_id: expenseCat().id, date: "2026-12-10", note: "Smoke Netflix", tags: [usedTag, "galicia"] }],
    transfers: [{ from_account_id: a.id, to_account_id: b.id, from_amount: 10, to_amount: 10, date: "2026-12-10", note: usedTag }],
    learning: [{ note: "Smoke Netflix", category_id: expenseCat().id }],
  });
  assert.equal(r.isError, false, r.text);
  assert.equal(r.data.movements.length, 1);
  assert.equal(r.data.transfers.length, 1);
  movementId = r.data.movements[0];
  const { rows } = await pool.query(`select tags, note, user_id from public.movements where id = $1`, [movementId]);
  assert.deepEqual(rows[0].tags, [usedTag, "galicia"]);
  assert.equal(rows[0].user_id, OWNER_ID);
  const learning = await pool.query(`select hit_count from public.category_learning where user_id=$1 and merchant_key='smoke netflix'`, [OWNER_ID]);
  assert.equal(learning.rows.length, 1);
});

await check("batch: the database function is atomic on its own (second item fails, first is not kept)", async () => {
  const before = (await pool.query(`select count(*)::int n from public.movements where user_id=$1`, [OWNER_ID])).rows[0].n;
  // One PostgREST request is one transaction. The second movement names an account that is not the user's.
  const response = await fetch(`${process.env.POSTGREST_URL ?? "http://127.0.0.1:3002"}/rpc/mcp_apply_batch`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${signPostgrestJwt({ role: "authenticated", sub: OWNER_ID, client_id: "smoke" })}` },
    body: JSON.stringify({
      p_movements: [
        { type: "expense", amount: 1, original_currency: "ARS", account_id: ars().id, category_id: null, date: "2026-12-10", note: usedTag, tags: [usedTag], is_future: false },
        { type: "expense", amount: 1, original_currency: "ARS", account_id: "a0000000-0000-4000-8000-0000000000ff", category_id: null, date: "2026-12-10", tags: [], is_future: false },
      ],
    }),
  });
  const body = await response.json();
  assert.ok(response.status >= 400, `expected an error, got ${response.status}`);
  assert.match(String(body.message), /no existe/);
  const after = (await pool.query(`select count(*)::int n from public.movements where user_id=$1`, [OWNER_ID])).rows[0].n;
  assert.equal(after, before);
});

await check("batch: invalid input through the tool writes nothing and says why", async () => {
  const before = (await pool.query(`select count(*)::int n from public.movements where user_id=$1`, [OWNER_ID])).rows[0].n;
  const r = await tool(owner.access_token, "registrar_lote", {
    movements: [
      { type: "expense", amount: 5, account_id: ars().id, date: "2026-12-10", note: usedTag, tags: [usedTag] },
      { type: "expense", amount: 5, account_id: "a0000000-0000-4000-8000-0000000000ff", date: "2026-12-10" },
    ],
  });
  assert.equal(r.isError, true);
  const after = (await pool.query(`select count(*)::int n from public.movements where user_id=$1`, [OWNER_ID])).rows[0].n;
  assert.equal(after, before);
});

await check("filters: tag, text and date range find the new movement; pagination cursor works", async () => {
  const byTag = (await tool(owner.access_token, "consultar_movimientos", { tag: usedTag })).data;
  assert.ok(byTag.items.some((m) => m.id === movementId));
  const byText = (await tool(owner.access_token, "consultar_movimientos", { text: "smoke net", from: "2026-12-01", to: "2026-12-31" })).data;
  assert.ok(byText.items.some((m) => m.id === movementId));
  const page1 = (await tool(owner.access_token, "consultar_movimientos", { limit: 1 })).data;
  if (page1.truncated) {
    const page2 = (await tool(owner.access_token, "consultar_movimientos", { limit: 1, cursor: page1.next_cursor })).data;
    assert.notEqual(page2.items[0].id, page1.items[0].id);
  }
  const transfers = (await tool(owner.access_token, "consultar_transferencias", { account_id: ars().id, from: "2026-12-01" })).data;
  assert.ok(transfers.items.length >= 1);
  assert.ok((await tool(owner.access_token, "listar_aprendizaje_categorias", {})).data.items.length >= 1);
  assert.equal((await tool(owner.access_token, "listar_reglas", {})).isError, false);
});

await check("correction: allowed columns change; a forbidden column is rejected and nothing changes", async () => {
  const ok = await tool(owner.access_token, "corregir_fila", { table: "movements", id: movementId, changes: { note: "Smoke corregido", date: "2026-12-11" } });
  assert.equal(ok.isError, false, ok.text);
  const bad = await tool(owner.access_token, "corregir_fila", { table: "movements", id: movementId, changes: { note: "otra", tags: ["x"] } });
  assert.equal(bad.isError, true);
  const { rows } = await pool.query(`select note, date::text, tags from public.movements where id=$1`, [movementId]);
  assert.equal(rows[0].note, "Smoke corregido");
  assert.equal(rows[0].date, "2026-12-11");
  assert.deepEqual(rows[0].tags, [usedTag, "galicia"]);
});

await check("a correction cannot reach another user's row", async () => {
  const { rows } = await pool.query(`select id from public.movements where user_id=$1 limit 1`, [OTHER_ID]);
  if (!rows[0]) return;
  const r = await tool(owner.access_token, "corregir_fila", { table: "movements", id: rows[0].id, changes: { note: "hack" } });
  assert.equal(r.isError, true);
  const check = await pool.query(`select note from public.movements where id=$1`, [rows[0].id]);
  assert.notEqual(check.rows[0].note, "hack");
});

await check("the MCP token cannot delete, even straight against PostgREST (RLS guard)", async () => {
  const url = `${process.env.POSTGREST_URL ?? "http://127.0.0.1:3002"}/movements?id=eq.${movementId}`;
  const mcp = await fetch(url, { method: "DELETE", headers: { authorization: `Bearer ${signPostgrestJwt({ role: "authenticated", sub: OWNER_ID, client_id: "x" })}`, prefer: "return=representation" } });
  assert.deepEqual(await mcp.json(), [], "the MCP-tagged token deleted a row");
  const still = await pool.query(`select 1 from public.movements where id=$1`, [movementId]);
  assert.equal(still.rows.length, 1);
  // Control: a browser-session token (no client_id) can still delete its own rows.
  const temp = await pool.query(
    `insert into public.movements (user_id,type,amount,original_currency,account_id,date,note,tags) values ($1,'expense',1,'ARS',$2,'2026-12-10','temp',$3) returning id`,
    [OWNER_ID, ars().id, [usedTag]]
  );
  const app = await fetch(`${process.env.POSTGREST_URL ?? "http://127.0.0.1:3002"}/movements?id=eq.${temp.rows[0].id}`, {
    method: "DELETE",
    headers: { authorization: `Bearer ${signPostgrestJwt({ role: "authenticated", sub: OWNER_ID })}`, prefer: "return=representation" },
  });
  assert.equal((await app.json()).length, 1, "the app's own token should still delete");
});

await check("the demo user reads but every write tool is refused", async () => {
  assert.equal((await tool(demo.access_token, "listar_cuentas", {})).isError, false);
  const w = await tool(demo.access_token, "registrar_lote", { movements: [{ type: "expense", amount: 1, account_id: ars().id, date: "2026-12-10" }] });
  assert.equal(w.isError, true);
  assert.match(w.text, /demo/i);
  const c = await tool(demo.access_token, "corregir_fila", { table: "movements", id: movementId, changes: { note: "x" } });
  assert.equal(c.isError, true);
});

await check("not signed in: authorize -> login -> consent -> code -> working token", async () => {
  const reg = await call("/api/auth/oauth2/register", {
    method: "POST",
    json: { client_name: "Smoke MCP (signed out)", redirect_uris: [REDIRECT_URI], token_endpoint_auth_method: "none", grant_types: ["authorization_code"], response_types: ["code"] },
  });
  assert.ok([200, 201].includes(reg.status), JSON.stringify(reg.body));
  const clientId = reg.body.client_id;
  clients.push(clientId);
  const verifier = b64url(randomBytes(32));
  const query = new URLSearchParams({
    response_type: "code", client_id: clientId, redirect_uri: REDIRECT_URI,
    code_challenge: b64url(createHash("sha256").update(verifier).digest()), code_challenge_method: "S256",
    state: "s", scope: "openid offline_access", resource: RESOURCE,
  });

  // 1. No session: the authorize endpoint sends the browser to the login page with a signed query.
  const jar = new Jar();
  const authorize = await call(`/api/auth/oauth2/authorize?${query}`, { jar });
  const loginUrl = new URL(authorize.location ?? authorize.body?.url ?? "", BASE);
  assert.equal(loginUrl.pathname, "/login", `authorize ${authorize.status} ${authorize.location}`);
  assert.ok(loginUrl.searchParams.get("sig"), "the login URL must carry the signed query");
  const page = await fetch(loginUrl, { redirect: "manual" });
  assert.equal(page.status, 200, "the login page must render with the OAuth query");

  // 2. The login form sends the page's signed query along with the credentials
  //    (oauthProviderClient does this in the browser) and must be told to go back to authorize.
  const { rows } = await pool.query(`select email from auth.users where id = $1`, [OWNER_ID]);
  // A tampered signature must be refused, and nothing may sign in.
  const forged = new URLSearchParams(loginUrl.search);
  forged.set("sig", `${forged.get("sig").slice(0, -2)}${forged.get("sig").endsWith("A") ? "BB" : "AA"}`);
  const tampered = await call("/api/auth/sign-in/email", {
    method: "POST", jar: new Jar(),
    json: { email: rows[0].email, password: PASSWORD, oauth_query: forged.toString() },
  });
  assert.equal(tampered.status, 400, JSON.stringify(tampered.body));
  assert.match(JSON.stringify(tampered.body), /invalid_signature/);

  const signed = await call("/api/auth/sign-in/email", {
    method: "POST", jar,
    json: { email: rows[0].email, password: PASSWORD, oauth_query: loginUrl.search.slice(1) },
  });
  assert.equal(signed.status, 200, JSON.stringify(signed.body));
  assert.equal(signed.body.redirect, true, JSON.stringify(signed.body));
  // The server resumes the authorization inside the sign-in call: the answer is the consent page, not /inicio.
  const consentUrl = new URL(signed.body.url, BASE);
  assert.equal(consentUrl.pathname, "/api/mcp/consent", signed.body.url);

  const consentPage = await call(`${consentUrl.pathname}${consentUrl.search}`, { jar });
  assert.equal(consentPage.status, 200);
  assert.match(String(consentPage.body), /claude\.ai/, "the consent page must show where the user is sent back");
  assert.match(String(consentPage.body), /reconocés esta dirección/);

  // 3. Consent, then the client's redirect with a code.
  const consent = await call("/api/auth/oauth2/consent", { method: "POST", jar, json: { accept: true, oauth_query: consentUrl.search.slice(1) } });
  assert.equal(consent.status, 200, JSON.stringify(consent.body));
  const finalUrl = new URL(consent.body.url ?? consent.body.redirect_uri);
  assert.equal(`${finalUrl.origin}${finalUrl.pathname}`, REDIRECT_URI);
  const code = finalUrl.searchParams.get("code");
  assert.ok(code, "no authorization code");
  const token = await call("/api/auth/oauth2/token", {
    method: "POST",
    form: { grant_type: "authorization_code", code, redirect_uri: REDIRECT_URI, client_id: clientId, code_verifier: verifier, resource: RESOURCE },
  });
  assert.equal(token.status, 200, JSON.stringify(token.body));
  assert.equal((await rpc(token.body.access_token, "tools/list", {})).status, 200);
});

await check("revoking the grant stops the very next request", async () => {
  assert.equal((await rpc(owner.access_token, "tools/list", {})).status, 200);
  const consents = await call("/api/auth/oauth2/get-consents", { jar: ownerJar });
  const consent = consents.body.find((c) => c.clientId === owner.clientId);
  assert.ok(consent, JSON.stringify(consents.body));
  const del = await call("/api/auth/oauth2/delete-consent", { method: "POST", jar: ownerJar, json: { id: consent.id } });
  assert.equal(del.status, 200, JSON.stringify(del.body));
  const after = await rpc(owner.access_token, "tools/list", {});
  assert.equal(after.status, 401);
  assert.match(after.headers.get("www-authenticate") ?? "", /resource_metadata=/);
});

// --- Cleanup -----------------------------------------------------------------
await pool.query(`delete from public.transfers where user_id=$1 and note=$2`, [OWNER_ID, usedTag]);
await pool.query(`delete from public.movements where user_id=$1 and $2 = any(tags)`, [OWNER_ID, usedTag]);
await pool.query(`delete from public.category_learning where user_id=$1 and merchant_key='smoke netflix'`, [OWNER_ID]);
for (const userId of [OWNER_ID, DEMO_ID]) {
  if (originalPasswords.has(userId)) {
    await pool.query(`update auth.account set password = $2 where "userId" = $1 and "providerId" = 'credential'`, [userId, originalPasswords.get(userId)]);
  } else {
    await pool.query(`delete from auth.account where "userId" = $1 and "providerId" = 'credential'`, [userId]);
  }
}
if (clients.length) await pool.query(`delete from auth."oauthClient" where "clientId" = any($1)`, [clients]);
await pool.end();
console.log(failures ? `\n${failures} check(s) failed` : "\nall checks passed");
process.exit(failures ? 1 : 0);
