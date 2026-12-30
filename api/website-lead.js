import { createClient } from '@supabase/supabase-js';

const supabaseUrl = process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL;
const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.VITE_SUPABASE_ANON_KEY || process.env.SUPABASE_ANON_KEY;

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  // Never log req.body: it is the customer's name/phone/email/address.

  let {
    firstName = '',
    lastName = '',
    phone = '',
    email = '',
    streetAddress = '',
    unit = '',
    city = '',
    state = 'MA',
    zip = '',
    description = '',
    smsConsent = false
  } = req.body || {};

  const clean = (v, max) => String(v || '').trim().slice(0, max);
  const lead = {
    firstName: clean(firstName, 60),
    lastName: clean(lastName, 60),
    phone: clean(phone, 30),
    email: clean(email, 120),
    streetAddress: clean(streetAddress, 160),
    unit: clean(unit, 40),
    city: clean(city, 60),
    state: clean(state, 20) || 'MA',
    zip: clean(zip, 12),
    description: clean(description, 2000),
  };
  // A lead with no way to reach the person is spam or a broken form.
  if (!lead.phone && !lead.email) {
    return res.status(400).json({ error: 'Phone or email is required' });
  }
  ({ firstName, lastName, phone, email, streetAddress, unit, city, state, zip, description } = lead);

  try {
    const supabase = createClient(supabaseUrl, supabaseKey);
    const stateZip = [state, zip].filter(Boolean).join(' ');
    const fullAddress = [streetAddress, unit, city, stateZip].filter(Boolean).join(', ');
    const fullName = `${firstName} ${lastName}`.trim() || 'Website Customer';
    let customerId;

    // 1. SUPABASE: CUSTOMER INSERT OR UPDATE
    if (email) {
      const { data: existingCust } = await supabase
        .from('customers')
        .select('id')
        .eq('email', email)
        .maybeSingle();

      if (existingCust) {
        // Do NOT update sms_opt_in here: this endpoint is unauthenticated,
        // so anyone who knows a customer's email could flip their SMS
        // consent either way. Consent changes for existing customers go
        // through Argus, not the public form. (New customers below still
        // record the consent they submitted with their own lead.)
        customerId = existingCust.id;
      }
    }

    if (!customerId) {
      const { data: newCust, error: custErr } = await supabase
        .from('customers')
        .insert([{
          first_name: firstName,
          last_name: lastName,
          email: email,
          phone: phone,
          address: fullAddress,
          sms_opt_in: !!smsConsent
        }])
        .select()
        .single();

      if (custErr) throw custErr;
      customerId = newCust.id;
    }

    // 2. SUPABASE: CREATE JOB LEAD
    const autoTitle = `${fullName} - Website Lead`;
    const { error: jobErr } = await supabase
      .from('jobs')
      .insert([{
        customer_id: customerId,
        title: autoTitle,
        service_type: 'General Handyman Work',
        status: 'Lead',
        job_stage: 'Lead',
        assigned_to: 'Unassigned',
        site_notes: `Project Details: ${description}`
      }]);

    if (jobErr) throw jobErr;

    // 3. WAVE API DRAFT ESTIMATE SYNC
    try {
      const protocol = req.headers['x-forwarded-proto'] || 'https';
      const host = req.headers.host;
      const waveRes = await fetch(`${protocol}://${host}/api/wavesync`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'public_booking_estimate',
          jobTitle: autoTitle,
          quotedPrice: 0,
          notes: `Project Details: ${description}`,
          customerName: fullName,
          customerEmail: email,
          customerPhone: phone,
          customerAddress: fullAddress
        })
      });
      if (!waveRes.ok) console.warn('Wave Sync Issue: HTTP', waveRes.status);
    } catch (waveErr) {
      console.warn('Wave Sync Issue:', waveErr.message);
    }

    // 4. ONESIGNAL PUSH NOTIFICATION
    try {
      const protocol = req.headers['x-forwarded-proto'] || 'https';
      const host = req.headers.host;
      const pushRes = await fetch(`${protocol}://${host}/api/notify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          type: 'website_lead',
          name: fullName,
          city: city || ''
        })
      });
      if (!pushRes.ok) console.warn('Push Notification Issue: HTTP', pushRes.status);
    } catch (pushErr) {
      console.warn('Push Notification Issue:', pushErr.message);
    }

    return res.status(200).json({ success: true, customerId });
  } catch (error) {
    console.error('Lead Processing Error:', error?.message || 'unknown error');
    return res.status(500).json({ error: 'Lead could not be processed' });
  }
}
