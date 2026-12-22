// Shared auth guard for app-called API endpoints.
// Verifies the caller's Supabase session token (Authorization: Bearer <jwt>)
// against Supabase Auth. Works in both Edge and Node runtimes.
// Webhook endpoints (Twilio/Wave/website) do NOT use this — they need
// provider signature checks instead.

export async function requireAuth(req) {
  const authHeader =
    typeof req.headers?.get === 'function'
      ? req.headers.get('authorization')
      : req.headers?.authorization;

  const token = authHeader?.startsWith('Bearer ') ? authHeader.slice(7) : null;
  if (!token) return null;

  const supabaseUrl = process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL;
  const anonKey = process.env.VITE_SUPABASE_ANON_KEY || process.env.SUPABASE_ANON_KEY;
  if (!supabaseUrl || !anonKey) return null;

  try {
    const res = await fetch(`${supabaseUrl}/auth/v1/user`, {
      headers: { apikey: anonKey, Authorization: `Bearer ${token}` },
    });
    if (!res.ok) return null;
    return await res.json(); // the authenticated user
  } catch {
    return null;
  }
}
