import { requireAuth } from './_auth.js';
import { createClient } from '@supabase/supabase-js';

export const config = { runtime: 'edge' };

export default async function handler(req) {
  const auth = await requireAuth(req); if (!auth.ok) return new Response(JSON.stringify({ error: 'Unauthorized', reason: auth.reason }), { status: 401, headers: { 'Content-Type': 'application/json' } });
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

    if (!twilioRes.ok) throw new Error(await twilioRes.text());

    const supabase = createClient(process.env.VITE_SUPABASE_URL, process.env.VITE_SUPABASE_ANON_KEY);

    await supabase.from('messages').insert([{
      customer_phone: to,
      customer_id: customerId || null,
      direction: 'outbound',
      body: body || '',
      is_read: true,
      sender_name: sender,
      media_url: mediaUrl || null // Logs the photo to your database
    }]);

    return new Response(JSON.stringify({ success: true }), { status: 200 });

  } catch (error) {
    console.error("Outbound Edge API Error:", error);
    return new Response(JSON.stringify({ error: error.message }), { status: 500 });
  }
}
