import { createClient } from '@supabase/supabase-js';

export const config = { runtime: 'edge' };

export default async function handler(req) {
  if (req.method !== 'POST') {
    return new Response('Method Not Allowed', { status: 405 });
  }

  try {
    const bodyText = await req.text();
    const params = new URLSearchParams(bodyText);

    const fromPhone = params.get('From') || '';
    const messageBody = params.get('Body') || '';
    const mediaUrl = params.get('MediaUrl0') || null;

    const supabaseUrl = process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL;
    const supabaseKey =
      process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.VITE_SUPABASE_ANON_KEY;

    if (fromPhone && messageBody && supabaseUrl && supabaseKey) {
      const supabase = createClient(supabaseUrl, supabaseKey);

      await supabase.from('messages').insert([
        {
          customer_phone: fromPhone,
          direction: 'inbound',
          body: messageBody,
          media_url: mediaUrl,
          is_read: false,
        },
      ]);
    }

    const twimlResponse = '<?xml version="1.0" encoding="UTF-8"?><Response></Response>';
    return new Response(twimlResponse, {
      status: 200,
      headers: { 'Content-Type': 'text/xml; charset=utf-8' },
    });
  } catch (error) {
    console.error('Inbound Webhook Error:', error);
    return new Response('Internal Server Error', { status: 500 });
  }
}
