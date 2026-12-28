import { requireAuth } from './_auth.js';
import { ONESIGNAL_APP_ID } from './_lib.js';

// Push notifications (OneSignal).
//
// Two modes:
// 1. Authenticated (ManagerHub job-assignment pushes): caller must present a
//    valid Supabase session token via authFetch. Title/message/target are
//    validated and length-capped; target must be a known worker/broadcast.
// 2. Public website-lead alert (PublicBooking + website-lead webhook): no
//    login available, so the caller may ONLY trigger the fixed lead-alert
//    template by sending { type: 'website_lead', name, city }. Title, body
//    wording, and audience are constructed here — unauthenticated callers
//    cannot send arbitrary push content or target arbitrary users.
//    A best-effort per-IP rate limit blunts spam (serverless instances are
//    ephemeral, so this is a speed bump, not a guarantee).
//
// Anything else without auth is rejected 401.

const APP_ID = ONESIGNAL_APP_ID; // keep in sync with index.html SDK init
const ALLOWED_TARGETS = ['All', 'Both', 'Jason', 'Edwin', 'Ethan'];

const leadHits = new Map(); // ip -> [timestamps]
function leadRateLimited(req) {
  const ip = (req.headers['x-forwarded-for'] || '').split(',')[0].trim() || 'unknown';
  const now = Date.now();
  const recent = (leadHits.get(ip) || []).filter(t => now - t < 10 * 60 * 1000);
  recent.push(now);
  leadHits.set(ip, recent);
  return recent.length > 5;
}

function clean(value, max) {
  return String(value || '').replace(/\s+/g, ' ').trim().slice(0, max);
}

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const body = req.body || {};
  let title, message, target;

  const hasAuthHeader = Boolean(req.headers.authorization);
  if (hasAuthHeader) {
    const auth = await requireAuth(req);
    if (!auth.ok) {
      return res.status(401).json({ error: 'Unauthorized', reason: auth.reason });
    }
    title = clean(body.title, 120);
    message = clean(body.message, 300);
    target = ALLOWED_TARGETS.includes(body.target) ? body.target : null;
    if (!title || !message || !target) {
      return res.status(400).json({ error: 'title, message, and a valid target are required' });
    }
  } else if (body.type === 'website_lead') {
    if (leadRateLimited(req)) {
      return res.status(429).json({ error: 'Too many lead alerts' });
    }
    const name = clean(body.name, 60) || 'A new customer';
    const city = clean(body.city, 40);
    title = '🚨 New Website Lead!';
    message = city
      ? `${name} just requested a quote in ${city}.`
      : `${name} just requested a quote.`;
    target = 'All';
  } else {
    return res.status(401).json({ error: 'Unauthorized', reason: 'no_token' });
  }

  const apiKey = process.env.ONESIGNAL_REST_API_KEY;
  if (!apiKey) {
    console.error('❌ CRITICAL: ONESIGNAL_REST_API_KEY missing in Vercel Env Variables!');
    return res.status(500).json({ error: 'Missing API Key' });
  }
  const authHeader = apiKey.startsWith('os_v2') ? `Key ${apiKey}` : `Basic ${apiKey}`;

  const payload = {
    app_id: APP_ID,
    headings: { en: title },
    contents: { en: message }
  };

  if (target === 'All' || target === 'Both') {
    payload.included_segments = ['Subscribed Users', 'Active Users', 'Total Subscriptions', 'All'];
  } else if (target === 'Edwin') {
    payload.filters = [
      { field: 'tag', key: 'worker_name', relation: '=', value: 'Edwin' },
      { operator: 'OR' },
      { field: 'tag', key: 'worker_name', relation: '=', value: 'Jason' }
    ];
  } else {
    // Jason or Ethan: that worker only (Jason also receives Edwin's above)
    payload.filters = [
      { field: 'tag', key: 'worker_name', relation: '=', value: target }
    ];
  }

  try {
    const response = await fetch('https://onesignal.com/api/v1/notifications', {
      method: 'POST',
      headers: {
        accept: 'application/json',
        'content-type': 'application/json',
        Authorization: authHeader
      },
      body: JSON.stringify(payload)
    });
    await response.text().catch(() => '');
    if (!response.ok) console.warn('OneSignal notify non-ok:', response.status);
    // Don't echo OneSignal's response body: public lead callers reach this
    // endpoint and don't need provider internals. Callers only check ok.
    return res.status(response.ok ? 200 : 502).json({ success: response.ok });
  } catch (error) {
    console.error('🔥 Notify exception:', error.message);
    return res.status(500).json({ error: 'Notification failed' });
  }
}
