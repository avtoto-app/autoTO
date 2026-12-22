const APP_ORIGIN = "https://avtoto-app.github.io";
const APP_URL = "https://avtoto-app.github.io/autoTO/";
const REDIRECT_URI = "https://autoto-api.rooslan-st.workers.dev/auth/telegram/callback";
const ISSUER = "https://oauth.telegram.org";
const AUTH_URL = "https://oauth.telegram.org/auth";
const TOKEN_URL = "https://oauth.telegram.org/token";
const JWKS_URL = "https://oauth.telegram.org/.well-known/jwks.json";
const SESSION_DAYS = 30;
const HANDOFF_MINUTES = 2;
const GARAGE_MAX_BYTES = 2 * 1024 * 1024;

let jwksCache = null;
let jwksCacheUntil = 0;

function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      ...headers
    }
  });
}
function redirect(url, headers = {}) {
  return new Response(null, {
    status: 302,
    headers: {
      Location: url,
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
      ...headers
    }
  });
}
function randomBytes(length = 32) {
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  return bytes;
}
function base64url(bytes) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}
function decodeBase64url(value) {
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  const padded = normalized + "=".repeat((4 - normalized.length % 4) % 4);
  const binary = atob(padded);
  return Uint8Array.from(binary, c => c.charCodeAt(0));
}
async function sha256(value) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return new Uint8Array(digest);
}
async function sha256Hex(value) {
  return Array.from(await sha256(value)).map(byte => byte.toString(16).padStart(2, "0")).join("");
}
function getCookie(request, name) {
  const cookie = request.headers.get("Cookie") || "";
  const prefix = name + "=";
  const item = cookie.split(";").map(value => value.trim()).find(value => value.startsWith(prefix));
  return item ? item.slice(prefix.length) : null;
}
function clearStateCookie() {
  return "__Host-autoto_oauth_state=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0";
}
function corsHeaders(request) {
  if (request.headers.get("Origin") !== APP_ORIGIN) return null;
  return {
    "Access-Control-Allow-Origin": APP_ORIGIN,
    "Access-Control-Allow-Methods": "GET, POST, PUT, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization",
    "Vary": "Origin"
  };
}
async function getJwks() {
  if (jwksCache && Date.now() < jwksCacheUntil) return jwksCache;
  const response = await fetch(JWKS_URL, { headers: { Accept: "application/json" } });
  if (!response.ok) throw new Error("Telegram signing keys unavailable");
  const data = await response.json();
  if (!Array.isArray(data.keys)) throw new Error("Invalid Telegram JWKS");
  jwksCache = data.keys;
  jwksCacheUntil = Date.now() + 600000;
  return jwksCache;
}
async function verifyIdToken(token, expectedNonce, clientId) {
  const parts = token.split(".");
  if (parts.length !== 3) throw new Error("Invalid ID token");
  const header = JSON.parse(new TextDecoder().decode(decodeBase64url(parts[0])));
  const claims = JSON.parse(new TextDecoder().decode(decodeBase64url(parts[1])));
  if (header.alg !== "RS256" || !header.kid) throw new Error("Unsupported token signature");
  const jwk = (await getJwks()).find(key => key.kid === header.kid);
  if (!jwk || jwk.kty !== "RSA") throw new Error("Signing key not found");
  const publicKey = await crypto.subtle.importKey("jwk", jwk, {
    name: "RSASSA-PKCS1-v1_5", hash: "SHA-256"
  }, false, ["verify"]);
  const signatureValid = await crypto.subtle.verify(
    "RSASSA-PKCS1-v1_5", publicKey, decodeBase64url(parts[2]),
    new TextEncoder().encode(parts[0] + "." + parts[1])
  );
  if (!signatureValid) throw new Error("Invalid token signature");
  const now = Math.floor(Date.now() / 1000);
  const audience = claims.aud;
  const audienceValid = Array.isArray(audience) ? audience.includes(clientId) : audience === clientId;
  if (claims.iss !== ISSUER || !audienceValid || typeof claims.sub !== "string" ||
      !claims.sub || typeof claims.exp !== "number" || claims.exp <= now ||
      typeof claims.iat !== "number" || claims.iat > now + 60 ||
      claims.nonce !== expectedNonce) throw new Error("Invalid token claims");
  if (Array.isArray(audience) && audience.length > 1 && claims.azp !== clientId) {
    throw new Error("Invalid authorized party");
  }
  return claims;
}
async function startTelegramAuth(env) {
  if (!env.TELEGRAM_CLIENT_ID || !env.TELEGRAM_CLIENT_SECRET) {
    return json({ error: "Telegram configuration missing" }, 500);
  }
  const state = base64url(randomBytes());
  const nonce = base64url(randomBytes());
  const verifier = base64url(randomBytes(48));
  const challenge = base64url(await sha256(verifier));
  await env.AUTOTO_DB.prepare(
    "INSERT INTO telegram_auth_transactions (state, nonce, code_verifier, expires_at) VALUES (?, ?, ?, datetime('now', '+10 minutes'))"
  ).bind(state, nonce, verifier).run();
  const authUrl = new URL(AUTH_URL);
  authUrl.searchParams.set("client_id", env.TELEGRAM_CLIENT_ID);
  authUrl.searchParams.set("redirect_uri", REDIRECT_URI);
  authUrl.searchParams.set("response_type", "code");
  authUrl.searchParams.set("scope", "openid profile");
  authUrl.searchParams.set("state", state);
  authUrl.searchParams.set("nonce", nonce);
  authUrl.searchParams.set("code_challenge", challenge);
  authUrl.searchParams.set("code_challenge_method", "S256");
  return redirect(authUrl.toString(), {
    "Set-Cookie": "__Host-autoto_oauth_state=" + state +
      "; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=600"
  });
}
async function telegramCallback(request, env, url) {
  const state = url.searchParams.get("state");
  const code = url.searchParams.get("code");
  const cookieState = getCookie(request, "__Host-autoto_oauth_state");
  const cookieHeaders = { "Set-Cookie": clearStateCookie() };
  if (!state || !cookieState || state !== cookieState) {
    return json({ error: "Invalid authorization state" }, 400, cookieHeaders);
  }
  if (url.searchParams.has("error") || !code) {
    return json({ error: "Telegram authorization was not completed" }, 400, cookieHeaders);
  }
  const transaction = await env.AUTOTO_DB.prepare(
    "DELETE FROM telegram_auth_transactions WHERE state = ? AND expires_at > datetime('now') RETURNING nonce, code_verifier"
  ).bind(state).first();
  if (!transaction) {
    return json({ error: "Authorization expired or already used" }, 400, cookieHeaders);
  }
  const credentials = btoa(env.TELEGRAM_CLIENT_ID + ":" + env.TELEGRAM_CLIENT_SECRET);
  const tokenResponse = await fetch(TOKEN_URL, {
    method: "POST",
    headers: {
      "Authorization": "Basic " + credentials,
      "Content-Type": "application/x-www-form-urlencoded",
      "Accept": "application/json"
    },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code,
      redirect_uri: REDIRECT_URI,
      client_id: env.TELEGRAM_CLIENT_ID,
      code_verifier: transaction.code_verifier
    })
  });
  if (!tokenResponse.ok) {
    console.error("Telegram token exchange failed:", tokenResponse.status);
    return json({ error: "Telegram token exchange failed" }, 502, cookieHeaders);
  }
  const tokenData = await tokenResponse.json();
  if (!tokenData.id_token) return json({ error: "Telegram ID token missing" }, 502, cookieHeaders);
  const claims = await verifyIdToken(tokenData.id_token, transaction.nonce, env.TELEGRAM_CLIENT_ID);
  const user = await env.AUTOTO_DB.prepare(
    "INSERT INTO users (id, telegram_issuer, telegram_sub, telegram_username, display_name, avatar_url) " +
    "VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(telegram_issuer, telegram_sub) DO UPDATE SET " +
    "telegram_username = excluded.telegram_username, display_name = excluded.display_name, " +
    "avatar_url = excluded.avatar_url, updated_at = datetime('now') RETURNING id"
  ).bind(
    crypto.randomUUID(), ISSUER, claims.sub,
    claims.preferred_username || null, claims.name || null, claims.picture || null
  ).first();
  if (!user) throw new Error("User creation failed");
  const handoffCode = base64url(randomBytes());
  const handoffHash = await sha256Hex(handoffCode);
  await env.AUTOTO_DB.prepare(
    "INSERT INTO telegram_auth_handoffs (code_hash, user_id, expires_at) " +
    "VALUES (?, ?, datetime('now', '+" + HANDOFF_MINUTES + " minutes'))"
  ).bind(handoffHash, user.id).run();
  const destination = new URL(APP_URL);
  destination.searchParams.set("auth_code", handoffCode);
  return redirect(destination.toString(), cookieHeaders);
}
async function exchangeHandoff(request, env) {
  const body = await request.json().catch(() => null);
  const code = body?.code;
  if (typeof code !== "string" || code.length < 20 || code.length > 200) {
    return json({ error: "Invalid handoff code" }, 400);
  }
  const codeHash = await sha256Hex(code);
  const handoff = await env.AUTOTO_DB.prepare(
    "DELETE FROM telegram_auth_handoffs WHERE code_hash = ? AND expires_at > datetime('now') RETURNING user_id"
  ).bind(codeHash).first();
  if (!handoff) return json({ error: "Code expired or already used" }, 401);
  const sessionToken = base64url(randomBytes());
  const tokenHash = await sha256Hex(sessionToken);
  await env.AUTOTO_DB.prepare(
    "INSERT INTO user_sessions (id, user_id, token_hash, expires_at) " +
    "VALUES (?, ?, ?, datetime('now', '+" + SESSION_DAYS + " days'))"
  ).bind(crypto.randomUUID(), handoff.user_id, tokenHash).run();
  return json({
    access_token: sessionToken,
    token_type: "Bearer",
    expires_in: SESSION_DAYS * 24 * 60 * 60
  });
}
async function getCurrentUser(request, env) {
  const authorization = request.headers.get("Authorization") || "";
  const match = authorization.match(/^Bearer ([A-Za-z0-9_-]+)$/);
  if (!match) return json({ error: "Unauthorized" }, 401);
  const tokenHash = await sha256Hex(match[1]);
  const user = await env.AUTOTO_DB.prepare(
    "SELECT u.id, u.telegram_username, u.display_name, u.avatar_url, s.expires_at " +
    "FROM user_sessions s JOIN users u ON u.id = s.user_id " +
    "WHERE s.token_hash = ? AND s.expires_at > datetime('now') LIMIT 1"
  ).bind(tokenHash).first();
  if (!user) return json({ error: "Session expired or invalid" }, 401);
  return json({
    authenticated: true,
    user: {
      id: user.id,
      username: user.telegram_username,
      display_name: user.display_name,
      avatar_url: user.avatar_url
    },
    expires_at: user.expires_at
  });
}
async function logout(request, env) {
  const authorization = request.headers.get("Authorization") || "";
  const match = authorization.match(/^Bearer ([A-Za-z0-9_-]+)$/);
  if (match) {
    const tokenHash = await sha256Hex(match[1]);
    await env.AUTOTO_DB.prepare(
      "DELETE FROM user_sessions WHERE token_hash = ?"
    ).bind(tokenHash).run();
  }
  return json({ success: true });
}
async function getGarageSessionUser(request, env) {
  const authorization = request.headers.get("Authorization") || "";
  const match = authorization.match(/^Bearer ([A-Za-z0-9_-]+)$/);
  if (!match) return null;
  const tokenHash = await sha256Hex(match[1]);
  return await env.AUTOTO_DB.prepare(
    "SELECT u.id FROM user_sessions s JOIN users u ON u.id = s.user_id " +
    "WHERE s.token_hash = ? AND s.expires_at > datetime('now') LIMIT 1"
  ).bind(tokenHash).first();
}
async function getGarageSnapshot(request, env) {
  const user = await getGarageSessionUser(request, env);
  if (!user) return json({ error: "Unauthorized" }, 401);
  const row = await env.AUTOTO_DB.prepare(
    "SELECT payload, revision, updated_at FROM garage_snapshots WHERE user_id = ? LIMIT 1"
  ).bind(user.id).first();
  if (!row) return json({ exists: false, revision: 0, payload: null });
  let payload;
  try {
    payload = JSON.parse(row.payload);
  } catch {
    return json({ error: "Stored garage data is invalid" }, 500);
  }
  return json({
    exists: true,
    revision: row.revision,
    updated_at: row.updated_at,
    payload
  });
}
async function putGarageSnapshot(request, env) {
  const user = await getGarageSessionUser(request, env);
  if (!user) return json({ error: "Unauthorized" }, 401);
  const contentType = request.headers.get("Content-Type") || "";
  if (!contentType.toLowerCase().includes("application/json")) {
    return json({ error: "Content-Type must be application/json" }, 415);
  }
  const raw = await request.text();
  if (new TextEncoder().encode(raw).byteLength > GARAGE_MAX_BYTES) {
    return json({ error: "Payload too large" }, 413);
  }
  let body;
  try {
    body = JSON.parse(raw);
  } catch {
    return json({ error: "Invalid JSON" }, 400);
  }
  const expected = body?.expected_revision;
  const payload = body?.payload;
  if (!Number.isSafeInteger(expected) || expected < 0 ||
      !payload || typeof payload !== "object" || Array.isArray(payload)) {
    return json({ error: "Invalid garage payload or revision" }, 400);
  }
  const serialized = JSON.stringify(payload);
  if (!serialized || serialized === "null") return json({ error: "Invalid garage payload" }, 400);

  // Atomic compare-and-swap. A stale client cannot overwrite a newer revision.
  const saved = await env.AUTOTO_DB.prepare(
    "INSERT INTO garage_snapshots (user_id, payload, revision, created_at, updated_at) " +
    "SELECT ?, ?, ?, datetime('now'), datetime('now') WHERE " +
    "(? = 0 AND NOT EXISTS (SELECT 1 FROM garage_snapshots WHERE user_id = ?)) " +
    "OR (? > 0 AND EXISTS (SELECT 1 FROM garage_snapshots WHERE user_id = ? AND revision = ?)) " +
    "ON CONFLICT(user_id) DO UPDATE SET payload = excluded.payload, " +
    "revision = garage_snapshots.revision + 1, updated_at = datetime('now') " +
    "WHERE garage_snapshots.revision = ? RETURNING revision, updated_at"
  ).bind(
    user.id, serialized, expected + 1,
    expected, user.id,
    expected, user.id, expected,
    expected
  ).first();

  if (!saved) {
    const current = await env.AUTOTO_DB.prepare(
      "SELECT revision FROM garage_snapshots WHERE user_id = ? LIMIT 1"
    ).bind(user.id).first();
    return json({
      error: "Revision conflict",
      conflict: true,
      current_revision: current ? current.revision : 0
    }, 409);
  }
  return json({ success: true, revision: saved.revision, updated_at: saved.updated_at });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;
    try {
      if (path === "/health" && request.method === "GET") {
        const result = await env.AUTOTO_DB.prepare(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN " +
          "('users', 'user_sessions', 'garage_snapshots', 'telegram_auth_transactions', " +
          "'telegram_auth_handoffs') ORDER BY name"
        ).all();
        const tables = (result.results || []).map(row => row.name);
        const required = ["garage_snapshots", "user_sessions", "users"];
        const connected = required.every(table => tables.includes(table));
        return json({
          status: connected ? "ok" : "incomplete",
          database: "connected",
          tables,
          allTablesPresent: connected,
          authTablesPresent: tables.includes("telegram_auth_transactions") &&
            tables.includes("telegram_auth_handoffs")
        });
      }
      if (path === "/auth/telegram" && request.method === "GET") {
        return await startTelegramAuth(env);
      }
      if (path === "/auth/telegram/callback" && request.method === "GET") {
        return await telegramCallback(request, env, url);
      }

      const cors = corsHeaders(request);
      const corsRoutes = ["/auth/exchange", "/auth/me", "/auth/logout", "/garage"];
      if (corsRoutes.includes(path)) {
        if (request.method === "OPTIONS") {
          if (!cors) return json({ error: "Origin not allowed" }, 403);
          return new Response(null, { status: 204, headers: cors });
        }
        if (!cors) return json({ error: "Origin not allowed" }, 403);

        let result;
        if (path === "/auth/exchange" && request.method === "POST") {
          result = await exchangeHandoff(request, env);
        } else if (path === "/auth/me" && request.method === "GET") {
          result = await getCurrentUser(request, env);
        } else if (path === "/auth/logout" && request.method === "POST") {
          result = await logout(request, env);
        } else if (path === "/garage" && request.method === "GET") {
          result = await getGarageSnapshot(request, env);
        } else if (path === "/garage" && request.method === "PUT") {
          result = await putGarageSnapshot(request, env);
        } else {
          return json({ error: "Method not allowed" }, 405, {
            ...cors,
            Allow: path === "/garage" ? "GET, PUT, OPTIONS" : "GET, POST, OPTIONS"
          });
        }

        const headers = new Headers(result.headers);
        for (const [key, value] of Object.entries(cors)) headers.set(key, value);
        return new Response(result.body, { status: result.status, headers });
      }
      return new Response("Not Found", { status: 404 });
    } catch (error) {
      console.error("AutoTO API error:", error);
      return json({ error: "Internal server error" }, 500);
    }
  }
};
