import { requireAuth } from './_auth.js';
import { createClient } from '@supabase/supabase-js';
import { supabaseConfig } from './_lib.js';

export const config = { runtime: 'edge' };


// Authenticated proxy for Twilio-hosted media (inbound MMS photos and
// voicemail recordings). Twilio media URLs require HTTP basic auth with the
// account SID/auth token; rendering them directly in <img>/<audio> makes
// Chrome pop an api.twilio.com sign-in dialog that freezes the thread page
// (Send stops working). The frontend fetches media through here instead:
// requireAuth has already verified the Supabase session above, and Twilio
// credentials never leave the server.
//
// Folded into this endpoint (same Twilio domain/creds) instead of a new
// api/media.js so we stay at 11/12 Hobby functions and keep a slot free.
async function proxyTwilioMedia(req) {
  const target = new URL(req.url).searchParams.get('url');
  const accountSid = process.env.TWILIO_ACCOUNT_SID;
  const authToken = process.env.TWILIO_AUTH_TOKEN;
  if (!target || !accountSid || !authToken) {
    return new Response(JSON.stringify({ error: 'Missing media url or Twilio config' }), { status: 400, headers: { 'Content-Type': 'application/json' } });
  }

  // SSRF guard: only this account's own Twilio message media / recordings.
  let parsed;
  try { parsed = new URL(target); } catch { parsed = null; }
  const allowedPath = new RegExp(
    `^/2010-04-01/Accounts/${accountSid}/(Messages/(MM|SM)[0-9a-f]{32}/Media/ME[0-9a-f]{32}|Recordings/RE[0-9a-f]{32}(\\.mp3)?)$`
  );
  if (!parsed || parsed.protocol !== 'https:' || parsed.hostname !== 'api.twilio.com' || !allowedPath.test(parsed.pathname)) {
    return new Response(JSON.stringify({ error: 'Media url not allowed' }), { status: 400, headers: { 'Content-Type': 'application/json' } });
  }

  try {
    // Twilio answers media requests with a redirect to a signed storage URL.
    // Follow it manually so the Authorization header is never forwarded to
    // the redirect target.
    let upstream = await fetch(parsed.toString(), {
      headers: { 'Authorization': 'Basic ' + btoa(`${accountSid}:${authToken}`) },
      redirect: 'manual',
    });
    if (upstream.status >= 300 && upstream.status < 400) {
      const location = upstream.headers.get('location');
      if (!location || !location.startsWith('https://')) throw new Error('Bad media redirect');
      upstream = await fetch(location);
    }
    if (!upstream.ok || !upstream.body) {
      return new Response(JSON.stringify({ error: 'Media fetch failed', status: upstream.status }), { status: 502, headers: { 'Content-Type': 'application/json' } });
    }
    const headers = {
      'Content-Type': upstream.headers.get('content-type') || 'application/octet-stream',
      // Media is immutable; cache privately in the signed-in browser only.
      'Cache-Control': 'private, max-age=86400',
    };
    const length = upstream.headers.get('content-length');
    if (length) headers['Content-Length'] = length;
    return new Response(upstream.body, { status: 200, headers });
  } catch (error) {
    console.error('Media proxy error:', error);
    return new Response(JSON.stringify({ error: 'Media fetch failed' }), { status: 502, headers: { 'Content-Type': 'application/json' } });
  }
}

export default async function handler(req) {
  const auth = await requireAuth(req); if (!auth.ok) return new Response(JSON.stringify({ error: 'Unauthorized', reason: auth.reason }), { status: 401, headers: { 'Content-Type': 'application/json' } });
  if (req.method === 'GET' && new URL(req.url).searchParams.get('action') === 'media') return proxyTwilioMedia(req);
  if (req.method !== 'POST') return new Response(JSON.stringify({ error: 'Method not allowed' }), { status: 405 });

  try {
    // Added mediaUrl to the payload
    const { to, body, customerId, senderName, sender_name, mediaUrl } = await req.json();

    // Derive sender from the authenticated user (client-supplied sender is
    // spoofable, and callers send `sender_name` while this endpoint used to
    // read `senderName`, so every message defaulted to 'Jason').
    const email = (auth.user?.email || '').toLowerCase();
    const clientSender = sender_name || senderName;
    const sender = email.includes('ethan') ? 'Ethan'
      : email.includes('edwin') ? 'Edwin'
      : email ? 'Jason'
      : ['Jason', 'Edwin', 'Ethan'].includes(clientSender) ? clientSender
      : 'Jason';

    if (!to || (!body && !mediaUrl)) {
      return new Response(JSON.stringify({ error: 'Missing phone or message content' }), { status: 400 });
    }
    if (!/^\+?[\d\s().-]{10,20}$/.test(String(to)) || (body && String(body).length > 1600)) {
      return new Response(JSON.stringify({ error: 'Invalid phone number or message too long' }), { status: 400 });
    }
    // Resolve DB config BEFORE sending: if storing would fail on missing
    // env, fail now instead of texting the customer and then 500ing
    // (which invites a duplicate resend).
    const { url: supabaseUrl, key: supabaseKey } = supabaseConfig();
    if (!supabaseUrl || !supabaseKey) {
      return new Response(JSON.stringify({ error: 'Messaging storage is not configured' }), { status: 500 });
    }

    const accountSid = process.env.TWILIO_ACCOUNT_SID;
    const authToken = process.env.TWILIO_AUTH_TOKEN;
    const twilioPhone = process.env.TWILIO_PHONE_NUMBER;
    const twilioUrl = `https://api.twilio.com/2010-04-01/Accounts/${accountSid}/Messages.json`;
    
    const params = new URLSearchParams();
    params.append('To', to);
    params.append('From', twilioPhone);
    if (body) params.append('Body', body);
    if (mediaUrl) params.append('MediaUrl', mediaUrl); // Tells Twilio to attach the photo

    const twilioRes = await fetch(twilioUrl, {
      method: 'POST',
      headers: {
        'Authorization': 'Basic ' + btoa(`${accountSid}:${authToken}`),
        'Content-Type': 'application/x-www-form-urlencoded'
      },
      body: params.toString()
    });

    if (!twilioRes.ok) {
      console.error('Twilio message send failed:', twilioRes.status);
      return new Response(JSON.stringify({ error: 'Text failed to send' }), { status: 502 });
    }

    const supabase = createClient(supabaseUrl, supabaseKey);

    const { error: insertError } = await supabase.from('messages').insert([{
      customer_phone: to,
      customer_id: customerId || null,
      direction: 'outbound',
      body: body || '',
      is_read: true,
      sender_name: sender,
      media_url: mediaUrl || null // Logs the photo to your database
    }]);
    if (insertError) {
      // Text WAS delivered; only the Argus thread copy failed. Say so
      // instead of pretending success or inviting a duplicate resend.
      console.error('Outbound: message sent but thread insert failed:', insertError.message);
      return new Response(JSON.stringify({ success: true, stored: false }), { status: 200 });
    }

    return new Response(JSON.stringify({ success: true, stored: true }), { status: 200 });

  } catch (error) {
    console.error("Outbound Edge API Error:", error?.message || 'unknown error');
    return new Response(JSON.stringify({ error: 'Text failed to send' }), { status: 500 });
  }
}
