import { createClient } from '@supabase/supabase-js';

export const config = { runtime: 'edge' };

function xmlResponse(xml, status = 200) {
  return new Response(xml, {
    status,
    headers: { 'Content-Type': 'text/xml; charset=utf-8' },
  });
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

    // 1. Dial action callback: runs after <Dial> finishes
    if (dialCallStatus && !recordingUrl) {
      if (dialCallStatus === 'completed') {
        return xmlResponse('<?xml version="1.0" encoding="UTF-8"?><Response><Hangup /></Response>');
      }

      const twiml = `<?xml version="1.0" encoding="UTF-8"?>
<Response>
  <Say voice="Polly.Matthew-Neural">Hi, you have reached Iron Foot Company. Jason is currently on a job site or with a client, so please leave a brief message with your name and project details after the tone and he will get back to you shortly.</Say>
  <Record maxLength="120" playBeep="true" trim="trim-silence" transcribe="true" action="https://argus-crm-clean.vercel.app/api/voicemail" method="POST" />
  <Say voice="Polly.Matthew-Neural">We did not receive a recording. Please feel free to text this number anytime.</Say>
</Response>`;

      return xmlResponse(twiml);
    }

    // 2. Recording / transcription callback: saves voicemail into Supabase messages
    if (recordingUrl) {
      const fromNumber = params.get('From') || params.get('Caller') || '';
      const transcription = transcriptionText || 'Audio only (no text detected).';
      const audioUrl = recordingUrl.endsWith('.mp3') ? recordingUrl : `${recordingUrl}.mp3`;

      const supabaseUrl = process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL;
      const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.VITE_SUPABASE_ANON_KEY;

      if (supabaseUrl && supabaseKey && fromNumber) {
        const supabase = createClient(supabaseUrl, supabaseKey);
        await supabase.from('messages').insert([
          {
            customer_phone: fromNumber,
            direction: 'inbound',
            body: `Voicemail Transcript:\n"${transcription}"`,
            media_url: audioUrl,
            is_read: false,
          },
        ]);
      }

      return xmlResponse('<?xml version="1.0" encoding="UTF-8"?><Response><Hangup /></Response>');
    }

    return xmlResponse('<?xml version="1.0" encoding="UTF-8"?><Response></Response>');
  } catch (error) {
    console.error('Voicemail API Error:', error);
    return new Response('Internal Server Error', { status: 500 });
  }
}
