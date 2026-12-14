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

function cleanValue(raw) {
  if (!raw) return '';
  return raw.trim().replace(/^["']|["']$/g, '');
}

async function sendOneSignalVoicemailPush(fromPhone, previewText) {
  const oneSignalKey = cleanValue(process.env.ONESIGNAL_REST_API_KEY);
  const appId =
    cleanValue(process.env.ONESIGNAL_APP_ID) ||
    'e07ab1fb-c308-4bc7-9555-6172a01ac793';

  if (!oneSignalKey || !appId) {
    console.warn('Missing ONESIGNAL_REST_API_KEY or ONESIGNAL_APP_ID in environment');
    return;
  }

  const authCandidates = oneSignalKey.startsWith('os_v2_')
    ? [`Key ${oneSignalKey}`, `Basic ${oneSignalKey}`]
    : [`Basic ${oneSignalKey}`, `Key ${oneSignalKey}`];

  for (const authHeader of authCandidates) {
    const res = await fetch('https://onesignal.com/api/v1/notifications', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: authHeader,
      },
      body: JSON.stringify({
        app_id: appId,
        headings: { en: `New Voicemail from ${formatPhone(fromPhone)}` },
        contents: { en: previewText || 'Left a new voicemail in Argus.' },
        included_segments: ['All'],
      }),
    });

    if (res.ok) {
      return;
    }

    if (res.status !== 401 && res.status !== 403) {
      const errText = await res.text();
      console.warn('OneSignal voicemail push non-ok:', res.status, errText);
      return;
    }
  }

  console.warn('OneSignal voicemail push skipped/failed: check ONESIGNAL_APP_ID and ONESIGNAL_REST_API_KEY');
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
    const recordingStatus = params.get('RecordingStatus');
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
      }

      return xmlResponse(
        '<?xml version="1.0" encoding="UTF-8"?><Response><Hangup /></Response>'
      );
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
          await supabase.from('messages').insert([
            {
              customer_phone: fromNumber,
              direction: 'inbound',
              body: `Voicemail Transcript:\n"${initialText}"`,
              media_url: audioUrl,
              is_read: false,
            },
          ]);

          await sendOneSignalVoicemailPush(
            fromNumber,
            transcriptionText
              ? transcriptionText
              : 'New voicemail received in Argus.'
          );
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
