import { requireAuth } from './_auth.js';
export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }
  try {
    const body = req.method === 'POST'
      ? (typeof req.body === 'string' ? JSON.parse(req.body) : (req.body || {}))
      : (req.query || {});

    const { action, jobTitle, notes, customerName, customerEmail, customerPhone, customerAddress } = body;
    let { quotedPrice } = body;

    // Known actions only. Previously ANY unrecognized action fell through
    // to estimate creation, so a typo'd caller silently created estimates.
    // (No action = create estimate, used by NewLeadModal.)
    const KNOWN_ACTIONS = [undefined, null, '', 'create_estimate', 'create_customer_only', 'sync_estimates', 'public_booking_estimate'];
    if (!KNOWN_ACTIONS.includes(action)) {
      return res.status(400).json({ success: false, error: `Unknown action: ${action}` });
    }

    // Public booking page may create a $0 estimate without a login (same
    // capability the old /api/waveTest exposed). Everything else needs auth.
    if (action === 'public_booking_estimate') {
      quotedPrice = 0;
    } else {
      const auth = await requireAuth(req);
      if (!auth.ok) return res.status(401).json({ error: 'Unauthorized', reason: auth.reason });
    }

    const token = process.env.WAVE_FULL_ACCESS_TOKEN || process.env.WAVE_ACCESS_TOKEN;
    const rawBusinessId = process.env.WAVE_BUSINESS_ID || "QnVzaW5lc3M6ZjY0NTE4OGQtNGEzNi00OTY0LTlhZDItODNhYWUxZWNjNzBk";

    if (!token) {
      return res.status(200).json({ success: false, error: 'Wave token missing in Vercel Environment Variables.' });
    }

    let businessId = rawBusinessId;
    if (!rawBusinessId.startsWith('Qn')) {
      businessId = Buffer.from(`Business:${rawBusinessId}`).toString('base64');
    }

    const waveApi = async (query, variables, stepName) => {
      const response = await fetch('https://gql.waveapps.com/graphql/public', {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${token}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ query, variables })
      });

      if (!response.ok) {
        const text = await response.text();
        throw new Error(`Wave GraphQL HTTP ${response.status}: ${text}`);
      }

      const json = await response.json();
      if (json.errors?.length > 0) {
        throw new Error(`Wave API (${stepName}): ${json.errors[0].message}`);
      }
      return json.data;
    };

    // --- ACTION: SYNC ESTIMATES (was /api/syncWaveEstimates) ---
    if (action === 'sync_estimates') {
      const data = await waveApi(`
        query GetEstimates($biz: ID!) {
          business(id: $biz) {
            estimates(page: 1, pageSize: 50) {
              edges { node {
                id estimateNumber status createdAt title memo
                customer { id name firstName lastName email phone
                  address { addressLine1 addressLine2 city province { code } postalCode } }
                total { raw value }
                items { description product { name } }
              } }
            }
          }
        }`, { biz: businessId }, "Sync Estimates");
      const rawEstimates = data?.business?.estimates?.edges?.map(e => e.node) || [];
      const activeEstimates = rawEstimates.filter(est => {
        const status = String(est.status || '').toUpperCase();
        return status !== 'CONVERTED' && status !== 'EXPIRED';
      });
      return res.status(200).json({ success: true, count: activeEstimates.length, estimates: activeEstimates });
    }

    // --- CLEAN & PREPARE CUSTOMER DATA ---
    let finalName = customerName || "";
    if (!finalName && jobTitle && jobTitle.includes(' - ')) {
      finalName = jobTitle.split(' - ')[0].trim();
    }
    if (!finalName) finalName = "New Customer";

    // Format Phone for Wave as XXX-XXX-XXXX
    let cleanDigits = customerPhone ? String(customerPhone).replace(/\D/g, '') : '';
    if (cleanDigits.length === 11 && cleanDigits.startsWith('1')) cleanDigits = cleanDigits.slice(1);
    
    let formattedWavePhone = cleanDigits;
    if (cleanDigits.length === 10) {
      formattedWavePhone = `${cleanDigits.slice(0, 3)}-${cleanDigits.slice(3, 6)}-${cleanDigits.slice(6, 10)}`;
    }

    let addressInput = null;
    if (customerAddress && typeof customerAddress === 'string' && customerAddress.trim()) {
      // Canonical Argus format: "street, unit?, city, ST zip" (legacy records
      // may split state/zip into separate parts). City is the part before the
      // state/zip tail, NOT parts[1] (which is the unit when one exists).
      const parts = customerAddress.split(',').map(s => s.trim()).filter(Boolean);
      const zipMatch = customerAddress.match(/\b\d{5}\b/);
      const tail = parts.slice(1).join(' ');
      const stateMatch = tail.match(/\b([A-Za-z]{2})\s+\d{5}\b/) || tail.match(/,?\s*([A-Za-z]{2})\s*$/);
      const stateCode = stateMatch ? stateMatch[1].toUpperCase() : 'MA';
      addressInput = { countryCode: "US", provinceCode: `US-${stateCode}` };
      if (parts.length > 0) addressInput.addressLine1 = parts[0];
      const middle = parts.slice(1).filter(p => !/^\d{5}$/.test(p) && !/^[A-Za-z]{2}(\s+\d{5})?$/.test(p));
      if (middle.length > 1) addressInput.addressLine2 = middle.slice(0, -1).join(', ');
      if (middle.length > 0) addressInput.city = middle[middle.length - 1].replace(/\b\d{5}\b/g, '').trim();
      if (zipMatch) addressInput.postalCode = zipMatch[0];
    }

    // --- STEP 1: SMART CUSTOMER LOOKUP (Prevent Duplicates) ---
    let customerId = null;

    try {
      const existingCustData = await waveApi(`
        query ($businessId: ID!) {
          business(id: $businessId) {
            customers(page: 1, pageSize: 100) {
              edges {
                node {
                  id
                  name
                  email
                  phone
                }
              }
            }
          }
        }
      `, { businessId }, "Lookup Existing Customer");

      const custList = existingCustData?.business?.customers?.edges?.map(e => e.node) || [];

      // Match by Email (highest priority), then Phone, then Name
      const match = custList.find(c => {
        const emailMatch = customerEmail && c.email && c.email.trim().toLowerCase() === customerEmail.trim().toLowerCase();
        
        const cPhoneDigits = c.phone ? String(c.phone).replace(/\D/g, '') : '';
        const phoneMatch = cleanDigits && cPhoneDigits && (cPhoneDigits.endsWith(cleanDigits) || cleanDigits.endsWith(cPhoneDigits));
        
        const nameMatch = finalName && c.name && c.name.trim().toLowerCase() === finalName.trim().toLowerCase();

        return emailMatch || phoneMatch || nameMatch;
      });

      if (match) {
        customerId = match.id;
      }
    } catch (searchErr) {
      console.warn("Customer search warning, proceeding to creation if needed:", searchErr.message);
    }

    // --- STEP 2: CREATE CUSTOMER ONLY IF NOT FOUND ---
    if (!customerId) {
      const customerInput = {
        businessId,
        name: finalName,
        currency: "USD"
      };
      if (customerEmail && typeof customerEmail === 'string' && customerEmail.trim()) {
        customerInput.email = customerEmail.trim();
      }
      if (formattedWavePhone) {
        customerInput.phone = formattedWavePhone;
      }
      if (addressInput) {
        customerInput.address = addressInput;
      }

      const createData = await waveApi(`
        mutation ($input: CustomerCreateInput!) {
          customerCreate(input: $input) {
            didSucceed
            inputErrors { message path }
            customer { id }
          }
        }
      `, { input: customerInput }, "Create Customer");

      if (!createData?.customerCreate?.didSucceed) {
        const inputErrs = createData?.customerCreate?.inputErrors;
        const errMsgs = inputErrs && inputErrs.length > 0 
          ? inputErrs.map(e => `${e.path ? e.path.join('.') + ': ' : ''}${e.message}`).join(' | ')
          : 'Wave rejected customer creation';
        throw new Error(`Wave Customer Create Failed: ${errMsgs}`);
      }

      customerId = createData.customerCreate.customer.id;
    }

    // --- ACTION: CUSTOMER ONLY ---
    if (action === 'create_customer_only') {
      return res.status(200).json({ success: true, waveCustomerId: customerId });
    }

    // --- STEP 3: CREATE ESTIMATE ---
    const catalogData = await waveApi(`
      query($businessId: ID!) {
        business(id: $businessId) {
          products(page: 1, pageSize: 10) {
            edges { node { id } }
          }
        }
      }
    `, { businessId }, "Fetch Products");

    const productId = catalogData?.business?.products?.edges?.[0]?.node?.id;
    if (!productId) return res.status(200).json({ success: false, error: "No Products found in Wave catalog." });

    const finalMemo = `Job: ${jobTitle || 'General Handyman'}\n\nSite / Estimating Notes:\n${notes || 'No notes logged.'}`;

    const estimateData = await waveApi(`
      mutation ($input: EstimateCreateInput!) {
        estimateCreate(input: $input) {
          didSucceed
          inputErrors { message path }
          estimate { id viewUrl }
        }
      }
    `, {
      input: {
        businessId,
        customerId,
        memo: finalMemo,
        items: [{
          productId,
          description: jobTitle || 'Handyman Services',
          unitPrice: String(quotedPrice || 0),
          quantity: "1"
        }]
      }
    }, "Create Estimate");

    if (!estimateData?.estimateCreate?.didSucceed) {
      const inputErrs = estimateData?.estimateCreate?.inputErrors;
      const errMsgs = inputErrs && inputErrs.length > 0 
        ? inputErrs.map(e => `${e.path ? e.path.join('.') + ': ' : ''}${e.message}`).join(' | ')
        : 'Wave rejected estimate creation';
      throw new Error(`Estimate Create Failed: ${errMsgs}`);
    }

    return res.status(200).json({ success: true, data: estimateData });

  } catch (err) {
    console.error("Wave Unified Sync Failed:", err?.message || 'unknown error');
    return res.status(200).json({ success: false, error: err.message || "Unknown Wave error" });
  }
}
