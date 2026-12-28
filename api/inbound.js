import { createClient } from '@supabase/supabase-js';
import {
  formatUsPhone,
  phoneFormats,
  supabaseConfig,
  sendOneSignalPush,
  sendEthanCopy,
  checkTwilioSignature,
} from './_lib.js';

// Inbound SMS/MMS webhook (Edge). NOTE: api/twilio.js is a second inbound
// handler with the same job; which one Twilio actually calls is set in the
// Twilio console, not in this repo. Both handlers now behave the same
// (formatted phone, customer lookup, photo-only MMS stored, push sent) so
// either configuration is correct. Once the console check confirms the
// live one, delete the other and reclaim the function slot.

export const config = { runtime: 'edge' };

const TWIML_OK = '<?xml version="1.0" encoding="UTF-8"?><Response></Response>';

function twimlResponse(status = 200) {
  return new Response(TWIML_OK, {
    status,
    headers: { 'Content-Type': 'text/xml; charset=utf-8' },
  });
}

export default async function handler(req) {
  if (req.method !== 'POST') {
    return new Response('Method Not Allowed', { status: 405 });
  }

  try {
    const params = Object.fromEntries(new URLSearchParams(await req.text()));

    const sig = await checkTwilioSignature({
      url: req.url,
      params,
      signature: req.headers.get('x-twilio-signature'),
    });
    if (sig.enforce && !sig.ok) return twimlResponse(403);

    const fromPhone = params.From || '';
    const messageBody = params.Body || '';
    const mediaUrl = params.MediaUrl0 || null;
    if (!fromPhone || (!messageBody && !mediaUrl)) return twimlResponse();

    const { url, key } = supabaseConfig();
    if (!url || !key) {
      console.error('Inbound webhook: Supabase env not configured, message not stored');
      return twimlResponse();
    }
    const supabase = createClient(url, key);
    const formattedPhone = formatUsPhone(fromPhone);

    const { data: customer } = await supabase
      .from('customers')
      .select('id, first_name, last_name')
      .in('phone', phoneFormats(fromPhone))
      .limit(1)
      .maybeSingle();

    const { error: insertError } = await supabase.from('messages').insert([
      {
        customer_phone: formattedPhone,
        customer_id: customer ? customer.id : null,
        direction: 'inbound',
        body: messageBody,
        media_url: mediaUrl,
        is_read: false,
      },
    ]);
    if (insertError) console.error('Inbound webhook: message insert failed:', insertError.message);

    const senderName = customer
      ? `${customer.first_name || ''} ${customer.last_name || ''}`.trim() || formattedPhone
      : formattedPhone;
    await sendOneSignalPush({
      title: `💬 Text from ${senderName}`,
      message: messageBody || 'Sent an image/attachment.',
    });
    await sendEthanCopy({ kind: 'text', senderName, phone: formattedPhone, body: messageBody, mediaUrl, twilioId: params.MessageSid || params.SmsSid });

    return twimlResponse();
  } catch (error) {
    // Always 200: a 500 makes Twilio retry and can duplicate the message.
    console.error('Inbound Webhook Error:', error?.message || 'unknown error');
    return twimlResponse();
  }
}
