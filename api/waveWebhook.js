import { createClient } from '@supabase/supabase-js';
import { supabaseConfig } from './_lib.js';

export default async function handler(req, res) {
  // Only accept POST requests from Wave
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  try {
    const waveEvent = req.body;
    
    // Log event type only. Full payloads contain customer PII and were
    // landing in Vercel logs. NOTE: no signature verification yet — Wave
    // webhook authenticity is still an open item (see PR notes).

    const eventType = waveEvent?.event || waveEvent?.type;

    // 2. Verify this is an event we actually care about
    const validEvents = ['estimate.sent', 'estimate.accepted', 'estimate.approved', 'invoice.paid'];
    if (!validEvents.includes(eventType)) {
      console.log(`Wave webhook: ignoring event type ${eventType || 'unknown'}`);
      return res.status(200).json({ message: `Event ignored - ${eventType}` });
    }

    // 3. Extract customer email from the Wave payload
    const customerEmail = 
      waveEvent?.data?.estimate?.customer?.email || 
      waveEvent?.data?.invoice?.customer?.email;

    if (!customerEmail) {
      console.error('No customer email found in Wave payload');
      return res.status(400).json({ error: 'No customer email found in Wave payload' });
    }

    // 4. Initialize Supabase Admin Client (Bypasses RLS)
    const { url: supabaseUrl, key: supabaseKey } = supabaseConfig();
    if (!supabaseUrl || !supabaseKey) {
      console.error('Wave webhook: Supabase env not configured');
      return res.status(500).json({ error: 'Server not configured' });
    }
    const supabaseAdmin = createClient(supabaseUrl, supabaseKey);

    // 5. Look up the Customer in Argus by their email
    const { data: customer, error: custErr } = await supabaseAdmin
      .from('customers')
      .select('id')
      .eq('email', customerEmail)
      .single();

    if (custErr || !customer) {
      console.error('Wave webhook: customer not found in Argus');
      return res.status(404).json({ error: 'Customer not found in Argus' });
    }

    // 6. Find their most recent active Job
    // We remove the strict 'Lead' requirement so it can progress through multiple stages
    const { data: job, error: jobErr } = await supabaseAdmin
      .from('jobs')
      .select('id, site_notes, status, job_stage')
      .eq('customer_id', customer.id)
      .neq('status', 'Paid') // Ignore fully closed out jobs
      .neq('status', 'Job Complete') 
      .order('created_at', { ascending: false })
      .limit(1)
      .single();

    if (jobErr || !job) {
      console.error('Wave webhook: no active job found for customer');
      return res.status(404).json({ error: 'No active job found to update' });
    }

    // 7. Determine the new status based on the Wave Event
    let newStatus = job.status;
    let newStage = job.job_stage;
    let noteAddition = '';

    if (eventType === 'estimate.sent') {
      newStatus = 'Estimate Sent';
      noteAddition = '\n\n📧 [Wave] Estimate sent to customer.';
    } else if (eventType === 'estimate.accepted' || eventType === 'estimate.approved') {
      newStatus = 'Scheduled'; // Ready to be assigned in Manager Hub
      newStage = 'Scheduled';
      noteAddition = '\n\n✅ [Wave] Estimate APPROVED by customer!';
    } else if (eventType === 'invoice.paid') {
      newStatus = 'Paid';
      newStage = 'Paid';
      noteAddition = '\n\n💰 [Wave] Invoice fully paid!';
    }

    // 8. Update the Job in Argus
    const newNotes = job.site_notes ? job.site_notes + noteAddition : noteAddition.trim();

    const { error: updateErr } = await supabaseAdmin
      .from('jobs')
      .update({ 
        status: newStatus,
        job_stage: newStage, 
        site_notes: newNotes
      })
      .eq('id', job.id);

    if (updateErr) throw updateErr;

    console.log(`Wave webhook: job updated to ${newStatus} (${eventType})`);
    return res.status(200).json({ success: true, message: `Argus Job updated to ${newStatus}` });

  } catch (error) {
    console.error('Wave Webhook Error:', error?.message || 'unknown error');
    return res.status(500).json({ error: 'Internal Server Error' });
  }
}
