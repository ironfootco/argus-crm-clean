import { createClient } from '@supabase/supabase-js';
import {
  formatUsPhone,
  phoneFormats,
  supabaseConfig,
  sendOneSignalPush,
  sendEthanCopy,
  checkTwilioSignature,
} from './_lib.js';

// Inbound SMS/MMS webhook (Node). NOTE: api/inbound.js is a second inbound
// handler with the same job; which one Twilio actually calls is set in the
// Twilio console, not in this repo. Both handlers now behave the same
// (formatted phone, customer lookup, photo-only MMS stored, push sent) so
// either configuration is correct. Once the console check confirms the
// live one, delete the other and reclaim the function slot.

function twiml(res, status = 200) {
  res.setHeader('Content-Type', 'text/xml; charset=utf-8');
  return res.status(status).send('<Response></Response>');
}

export default async function handler(req, res) {
  if (req.method !== 'POST') return twiml(res);

  try {
    // Vercel parses form bodies into req.body; tolerate string/missing too.
    const params =
      typeof req.body === 'string'
        ? Object.fromEntries(new URLSearchParams(req.body))
        : req.body || {};

    const proto = req.headers['x-forwarded-proto'] || 'https';
    const sig = await checkTwilioSignature({
      url: `${proto}://${req.headers.host}${req.url}`,
      params,
      signature: req.headers['x-twilio-signature'],
    });
    if (sig.enforce && !sig.ok) return twiml(res, 403);

    const { From, Body, MediaUrl0 } = params;
    if (!From || (!Body && !MediaUrl0)) return twiml(res);

    const { url, key } = supabaseConfig();
    if (!url || !key) {
      console.error('Twilio webhook: Supabase env not configured, message not stored');
      return twiml(res);
    }
    const supabase = createClient(url, key);
    const formattedPhone = formatUsPhone(From);

    const { data: customer } = await supabase
      .from('customers')
      .select('id, first_name, last_name')
      .in('phone', phoneFormats(From))
      .limit(1)
      .maybeSingle();

    const { error: insertError } = await supabase.from('messages').insert([
      {
        customer_phone: formattedPhone,
        customer_id: customer ? customer.id : null,
        direction: 'inbound',
        body: Body || '',
        media_url: MediaUrl0 || null,
        is_read: false,
      },
    ]);
    if (insertError) console.error('Twilio webhook: message insert failed:', insertError.message);

    const senderName = customer
      ? `${customer.first_name || ''} ${customer.last_name || ''}`.trim() || formattedPhone
      : formattedPhone;
    await sendOneSignalPush({
      title: `💬 Text from ${senderName}`,
      message: Body || 'Sent an image/attachment.',
    });
    await sendEthanCopy({ kind: 'text', senderName, phone: formattedPhone, body: Body || '', mediaUrl: MediaUrl0 || null, twilioId: params.MessageSid || params.SmsSid });

    return twiml(res);
  } catch (error) {
    // Always 200 so Twilio doesn't retry and duplicate the message.
    console.error('Twilio Webhook Error:', error?.message || 'unknown error');
    return twiml(res);
  }
}
