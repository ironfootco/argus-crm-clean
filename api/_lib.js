// Shared helpers for Argus serverless endpoints (Edge + Node safe).
// Files prefixed with "_" in api/ are helpers, not Vercel functions.
//
// OneSignal: this app ID is the one all server senders have always used and
// the one pushes demonstrably arrive from. index.html must init the SDK with
// the SAME id or new devices subscribe to a different app and never receive
// server pushes. (index.html drifted to a different id in Sep 2026; fixed
// 2026-12-23.) Keep the four places in sync: index.html, notify, twilio,
// voicemail — the server three import this constant.
export const ONESIGNAL_APP_ID = 'e07ab1fb-c308-4bc7-9555-6172a01ac793';

// Canonical display/storage format for US numbers in messages/customers:
// "(781) 555-1234". Returns the input unchanged if it isn't a 10-digit
// (or 1+10-digit) number.
export function formatUsPhone(rawPhone = '') {
  const digits = String(rawPhone).replace(/\D/g, '');
  const ten = digits.length === 11 && digits.startsWith('1') ? digits.slice(1) : digits;
  if (ten.length === 10) {
    return `(${ten.slice(0, 3)}) ${ten.slice(3, 6)}-${ten.slice(6)}`;
  }
  return String(rawPhone || '');
}

// Every format a customer's phone may be stored in, for lookups that must
// not miss because of formatting drift between writers.
export function phoneFormats(rawPhone = '') {
  const digits = String(rawPhone).replace(/\D/g, '');
  const ten = digits.length === 11 && digits.startsWith('1') ? digits.slice(1) : digits;
  if (ten.length !== 10) return [String(rawPhone || '')].filter(Boolean);
  return [
    formatUsPhone(ten),
    `+1${ten}`,
    `1${ten}`,
    ten,
    `${ten.slice(0, 3)}-${ten.slice(3, 6)}-${ten.slice(6)}`,
    `${ten.slice(0, 3)}.${ten.slice(3, 6)}.${ten.slice(6)}`,
  ];
}

// Supabase client config with consistent env fallbacks. Server code reads
// VITE_-prefixed names in places for historical reasons; accept both so
// rotating/renaming one name in Vercel can't silently break a single path.
// Prefer the service-role key server-side (bypasses RLS); fall back to anon.
export function supabaseConfig() {
  const url = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || '';
  const key =
    process.env.SUPABASE_SERVICE_ROLE_KEY ||
    process.env.SUPABASE_ANON_KEY ||
    process.env.VITE_SUPABASE_ANON_KEY ||
    '';
  return { url, key };
}

// Best-effort OneSignal push to all subscribed devices. Never throws:
// a failed push must not fail the webhook that triggered it.
export async function sendOneSignalPush({ title, message }) {
  const apiKey = (process.env.ONESIGNAL_REST_API_KEY || '').trim().replace(/^["']|["']$/g, '');
  if (!apiKey) {
    console.warn('OneSignal push skipped: ONESIGNAL_REST_API_KEY not set');
    return false;
  }
  const authHeader = apiKey.startsWith('os_v2') ? `Key ${apiKey}` : `Basic ${apiKey}`;
  try {
    const res = await fetch('https://onesignal.com/api/v1/notifications', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: authHeader },
      body: JSON.stringify({
        app_id: ONESIGNAL_APP_ID,
        headings: { en: title },
        contents: { en: message },
        included_segments: ['All'],
      }),
    });
    if (!res.ok) console.warn('OneSignal push non-ok:', res.status);
    return res.ok;
  } catch (err) {
    console.warn('OneSignal push failed:', err?.message || 'unknown error');
    return false;
  }
}

// Twilio webhook signature check (X-Twilio-Signature, HMAC-SHA1 over the
// exact webhook URL + sorted POST params).
//
// Default mode is LOG-ONLY: it records valid/invalid/missing in the Vercel
// logs and never rejects traffic, so it cannot break live texting/voicemail
// if the configured webhook URL differs from the URL we reconstruct here
// (custom domain, query string, http vs https). Once real inbound traffic
// shows "valid" in logs, set TWILIO_SIGNATURE_MODE=enforce in Vercel to
// start rejecting forged webhooks — no code change needed. If logs show
// "invalid" for genuine Twilio traffic, fix the URL mismatch first; do
// NOT enforce.
export async function checkTwilioSignature({ url, params, signature }) {
  const token = process.env.TWILIO_AUTH_TOKEN || '';
  const mode = (process.env.TWILIO_SIGNATURE_MODE || 'log').toLowerCase();
  let result = 'missing';
  if (token && signature) {
    try {
      const data =
        url +
        Object.keys(params || {})
          .sort()
          .map((k) => k + params[k])
          .join('');
      const key = await crypto.subtle.importKey(
        'raw',
        new TextEncoder().encode(token),
        { name: 'HMAC', hash: 'SHA-1' },
        false,
        ['sign']
      );
      const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(data));
      const expected = btoa(String.fromCharCode(...new Uint8Array(sig)));
      result = expected === signature ? 'valid' : 'invalid';
    } catch {
      result = 'error';
    }
  } else if (!token) {
    result = 'no_token';
  }
  // Status + path only — never log params (customer PII).
  let path = '';
  try { path = new URL(url).pathname; } catch { /* keep empty */ }
  console.log(`Twilio signature ${result} mode=${mode} path=${path}`);
  return { result, enforce: mode === 'enforce', ok: result === 'valid' };
}

// Ethan oversight copy: email inbound text/MMS/voicemail to Ethan's Muse
// mailbox so Ethan evaluates it without polling Argus. Best-effort, never
// throws, disabled until RESEND_API_KEY + ETHAN_COPY_FROM are set in Vercel.
// ETHAN_COPY_TO defaults to ethan26@muse.ai. ETHAN_COPY_FROM must be a
// sender Resend has verified (domain or single sender). Subject/body carry
// classification instructions: shadow-draft only, URGENT first word for
// serious emergency, alarm off, no overnight on-call.
export async function sendEthanCopy({ kind, senderName, phone, body, mediaUrl, twilioId }) {
  const apiKey = (process.env.RESEND_API_KEY || '').trim();
  const from = (process.env.ETHAN_COPY_FROM || '').trim();
  const to = (process.env.ETHAN_COPY_TO || 'ethan26@muse.ai').trim();
  if (!apiKey || !from) {
    console.warn('Ethan copy skipped: RESEND_API_KEY/ETHAN_COPY_FROM not set');
    return false;
  }
  const subject = `[Argus ${kind}] ${senderName || phone || 'Unknown'}`;
  const text = [
    `Argus inbound ${kind} for Ethan oversight (shadow mode).`,
    `From: ${senderName || ''} ${phone || ''}`.trim(),
    twilioId ? `Twilio ID: ${twilioId}` : '',
    '',
    body || '(no text — media only)',
    mediaUrl ? `\nMedia/recording: ${mediaUrl}` : '',
    '',
    'Instructions: classify emergency/confused-welfare/normal/spam, prepare one shadow draft for Jason, do not reply to customer, delete only if Jason says delete. Serious emergency only: message Jason starting with URGENT as first word. Alarm off, no overnight on-call.',
  ].filter(Boolean).join('\n');
  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({ from, to: [to], subject, text }),
    });
    if (!res.ok) console.warn('Ethan copy non-ok:', res.status);
    return res.ok;
  } catch (err) {
    console.warn('Ethan copy failed:', err?.message || 'unknown error');
    return false;
  }
}
