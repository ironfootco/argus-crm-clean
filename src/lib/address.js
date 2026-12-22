// Shared address handling for Argus.
//
// Canonical stored format (customers.address, single string, no schema change):
//   "123 Main St, Apt 4, Scituate, MA 02066"   (unit optional)
//   "123 Main St, Scituate, MA 02066"
//
// Historically each screen built this string differently:
//   NewLeadModal:        street, city, ST zip
//   JobDetail/ManagerHub edit: street, unit, city, ST zip
//   PublicBooking/website-lead: street, unit, city, ST, zip   (state/zip split)
//   Wave import:         line1, line2, city, ST, zip           (state/zip split)
//   CustomerDetail/SmsChat: free text
// parseAddress() understands all of those so old records keep working, and
// formatAddress() always writes the canonical form.

const ZIP_RE = /\b(\d{5})(?:-\d{4})?\b/;
const STATE_RE = /^[A-Za-z]{2}$/;

export function formatAddress({ street = '', unit = '', city = '', state = '', zip = '' } = {}) {
  const stateZip = [String(state || '').trim().toUpperCase(), String(zip || '').trim()]
    .filter(Boolean)
    .join(' ');
  return [street, unit, city, stateZip]
    .map((p) => String(p || '').trim())
    .filter(Boolean)
    .join(', ');
}

export function parseAddress(raw) {
  const empty = { street: '', unit: '', city: '', state: '', zip: '' };
  if (!raw || typeof raw !== 'string') return empty;
  const text = raw.trim();
  if (!text) return empty;

  const parts = text.split(',').map((p) => p.trim()).filter(Boolean);
  if (parts.length === 1) return { ...empty, street: parts[0] };

  let zip = '';
  let state = '';
  const rest = [...parts];

  // Pull zip/state off the tail, whether combined ("MA 02066") or split
  // ("MA", "02066") across the last two comma parts.
  const last = rest[rest.length - 1];
  const lastZip = last.match(ZIP_RE);
  if (lastZip) {
    zip = lastZip[1];
    const beforeZip = last.replace(ZIP_RE, '').trim();
    if (STATE_RE.test(beforeZip)) {
      state = beforeZip.toUpperCase();
      rest.pop();
    } else if (!beforeZip) {
      rest.pop();
      const prev = rest[rest.length - 1];
      if (prev && STATE_RE.test(prev)) {
        state = prev.toUpperCase();
        rest.pop();
      }
    }
  } else if (STATE_RE.test(last)) {
    state = last.toUpperCase();
    rest.pop();
  }

  if (rest.length === 0) return { ...empty, state, zip };
  if (rest.length === 1) return { street: rest[0], unit: '', city: '', state, zip };
  if (rest.length === 2) return { street: rest[0], unit: '', city: rest[1], state, zip };
  // 3+: street, unit..., city (city is always the last remaining part)
  return {
    street: rest[0],
    unit: rest.slice(1, -1).join(', '),
    city: rest[rest.length - 1],
    state,
    zip,
  };
}

// Normalize any stored/typed address to canonical form. If it doesn't parse
// into at least street+city, return the trimmed original rather than mangling it.
export function normalizeAddress(raw) {
  if (!raw || typeof raw !== 'string') return '';
  const parsed = parseAddress(raw);
  if (!parsed.street || !parsed.city) return raw.trim();
  return formatAddress(parsed);
}

// Google Places address_components -> parts. Handles subpremise (unit) and
// locality fallbacks (some South Shore towns come back as sublocality /
// postal_town instead of locality, which previously left city blank).
export function placeToAddressParts(place) {
  const parts = { street: '', unit: '', city: '', state: '', zip: '' };
  if (!place?.address_components) return parts;
  let streetNumber = '';
  let route = '';
  for (const component of place.address_components) {
    const types = component.types || [];
    if (types.includes('street_number')) streetNumber = component.long_name;
    else if (types.includes('route')) route = component.long_name;
    else if (types.includes('subpremise')) parts.unit = component.long_name;
    else if (types.includes('locality')) parts.city = component.long_name;
    else if (!parts.city && (types.includes('sublocality') || types.includes('postal_town') || types.includes('administrative_area_level_3'))) {
      parts.city = component.long_name;
    } else if (types.includes('administrative_area_level_1')) parts.state = component.short_name;
    else if (types.includes('postal_code')) parts.zip = component.long_name;
  }
  parts.street = `${streetNumber} ${route}`.trim() || place.name || '';
  return parts;
}

// --- Google Maps key + imagery -------------------------------------------
// One browser key, from the environment. It must be referrer-restricted in
// Google Cloud to Argus domains and have Places API, Street View Static API,
// and Maps Static API enabled. No hardcoded keys in source (this repo is
// public; the two keys previously hardcoded here should be rotated).
export function googleMapsKey() {
  try {
    return import.meta.env?.VITE_GOOGLE_MAPS_API_KEY || '';
  } catch {
    return '';
  }
}

export function streetViewUrl(address) {
  const key = googleMapsKey();
  if (!key || !address) return null;
  return `https://maps.googleapis.com/maps/api/streetview?size=850x320&scale=2&location=${encodeURIComponent(address)}&fov=100&pitch=10&source=outdoor&key=${key}`;
}

export function satelliteUrl(address) {
  const key = googleMapsKey();
  if (!key || !address) return null;
  return `https://maps.googleapis.com/maps/api/staticmap?center=${encodeURIComponent(address)}&zoom=19&size=850x320&scale=2&maptype=satellite&key=${key}`;
}

export function googleMapsLink(address) {
  return address
    ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(address)}`
    : null;
}

// Load the Maps JS Places library once, on demand, with the env key.
// Resolves true when window.google.maps.places is usable, false otherwise
// (no key / blocked / offline) so callers can degrade to manual entry.
let placesPromise = null;
export function loadGooglePlaces() {
  if (typeof window === 'undefined') return Promise.resolve(false);
  if (window.google?.maps?.places) return Promise.resolve(true);
  if (placesPromise) return placesPromise;
  const key = googleMapsKey();
  if (!key) return Promise.resolve(false);
  placesPromise = new Promise((resolve) => {
    const script = document.createElement('script');
    script.src = `https://maps.googleapis.com/maps/api/js?key=${key}&libraries=places`;
    script.async = true;
    script.onload = () => resolve(!!window.google?.maps?.places);
    script.onerror = () => { placesPromise = null; resolve(false); };
    document.head.appendChild(script);
  });
  return placesPromise;
}
