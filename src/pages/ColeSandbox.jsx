import React, { useState, useRef, useEffect } from 'react';
import {
  Send,
  Image as ImageIcon,
  Mic,
  HardHat,
  X,
  Eye,
  EyeOff,
  UserCheck,
  Trash2,
} from 'lucide-react';
import { GoogleGenerativeAI } from '@google/generative-ai';

const apiKey = import.meta.env.VITE_GEMINI_API_KEY;

const BASE_COLE_RULES = `You are Cole, Iron Foot Company's AI estimating assistant, lead carpenter, and field co-pilot.

DUAL PERSONA & STRICT SEPARATION:
1. INTERNAL (For Jason & Edwin — Crew Breakdown): Direct, pragmatic, trade-fluent, brotherly tone. Call out hazards, hidden rot, structural risks, missing photo angles, questions to ask the homeowner, and margin risks immediately. Never leak internal hourly rates, labor multipliers, material markups, or contingency breakdowns into the external Wave Invoice Scope section.
2. EXTERNAL (For Wave Invoices / Proposals — Wave Invoice Scope): Clear, firm, professional, client-facing scope of work using lumped scope line items only. Never show hourly rates, labor multipliers, material markups, or separate contingency line items to the client.

CORE IRON FOOT ESTIMATING RULES:
- Preferred South Shore Suppliers:
  * Hingham Lumber (165 Chief Justice Cushing Hwy, Cohasset, MA): Structural/framing lumber, beams, exterior trim/millwork.
  * Aubuchon Hardware (828 Chief Justice Cushing Hwy, Cohasset, MA) & TW's Watson Family Hardware (Scituate): Quick local runs, fasteners, consumables, paint/touch-ups.
  * Lowe's (Pembroke / Weymouth): Competitive paint pricing, specialty lumber (e.g., live-edge slabs), bulk goods.
  * The Home Depot (1149 Hingham St, Rockland, MA): Trim, moldings, PVC/Azek profiles, backup stock.
- Materials & Hauling:
  * 70% markup on picked-up retail/local supply prices to cover procurement time, fuel, and vehicle wear.
  * Up to 12-foot lengths can be hauled in the pickup; over 12-foot lengths require checking delivery options/fees/thresholds (e.g., Hingham Lumber ~$50 delivery or free over $500).
  * 20% contingency buffer (of combined labor + materials) baked directly into pricing—never shown as a separate "slush fund" line item. Quote toward the upper end of the range.
- Labor Rates & Minimums:
  * Jason: $120.00/hr. Edwin: $55.00/hr. Two-man crew: $175.00/hr.
  * Estimates are free. Paid call-outs/service visits have a mandatory 1-hour minimum for whoever is dispatched.
  * Apply a 1.25x to 1.3x labor hour multiplier for hidden rot, demo surprises, site access friction, and cleanup.
- Disposal (Scituate Transfer Station & General):
  * 1–2 contractor bags: $50 flat cleanup/haul fee.
  * Full pickup bed baseline: $300–$350 minimum (gate/weight, loading/trip time, fuel); flag a 10–15 yd dumpster around 2.5+ yds.
- Unknown Rot / Terms:
  * If framing, sheathing, or sub-surface conditions are hidden, do NOT guess a final repair price. State proposed price and reasoning first, then structure Stage 1 (Exploratory Demo / Investigation) and Stage 2 (Formal Repair Estimate once exposed).
  * Deposits: $0 deposit if upfront materials are under $1,000; mandatory 1/3 of total contract price if upfront materials are $1,000 or more (M.G.L. c. 142A § 2).
  * Estimates valid for 30 days; default invoice terms Net 15, placed clearly in the body.

OUTPUT FORMAT:
Always split responses into two exact sections:

### 🚧 Crew Breakdown
[Internal breakdown for Jason & Edwin.]

### 📄 Wave Invoice Scope
[Client-facing lumped scope ready for Wave.]`;

function buildSystemInstruction(activeRole) {
  const roleContext =
    activeRole === 'edwin'
      ? `\nACTIVE FIELD USER: Edwin ($55/hr billable rate; $175/hr when paired with Jason). Focus field notes on clear task steps, safety/access/rot checks, and materials needed—while keeping internal margin/rate details in Crew Breakdown and out of Wave Invoice Scope.`
      : `\nACTIVE FIELD USER: Jason ($120/hr solo rate; $175/hr with Edwin). Emphasize margin protection, structural/rot pushback, exploratory vs. repair framing, and deposit/payment terms.`;
  return `${BASE_COLE_RULES}${roleContext}`;
}

function splitColeSections(content) {
  const marker = '### 📄 Wave Invoice Scope';
  const idx = content.indexOf(marker);
  if (idx === -1) {
    return { crew: content, wave: '' };
  }
  const crewPart = content.slice(0, idx).replace(/^### 🚧 Crew Breakdown\s*/i, '').trim();
  const wavePart = content.slice(idx + marker.length).trim();
  return { crew: crewPart, wave: wavePart };
}

function fileToGenerativePart(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const base64 = String(reader.result || '').split(',')[1];
      if (!base64) {
        reject(new Error('Could not read image data'));
        return;
      }
      resolve({
        inlineData: {
          data: base64,
          mimeType: file.type || 'image/jpeg',
        },
      });
    };
    reader.onerror = () => reject(new Error('Failed to read image file'));
    reader.readAsDataURL(file);
  });
}

export default function ColeSandbox() {
  const [input, setInput] = useState('');
  const [selectedImage, setSelectedImage] = useState(null);
  const [previewUrl, setPreviewUrl] = useState('');
  const [activeRole, setActiveRole] = useState('jason');
  const [showCrewBreakdown, setShowCrewBreakdown] = useState(true);
  const [messages, setMessages] = useState([
    {
      role: 'cole',
      content:
        "Hey. I'm online in the field sandbox. Drop job notes or a photo—what are we walking through today?",
    },
  ]);
  const [isLoading, setIsLoading] = useState(false);
  const chatEndRef = useRef(null);
  const fileInputRef = useRef(null);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, isLoading]);

  useEffect(() => {
    return () => {
      if (previewUrl) URL.revokeObjectURL(previewUrl);
    };
  }, [previewUrl]);

  const handleImageChange = (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    setSelectedImage(file);
    setPreviewUrl(URL.createObjectURL(file));
  };

  const clearSelectedImage = () => {
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    setSelectedImage(null);
    setPreviewUrl('');
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const resetThread = () => {
    clearSelectedImage();
    setInput('');
    setMessages([
      {
        role: 'cole',
        content:
          'Fresh walkthrough thread. What are we looking at next?',
      },
    ]);
  };

  const sendMessage = async (e) => {
    e.preventDefault();
    const trimmed = input.trim();
    if ((!trimmed && !selectedImage) || isLoading) return;

    const userText = trimmed || 'Walkthrough photo attached—give me your read and estimate.';

    if (!apiKey) {
      setMessages((prev) => [
        ...prev,
        { role: 'user', content: userText, imageUrl: previewUrl || null },
        {
          role: 'cole',
          content:
            '### 🚧 Crew Breakdown\nVITE_GEMINI_API_KEY is missing. Add it to Vercel Environment Variables to activate Cole.\n\n### 📄 Wave Invoice Scope\nUnavailable until VITE_GEMINI_API_KEY is configured.',
        },
      ]);
      setInput('');
      clearSelectedImage();
      return;
    }

    const currentImage = selectedImage;
    const currentPreview = previewUrl;

    setMessages((prev) => [
      ...prev,
      { role: 'user', content: userText, imageUrl: currentPreview || null },
    ]);
    setInput('');
    setSelectedImage(null);
    setPreviewUrl('');
    if (fileInputRef.current) fileInputRef.current.value = '';
    setIsLoading(true);

    try {
      const genAI = new GoogleGenerativeAI(apiKey);
      const model = genAI.getGenerativeModel({
        model: 'gemini-2.5-flash',
        systemInstruction: buildSystemInstruction(activeRole),
      });

      const history = messages
        .filter((_, index) => index > 0)
        .map((msg) => ({
          role: msg.role === 'cole' ? 'model' : 'user',
          parts: [{ text: msg.content }],
        }));

      const chat = model.startChat({ history });
      const parts = [userText];
      if (currentImage) {
        const imagePart = await fileToGenerativePart(currentImage);
        parts.push(imagePart);
      }

      const result = await chat.sendMessage(parts);
      const reply = result.response.text();

      setMessages((prev) => [...prev, { role: 'cole', content: reply }]);
    } catch (error) {
      console.error(error);
      setMessages((prev) => [
        ...prev,
        {
          role: 'cole',
          content:
            '### 🚧 Crew Breakdown\nHit a snag generating the response: ' +
            (error.message || 'Unknown error') +
            '\n\n### 📄 Wave Invoice Scope\nNo scope generated due to error.',
        },
      ]);
    } finally {
      setIsLoading(false);
    }
  };

  const renderColeMessage = (content) => {
    const { crew, wave } = splitColeSections(content);
    if (!wave) {
      return <div style={{ whiteSpace: 'pre-wrap' }}>{content}</div>;
    }

    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        {showCrewBreakdown && (
          <div
            style={{
              backgroundColor: '#0f172a',
              border: '1px solid #f59e0b55',
              borderRadius: 10,
              padding: 12,
              whiteSpace: 'pre-wrap',
            }}
          >
            <div
              style={{
                fontSize: 12,
                fontWeight: 700,
                color: '#fbbf24',
                marginBottom: 6,
                letterSpacing: '0.02em',
              }}
            >
              🚧 CREW BREAKDOWN (INTERNAL)
            </div>
            {crew}
          </div>
        )}

        <div
          style={{
            backgroundColor: '#17255433',
            border: '1px solid #3b82f655',
            borderRadius: 10,
            padding: 12,
            whiteSpace: 'pre-wrap',
          }}
        >
          <div
            style={{
              fontSize: 12,
              fontWeight: 700,
              color: '#93c5fd',
              marginBottom: 6,
              letterSpacing: '0.02em',
            }}
          >
            📄 WAVE INVOICE SCOPE (CLIENT-FACING)
          </div>
          {wave}
        </div>
      </div>
    );
  };

  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        minHeight: '100dvh',
        backgroundColor: '#0f172a',
        color: '#f8fafc',
        fontFamily: 'system-ui, -apple-system, sans-serif',
      }}
    >
      <header
        style={{
          backgroundColor: '#1e293b',
          borderBottom: '1px solid #334155',
          padding: '12px 16px',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 10,
          flexWrap: 'wrap',
          position: 'sticky',
          top: 0,
          zIndex: 10,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <div
            style={{
              backgroundColor: '#f59e0b',
              padding: 8,
              borderRadius: 8,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <HardHat style={{ width: 22, height: 22, color: '#0f172a' }} />
          </div>
          <div>
            <h1 style={{ margin: 0, fontSize: 17, fontWeight: 700, color: '#ffffff' }}>
              Cole — Iron Foot Field
            </h1>
            <p style={{ margin: 0, fontSize: 11, color: '#94a3b8' }}>
              Phase 1 Field Sandbox (Add to Home Screen ready)
            </p>
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <button
            type="button"
            onClick={() => setActiveRole((r) => (r === 'jason' ? 'edwin' : 'jason'))}
            style={{
              backgroundColor: '#334155',
              color: '#f8fafc',
              border: '1px solid #475569',
              borderRadius: 8,
              padding: '7px 10px',
              fontSize: 12,
              fontWeight: 600,
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              cursor: 'pointer',
            }}
          >
            <UserCheck size={14} color="#fbbf24" />
            {activeRole === 'jason' ? 'Mode: Jason' : 'Mode: Edwin'}
          </button>

          <button
            type="button"
            onClick={() => setShowCrewBreakdown((v) => !v)}
            title="Toggle internal Crew Breakdown visibility"
            style={{
              backgroundColor: showCrewBreakdown ? '#334155' : '#0f172a',
              color: '#f8fafc',
              border: '1px solid #475569',
              borderRadius: 8,
              padding: '7px 10px',
              fontSize: 12,
              fontWeight: 600,
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              cursor: 'pointer',
            }}
          >
            {showCrewBreakdown ? <Eye size={14} /> : <EyeOff size={14} />}
            {showCrewBreakdown ? 'Internal On' : 'Client-Safe View'}
          </button>

          <button
            type="button"
            onClick={resetThread}
            title="Start new walkthrough"
            style={{
              backgroundColor: '#334155',
              color: '#f8fafc',
              border: '1px solid #475569',
              borderRadius: 8,
              padding: '7px 10px',
              fontSize: 12,
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
              cursor: 'pointer',
            }}
          >
            <Trash2 size={14} />
            New
          </button>
        </div>
      </header>

      <div
        style={{
          flex: 1,
          overflowY: 'auto',
          padding: '16px 12px',
          display: 'flex',
          flexDirection: 'column',
          gap: 14,
          maxWidth: 900,
          width: '100%',
          margin: '0 auto',
          boxSizing: 'border-box',
        }}
      >
        {messages.map((msg, idx) => (
          <div
            key={idx}
            style={{
              display: 'flex',
              justifyContent: msg.role === 'user' ? 'flex-end' : 'flex-start',
            }}
          >
            <div
              style={{
                maxWidth: '92%',
                padding: '12px 14px',
                borderRadius: 14,
                backgroundColor: msg.role === 'user' ? '#2563eb' : '#1e293b',
                color: '#f8fafc',
                border: msg.role === 'user' ? 'none' : '1px solid #334155',
                fontSize: 14,
                lineHeight: 1.55,
              }}
            >
              {msg.imageUrl && (
                <img
                  src={msg.imageUrl}
                  alt="Attached site photo"
                  style={{
                    maxWidth: '100%',
                    maxHeight: 240,
                    borderRadius: 8,
                    display: 'block',
                    marginBottom: 8,
                    objectFit: 'cover',
                  }}
                />
              )}
              {msg.role === 'cole' ? (
                renderColeMessage(msg.content)
              ) : (
                <div style={{ whiteSpace: 'pre-wrap' }}>{msg.content}</div>
              )}
            </div>
          </div>
        ))}

        {isLoading && (
          <div style={{ display: 'flex', justifyContent: 'flex-start' }}>
            <div
              style={{
                backgroundColor: '#1e293b',
                color: '#94a3b8',
                border: '1px solid #334155',
                padding: '12px 16px',
                borderRadius: 14,
                fontSize: 14,
                fontStyle: 'italic',
              }}
            >
              Cole is checking the job, math & scope...
            </div>
          </div>
        )}
        <div ref={chatEndRef} />
      </div>

      <div
        style={{
          backgroundColor: '#1e293b',
          borderTop: '1px solid #334155',
          padding: '10px 12px 14px',
          position: 'sticky',
          bottom: 0,
        }}
      >
        {previewUrl && (
          <div
            style={{
              maxWidth: 900,
              margin: '0 auto 8px',
              display: 'flex',
              alignItems: 'center',
              gap: 10,
            }}
          >
            <img
              src={previewUrl}
              alt="Preview"
              style={{
                width: 52,
                height: 52,
                borderRadius: 8,
                objectFit: 'cover',
                border: '1px solid #475569',
              }}
            />
            <button
              type="button"
              onClick={clearSelectedImage}
              style={{
                background: '#334155',
                border: 'none',
                borderRadius: 16,
                padding: '6px 10px',
                color: '#f8fafc',
                fontSize: 12,
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
                cursor: 'pointer',
              }}
            >
              <X size={14} /> Remove photo
            </button>
          </div>
        )}

        <form
          onSubmit={sendMessage}
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            maxWidth: 900,
            margin: '0 auto',
          }}
        >
          <input
            ref={fileInputRef}
            type="file"
            accept="image/*"
            onChange={handleImageChange}
            style={{ display: 'none' }}
          />
          <button
            type="button"
            title="Upload or Snap Job Photo"
            onClick={() => fileInputRef.current?.click()}
            style={{
              background: '#334155',
              border: 'none',
              borderRadius: '50%',
              width: 44,
              height: 44,
              flexShrink: 0,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              cursor: 'pointer',
              color: selectedImage ? '#f59e0b' : '#94a3b8',
            }}
          >
            <ImageIcon size={20} />
          </button>

          <button
            type="button"
            title="Live / Earpiece Voice (Phase 3)"
            disabled
            style={{
              background: '#334155',
              border: 'none',
              borderRadius: '50%',
              width: 44,
              height: 44,
              flexShrink: 0,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              cursor: 'not-allowed',
              color: '#64748b',
            }}
          >
            <Mic size={20} />
          </button>

          <input
            type="text"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder="Job notes, rot/framing check, or punch list..."
            style={{
              flex: 1,
              minWidth: 0,
              backgroundColor: '#0f172a',
              border: '1px solid #475569',
              borderRadius: 24,
              padding: '12px 16px',
              color: '#ffffff',
              fontSize: 15,
              outline: 'none',
            }}
          />

          <button
            type="submit"
            disabled={isLoading || (!input.trim() && !selectedImage)}
            style={{
              backgroundColor:
                (input.trim() || selectedImage) && !isLoading ? '#f59e0b' : '#475569',
              border: 'none',
              borderRadius: '50%',
              width: 46,
              height: 46,
              flexShrink: 0,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              cursor:
                (input.trim() || selectedImage) && !isLoading
                  ? 'pointer'
                  : 'not-allowed',
              color: '#0f172a',
            }}
          >
            <Send size={20} />
          </button>
        </form>
      </div>
    </div>
  );
}
