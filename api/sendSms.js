import { requireAuth } from './_auth.js';
import { createClient } from '@supabase/supabase-js';

export default async function handler(req, res) {
  const auth = await requireAuth(req); if (!auth.ok) return res.status(401).json({ error: 'Unauthorized', reason: auth.reason });
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const { to, body, customerId = null, senderName = 'Jason' } = req.body || {};

  if (!to || !body) {
    return res.status(400).json({ error: 'Missing "to" phone number or "body" message.' });
  }

  const accountSid = process.env.TWILIO_ACCOUNT_SID;
  const authToken = process.env.TWILIO_AUTH_TOKEN;
  const fromNumber = process.env.TWILIO_PHONE_NUMBER;

  if (!accountSid || !authToken || !fromNumber) {
    return res
      .status(500)
      .json({ error: 'Twilio environment variables not configured on Vercel.' });
  }

  const cleanTo = String(to).replace(/\D/g, '');
  const formattedTo =
    cleanTo.length === 10
      ? `+1${cleanTo}`
      : String(to).startsWith('+')
        ? String(to)
        : `+${cleanTo}`;

  const twilioUrl = `https://api.twilio.com/2010-04-01/Accounts/${accountSid}/Messages.json`;
  const authHeader = 'Basic ' + Buffer.from(`${accountSid}:${authToken}`).toString('base64');

  const params = new URLSearchParams();
  params.append('To', formattedTo);
  params.append('From', fromNumber);
  params.append('Body', body);

  try {
    const response = await fetch(twilioUrl, {
      method: 'POST',
      headers: {
        Authorization: authHeader,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: params.toString(),
    });

    const data = await response.json();

    if (!response.ok) {
      return res.status(400).json({
        success: false,
        error: data.message || 'Twilio send failed.',
      });
    }

    const supabaseUrl = process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL;
    const supabaseKey =
      process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.VITE_SUPABASE_ANON_KEY;

    if (supabaseUrl && supabaseKey) {
      const supabase = createClient(supabaseUrl, supabaseKey);
      await supabase.from('messages').insert([
        {
          customer_phone: formattedTo,
          customer_id: customerId,
          direction: 'outbound',
          body,
          media_url: null,
          is_read: true,
          sender_name: senderName,
        },
      ]);
    }

    return res.status(200).json({ success: true, sid: data.sid });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
}
