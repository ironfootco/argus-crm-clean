import { createClient } from '@supabase/supabase-js';
import {
  formatUsPhone,
  phoneFormats,
  supabaseConfig,
  sendOneSignalPush,
  sendEthanCopy,
  checkTwilioSignature,
} from './_lib.js';

// Voicemail flow (Edge), all callbacks land here:
// 1. Dial action: call not answered -> greeting + <Record>.
// 2. Recording callback: store message row once per recording + push.
// 3. Transcription callback: fill in transcript text on that row.
// Record callbacks are built from the request origin (the host Twilio
// actually called) instead of a hardcoded production URL, so preview
// tests stay in preview and a future custom domain just works.

export const config = { runtime: 'edge' };

function xmlResponse(xml, status = 200) {
  return new Response(xml, {
    status,
    headers: { 'Content-Type': 'text/xml; charset=utf-8' },
  });
}

const HANGUP = '<?xml version="1.0" encoding="UTF-8"?><Response><Hangup /></Response>';

export default async function handler(req) {
  if (req.method !== 'POST') {
    return new Response('Method Not Allowed', { status: 405 });
  }

  try {
    const params = new URLSearchParams(await req.text());
    const paramObj = Object.fromEntries(params);

    const sig = await checkTwilioSignature({
      url: req.url,
      params: paramObj,
      signature: req.headers.get('x-twilio-signature'),
    });
    if (sig.enforce && !sig.ok) return xmlResponse(HANGUP, 403);

    const dialCallStatus = params.get('DialCallStatus');
    const recordingUrl = params.get('RecordingUrl');
    const recordingStatus = params.get('RecordingStatus');
    const transcriptionText = params.get('TranscriptionText');
    const transcriptionStatus = params.get('TranscriptionStatus');

    const { url: supabaseUrl, key: supabaseKey } = supabaseConfig();

    // 1. Dial action callback: runs after <Dial> finishes
    if (dialCallStatus && !recordingUrl && !transcriptionText) {
      if (dialCallStatus === 'completed') return xmlResponse(HANGUP);

      const callbackUrl = `${new URL(req.url).origin}/api/voicemail`;
      const twiml = `<?xml version="1.0" encoding="UTF-8"?>
<Response>
  <Say voice="Polly.Matthew-Neural">Hi, you have reached Iron Foot Company. We are currently assisting other customers or on a job site. Please leave a brief message with your name and project details, and Jason will get back to you shortly.</Say>
  <Record maxLength="120" playBeep="true" trim="trim-silence" transcribe="true" transcribeCallback="${callbackUrl}" action="${callbackUrl}" method="POST" />
  <Say voice="Polly.Matthew-Neural">We did not receive a recording. Please feel free to text this number anytime.</Say>
</Response>`;

      return xmlResponse(twiml);
    }

    // 2. Transcription callback: updates existing recording row once text is ready
    if (transcriptionStatus || (transcriptionText && !recordingStatus)) {
      const fromNumber = params.get('From') || params.get('Caller') || '';
      const rawRecUrl = params.get('RecordingUrl');
      const audioUrl = rawRecUrl
        ? rawRecUrl.endsWith('.mp3')
          ? rawRecUrl
          : `${rawRecUrl}.mp3`
        : null;
      const finalText = transcriptionText || 'Audio only (no text detected).';

      if (supabaseUrl && supabaseKey) {
        const supabase = createClient(supabaseUrl, supabaseKey);

        if (audioUrl) {
          await supabase
            .from('messages')
            .update({ body: `Voicemail Transcript:\n"${finalText}"` })
            .eq('media_url', audioUrl);
        } else if (fromNumber) {
          const { data: latest } = await supabase
            .from('messages')
            .select('id')
            .in('customer_phone', phoneFormats(fromNumber))
            .order('id', { ascending: false })
            .limit(1)
            .maybeSingle();

          if (latest?.id) {
            await supabase
              .from('messages')
              .update({ body: `Voicemail Transcript:\n"${finalText}"` })
              .eq('id', latest.id);
          }
        }
      }

      await sendEthanCopy({ kind: 'voicemail-transcript', senderName: formatUsPhone(fromNumber), phone: formatUsPhone(fromNumber), body: `Voicemail Transcript:\n"${finalText}"`, mediaUrl: audioUrl, twilioId: params.get('RecordingSid') || params.get('CallSid') });
      return xmlResponse(HANGUP);
    }

    // 3. Recording callback: insert once per recording URL and send push alert
    if (recordingUrl) {
      const fromNumber = params.get('From') || params.get('Caller') || '';
      const audioUrl = recordingUrl.endsWith('.mp3')
        ? recordingUrl
        : `${recordingUrl}.mp3`;
      const initialText = transcriptionText || 'Audio only (no text detected).';

      if (supabaseUrl && supabaseKey && fromNumber) {
        const supabase = createClient(supabaseUrl, supabaseKey);

        const { data: existing } = await supabase
          .from('messages')
          .select('id')
          .eq('media_url', audioUrl)
          .limit(1)
          .maybeSingle();

        if (!existing?.id) {
          const { data: customer } = await supabase
            .from('customers')
            .select('id')
            .in('phone', phoneFormats(fromNumber))
            .limit(1)
            .maybeSingle();

          const { error: insertError } = await supabase.from('messages').insert([
            {
              customer_phone: formatUsPhone(fromNumber),
              customer_id: customer ? customer.id : null,
              direction: 'inbound',
              body: `Voicemail Transcript:\n"${initialText}"`,
              media_url: audioUrl,
              is_read: false,
            },
          ]);
          if (insertError) {
            console.error('Voicemail: message insert failed:', insertError.message);
          } else {
            await sendOneSignalPush({
              title: `New Voicemail from ${formatUsPhone(fromNumber)}`,
              message: transcriptionText || 'New voicemail received in Argus.',
            });
            await sendEthanCopy({ kind: 'voicemail', senderName: formatUsPhone(fromNumber), phone: formatUsPhone(fromNumber), body: `Voicemail Transcript:\n"${initialText}"`, mediaUrl: audioUrl, twilioId: params.get('RecordingSid') || params.get('CallSid') });
          }
        }
      }

      return xmlResponse(HANGUP);
    }

    return xmlResponse('<?xml version="1.0" encoding="UTF-8"?><Response></Response>');
  } catch (error) {
    // 200, not 500: Twilio retries on 500 and the recording is already
    // deduped by media_url; a retry loop helps nobody.
    console.error('Voicemail API Error:', error?.message || 'unknown error');
    return xmlResponse(HANGUP);
  }
}
