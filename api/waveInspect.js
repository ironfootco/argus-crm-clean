import { requireAuth } from './_auth.js';
export default async function handler(req, res) {
  const auth = await requireAuth(req); if (!auth.ok) return res.status(401).json({ error: 'Unauthorized', reason: auth.reason });
  const token = process.env.WAVE_ACCESS_TOKEN;
  const rawBusinessId = process.env.WAVE_BUSINESS_ID || "QnVzaW5lc3M6ZjY0NTE4OGQtNGEzNi00OTY0LTlhZDItODNhYWUxZWNjNzBk";

  let businessId = rawBusinessId;
  if (!businessId.startsWith('Qn')) {
    businessId = btoa(`Business:${rawBusinessId}`);
  }

  const query = {
    query: `
      query($businessId: ID!) {
        business(id: $businessId) {
          customers(page: 1, pageSize: 50) {
            edges {
              node {
                id
                name
                email
                phone
                mobile
                address {
                  addressLine1
                  addressLine2
                  city
                  province {
                    code
                    name
                  }
                  country {
                    code
                    name
                  }
                  postalCode
                }
              }
            }
          }
        }
      }
    `,
    variables: { businessId }
  };

  try {
    const response = await fetch('https://gql.waveapps.com/graphql/public', {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${token}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(query)
    });

    const data = await response.json();
    const customers = data?.data?.business?.customers?.edges?.map(e => e.node) || [];
    const jason = customers.find(c => c.name && c.name.toLowerCase().includes('jason foote'));

    return res.status(200).json({
      jasonFooteProfile: jason || "Jason Foote not found in Wave catalog",
      allCustomers: customers
    });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
}
