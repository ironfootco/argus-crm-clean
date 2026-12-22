import { supabase } from './supabaseClient';

// fetch() wrapper for app API endpoints: attaches the signed-in user's
// Supabase session token so the server can verify the caller.
export async function authFetch(url, options = {}) {
  const { data: { session } } = await supabase.auth.getSession();
  const headers = { ...(options.headers || {}) };
  if (session?.access_token) {
    headers.Authorization = `Bearer ${session.access_token}`;
  }
  return fetch(url, { ...options, headers });
}
