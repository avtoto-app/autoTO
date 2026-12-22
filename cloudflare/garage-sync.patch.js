/*
 * AutoTO Cloud Garage API patch
 *
 * Apply to the existing Telegram-auth Worker:
 * 1. Add getGarageUser(), getGarage(), and putGarage() below the existing
 *    sha256Hex() helper (they reuse json() and sha256Hex()).
 * 2. Add PUT to Access-Control-Allow-Methods in corsHeaders().
 * 3. Add "/garage" to the protected CORS route group and dispatch GET/PUT
 *    as shown in the route block at the bottom of this file.
 *
 * This patch does not change Telegram authentication or local app storage.
 */

async function getGarageUser(request, env) {
  const authorization = request.headers.get("Authorization") || "";
  const match = authorization.match(/^Bearer ([A-Za-z0-9_-]+)$/);

  if (!match) return null;

  const tokenHash = await sha256Hex(match[1]);

  return env.AUTOTO_DB.prepare(`
    SELECT u.id
    FROM user_sessions s
    JOIN users u ON u.id = s.user_id
    WHERE s.token_hash = ?
      AND s.expires_at > datetime('now')
    LIMIT 1
  `).bind(tokenHash).first();
}

async function getGarage(request, env) {
  const user = await getGarageUser(request, env);
  if (!user) return json({ error: "Unauthorized" }, 401);

  const row = await env.AUTOTO_DB.prepare(`
    SELECT payload, revision, updated_at
    FROM garage_snapshots
    WHERE user_id = ?
    LIMIT 1
  `).bind(user.id).first();

  if (!row) {
    return json({ exists: false, revision: 0, payload: null });
  }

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

async function putGarage(request, env) {
  const user = await getGarageUser(request, env);
  if (!user) return json({ error: "Unauthorized" }, 401);

  const contentType = request.headers.get("Content-Type") || "";
  if (!contentType.toLowerCase().includes("application/json")) {
    return json({ error: "Content-Type must be application/json" }, 415);
  }

  const raw = await request.text();
  if (new TextEncoder().encode(raw).byteLength > 2 * 1024 * 1024) {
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

  if (
    !Number.isSafeInteger(expected) ||
    expected < 0 ||
    !payload ||
    typeof payload !== "object" ||
    Array.isArray(payload) ||
    !Array.isArray(payload.cars)
  ) {
    return json({ error: "Invalid garage payload or revision" }, 400);
  }

  const serialized = JSON.stringify(payload);
  if (new TextEncoder().encode(serialized).byteLength > 2 * 1024 * 1024) {
    return json({ error: "Payload too large" }, 413);
  }

  // First upload: insert only if no snapshot exists.
  // Existing snapshot is never replaced when expected_revision is zero.
  let saved = null;

  if (expected === 0) {
    saved = await env.AUTOTO_DB.prepare(`
      INSERT INTO garage_snapshots
        (user_id, payload, revision, created_at, updated_at)
      VALUES (?, ?, 1, datetime('now'), datetime('now'))
      ON CONFLICT(user_id) DO NOTHING
      RETURNING revision, updated_at
    `).bind(user.id, serialized).first();
  } else {
    // Update only the exact revision previously read by this device.
    saved = await env.AUTOTO_DB.prepare(`
      UPDATE garage_snapshots
      SET payload = ?,
          revision = revision + 1,
          updated_at = datetime('now')
      WHERE user_id = ? AND revision = ?
      RETURNING revision, updated_at
    `).bind(serialized, user.id, expected).first();
  }

  if (!saved) {
    const current = await env.AUTOTO_DB.prepare(`
      SELECT revision
      FROM garage_snapshots
      WHERE user_id = ?
      LIMIT 1
    `).bind(user.id).first();

    return json({
      error: "Revision conflict",
      conflict: true,
      current_revision: current ? current.revision : 0
    }, 409);
  }

  return json({
    success: true,
    revision: saved.revision,
    updated_at: saved.updated_at
  });
}

/*
 * Route integration inside fetch(), after corsHeaders(request) is calculated:
 *
 * Include "/garage" in the existing protected route condition:
 *
 *   path === "/auth/exchange" ||
 *   path === "/auth/me" ||
 *   path === "/auth/logout" ||
 *   path === "/garage"
 *
 * Keep the existing OPTIONS and origin checks. Before the final
 * "Method not allowed" return, add:
 *
 *   if (path === "/garage" && request.method === "GET") {
 *     const result = await getGarage(request, env);
 *     const headers = new Headers(result.headers);
 *     for (const [key, value] of Object.entries(cors)) headers.set(key, value);
 *     return new Response(result.body, { status: result.status, headers });
 *   }
 *
 *   if (path === "/garage" && request.method === "PUT") {
 *     const result = await putGarage(request, env);
 *     const headers = new Headers(result.headers);
 *     for (const [key, value] of Object.entries(cors)) headers.set(key, value);
 *     return new Response(result.body, { status: result.status, headers });
 *   }
 *
 * Also change corsHeaders() to allow:
 *   "Access-Control-Allow-Methods": "GET, POST, PUT, OPTIONS"
 *
 * Do not change APP_ORIGIN for the first browser-only rollout.
 */
