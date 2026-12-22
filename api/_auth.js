// Shared auth guard for app-called API endpoints.
// Verifies the caller's Supabase session token (Authorization: Bearer <jwt>)
// against Supabase Auth. Works in both Edge and Node runtimes.
// Webhook endpoints (Twilio/Wave/website) do NOT use this — they need
// provider signature checks instead.
//
// Returns { ok: true, user } or { ok: false, reason } where reason is a
// short machine-readable code (no_token, no_env, invalid_token, auth_error)
// to make silent send failures debuggable.

export async function requireAuth(req) {
  const authHeader =
    typeof req.headers?.get === 'function'
      ? req.headers.get('authorization')
      : req.headers?.authorization;

  const token = authHeader?.startsWith('Bearer ') ? authHeader.slice(7) : null;
  if (!token) return { ok: false, reason: 'no_token' };

  const supabaseUrl = process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL;
  const apiKey =
    process.env.SUPABASE_SERVICE_ROLE_KEY ||
    process.env.VITE_SUPABASE_ANON_KEY ||
    process.env.SUPABASE_ANON_KEY;
  if (!supabaseUrl || !apiKey) return { ok: false, reason: 'no_env' };

  try {
    const res = await fetch(`${supabaseUrl}/auth/v1/user`, {
      headers: { apikey: apiKey, Authorization: `Bearer ${token}` },
    });
    if (!res.ok) return { ok: false, reason: 'invalid_token' };
    return { ok: true, user: await res.json() };
  } catch {
    return { ok: false, reason: 'auth_error' };
  }
}
