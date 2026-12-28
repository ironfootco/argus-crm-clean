import { checkTwilioSignature } from './_lib.js';

// Call-screening "whisper": when the worker answers a bridged call, only
// they hear "Press 1 to accept" — voicemail machines that can't press 1
// get hung up instead of recording the customer's greeting.
// No caller in this repo: if live, Twilio console / call flow points here.
// Kept until the Twilio console check confirms what's actually wired.

export const config = { runtime: 'edge' };

function twiml(xml, status = 200) {
  return new Response(xml, { status, headers: { 'Content-Type': 'text/xml' } });
}

export default async function handler(req) {
  if (req.method === 'POST') {
    const params = Object.fromEntries(new URLSearchParams(await req.text()));
    const sig = await checkTwilioSignature({
      url: req.url,
      params,
      signature: req.headers.get('x-twilio-signature'),
    });
    if (sig.enforce && !sig.ok) return twiml('<Response><Hangup/></Response>', 403);

    // Pressed 1: bridge the call silently (empty response = continue).
    if (params.Digits === '1') return twiml('<Response></Response>');
    // No digits (voicemail machine / timeout): hang up the worker leg.
    return twiml('<Response><Hangup/></Response>');
  }

  // Initial prompt only the worker hears. Gather posts back to this URL.
  const sig = await checkTwilioSignature({
    url: req.url,
    params: {},
    signature: req.headers.get('x-twilio-signature'),
  });
  if (sig.enforce && !sig.ok) return twiml('<Response><Hangup/></Response>', 403);

  return twiml(`
    <Response>
      <Gather numDigits="1" method="POST" timeout="4">
        <Say>Argus call. Press 1 to accept.</Say>
      </Gather>
      <Hangup/>
    </Response>
  `);
}
