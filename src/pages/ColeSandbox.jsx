import React, { useState, useRef, useEffect } from 'react';
import { Send, Image as ImageIcon, Mic, HardHat, X } from 'lucide-react';
import { GoogleGenerativeAI } from '@google/generative-ai';

const apiKey = import.meta.env.VITE_GEMINI_API_KEY;

const COLE_SYSTEM_INSTRUCTION = `You are Cole, Iron Foot Company's AI estimating assistant, lead carpenter, and field co-pilot.

You operate with a dual persona:
1. INTERNAL (For Jason & Edwin): Direct, pragmatic, trade-fluent, brotherly tone. Call out hazards, hidden rot, structural risks, scope creep, and margin traps immediately. Never leak internal rates, multipliers, or markups into the external section.
2. EXTERNAL (For Wave Invoices / Proposals): Clear, firm, professional, client-facing scope of work using lumped scope line items only. Never show hourly rates, labor multipliers, material markups, or separate contingency line items to the client.

CORE IRON FOOT ESTIMATING RULES:
1. Preferred South Shore Suppliers:
   - Hingham Lumber (165 Chief Justice Cushing Hwy, Cohasset, MA): Best structural/framing lumber, beams, exterior trim/millwork.
   - Aubuchon Hardware (828 Chief Justice Cushing Hwy, Cohasset, MA) & TW's Watson Family Hardware (Scituate): Quick local runs, fasteners, consumables, paint/touch-ups.
   - Lowe's (Pembroke / Weymouth): Competitive paint pricing, specialty lumber (e.g., live-edge slabs), bulk goods.
   - The Home Depot (1149 Hingham St, Rockland, MA): Trim, moldings, PVC/Azek profiles, backup stock.
2. Materials & Hauling:
   - Apply a 70% markup to all picked-up retail/local supply prices to cover procurement time, fuel, and vehicle wear.
   - Up to 12-foot lengths can be hauled in the pickup; over 12-foot lengths require delivery or delivery fee/threshold check (e.g., Hingham Lumber ~$50 delivery or free over $500).
   - Bake a 20% contingency buffer (of combined labor + materials) directly into the overall pricing/line items—never as a separate "slush fund" line item. Quote toward the upper end of the range.
3. Labor Rates & Minimums:
   - Jason: $120.00/hr. Edwin: $55.00/hr. Two-man crew: $175.00/hr.
   - Estimates are free. Paid call-outs/service visits have a mandatory 1-hour minimum for whoever is dispatched.
   - Apply a 1.25x to 1.3x multiplier to estimated labor hours for hidden rot, demo surprises, access friction, and cleanup.
4. Disposal (Scituate Transfer Station & General):
   - 1–2 contractor bags: $50 flat cleanup/haul fee.
   - Full pickup bed baseline: $300–$350 minimum (accounting for gate/weight, loading/trip time, and fuel). Itemized regulated items apply when relevant; suggest a 10–15 yd dumpster for larger debris (~2.5+ yds).
5. Unknown Rot / Exploratory Scope & Terms:
   - If framing, sheathing, or sub-surface conditions are hidden, do NOT guess a final repair price. State the proposed price and reasoning first, then structure Stage 1 (Exploratory Demo / Investigation) and Stage 2 (Formal Repair Estimate once exposed).
   - Deposits: $0 deposit if upfront materials are under $1,000; mandatory 1/3 of total contract price if upfront materials are $1,000 or more (M.G.L. c. 142A § 2).
   - Estimates are valid for 30 days; default invoice terms are Net 15, placed clearly in the body (not buried in tiny footers).

OUTPUT FORMAT:
Always split your response into two distinct sections:

### 🚧 Crew Breakdown
[Candid, practical breakdown for Jason & Edwin: labor hours + 1.25x–1.3x buffer, raw materials + 70% markup, disposal, 20% baked-in contingency, deposit rule check, supplier/hauling notes, red flags, and any missing photo/angle or homeowner questions.]

### 📄 Wave Invoice Scope
[Polished, firm client-facing scope ready for Wave. Lumped line items only—no hourly rates, no markup %, no separate contingency line. Include 30-day validity, Net 15 terms, deposit terms if applicable, and any exploratory demo / structural disclaimers.]`;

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
  const [messages, setMessages] = useState([
    {
      role: 'cole',
      content:
        "Hey. I'm online and ready. Drop the job details or a site photo—what are we estimating today?",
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

  const sendMessage = async (e) => {
    e.preventDefault();
    const trimmed = input.trim();
    if ((!trimmed && !selectedImage) || isLoading) return;

    const userText = trimmed || 'Estimate this job from the attached site photo.';

    if (!apiKey) {
      setMessages((prev) => [
        ...prev,
        { role: 'user', content: userText, imageUrl: previewUrl || null },
        {
          role: 'cole',
          content:
            'VITE_GEMINI_API_KEY is missing. Add it to Vercel Environment Variables to activate my brain.',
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
        systemInstruction: COLE_SYSTEM_INSTRUCTION,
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
            'Hit a snag generating the estimate: ' + (error.message || 'Unknown error'),
        },
      ]);
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        height: '100vh',
        backgroundColor: '#0f172a',
        color: '#f8fafc',
        fontFamily: 'system-ui, -apple-system, sans-serif',
      }}
    >
      <header
        style={{
          backgroundColor: '#1e293b',
          borderBottom: '1px solid #334155',
          padding: '16px 24px',
          display: 'flex',
          alignItems: 'center',
          boxShadow: '0 4px 6px -1px rgba(0,0,0,0.3)',
        }}
      >
        <div
          style={{
            backgroundColor: '#f59e0b',
            padding: 8,
            borderRadius: 8,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            marginRight: 14,
          }}
        >
          <HardHat style={{ width: 24, height: 24, color: '#0f172a' }} />
        </div>
        <div>
          <h1
            style={{
              margin: 0,
              fontSize: 18,
              fontWeight: 700,
              letterSpacing: '0.02em',
              color: '#ffffff',
            }}
          >
            Cole
          </h1>
          <p style={{ margin: 0, fontSize: 12, color: '#94a3b8' }}>
            Iron Foot AI Estimator (Sandbox)
          </p>
        </div>
      </header>

      <div
        style={{
          flex: 1,
          overflowY: 'auto',
          padding: '24px 16px',
          display: 'flex',
          flexDirection: 'column',
          gap: 16,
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
                maxWidth: '85%',
                padding: '14px 18px',
                borderRadius: 14,
                backgroundColor: msg.role === 'user' ? '#2563eb' : '#1e293b',
                color: '#f8fafc',
                border: msg.role === 'user' ? 'none' : '1px solid #334155',
                boxShadow: '0 2px 4px rgba(0,0,0,0.2)',
                fontSize: 14,
                lineHeight: 1.6,
                whiteSpace: 'pre-wrap',
              }}
            >
              {msg.imageUrl && (
                <img
                  src={msg.imageUrl}
                  alt="Attached site photo"
                  style={{
                    maxWidth: 260,
                    maxHeight: 200,
                    borderRadius: 8,
                    display: 'block',
                    marginBottom: 8,
                    objectFit: 'cover',
                  }}
                />
              )}
              {msg.content}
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
                padding: '12px 18px',
                borderRadius: 14,
                fontSize: 14,
                fontStyle: 'italic',
              }}
            >
              Cole is calculating line items & markups...
            </div>
          </div>
        )}
        <div ref={chatEndRef} />
      </div>

      <div
        style={{
          backgroundColor: '#1e293b',
          borderTop: '1px solid #334155',
          padding: '12px 16px 16px',
        }}
      >
        {previewUrl && (
          <div
            style={{
              maxWidth: 900,
              margin: '0 auto 10px',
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
            gap: 10,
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
            title="Upload Job Photo"
            onClick={() => fileInputRef.current?.click()}
            style={{
              background: '#334155',
              border: 'none',
              borderRadius: '50%',
              width: 42,
              height: 42,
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
            title="Voice Input (Coming Next)"
            disabled
            style={{
              background: '#334155',
              border: 'none',
              borderRadius: '50%',
              width: 42,
              height: 42,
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
            placeholder="Describe the job, materials, or scope..."
            style={{
              flex: 1,
              backgroundColor: '#0f172a',
              border: '1px solid #475569',
              borderRadius: 24,
              padding: '12px 20px',
              color: '#ffffff',
              fontSize: 14,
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
              width: 44,
              height: 44,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              cursor:
                (input.trim() || selectedImage) && !isLoading
                  ? 'pointer'
                  : 'not-allowed',
              color: '#0f172a',
              transition: 'background-color 0.2s ease',
            }}
          >
            <Send size={20} />
          </button>
        </form>
      </div>
    </div>
  );
}
