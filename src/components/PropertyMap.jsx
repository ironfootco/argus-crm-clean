import React, { useEffect, useState } from 'react';
import { streetViewUrl, satelliteUrl, googleMapsLink } from '../lib/address';

// Street View / satellite header shared by JobDetail and CustomerDetail.
// Failure handling is React state per view (the old JobDetail onError wiped
// the container's innerHTML, which destroyed the Street/Sat toggle buttons
// and left a dead "Map View Unavailable" box with no way back). If Street
// View fails (no imagery, key/API problem) we auto-fall back to satellite;
// if both fail we show the address with an Open in Google Maps link.
export default function PropertyMap({ address, height = 280 }) {
  const [view, setView] = useState('street');
  const [failed, setFailed] = useState({ street: false, satellite: false });

  useEffect(() => {
    setView('street');
    setFailed({ street: false, satellite: false });
  }, [address]);

  if (!address) return null;

  const urls = { street: streetViewUrl(address), satellite: satelliteUrl(address) };
  const noKey = !urls.street && !urls.satellite;
  const activeUrl = urls[view];
  const showImage = activeUrl && !failed[view];

  const handleError = () => {
    setFailed((prev) => {
      const next = { ...prev, [view]: true };
      if (view === 'street' && !next.satellite && urls.satellite) {
        setView('satellite');
      }
      return next;
    });
  };

  const toggleBtn = (key, label) => (
    <button
      type="button"
      onClick={() => setView(key)}
      style={{
        background: view === key ? 'var(--primary)' : 'transparent',
        color: view === key ? 'var(--primary-text)' : '#fff',
        border: 'none', padding: '5px 10px', borderRadius: 6,
        fontSize: 12, fontWeight: 'bold', cursor: 'pointer',
      }}
    >
      {label}
    </button>
  );

  return (
    <div style={{
      marginBottom: 18, borderRadius: 10, overflow: 'hidden',
      border: '2px solid var(--border-color)', position: 'relative',
      height, background: 'var(--bg-card)',
    }}>
      {showImage ? (
        <img
          key={view}
          src={activeUrl}
          alt={view === 'street' ? 'Street view of property' : 'Satellite view of property'}
          style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
          onError={handleError}
        />
      ) : (
        <div style={{
          display: 'flex', height: '100%', flexDirection: 'column', gap: 8,
          alignItems: 'center', justifyContent: 'center', padding: 16,
          color: 'var(--text-muted)', fontSize: 13, textAlign: 'center',
        }}>
          <div style={{ fontWeight: 'bold' }}>
            {noKey ? 'Map preview not configured' : 'No map imagery for this address'}
          </div>
          <div>📍 {address}</div>
          <a
            href={googleMapsLink(address)}
            target="_blank"
            rel="noreferrer"
            style={{ color: 'var(--primary)', fontWeight: 'bold', textDecoration: 'none' }}
          >
            Open in Google Maps →
          </a>
        </div>
      )}
      {!noKey && (
        <div style={{
          position: 'absolute', top: 10, right: 10, display: 'flex', gap: 6,
          background: 'rgba(0,0,0,0.75)', padding: 4, borderRadius: 8,
        }}>
          {toggleBtn('street', '🏠 Street')}
          {toggleBtn('satellite', '🛰 Sat')}
        </div>
      )}
    </div>
  );
}
