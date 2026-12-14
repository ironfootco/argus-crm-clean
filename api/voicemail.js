import { createClient } from '@supabase/supabase-js';

export const config = { runtime: 'edge' };

function xmlResponse(xml, status = 200) {
  return new Response(xml, {
    status,
    headers: { 'Content-Type': 'text/xml; charset=utf-8' },
  });
}

function formatPhone(rawPhone = '') {
  const digits = rawPhone.replace(/\D/g, '');
  const ten = digits.length === 11 && digits.startsWith('1') ? digits.slice(1) : digits;
  if (ten.length === 10) {
    return `(${ten.slice(0, 3)}) ${ten.slice(3, 6)}-${ten.slice(6)}`;
  }
  return rawPhone;
}

async function sendOneSignalVoicemailPush(fromPhone, previewText) {
  const oneSignalKey = process.env.ONESIGNAL_REST_API_KEY;
  if (!oneSignalKey) {
    console.warn('ONESIGNAL_REST_API_KEY not found in environment');
    return;
  }

  const authHeader = oneSignalKey.startsWith('os_v2_')
    ? `Key ${oneSignalKey}`
    : `Basic ${oneSignalKey}`;

  const res = await fetch('https://onesignal.com/api/v1/notifications', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: authHeader,
    },
    body: JSON.stringify({
      app_id: 'e07ac1fb-c300-4bc2-9525-6272e0ac7951',
      headings: { en: `New Voicemail from ${formatPhone(fromPhone)}` },
      contents: { en: previewText || 'Left a new voicemail in Argus.' },
      included_segments: ['All'],
    }),
  });

  if (!res.ok) {
    const errText = await res.text();
    console.error('OneSignal voicemail push failed:', res.status, errText);
  }
}

export default async function handler(req) {
  if (req.method !== 'POST') {
    return new Response('Method Not Allowed', { status: 405 });
  }

  try {
    const formData = await req.text();
    const params = new URLSearchParams(formData);

    const dialCallStatus = params.get('DialCallStatus');
    const recordingUrl = params.get('RecordingUrl');
    const transcriptionText = params.get('TranscriptionText');
    const transcriptionStatus = params.get('TranscriptionStatus');

    const supabaseUrl = process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL;
    const supabaseKey =
      process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.VITE_SUPABASE_ANON_KEY;

    // 1. Dial action callback: runs after <Dial> finishes
    if (dialCallStatus && !recordingUrl && !transcriptionText) {
      if (dialCallStatus === 'completed') {
        return xmlResponse(
          '<?xml version="1.0" encoding="UTF-8"?><Response><Hangup /></Response>'
        );
      }

      const twiml = `<?xml version="1.0" encoding="UTF-8"?>
<Response>
  <Say voice="Polly.Matthew-Neural">Hi, you have reached Iron Foot Company. We are currently assisting other customers or on a job site. Please leave a brief message with your name and project details, and Jason will get back to you shortly.</Say>
  <Record maxLength="120" playBeep="true" trim="trim-silence" transcribe="true" transcribeCallback="https://argus-crm-clean.vercel.app/api/voicemail" action="https://argus-crm-clean.vercel.app/api/voicemail" method="POST" />
  <Say voice="Polly.Matthew-Neural">We did not receive a recording. Please feel free to text this number anytime.</Say>
</Response>`;

      return xmlResponse(twiml);
    }

    // 2. Recording callback: saves voicemail + audio immediately and sends push alert
    if (recordingUrl && !transcriptionStatus) {
      const fromNumber = params.get('From') || params.get('Caller') || '';
      const audioUrl = recordingUrl.endsWith('.mp3')
        ? recordingUrl
        : `${recordingUrl}.mp3`;
      const initialText = transcriptionText || 'Transcribing voicemail...';

      if (supabaseUrl && supabaseKey && fromNumber) {
        const supabase = createClient(supabaseUrl, supabaseKey);
        await supabase.from('messages').insert([
          {
            customer_phone: fromNumber,
            direction: 'inbound',
            body: `Voicemail Transcript:\n"${initialText}"`,
            media_url: audioUrl,
            is_read: false,
          },
        ]);
      }

      try {
        await sendOneSignalVoicemailPush(
          fromNumber,
          transcriptionText ? transcriptionText : 'Voicemail received — transcribing audio.'
        );
      } catch (pushErr) {
        console.error('Voicemail push error:', pushErr);
      }

      return xmlResponse(
        '<?xml version="1.0" encoding="UTF-8"?><Response><Hangup /></Response>'
      );
    }

    // 3. Delayed transcription callback: updates the saved voicemail row once text is ready
    if (recordingUrl || transcriptionStatus) {
      const fromNumber = params.get('From') || params.get('Caller') || '';
      const audioUrl = recordingUrl
        ? recordingUrl.endsWith('.mp3')
          ? recordingUrl
          : `${recordingUrl}.mp3`
        : null;
      const finalText = transcriptionText || 'Audio only (no text detected).';

      if (supabaseUrl && supabaseKey && audioUrl) {
        const supabase = createClient(supabaseUrl, supabaseKey);
        await supabase
          .from('messages')
          .update({ body: `Voicemail Transcript:\n"${finalText}"` })
          .eq('media_url', audioUrl);
      } else if (supabaseUrl && supabaseKey && fromNumber) {
        const supabase = createClient(supabaseUrl, supabaseKey);
        const { data: latest } = await supabase
          .from('messages')
          .select('id')
          .eq('customer_phone', fromNumber)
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

      return xmlResponse(
        '<?xml version="1.0" encoding="UTF-8"?><Response><Hangup /></Response>'
      );
    }

    return xmlResponse('<?xml version="1.0" encoding="UTF-8"?><Response></Response>');
  } catch (error) {
    console.error('Voicemail API Error:', error);
    return new Response('Internal Server Error', { status: 500 });
  }
}
