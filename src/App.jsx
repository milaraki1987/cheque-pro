import { useState, useRef, useCallback } from "react";
import { createWorker } from "tesseract.js";

const G = {
  bg: "#0D0F14", surface: "#161923", card: "#1E2433", border: "#2A3247",
  accent: "#4FFFB0", accentDim: "#1a4d3a", accentText: "#00cc88",
  warn: "#FFB347", warnDim: "#3d2a0f", danger: "#FF5A7E", dangerDim: "#3d0f1e",
  text: "#E8EDF5", textMuted: "#7A8599", textDim: "#4A5568",
};

const css = `
  @import url('https://fonts.googleapis.com/css2?family=DM+Mono:wght@400;500&family=Syne:wght@400;600;700;800&family=DM+Sans:wght@300;400;500&display=swap');
  *, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }
  html, body, #root { height: 100%; }
  body { background: ${G.bg}; color: ${G.text}; font-family: 'DM Sans', sans-serif; -webkit-font-smoothing: antialiased; }
  ::-webkit-scrollbar { width: 4px; }
  ::-webkit-scrollbar-track { background: ${G.bg}; }
  ::-webkit-scrollbar-thumb { background: ${G.border}; border-radius: 2px; }
  input, textarea, select { font-family: 'DM Sans', sans-serif; outline: none; border: none; }
  button { cursor: pointer; font-family: 'DM Sans', sans-serif; }
  .mono { font-family: 'DM Mono', monospace; }
  .syne { font-family: 'Syne', sans-serif; }
  @keyframes fadeIn { from { opacity:0; transform: translateY(8px); } to { opacity:1; transform:translateY(0); } }
  @keyframes pulse { 0%,100% { opacity:1; } 50% { opacity:.3; } }
  @keyframes scanLine { 0% { top: 0; } 100% { top: 100%; } }
  @keyframes spin { to { transform: rotate(360deg); } }
  .fade-in { animation: fadeIn .35s ease both; }
  .scanning-line { position: absolute; left: 0; right: 0; height: 2px; background: linear-gradient(90deg, transparent, ${G.accent}, transparent); animation: scanLine 1.8s linear infinite; box-shadow: 0 0 12px ${G.accent}; }
  .spinner { width: 20px; height: 20px; border: 2px solid ${G.border}; border-top-color: ${G.accent}; border-radius: 50%; animation: spin .7s linear infinite; }
`;

function formatAmount(str) {
  const n = parseFloat(str);
  if (isNaN(n)) return str;
  return new Intl.NumberFormat("fr-FR", { style: "currency", currency: "MAD" }).format(n);
}
function daysUntil(dateStr) {
  if (!dateStr) return null;
  const today = new Date(); today.setHours(0,0,0,0);
  const d = new Date(dateStr); d.setHours(0,0,0,0);
  return Math.ceil((d - today) / 86400000);
}
function statusColor(days) {
  if (days === null) return G.textMuted;
  if (days < 0) return G.danger;
  if (days <= 3) return G.danger;
  if (days <= 7) return G.warn;
  return G.accent;
}
function statusLabel(days) {
  if (days === null) return "—";
  if (days < 0) return `Expiré (${Math.abs(days)}j)`;
  if (days === 0) return "Aujourd'hui !";
  if (days === 1) return "Demain !";
  return `Dans ${days} jours`;
}
function genId() { return Math.random().toString(36).slice(2, 10); }
function todayStr() { return new Date().toISOString().slice(0, 10); }

// ─── IMAGE PREPROCESSING ──────────────────────────────────────────────────────
function preprocessImage(src) {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      const canvas = document.createElement("canvas");
      canvas.width = img.width * 2;
      canvas.height = img.height * 2;
      const ctx = canvas.getContext("2d");
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
      const data = imageData.data;
      for (let i = 0; i < data.length; i += 4) {
        const lum = 0.299 * data[i] + 0.587 * data[i+1] + 0.114 * data[i+2];
        const val = lum < 145 ? 0 : 255;
        data[i] = data[i+1] = data[i+2] = val;
      }
      ctx.putImageData(imageData, 0, 0);
      resolve(canvas.toDataURL("image/png"));
    };
    img.src = src;
  });
}

// ─── OCR PARSER ───────────────────────────────────────────────────────────────
function parseChequeText(rawText) {
  const text = rawText.toUpperCase();
  const result = {};

  // Montant
  const amountPatterns = [
    /#\s*([\d\s.,]+?)\s*#/g,
    /DH\s+#?\s*([\d\s.,]+)/i,
    /\b([\d]{1,3}(?:[.\s][\d]{3})*(?:[.,][\d]{2})?)\s*(?:DH|MAD)/i,
    /\b([\d]{3,}[.,][\d]{2})\b/,
  ];
  for (const pat of amountPatterns) {
    const m = rawText.match(pat);
    if (m) {
      let raw = (m[1] || m[0]).trim();
      raw = raw.replace(/\s/g, "").replace(/\.(?=\d{3})/g, "").replace(",", ".");
      const n = parseFloat(raw);
      if (!isNaN(n) && n > 10 && n < 10000000) { result.montant = n.toFixed(2); break; }
    }
  }

  // Montant en lettres
  const lettresPatterns = [
    /(?:PAYEZ\s+CONTRE\s+CE\s+CH[EÈ]QUE\s*:?\s*)([^\n#]{10,100})/i,
    /#\s*([A-ZÀ-Ÿa-zà-ÿ][^\n#]{10,100}(?:Dhs?|Dirhams?|Euros?))[^#]*#/i,
    /([A-ZÀ-Ÿa-zà-ÿ][a-zà-ÿA-ZÀ-Ÿ\s]+(?:Dhs?|Dirhams?|Euros?))/i,
  ];
  for (const pat of lettresPatterns) {
    const m = rawText.match(pat);
    if (m && m[1]) { result.montant_lettres = m[1].replace(/#/g,"").trim().slice(0,120); break; }
  }

  // Banque
  const banques = [
    ["SOCIETE GENERALE","Société Générale Maroc"],["SOCIÉTÉ GÉNÉRALE","Société Générale Maroc"],
    ["ATTIJARIWAFA","Attijariwafa Bank"],["CIH BANK","CIH Bank"],["CIH","CIH Bank"],
    ["BMCE","BMCE Bank of Africa"],["BANK OF AFRICA","BMCE Bank of Africa"],
    ["BMCI","BMCI"],["BANQUE POPULAIRE","Banque Populaire"],
    ["CREDIT AGRICOLE","Crédit Agricole du Maroc"],["CRÉDIT AGRICOLE","Crédit Agricole du Maroc"],
    ["AL BARID","Al Barid Bank"],["CREDIT DU MAROC","Crédit du Maroc"],
    ["CFG","CFG Bank"],["BNP","BNP Paribas"],
  ];
  for (const [k, v] of banques) {
    if (text.includes(k)) { result.banque = v; break; }
  }

  // Dates
  const dateRe = [
    /(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})/g,
    /(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/g,
  ];
  const dates = [];
  for (const pat of dateRe) {
    let m;
    while ((m = pat.exec(rawText)) !== null) {
      let y, mo, d;
      if (m[3] && m[3].length === 4) { d=parseInt(m[1]); mo=parseInt(m[2]); y=parseInt(m[3]); }
      else { y=parseInt(m[1]); mo=parseInt(m[2]); d=parseInt(m[3]); }
      if (y>=2000 && y<=2040 && mo>=1 && mo<=12 && d>=1 && d<=31) {
        const iso = `${y}-${String(mo).padStart(2,"0")}-${String(d).padStart(2,"0")}`;
        if (!dates.includes(iso)) dates.push(iso);
      }
    }
    pat.lastIndex = 0;
  }
  if (dates.length > 0) {
    dates.sort();
    result.date_emission = dates[0];
    if (dates.length > 1) result.echeance = dates[dates.length-1];
  }

  // Bénéficiaire
  const benefM = rawText.match(/(?:A\s+L['']ORDRE\s+DE|À\s+L['']ORDRE\s+DE)[:\s#]+([^#\n]{3,50})/i);
  if (benefM && benefM[1].trim().length > 2) result.beneficiaire = benefM[1].replace(/#/g,"").trim();

  // Émetteur (adresse Payable à)
  const payM = rawText.match(/PAYABLE\s+[AÀ]\s*\n([^\n]{5,50})/i);
  if (payM) result.emetteur = payM[1].trim();
  else {
    const rocheM = rawText.match(/(G\.?\s*ROCHES?\s+NOIRES?[^\n]*)/i);
    if (rocheM) result.emetteur = rocheM[1].trim();
  }

  // Ville
  const villeM = rawText.match(/(?:EMIS?\s*[AÀ]|FAIT\s*[AÀ])\s+([A-ZÀ-Ÿa-zà-ÿ][a-zà-ÿA-ZÀ-Ÿ\s-]{2,25})/i);
  if (villeM) result.ville = villeM[1].trim();
  else {
    const villes = ["CASABLANCA","RABAT","FES","MARRAKECH","TANGER","AGADIR","MEKNES","OUJDA"];
    for (const v of villes) { if (text.includes(v)) { result.ville = v.charAt(0)+v.slice(1).toLowerCase(); break; } }
  }

  // Téléphone
  const telM = rawText.match(/(?:Tel|Tél|TEL)[:\s]*([\d\s.+-]{8,15})/i);
  if (telM) result.telephone = telM[1].trim();

  // N° chèque
  const serieM = rawText.match(/(?:SERIE|S[EÉ]RIE)\s+(\w+)\s+N[°o]?\s*(\w+)/i);
  if (serieM) result.numero_cheque = `${serieM[1]}-${serieM[2]}`;
  else {
    const numM = rawText.match(/N[°o]?\s*[:\s]*([\d]{4,12})/i);
    if (numM) result.numero_cheque = numM[1];
  }

  // IBAN
  const ibanM = rawText.match(/[A-Z]{2}\d{2}[\s\d]{10,30}/);
  if (ibanM) result.iban = ibanM[0].replace(/\s/g,"");

  // Signature
  result.signature_presente = /SIGNATURE|SIGN\b/i.test(rawText);

  result.raw_text = rawText.slice(0, 800);
  return result;
}

// ─── STORAGE ──────────────────────────────────────────────────────────────────
function useLocalStorage(key, init) {
  const [val, setVal] = useState(() => {
    try { const s = localStorage.getItem(key); return s ? JSON.parse(s) : (typeof init === "function" ? init() : init); }
    catch { return typeof init === "function" ? init() : init; }
  });
  const save = useCallback((v) => {
    setVal(v);
    try { localStorage.setItem(key, JSON.stringify(v)); } catch {}
  }, [key]);
  return [val, save];
}

// ─── NOTIFICATIONS ────────────────────────────────────────────────────────────
function fireNotification(cheque) {
  if (!("Notification" in window) || Notification.permission !== "granted") return;
  const days = daysUntil(cheque.echeance);
  if (days !== null && days >= 0 && days <= 3) {
    new Notification("🏦 Chèque à présenter", {
      body: `${cheque.montant ? formatAmount(cheque.montant) : "?"} de ${cheque.emetteur || "?"} — ${statusLabel(days)}`,
    });
  }
}

// ─── UI ───────────────────────────────────────────────────────────────────────
function Tag({ color, bg, children }) {
  return <span style={{ display:"inline-flex", alignItems:"center", gap:4, padding:"2px 10px", borderRadius:100, background:bg, color, fontSize:11, fontWeight:600, letterSpacing:".04em", fontFamily:"'DM Mono',monospace" }}>{children}</span>;
}

function Btn({ onClick, variant="primary", children, disabled, small, icon }) {
  const styles = { primary:{bg:G.accent,color:G.bg,hov:"#6dffc5"}, secondary:{bg:G.card,color:G.text,hov:G.border}, ghost:{bg:"transparent",color:G.textMuted,hov:G.card}, danger:{bg:G.dangerDim,color:G.danger,hov:"#5a1230"}, warn:{bg:G.warnDim,color:G.warn,hov:"#5a3a1a"} };
  const s = styles[variant];
  return (
    <button onClick={onClick} disabled={disabled}
      style={{ display:"inline-flex", alignItems:"center", gap:6, padding:small?"6px 14px":"10px 20px", borderRadius:10, border:"none", background:s.bg, color:s.color, fontSize:small?12:14, fontWeight:600, cursor:disabled?"not-allowed":"pointer", opacity:disabled?.5:1, transition:"all .15s", fontFamily:"'Syne',sans-serif", letterSpacing:".02em", whiteSpace:"nowrap" }}
      onMouseEnter={e=>!disabled&&(e.currentTarget.style.background=s.hov)}
      onMouseLeave={e=>!disabled&&(e.currentTarget.style.background=s.bg)}
    >{icon&&<span style={{fontSize:small?13:15}}>{icon}</span>}{children}</button>
  );
}

function Field({ label, value, onChange, type="text", mono, placeholder, readOnly }) {
  return (
    <div style={{ display:"flex", flexDirection:"column", gap:5 }}>
      <label style={{ fontSize:11, color:G.textMuted, fontWeight:600, letterSpacing:".06em", textTransform:"uppercase" }}>{label}</label>
      <input type={type} value={value||""} onChange={e=>onChange&&onChange(e.target.value)} placeholder={placeholder||"—"} readOnly={readOnly}
        style={{ background:readOnly?"transparent":G.bg, border:`1px solid ${G.border}`, borderRadius:8, padding:"9px 12px", color:readOnly?G.textMuted:G.text, fontSize:13, fontFamily:mono?"'DM Mono',monospace":"'DM Sans',sans-serif", width:"100%", transition:"border-color .15s" }}
        onFocus={e=>!readOnly&&(e.target.style.borderColor=G.accent)}
        onBlur={e=>(e.target.style.borderColor=G.border)}
      />
    </div>
  );
}

// ─── SCAN VIEW ────────────────────────────────────────────────────────────────
function ScanView({ onAdd }) {
  const [stage, setStage] = useState("idle");
  const [preview, setPreview] = useState(null);
  const [processedPreview, setProcessedPreview] = useState(null);
  const [progress, setProgress] = useState(0);
  const [progressMsg, setProgressMsg] = useState("");
  const [result, setResult] = useState({});
  const [error, setError] = useState(null);
  const [showProcessed, setShowProcessed] = useState(false);
  const fileRef = useRef();

  const handleFile = (file) => {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (e) => setPreview(e.target.result);
    reader.readAsDataURL(file);
  };

  const doScan = async () => {
    setStage("scanning");
    setError(null);
    setProgress(0);
    try {
      // Prétraitement image
      setProgressMsg("Prétraitement de l'image…");
      const processed = await preprocessImage(preview);
      setProcessedPreview(processed);

      // OCR
      const worker = await createWorker("fra+eng", 1, {
        logger: m => {
          if (m.status === "recognizing text") {
            setProgress(Math.round(m.progress * 100));
            setProgressMsg("Reconnaissance du texte…");
          } else {
            setProgressMsg(m.status);
          }
        },
      });
      const { data: { text } } = await worker.recognize(processed);
      await worker.terminate();
      const parsed = parseChequeText(text);
      setResult(parsed);
      setStage("result");
    } catch (e) {
      setError("Erreur OCR : " + e.message);
      setStage("idle");
    }
  };

  const doSave = () => { onAdd({ id:genId(), createdAt:todayStr(), imagePreview:preview, ...result }); setStage("idle"); setPreview(null); setResult({}); };
  const openManual = () => { setResult({}); setStage("manual"); };
  const saveManual = () => { onAdd({ id:genId(), createdAt:todayStr(), ...result }); setStage("idle"); setResult({}); };

  return (
    <div className="fade-in" style={{ maxWidth:640, margin:"0 auto", paddingBottom:40 }}>
      <div style={{ marginBottom:28 }}>
        <h1 className="syne" style={{ fontSize:28, fontWeight:800, letterSpacing:"-.02em", marginBottom:6 }}>Nouveau chèque</h1>
        <p style={{ color:G.textMuted, fontSize:14 }}>OCR local — aucune donnée envoyée sur internet.</p>
      </div>

      {stage !== "manual" && (
        <>
          <div
            onClick={()=>fileRef.current.click()}
            onDragOver={e=>e.preventDefault()}
            onDrop={e=>{e.preventDefault();handleFile(e.dataTransfer.files[0]);}}
            style={{ position:"relative", overflow:"hidden", border:`2px dashed ${preview?G.accentText:G.border}`, borderRadius:16, minHeight:200, display:"flex", flexDirection:"column", alignItems:"center", justifyContent:"center", cursor:"pointer", background:preview?"transparent":G.surface, transition:"all .2s", marginBottom:16 }}
          >
            {stage==="scanning"&&<div className="scanning-line"/>}
            {preview
              ? <img src={showProcessed && processedPreview ? processedPreview : preview} alt="chèque" style={{ width:"100%", borderRadius:14, display:"block", opacity:stage==="scanning"?.6:1 }}/>
              : <div style={{ textAlign:"center", padding:32 }}>
                  <div style={{ fontSize:48, marginBottom:12 }}>📄</div>
                  <p className="syne" style={{ fontSize:15, fontWeight:600, marginBottom:4 }}>Glissez une image ici</p>
                  <p style={{ color:G.textMuted, fontSize:13 }}>ou cliquez pour choisir (JPG, PNG)</p>
                </div>
            }
            {stage==="scanning"&&(
              <div style={{ position:"absolute", inset:0, display:"flex", flexDirection:"column", alignItems:"center", justifyContent:"center", background:"rgba(13,15,20,.85)", gap:14 }}>
                <div className="spinner"/>
                <div style={{ textAlign:"center" }}>
                  <div className="mono" style={{ color:G.accent, fontSize:13, animation:"pulse 1s infinite" }}>ANALYSE EN COURS…</div>
                  <div style={{ color:G.textMuted, fontSize:11, marginTop:4 }}>{progressMsg}</div>
                  <div style={{ marginTop:10, width:180, height:4, background:G.border, borderRadius:2 }}>
                    <div style={{ width:`${progress}%`, height:"100%", background:G.accent, borderRadius:2, transition:"width .3s" }}/>
                  </div>
                  <div style={{ color:G.textDim, fontSize:11, marginTop:4 }}>{progress}%</div>
                </div>
              </div>
            )}
          </div>
          <input ref={fileRef} type="file" accept="image/*" style={{ display:"none" }} onChange={e=>handleFile(e.target.files[0])}/>

          {processedPreview && stage==="result" && (
            <div style={{ marginBottom:12 }}>
              <button onClick={()=>setShowProcessed(s=>!s)} style={{ background:"none", border:"none", color:G.textMuted, fontSize:12, cursor:"pointer", textDecoration:"underline" }}>
                {showProcessed ? "Voir image originale" : "Voir image traitée (OCR)"}
              </button>
            </div>
          )}

          {error&&<p style={{ color:G.danger, fontSize:13, marginBottom:12 }}>⚠ {error}</p>}
          <div style={{ display:"flex", gap:10, flexWrap:"wrap" }}>
            {preview&&stage!=="scanning"&&stage!=="result"&&<Btn onClick={doScan} icon="✦">Analyser (OCR local)</Btn>}
            <Btn onClick={openManual} variant="secondary" icon="✎">Saisie manuelle</Btn>
          </div>
        </>
      )}

      {stage==="result"&&(
        <div className="fade-in" style={{ marginTop:24 }}>
          <div style={{ background:G.surface, border:`1px solid ${G.border}`, borderRadius:16, padding:24, marginBottom:16 }}>
            <div style={{ display:"flex", alignItems:"center", justifyContent:"space-between", marginBottom:20 }}>
              <h2 className="syne" style={{ fontSize:16, fontWeight:700 }}>Résultat — Vérifiez et corrigez</h2>
              <Tag color={G.warn} bg={G.warnDim}>⚠ À vérifier</Tag>
            </div>
            <div style={{ background:G.accentDim, borderRadius:10, padding:"10px 14px", marginBottom:18, fontSize:12, color:G.accentText }}>
              💡 L'OCR peut faire des erreurs — vérifiez chaque champ avant d'enregistrer, notamment les montants et les dates.
            </div>
            <div style={{ display:"grid", gridTemplateColumns:"1fr 1fr", gap:14 }}>
              <Field label="Montant (DHS)" value={result.montant} onChange={v=>setResult(r=>({...r,montant:v}))} mono />
              <Field label="Montant en lettres" value={result.montant_lettres} onChange={v=>setResult(r=>({...r,montant_lettres:v}))} />
              <Field label="Émetteur" value={result.emetteur} onChange={v=>setResult(r=>({...r,emetteur:v}))} />
              <Field label="Bénéficiaire" value={result.beneficiaire} onChange={v=>setResult(r=>({...r,beneficiaire:v}))} />
              <Field label="Banque" value={result.banque} onChange={v=>setResult(r=>({...r,banque:v}))} />
              <Field label="N° chèque" value={result.numero_cheque} onChange={v=>setResult(r=>({...r,numero_cheque:v}))} mono />
              <Field label="Date d'émission" value={result.date_emission} onChange={v=>setResult(r=>({...r,date_emission:v}))} type="date" />
              <Field label="Date d'échéance ✦" value={result.echeance} onChange={v=>setResult(r=>({...r,echeance:v}))} type="date" />
              <Field label="Ville" value={result.ville} onChange={v=>setResult(r=>({...r,ville:v}))} />
              <Field label="IBAN / RIB" value={result.iban} onChange={v=>setResult(r=>({...r,iban:v}))} mono />
              <div style={{ display:"flex", alignItems:"center", gap:10, gridColumn:"1/-1" }}>
                <span style={{ fontSize:11, color:G.textMuted, fontWeight:600, textTransform:"uppercase", letterSpacing:".06em" }}>Signature</span>
                <span style={{ fontSize:18 }}>{result.signature_presente?"✅":"❌"}</span>
                <Btn onClick={()=>setResult(r=>({...r,signature_presente:!r.signature_presente}))} variant="ghost" small>
                  {result.signature_presente?"Marquer absente":"Marquer présente"}
                </Btn>
              </div>
            </div>
            {result.raw_text&&(
              <details style={{ marginTop:14 }}>
                <summary style={{ cursor:"pointer", fontSize:12, color:G.textDim }}>▶ Texte brut OCR (debug)</summary>
                <pre style={{ marginTop:8, padding:10, background:G.bg, borderRadius:8, fontSize:10, color:G.textDim, whiteSpace:"pre-wrap", wordBreak:"break-all" }}>{result.raw_text}</pre>
              </details>
            )}
          </div>
          <div style={{ display:"flex", gap:10 }}>
            <Btn onClick={doSave} icon="💾">Enregistrer</Btn>
            <Btn onClick={()=>setStage("idle")} variant="ghost">Annuler</Btn>
          </div>
        </div>
      )}

      {stage==="manual"&&(
        <div className="fade-in">
          <div style={{ background:G.surface, border:`1px solid ${G.border}`, borderRadius:16, padding:24, marginBottom:16 }}>
            <h2 className="syne" style={{ fontSize:16, fontWeight:700, marginBottom:20 }}>Saisie manuelle</h2>
            <div style={{ display:"grid", gridTemplateColumns:"1fr 1fr", gap:14 }}>
              <Field label="Montant (DHS)" value={result.montant} onChange={v=>setResult(r=>({...r,montant:v}))} mono placeholder="2750.00" />
              <Field label="Montant en lettres" value={result.montant_lettres} onChange={v=>setResult(r=>({...r,montant_lettres:v}))} placeholder="Deux mille sept cent cinquante" />
              <Field label="Émetteur" value={result.emetteur} onChange={v=>setResult(r=>({...r,emetteur:v}))} placeholder="Jean Dupont" />
              <Field label="Bénéficiaire" value={result.beneficiaire} onChange={v=>setResult(r=>({...r,beneficiaire:v}))} />
              <Field label="Banque" value={result.banque} onChange={v=>setResult(r=>({...r,banque:v}))} placeholder="Société Générale Maroc" />
              <Field label="N° chèque" value={result.numero_cheque} onChange={v=>setResult(r=>({...r,numero_cheque:v}))} mono />
              <Field label="Date d'émission" value={result.date_emission} onChange={v=>setResult(r=>({...r,date_emission:v}))} type="date" />
              <Field label="Date d'échéance" value={result.echeance} onChange={v=>setResult(r=>({...r,echeance:v}))} type="date" />
              <Field label="Téléphone" value={result.telephone} onChange={v=>setResult(r=>({...r,telephone:v}))} type="tel" />
              <Field label="Email" value={result.email} onChange={v=>setResult(r=>({...r,email:v}))} type="email" />
            </div>
          </div>
          <div style={{ display:"flex", gap:10 }}>
            <Btn onClick={saveManual} icon="💾" disabled={!result.montant&&!result.emetteur}>Enregistrer</Btn>
            <Btn onClick={()=>setStage("idle")} variant="ghost">Annuler</Btn>
          </div>
        </div>
      )}
    </div>
  );
}

// ─── CHEQUE CARD ──────────────────────────────────────────────────────────────
function ChequeCard({ cheque, onEdit, onDelete, onArchive }) {
  const days = daysUntil(cheque.echeance);
  const col = statusColor(days);
  const [exp, setExp] = useState(false);
  return (
    <div className="fade-in" style={{ background:G.card, border:`1px solid ${cheque.archived?G.border:col+"44"}`, borderLeft:`3px solid ${cheque.archived?G.border:col}`, borderRadius:14, padding:"16px 20px", cursor:"pointer", transition:"all .15s", opacity:cheque.archived?.55:1 }} onClick={()=>setExp(e=>!e)}>
      <div style={{ display:"flex", alignItems:"center", justifyContent:"space-between", gap:12 }}>
        <div style={{ flex:1, minWidth:0 }}>
          <div style={{ display:"flex", alignItems:"baseline", gap:10, marginBottom:4 }}>
            <span className="mono syne" style={{ fontSize:20, fontWeight:700 }}>{cheque.montant?formatAmount(cheque.montant):"Montant ?"}</span>
            {cheque.archived&&<Tag color={G.textDim} bg={G.surface}>Archivé</Tag>}
          </div>
          <div style={{ fontSize:13, color:G.textMuted, display:"flex", gap:12, flexWrap:"wrap" }}>
            {cheque.emetteur&&<span>👤 {cheque.emetteur}</span>}
            {cheque.banque&&<span>🏦 {cheque.banque}</span>}
          </div>
        </div>
        <div style={{ textAlign:"right", flexShrink:0 }}>
          <div className="mono" style={{ fontSize:12, color:col, fontWeight:600 }}>{statusLabel(days)}</div>
          {cheque.echeance&&<div style={{ fontSize:11, color:G.textDim, marginTop:2 }}>{new Date(cheque.echeance).toLocaleDateString("fr-FR")}</div>}
        </div>
      </div>
      {exp&&(
        <div className="fade-in" onClick={e=>e.stopPropagation()}>
          <div style={{ height:1, background:G.border, margin:"14px 0" }}/>
          <div style={{ display:"grid", gridTemplateColumns:"1fr 1fr", gap:10, marginBottom:14, fontSize:13 }}>
            {[["N° chèque",cheque.numero_cheque,true],["Bénéficiaire",cheque.beneficiaire],["Date émission",cheque.date_emission?new Date(cheque.date_emission).toLocaleDateString("fr-FR"):null],["IBAN",cheque.iban,true],["Signature",cheque.signature_presente===true?"✅ Présente":cheque.signature_presente===false?"❌ Absente":null],["Téléphone",cheque.telephone],["Ville",cheque.ville]].map(([k,v,m])=>v?(
              <div key={k}>
                <div style={{ fontSize:10, color:G.textDim, textTransform:"uppercase", letterSpacing:".06em", marginBottom:2 }}>{k}</div>
                <div className={m?"mono":""} style={{ color:G.text, wordBreak:"break-all" }}>{v}</div>
              </div>
            ):null)}
          </div>
          {cheque.montant_lettres&&<div style={{ padding:"8px 12px", background:G.surface, borderRadius:8, fontSize:12, color:G.textMuted, marginBottom:12, fontStyle:"italic" }}>"{cheque.montant_lettres}"</div>}
          <div style={{ display:"flex", gap:8, flexWrap:"wrap" }}>
            <Btn onClick={()=>onEdit(cheque)} variant="secondary" small icon="✎">Modifier</Btn>
            <Btn onClick={()=>onArchive(cheque.id)} variant="secondary" small icon={cheque.archived?"📬":"📦"}>{cheque.archived?"Désarchiver":"Archivé (encaissé)"}</Btn>
            <Btn onClick={()=>onDelete(cheque.id)} variant="danger" small icon="🗑">Supprimer</Btn>
          </div>
        </div>
      )}
    </div>
  );
}

// ─── EDIT MODAL ───────────────────────────────────────────────────────────────
function EditModal({ cheque, onSave, onClose }) {
  const [data, setData] = useState({...cheque});
  const set = k => v => setData(d=>({...d,[k]:v}));
  return (
    <div style={{ position:"fixed", inset:0, background:"rgba(0,0,0,.75)", backdropFilter:"blur(4px)", display:"flex", alignItems:"center", justifyContent:"center", zIndex:100, padding:20 }}>
      <div className="fade-in" style={{ background:G.surface, border:`1px solid ${G.border}`, borderRadius:20, padding:28, width:"100%", maxWidth:560, maxHeight:"90vh", overflowY:"auto" }}>
        <div style={{ display:"flex", alignItems:"center", justifyContent:"space-between", marginBottom:24 }}>
          <h2 className="syne" style={{ fontSize:18, fontWeight:700 }}>Modifier le chèque</h2>
          <button onClick={onClose} style={{ background:"none", border:"none", color:G.textMuted, fontSize:20, cursor:"pointer" }}>✕</button>
        </div>
        <div style={{ display:"grid", gridTemplateColumns:"1fr 1fr", gap:14 }}>
          <Field label="Montant (DHS)" value={data.montant} onChange={set("montant")} mono />
          <Field label="Montant en lettres" value={data.montant_lettres} onChange={set("montant_lettres")} />
          <Field label="Émetteur" value={data.emetteur} onChange={set("emetteur")} />
          <Field label="Bénéficiaire" value={data.beneficiaire} onChange={set("beneficiaire")} />
          <Field label="Banque" value={data.banque} onChange={set("banque")} />
          <Field label="N° chèque" value={data.numero_cheque} onChange={set("numero_cheque")} mono />
          <Field label="Date d'émission" value={data.date_emission} onChange={set("date_emission")} type="date" />
          <Field label="Date d'échéance ✦" value={data.echeance} onChange={set("echeance")} type="date" />
          <Field label="Téléphone" value={data.telephone} onChange={set("telephone")} type="tel" />
          <Field label="Email" value={data.email} onChange={set("email")} type="email" />
          <Field label="Adresse" value={data.adresse} onChange={set("adresse")} />
          <Field label="Ville" value={data.ville} onChange={set("ville")} />
        </div>
        <div style={{ marginTop:14 }}>
          <label style={{ fontSize:11, color:G.textMuted, fontWeight:600, letterSpacing:".06em", textTransform:"uppercase", display:"block", marginBottom:5 }}>Notes</label>
          <textarea value={data.notes_user||""} onChange={e=>set("notes_user")(e.target.value)} rows={3} style={{ width:"100%", background:G.bg, border:`1px solid ${G.border}`, borderRadius:8, padding:"9px 12px", color:G.text, fontSize:13, resize:"vertical", fontFamily:"'DM Sans',sans-serif" }}/>
        </div>
        <div style={{ display:"flex", gap:10, marginTop:20 }}>
          <Btn onClick={()=>onSave(data)} icon="💾">Enregistrer</Btn>
          <Btn onClick={onClose} variant="ghost">Annuler</Btn>
        </div>
      </div>
    </div>
  );
}

// ─── CALENDAR VIEW ────────────────────────────────────────────────────────────
function CalendarView({ cheques }) {
  const [month, setMonth] = useState(()=>{ const d=new Date(); return {y:d.getFullYear(),m:d.getMonth()}; });
  const firstDay = new Date(month.y, month.m, 1);
  const lastDay = new Date(month.y, month.m+1, 0);
  const startDow = (firstDay.getDay()+6)%7;
  const totalCells = Math.ceil((startDow+lastDay.getDate())/7)*7;
  const byDay = {};
  cheques.filter(c=>!c.archived&&c.echeance).forEach(c=>{
    const d=new Date(c.echeance);
    if(d.getFullYear()===month.y&&d.getMonth()===month.m){ const k=d.getDate(); if(!byDay[k])byDay[k]=[]; byDay[k].push(c); }
  });
  const today = new Date();
  const monthNames=["Janvier","Février","Mars","Avril","Mai","Juin","Juillet","Août","Septembre","Octobre","Novembre","Décembre"];
  const dayNames=["Lun","Mar","Mer","Jeu","Ven","Sam","Dim"];
  return (
    <div className="fade-in" style={{ maxWidth:700, margin:"0 auto" }}>
      <div style={{ display:"flex", alignItems:"center", justifyContent:"space-between", marginBottom:24 }}>
        <h1 className="syne" style={{ fontSize:28, fontWeight:800, letterSpacing:"-.02em" }}>Calendrier</h1>
        <div style={{ display:"flex", alignItems:"center", gap:12 }}>
          <Btn onClick={()=>setMonth(({y,m})=>m===0?{y:y-1,m:11}:{y,m:m-1})} variant="secondary" small>‹</Btn>
          <span className="syne" style={{ fontWeight:700, fontSize:14, minWidth:120, textAlign:"center" }}>{monthNames[month.m]} {month.y}</span>
          <Btn onClick={()=>setMonth(({y,m})=>m===11?{y:y+1,m:0}:{y,m:m+1})} variant="secondary" small>›</Btn>
        </div>
      </div>
      <div style={{ display:"grid", gridTemplateColumns:"repeat(7,1fr)", gap:4, marginBottom:4 }}>
        {dayNames.map(d=><div key={d} style={{ textAlign:"center", fontSize:11, color:G.textDim, padding:"6px 0", fontWeight:600, letterSpacing:".05em" }}>{d}</div>)}
      </div>
      <div style={{ display:"grid", gridTemplateColumns:"repeat(7,1fr)", gap:4 }}>
        {Array.from({length:totalCells}).map((_,i)=>{
          const dayNum=i-startDow+1;
          const valid=dayNum>=1&&dayNum<=lastDay.getDate();
          const isToday=valid&&today.getDate()===dayNum&&today.getMonth()===month.m&&today.getFullYear()===month.y;
          return (
            <div key={i} style={{ minHeight:70, borderRadius:10, padding:"6px 8px", background:!valid?"transparent":isToday?G.accentDim:G.surface, border:`1px solid ${isToday?G.accent:valid?G.border:"transparent"}` }}>
              {valid&&<>
                <div style={{ fontSize:12, color:isToday?G.accent:G.textMuted, fontWeight:isToday?700:400, marginBottom:4 }}>{dayNum}</div>
                {byDay[dayNum]&&byDay[dayNum].map(c=>{ const days=daysUntil(c.echeance); const col=statusColor(days); return <div key={c.id} style={{ background:col+"22", borderLeft:`2px solid ${col}`, borderRadius:4, padding:"2px 5px", fontSize:10, color:col, marginBottom:2, overflow:"hidden", textOverflow:"ellipsis", whiteSpace:"nowrap" }}>{c.montant?`${c.montant} DHS`:"?"}{c.emetteur?` · ${c.emetteur.split(" ")[0]}`:""}</div>; })}
              </>}
            </div>
          );
        })}
      </div>
      <div style={{ display:"flex", gap:16, marginTop:20, flexWrap:"wrap" }}>
        {[[G.accent,"À venir"],[G.warn,"Dans 7 jours"],[G.danger,"Urgent / Expiré"]].map(([c,l])=>(
          <div key={l} style={{ display:"flex", alignItems:"center", gap:6, fontSize:12, color:G.textMuted }}>
            <div style={{ width:10, height:10, borderRadius:2, background:c }}/>{l}
          </div>
        ))}
      </div>
    </div>
  );
}

// ─── LIST VIEW ────────────────────────────────────────────────────────────────
function ListView({ cheques, onEdit, onDelete, onArchive }) {
  const [filter, setFilter] = useState("actif");
  const [sort, setSort] = useState("echeance");
  const filtered = cheques
    .filter(c=>filter==="tous"?true:filter==="actif"?!c.archived:c.archived)
    .sort((a,b)=>{ if(sort==="echeance")return(a.echeance||"9")>(b.echeance||"9")?1:-1; if(sort==="montant")return parseFloat(b.montant||0)-parseFloat(a.montant||0); return(a.emetteur||"").localeCompare(b.emetteur||""); });
  const urgent = cheques.filter(c=>!c.archived&&c.echeance&&daysUntil(c.echeance)!==null&&daysUntil(c.echeance)<=7&&daysUntil(c.echeance)>=0);
  return (
    <div className="fade-in" style={{ maxWidth:700, margin:"0 auto" }}>
      <div style={{ marginBottom:24 }}>
        <h1 className="syne" style={{ fontSize:28, fontWeight:800, letterSpacing:"-.02em", marginBottom:6 }}>Mes Chèques</h1>
        <p style={{ color:G.textMuted, fontSize:14 }}>{cheques.filter(c=>!c.archived).length} chèque(s) actif(s)</p>
      </div>
      {urgent.length>0&&(
        <div style={{ background:G.dangerDim, border:`1px solid ${G.danger}44`, borderRadius:12, padding:"12px 16px", marginBottom:20, display:"flex", gap:10, alignItems:"flex-start" }}>
          <span style={{ fontSize:18 }}>🚨</span>
          <div>
            <div style={{ color:G.danger, fontWeight:700, fontSize:13, fontFamily:"'Syne',sans-serif" }}>Échéances urgentes</div>
            <div style={{ color:G.textMuted, fontSize:12, marginTop:2 }}>{urgent.map(c=>`${c.emetteur||"?"} — ${c.montant?formatAmount(c.montant):"?"} (${statusLabel(daysUntil(c.echeance))})`).join(" • ")}</div>
          </div>
        </div>
      )}
      <div style={{ display:"flex", gap:10, marginBottom:20, flexWrap:"wrap" }}>
        <div style={{ display:"flex", gap:4, background:G.surface, borderRadius:10, padding:4 }}>
          {[["actif","Actifs"],["archive","Archivés"],["tous","Tous"]].map(([k,l])=>(
            <button key={k} onClick={()=>setFilter(k)} style={{ padding:"6px 14px", borderRadius:7, border:"none", background:filter===k?G.accent:"transparent", color:filter===k?G.bg:G.textMuted, fontSize:12, fontWeight:600, cursor:"pointer", fontFamily:"'Syne',sans-serif" }}>{l}</button>
          ))}
        </div>
        <select value={sort} onChange={e=>setSort(e.target.value)} style={{ background:G.surface, border:`1px solid ${G.border}`, borderRadius:10, color:G.text, padding:"6px 12px", fontSize:12 }}>
          <option value="echeance">Trier : Échéance</option>
          <option value="montant">Trier : Montant</option>
          <option value="emetteur">Trier : Émetteur</option>
        </select>
      </div>
      {filtered.length===0
        ? <div style={{ textAlign:"center", padding:60, color:G.textMuted }}><div style={{ fontSize:40, marginBottom:12 }}>📭</div><p className="syne" style={{ fontWeight:600 }}>Aucun chèque ici</p><p style={{ fontSize:13, marginTop:6 }}>Ajoutez votre premier chèque via le scan</p></div>
        : <div style={{ display:"flex", flexDirection:"column", gap:10 }}>{filtered.map(c=><ChequeCard key={c.id} cheque={c} onEdit={onEdit} onDelete={onDelete} onArchive={onArchive}/>)}</div>
      }
    </div>
  );
}

// ─── CONTACTS VIEW ────────────────────────────────────────────────────────────
function ContactsView({ cheques }) {
  const contacts = {};
  cheques.forEach(c=>{ if(!c.emetteur)return; if(!contacts[c.emetteur])contacts[c.emetteur]={cheques:[],telephone:c.telephone,email:c.email}; contacts[c.emetteur].cheques.push(c); if(c.telephone&&!contacts[c.emetteur].telephone)contacts[c.emetteur].telephone=c.telephone; if(c.email&&!contacts[c.emetteur].email)contacts[c.emetteur].email=c.email; });
  const list = Object.entries(contacts);
  return (
    <div className="fade-in" style={{ maxWidth:700, margin:"0 auto" }}>
      <div style={{ marginBottom:24 }}>
        <h1 className="syne" style={{ fontSize:28, fontWeight:800, letterSpacing:"-.02em", marginBottom:6 }}>Contacts</h1>
        <p style={{ color:G.textMuted, fontSize:14 }}>{list.length} émetteur(s)</p>
      </div>
      {list.length===0
        ? <div style={{ textAlign:"center", padding:60, color:G.textMuted }}><div style={{ fontSize:40, marginBottom:12 }}>👥</div><p className="syne" style={{ fontWeight:600 }}>Aucun contact</p><p style={{ fontSize:13, marginTop:6 }}>Les émetteurs apparaîtront ici automatiquement</p></div>
        : <div style={{ display:"flex", flexDirection:"column", gap:12 }}>{list.map(([name,info])=>{ const total=info.cheques.reduce((s,c)=>s+parseFloat(c.montant||0),0); return (
            <div key={name} style={{ background:G.card, border:`1px solid ${G.border}`, borderRadius:14, padding:"16px 20px" }}>
              <div style={{ display:"flex", alignItems:"center", gap:14, marginBottom:12 }}>
                <div style={{ width:44, height:44, borderRadius:"50%", background:G.accentDim, display:"flex", alignItems:"center", justifyContent:"center", fontSize:18, fontWeight:700, color:G.accent, fontFamily:"'Syne',sans-serif" }}>{name[0].toUpperCase()}</div>
                <div><div className="syne" style={{ fontWeight:700, fontSize:15 }}>{name}</div><div style={{ fontSize:12, color:G.textMuted }}>{info.cheques.length} chèque(s) · Total {formatAmount(total)}</div></div>
              </div>
              <div style={{ display:"flex", gap:16, flexWrap:"wrap", fontSize:12, color:G.textMuted }}>
                {info.telephone&&<span>📞 {info.telephone}</span>}
                {info.email&&<span>✉ {info.email}</span>}
              </div>
              <div style={{ display:"flex", gap:6, marginTop:12, flexWrap:"wrap" }}>
                {info.cheques.map(c=>{ const days=daysUntil(c.echeance); const col=statusColor(days); return <Tag key={c.id} color={col} bg={col+"22"}>{c.montant?formatAmount(c.montant):"?"} · {c.echeance?new Date(c.echeance).toLocaleDateString("fr-FR"):"—"}</Tag>; })}
              </div>
            </div>
          ); })}</div>
      }
    </div>
  );
}

// ─── NOTIF PANEL ──────────────────────────────────────────────────────────────
function NotifPanel({ cheques, notifPerm, onRequestPerm }) {
  const urgent = cheques.filter(c=>!c.archived&&c.echeance).map(c=>({...c,days:daysUntil(c.echeance)})).filter(c=>c.days!==null&&c.days<=7).sort((a,b)=>a.days-b.days);
  urgent.forEach(c=>fireNotification(c));
  return (
    <div style={{ position:"fixed", bottom:80, right:20, width:300, background:G.surface, border:`1px solid ${G.border}`, borderRadius:16, padding:20, zIndex:50, boxShadow:"0 20px 60px rgba(0,0,0,.5)" }} className="fade-in">
      <h3 className="syne" style={{ fontSize:14, fontWeight:700, marginBottom:14 }}>🔔 Rappels</h3>
      {notifPerm!=="granted"&&(
        <div style={{ background:G.warnDim, borderRadius:10, padding:"10px 12px", marginBottom:14, fontSize:12 }}>
          <div style={{ color:G.warn, fontWeight:600, marginBottom:6 }}>Notifications désactivées</div>
          <Btn onClick={onRequestPerm} variant="warn" small>Activer</Btn>
        </div>
      )}
      {urgent.length===0
        ? <p style={{ color:G.textMuted, fontSize:13 }}>Aucune échéance dans les 7 prochains jours 🎉</p>
        : <div style={{ display:"flex", flexDirection:"column", gap:8 }}>{urgent.map(c=>{ const col=statusColor(c.days); return <div key={c.id} style={{ background:col+"15", borderLeft:`2px solid ${col}`, borderRadius:8, padding:"8px 12px" }}><div style={{ color:col, fontSize:11, fontWeight:600, fontFamily:"'DM Mono',monospace" }}>{statusLabel(c.days)}</div><div style={{ fontSize:13, marginTop:2 }}>{c.montant?formatAmount(c.montant):"?"} · {c.emetteur||"Émetteur inconnu"}</div></div>; })}</div>
      }
    </div>
  );
}

// ─── APP ──────────────────────────────────────────────────────────────────────
export default function App() {
  const [cheques, setCheques] = useLocalStorage("cheques_v3", []);
  const [view, setView] = useState("list");
  const [editing, setEditing] = useState(null);
  const [notifPerm, setNotifPerm] = useState(typeof Notification!=="undefined"?Notification.permission:"default");
  const [showNotif, setShowNotif] = useState(false);
  const urgentCount = cheques.filter(c=>!c.archived&&c.echeance&&daysUntil(c.echeance)!==null&&daysUntil(c.echeance)<=3&&daysUntil(c.echeance)>=0).length;
  const addCheque = c => { setCheques(prev=>[c,...prev]); setView("list"); };
  const deleteCheque = id => setCheques(prev=>prev.filter(c=>c.id!==id));
  const archiveCheque = id => setCheques(prev=>prev.map(c=>c.id===id?{...c,archived:!c.archived}:c));
  const saveCheque = updated => { setCheques(prev=>prev.map(c=>c.id===updated.id?updated:c)); setEditing(null); };
  const requestPerm = async () => { const p=await Notification.requestPermission(); setNotifPerm(p); };
  const navItems = [{id:"list",icon:"🗂",label:"Chèques"},{id:"scan",icon:"📷",label:"Scanner"},{id:"calendar",icon:"📅",label:"Calendrier"},{id:"contacts",icon:"👥",label:"Contacts"}];
  return (
    <>
      <style>{css}</style>
      <div style={{ minHeight:"100vh", paddingBottom:80 }}>
        <div style={{ position:"sticky", top:0, zIndex:40, background:G.bg+"ee", backdropFilter:"blur(12px)", borderBottom:`1px solid ${G.border}`, padding:"12px 20px", display:"flex", alignItems:"center", justifyContent:"space-between" }}>
          <div style={{ display:"flex", alignItems:"center", gap:10 }}>
            <div style={{ width:32, height:32, borderRadius:8, background:G.accentDim, display:"flex", alignItems:"center", justifyContent:"center", fontSize:16 }}>🏦</div>
            <span className="syne" style={{ fontWeight:800, fontSize:16, letterSpacing:"-.01em" }}>ChèquePro</span>
          </div>
          <button onClick={()=>setShowNotif(s=>!s)} style={{ position:"relative", background:"none", border:"none", cursor:"pointer", padding:8, borderRadius:10, color:showNotif?G.accent:G.textMuted, fontSize:20 }}>
            🔔
            {urgentCount>0&&<span style={{ position:"absolute", top:4, right:4, width:16, height:16, borderRadius:"50%", background:G.danger, color:"#fff", fontSize:9, fontWeight:700, display:"flex", alignItems:"center", justifyContent:"center" }}>{urgentCount}</span>}
          </button>
        </div>
        <div style={{ padding:"24px 20px", maxWidth:760, margin:"0 auto" }}>
          {view==="list"&&<ListView cheques={cheques} onEdit={setEditing} onDelete={deleteCheque} onArchive={archiveCheque}/>}
          {view==="scan"&&<ScanView onAdd={addCheque}/>}
          {view==="calendar"&&<CalendarView cheques={cheques}/>}
          {view==="contacts"&&<ContactsView cheques={cheques}/>}
        </div>
        <div style={{ position:"fixed", bottom:0, left:0, right:0, zIndex:40, background:G.surface+"f0", backdropFilter:"blur(12px)", borderTop:`1px solid ${G.border}`, display:"flex", justifyContent:"space-around", padding:"8px 0 max(8px,env(safe-area-inset-bottom))" }}>
          {navItems.map(({id,icon,label})=>(
            <button key={id} onClick={()=>setView(id)} style={{ flex:1, display:"flex", flexDirection:"column", alignItems:"center", gap:3, background:"none", border:"none", cursor:"pointer", color:view===id?G.accent:G.textDim, padding:"4px 0", transition:"color .15s" }}>
              <span style={{ fontSize:20, filter:view===id?`drop-shadow(0 0 6px ${G.accent})`:"none", transition:"filter .15s" }}>{icon}</span>
              <span style={{ fontSize:10, fontWeight:600, fontFamily:"'Syne',sans-serif", letterSpacing:".04em" }}>{label}</span>
            </button>
          ))}
        </div>
        {editing&&<EditModal cheque={editing} onSave={saveCheque} onClose={()=>setEditing(null)}/>}
        {showNotif&&<NotifPanel cheques={cheques} notifPerm={notifPerm} onRequestPerm={requestPerm}/>}
      </div>
    </>
  );
}
