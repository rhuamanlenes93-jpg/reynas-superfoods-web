/* Reyna's Superfoods · gestion.js
   Módulos de gestión del panel (tipo punto de venta), versión base para ir moldeando con la dueña:
   Clientes, Inventario, Cotizaciones, Compras, Proveedores, Caja, Empleados y Guías de remisión.
   Se carga después de admin.js (acceso.js) y usa sus utilidades: sb, $, esc, money, aMsg, friendly, ico, aGo, VIEWS. */
(() => {
const T = (t, qs = '') => sb(`/rest/v1/${t}?${qs}`, { auth:true });
const INS = (t, body) => sb(`/rest/v1/${t}`, { method:'POST', auth:true, prefer:'return=representation', body });
const UPD = (t, id, body) => sb(`/rest/v1/${t}?id=eq.${id}`, { method:'PATCH', auth:true, prefer:'return=representation', body });
const DEL = (t, id) => sb(`/rest/v1/${t}?id=eq.${id}`, { method:'DELETE', auth:true });
const today = () => new Date(Date.now() - 5 * 3600e3).toISOString().slice(0, 10);
const fDate = d => d ? new Intl.DateTimeFormat('es-PE', { dateStyle:'medium' }).format(new Date(String(d).length === 10 ? d + 'T12:00:00' : d)) : '';
const fDT = d => d ? new Intl.DateTimeFormat('es-PE', { dateStyle:'short', timeStyle:'short' }).format(new Date(d)) : '';
const num = v => { const n = Number(String(v ?? '').replace(',', '.').replace(/^s\/\s*/i, '')); return Number.isFinite(n) ? n : 0; };
const S2 = n => (Math.round(n * 100) / 100).toFixed(2);
// valor unitario con hasta 4 decimales (como se envía a SUNAT): 42.3729, 15.00
const V4 = n => { const [a, b] = (Math.round((Number(n) || 0) * 1e4) / 1e4).toFixed(4).split('.'); return a + '.' + b.replace(/0+$/, '').padEnd(2, '0'); };
const DOCS = { dni:'DNI', ruc:'RUC', ce:'CE', ninguno:'Sin documento' };
// Botón "Imprimir o guardar PDF" de los documentos (cotización, comprobante, guía, orden de compra):
// la seguridad de la web (CSP) bloquea onclick="print()" escrito dentro de la ventana, así que se conecta desde aquí.
// "Descargar PDF" arma el archivo en el navegador (jsPDF + html2canvas, guardados en el sitio y cargados solo al tocarlo),
// con el nombre del documento (ej.: "COA-00493-2026 HARINA DE SOYA.pdf"). "Imprimir" abre la impresora como siempre.
const VEND = { html2canvas: 'html2canvas.min.js', jspdf: 'jspdf.umd.min.js' };
const vendorIn = (w, k) => new Promise((ok, fail) => { if (w[k]) return ok(); const s = w.document.createElement('script');
  s.src = `${location.origin}/assets/js/vendor/${VEND[k]}?v=${window.REYNAS?.version || ''}`; s.onload = () => ok(); s.onerror = () => fail(new Error('vendor')); w.document.head.appendChild(s); });
const pdfName = d => `${String(d.title || 'documento').replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120) || 'documento'}.pdf`;
const isBlank = c => { const x = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; for (let k = 0; k < x.length; k += 32) if (x[k] < 240 || x[k + 1] < 240 || x[k + 2] < 240) return false; return true; };
async function savePdf(w, btn){
  const d = w.document, txt = btn.textContent; btn.disabled = true; btn.textContent = 'Preparando PDF…';
  try {
    await vendorIn(w, 'html2canvas'); await vendorIn(w, 'jspdf');
    d.body.classList.add('pdfx'); await new Promise(r => setTimeout(r, 80));
    const canvas = await w.html2canvas(d.body, { scale: 2, backgroundColor: '#ffffff', windowWidth: 794, width: 794, useCORS: true, logging: false, ignoreElements: el => !!el.classList?.contains('bar') });
    const pdf = new w.jspdf.jsPDF({ unit: 'mm', format: 'a4', orientation: 'portrait', compress: true });
    const pxmm = canvas.width / 210, pagePx = Math.floor(297 * pxmm);
    for (let y = 0, i = 0; y < canvas.height; y += pagePx, i++){
      const h = Math.min(pagePx, canvas.height - y), c = d.createElement('canvas'); c.width = canvas.width; c.height = h;
      c.getContext('2d').drawImage(canvas, 0, y, canvas.width, h, 0, 0, canvas.width, h);
      if (i && isBlank(c)) break; // no agrega una hoja en blanco al final
      if (i) pdf.addPage();
      pdf.addImage(c.toDataURL('image/jpeg', 0.92), 'JPEG', 0, 0, 210, h / pxmm);
    }
    pdf.save(pdfName(d));
  } catch { w.alert('No se pudo armar el PDF aquí. Toca “Imprimir” y en “Destino” elige “Guardar como PDF”.'); }
  finally { d.body.classList.remove('pdfx'); btn.disabled = false; btn.textContent = txt; }
}
// mode: 'pdf' descarga el PDF y 'print' abre la impresión apenas carga el documento (botones de la lista)
const wirePrint = (w, mode) => { try {
  w.document.querySelectorAll('[data-print]').forEach(b => b.addEventListener('click', () => { try { w.focus(); w.print(); } catch {} }));
  w.document.querySelectorAll('[data-pdf]').forEach(b => b.addEventListener('click', () => savePdf(w, b)));
  if (mode) Promise.all([...w.document.images].map(i => i.complete ? 0 : new Promise(r => { i.onload = i.onerror = r; setTimeout(r, 4000); })))
    .then(() => setTimeout(() => { if (mode === 'pdf') w.document.querySelector('[data-pdf]')?.click(); else { try { w.focus(); w.print(); } catch {} } }, 150));
} catch {} };
const gErr = err => /does not exist|relation|schema cache|PGRST20[05]/i.test(String(err?.message || err))
  ? 'Este módulo todavía no está activado en la base de datos (falta ejecutar gestion.sql).' : friendly(err);

/* ---------- productos con stock (compartido) ---------- */
let PRODS = [];
async function loadProds(){ PRODS = await T('products', 'select=id,name,doc_name,category,unit,doc_unit,price,sale_price,stock,min_stock,cost,active&order=category.asc,name.asc'); PRODS.sort((a, b) => dn(a).localeCompare(dn(b), 'es')); return PRODS; }
// nombre que sale en inventario, cotizaciones y comprobantes (ej. "Harina de arroz"); precio de venta sin IGV
const dn = p => (p && (p.doc_name || p.name)) || '';
const sp = p => p ? (p.sale_price != null ? Number(p.sale_price) : null) : null;
const prodOpts = (sel = '') => '<option value="">— Elige un producto —</option>' + PRODS.map(p => `<option value="${p.id}"${p.id === sel ? ' selected' : ''}>${esc(dn(p))}${p.unit ? ' · ' + esc(p.unit) : ''}</option>`).join('');

/* ---------- buscador de productos (sin tildes, mayúsculas ni errores pequeños) ----------
   "lucuma", "LÚCUMA" o "lucma" encuentran "Harina de lúcuma"; basta una palabra. */
const nz = s => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9%.]+/g, ' ').trim();
const STOP = new Set(['de', 'del', 'la', 'el', 'en', 'y', 'con', 'x', 'por']);
function lev(a, b){ if (a === b) return 0; const m = a.length, n = b.length; if (!m || !n) return m || n; let prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++){ const cur = [i]; for (let j = 1; j <= n; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)); prev = cur; } return prev[n]; }
function matchScore(q, text){
  const toks = nz(q).split(' ').filter(t => t && !STOP.has(t)); if (!toks.length) return 0;
  const words = nz(text).split(' '); let score = 0;
  for (const t of toks){
    let best = 0;
    for (const w of words){
      if (w === t) best = Math.max(best, 10);
      else if (w.startsWith(t)) best = Math.max(best, 8);
      else if (t.length >= 3 && w.includes(t)) best = Math.max(best, 5);
      else if (t.length >= 4){ const tol = t.length >= 7 ? 2 : 1; if (lev(t, w.slice(0, t.length)) <= tol || lev(t, w) <= tol) best = Math.max(best, 3); }
    }
    if (!best) return 0; score += best;
  }
  return score;
}
const findProds = (q, max = 8) => PRODS.map(p => [p, matchScore(q, dn(p) + ' ' + p.name + ' ' + p.category) + (nz(dn(p)).startsWith(nz(q)) ? 4 : 0)]).filter(x => x[1] > 0)
  .sort((a, b) => b[1] - a[1] || dn(a[0]).localeCompare(dn(b[0]), 'es')).slice(0, max).map(x => x[0]);
// lista de sugerencias bajo un campo de texto; onPick(producto)
const sgBox = document.createElement('div'); sgBox.className = 'sg-box'; sgBox.hidden = true; sgBox.setAttribute('role', 'listbox'); document.body.appendChild(sgBox);
let sgFor = null, sgList = [], sgI = -1;
const sgHide = () => { sgBox.hidden = true; sgFor = null; };
function sgShow(inp){
  const q = inp.value.trim(); sgList = q ? findProds(q) : []; sgI = -1; sgFor = inp;
  if (!sgList.length){ sgBox.innerHTML = q ? '<div class="sg-none">No está en tu inventario: puedes escribirlo igual.</div>' : ''; if (!q) return sgHide(); }
  else sgBox.innerHTML = sgList.map((p, i) => `<button type="button" class="sg-it" role="option" data-i="${i}"><span><b>${esc(dn(p))}</b><small>${esc(p.category)} · stock ${qty(p.stock)}</small></span><em>${sp(p) != null ? 'S/ ' + S2(sp(p)) : 'sin precio'}</em></button>`).join('');
  const r = inp.getBoundingClientRect(), below = innerHeight - r.bottom > 240;
  Object.assign(sgBox.style, { left: r.left + 'px', width: Math.max(r.width, 300) + 'px', top: below ? (r.bottom + 4) + 'px' : 'auto', bottom: below ? 'auto' : (innerHeight - r.top + 4) + 'px' });
  sgBox.hidden = false;
}
const sgMark = () => sgBox.querySelectorAll('.sg-it').forEach((b, i) => b.classList.toggle('on', i === sgI));
function attachSuggest(inp, onPick){
  inp.setAttribute('autocomplete', 'off'); inp.removeAttribute('list');
  const pick = p => { sgHide(); onPick(p); };
  inp.addEventListener('input', () => sgShow(inp));
  inp.addEventListener('focus', () => { if (inp.value.trim()) sgShow(inp); });
  inp.addEventListener('blur', () => setTimeout(() => { if (sgFor === inp) sgHide(); }, 150));
  inp.addEventListener('keydown', e => {
    if (sgBox.hidden || sgFor !== inp) return;
    // Escape solo cierra la lista de sugerencias, no la ventana de la factura o cotización
    if (e.key === 'Escape'){ e.preventDefault(); e.stopPropagation(); return sgHide(); }
    if (!sgList.length) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp'){ e.preventDefault(); sgI = (sgI + (e.key === 'ArrowDown' ? 1 : -1) + sgList.length) % sgList.length; sgMark(); }
    else if (e.key === 'Enter' && sgI >= 0){ e.preventDefault(); pick(sgList[sgI]); }
  });
  inp._sgPick = pick;
}
sgBox.addEventListener('mousedown', e => e.preventDefault());
sgBox.addEventListener('click', e => { const b = e.target.closest('.sg-it'); if (b && sgFor?._sgPick) sgFor._sgPick(sgList[+b.dataset.i]); });
addEventListener('scroll', e => { if (!sgBox.hidden && !sgBox.contains(e.target)) sgHide(); }, true);
addEventListener('resize', sgHide);
/* ---------- RUC / DNI → razón social y dirección (como en Phuyusoft) ----------
   Primero busca en tus clientes guardados; si no está, consulta SUNAT/RENIEC por la función "consulta-documento". */
const docCache = {};
async function lookupDoc(tipo, numero, opt = {}){
  const k = tipo + numero, hit = docCache[k];
  if (hit && (!opt.ubigeo || tipo !== 'ruc' || hit.ubigeo || hit.fuente !== 'tus clientes')) return hit;
  try {
    const [c] = await T('customers', `select=name,address,ubigeo&doc_number=eq.${encodeURIComponent(numero)}&limit=1`);
    // si se necesita el ubigeo (punto de partida o llegada) y el cliente guardado no lo tiene, se consulta SUNAT
    if (c?.name && (tipo !== 'ruc' || c.address) && (!opt.ubigeo || tipo !== 'ruc' || c.ubigeo)) return (docCache[k] = { ok: true, nombre: c.name, direccion: c.address || '', ubigeo: c.ubigeo || '', fuente: 'tus clientes' });
  } catch {}
  const r = await sb('/functions/v1/consulta-documento', { method:'POST', auth:true, body:{ tipo, numero } });
  if (r?.ok && r.ubigeo && !/^\d{6}$/.test(r.ubigeo)) r.ubigeo = '';
  if (r?.ok) docCache[k] = { ...r, fuente: tipo === 'ruc' ? 'SUNAT' : 'RENIEC' };
  return r?.ok ? docCache[k] : r;
}
// typeOf(): 'ruc'|'dni'|otro · numEl, nameEl (opcional), addrEl (opcional), ubiEl (opcional: ubigeo), stEl (texto de ayuda)
function wireDocLookup({ typeOf, numEl, nameEl, addrEl, ubiEl, stEl, onFill, needUbigeo }){
  let last = '';
  const run = async () => {
    const tipo = typeOf(), n = numEl.value.replace(/\D/g, '');
    const full = (tipo === 'ruc' && n.length === 11) || (tipo === 'dni' && n.length === 8);
    if (!full || n === last) return; last = n;
    stEl.textContent = 'Buscando…'; stEl.className = 'doc-st';
    try {
      const r = await lookupDoc(tipo, n, { ubigeo: !!ubiEl || !!needUbigeo });
      if (numEl.value.replace(/\D/g, '') !== n) return;
      if (!r?.ok){ stEl.textContent = r?.message || 'No se encontró: escríbelo a mano.'; stEl.className = 'doc-st warn'; last = r?.code === 'caido' ? '' : n; return; }
      if (nameEl && r.nombre) nameEl.value = r.nombre;
      if (addrEl && r.direccion){ addrEl.value = r.direccion; delete addrEl.dataset.auto; }
      if (ubiEl && r.ubigeo){ ubiEl.value = r.ubigeo; delete ubiEl.dataset.auto; }
      const est = r.estado && !/^activo$/i.test(r.estado) ? ` · Ojo: SUNAT lo muestra ${r.estado}` : (r.condicion && !/^habido$/i.test(r.condicion) ? ` · Ojo: condición ${r.condicion}` : '');
      stEl.textContent = `Datos traídos de ${r.fuente}${est}. Revísalos.`; stEl.className = 'doc-st ' + (est ? 'warn' : 'ok');
      onFill?.(r);
    } catch (err) { stEl.textContent = 'No se pudo buscar ahora: escríbelo a mano.'; stEl.className = 'doc-st warn'; last = ''; }
  };
  numEl.addEventListener('input', run); numEl.addEventListener('change', run);
  if (numEl.value) setTimeout(() => { if (nameEl && !nameEl.value) run(); else last = numEl.value.replace(/\D/g, ''); }, 0);
}
window.rsfDoc = { lookup: lookupDoc, wire: wireDocLookup };
// Guarda al cliente en "Clientes" la primera vez que se le factura, cotiza o hace una guía:
// la próxima vez sus datos salen de aquí y no se gasta otra consulta de Decolecta (100 al mes).
async function rememberCustomer(c){
  try {
    const doc = String(c?.doc_number || '').trim(), name = String(c?.name || '').trim();
    if (!['dni', 'ruc', 'ce'].includes(c?.doc_type) || !/^[A-Za-z0-9-]{6,15}$/.test(doc) || name.length < 2) return;
    const row = { doc_type: c.doc_type, doc_number: doc, name: name.slice(0, 200) };
    const opt = (k, max) => { const v = String(c?.[k] || '').trim(); if (v) row[k] = v.slice(0, max); };
    opt('address', 300); opt('phone', 30); opt('email', 120);
    if (/^\d{6}$/.test(String(c?.ubigeo || ''))) row.ubigeo = c.ubigeo;
    await sb('/rest/v1/customers?on_conflict=doc_number', { method:'POST', auth:true, prefer:'resolution=ignore-duplicates,return=minimal', body: row });
  } catch {}
}
window.rsfCustomer = { remember: rememberCustomer };
window.rsfPrint = { quote: r => printQuote(r), guide: r => printGuide(r), invoice: r => printInvoice(r) };
window.rsfProds = { load: loadProds, list: () => PRODS, dn, sp, find: findProds, attach: attachSuggest };

/* ---------- panel lateral (formulario) compartido ---------- */
admin.insertAdjacentHTML('beforeend', `<div class="drawer-a" id="gDrawer" hidden><div class="scrim-a" data-gclose></div>
  <form class="panel-a wide" id="gForm" novalidate><div class="panel-h"><h2 id="gTitle"></h2><button class="x-a" type="button" data-gclose aria-label="Cerrar">${ico('x')}</button></div>
  <div class="panel-b" id="gBody"></div><div class="panel-f"><span class="a-err" id="gErr" role="alert"></span><button class="btn ghost" type="button" data-gclose>Cancelar</button><button class="btn sec" type="button" id="gAlt" hidden></button><button class="btn pri" type="submit" id="gSave">Guardar</button></div></form></div>`);
const gDrawer = $('#gDrawer'), gForm = $('#gForm');
let onSave = null;
// alt = { text, fn }: botón aparte (ej.: "Ver PDF" sin guardar)
let onAlt = null;
function drawer(title, html, save, saveTxt = 'Guardar', alt = null){
  $('#gTitle').textContent = title; $('#gBody').innerHTML = html; $('#gErr').textContent = ''; $('#gSave').textContent = saveTxt;
  $('#gSave').hidden = !save; onSave = save; gDrawer.hidden = false;
  const ab = $('#gAlt'); ab.hidden = !alt; ab.textContent = alt?.text || ''; onAlt = alt?.fn || null;
  setTimeout(() => gForm.querySelector('input:not([type=hidden]),select,textarea')?.focus(), 30);
}
const closeDrawer = () => { gDrawer.hidden = true; onSave = null; onAlt = null; };
$('#gAlt').addEventListener('click', () => { if (!onAlt) return; $('#gErr').textContent = ''; try { onAlt(); } catch (err) { $('#gErr').textContent = gErr(err); } });
gDrawer.querySelectorAll('[data-gclose]').forEach(b => b.addEventListener('click', closeDrawer));
gDrawer.addEventListener('keydown', e => { if (e.key === 'Escape'){ e.stopPropagation(); closeDrawer(); } });
gForm.addEventListener('submit', async e => {
  e.preventDefault(); if (!onSave) return;
  const b = $('#gSave'); b.disabled = true; $('#gErr').textContent = 'Guardando…';
  try { const ok = await onSave(); if (ok !== false){ closeDrawer(); } }
  catch (err) { $('#gErr').textContent = 'No se pudo guardar. ' + gErr(err); }
  finally { b.disabled = false; if ($('#gErr').textContent === 'Guardando…') $('#gErr').textContent = ''; }
});
const bad = msg => { $('#gErr').textContent = msg; return false; };

/* ---------- campos genéricos ---------- */
function fieldHTML(f, v){
  const val = v ?? f.def ?? '';
  const lab = `${esc(f.l)}${f.req ? ' *' : ''}`;
  const cls = f.span ? 'af span2' : 'af';
  if (f.t === 'select') return `<label class="${cls}">${lab}<select class="a-in" name="${f.k}">${f.opts.map(([k, t]) => `<option value="${esc(k)}"${String(val) === String(k) ? ' selected' : ''}>${esc(t)}</option>`).join('')}</select></label>`;
  if (f.t === 'textarea') return `<label class="${cls}">${lab}<textarea class="a-in" name="${f.k}" rows="3" maxlength="${f.max || 1000}">${esc(val)}</textarea></label>`;
  if (f.t === 'check') return `<label class="chk ${f.span ? 'span2' : ''}"><input type="checkbox" name="${f.k}"${val === false ? '' : ' checked'}><span>${esc(f.l)}</span></label>`;
  return `<label class="${cls}">${lab}<input class="a-in" name="${f.k}" type="${f.t || 'text'}" value="${esc(val)}"${f.max ? ` maxlength="${f.max}"` : ''}${f.ph ? ` placeholder="${esc(f.ph)}"` : ''}${f.t === 'number' ? ' step="0.01" min="0" inputmode="decimal"' : ''}></label>`;
}
function readFields(fields){
  const o = {};
  for (const f of fields){
    const el = gForm.querySelector(`[name="${f.k}"]`); if (!el) continue;
    if (f.t === 'check'){ o[f.k] = el.checked; continue; }
    const v = el.value.trim();
    if (f.req && !v) throw new Error(`Falta: ${f.l}`);
    if (f.min && v && v.length < f.min) throw new Error(`${f.l}: mínimo ${f.min} caracteres.`);
    if (f.re && v && !f.re.test(v)) throw new Error(f.reMsg || `Revisa: ${f.l}`);
    o[f.k] = f.t === 'number' ? (v === '' ? null : num(v)) : (v || null);
  }
  return o;
}

/* ---------- piezas de diseño compartidas (mismo estilo que Productos y Facturación) ---------- */
const SVG = p => `<svg class="ic" viewBox="0 0 24 24" aria-hidden="true">${p}</svg>`;
const I = {
  phone: '<path d="M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a1 1 0 0 1-1 1A16 16 0 0 1 4 5a1 1 0 0 1 1-1z"/>',
  mail: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M3 7l9 6 9-6"/>',
  pin: '<path d="M12 21s-7-6-7-11a7 7 0 0 1 14 0c0 5-7 11-7 11z"/><circle cx="12" cy="10" r="2.5"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M4 21c1-4 4-6 8-6s7 2 8 6"/>',
  alert: '<path d="M12 3l10 18H2z"/><path d="M12 10v5M12 18h.01"/>',
  dots: '<circle cx="5" cy="12" r="1.6"/><circle cx="12" cy="12" r="1.6"/><circle cx="19" cy="12" r="1.6"/>',
  print: '<path d="M7 9V3h10v6"/><rect x="3" y="9" width="18" height="8" rx="2"/><path d="M7 14h10v7H7z"/>',
  doc: '<path d="M7 3h8l4 4v14H7z"/><path d="M15 3v4h4"/>',
  store: '<path d="M4 10h16v10H4z"/><path d="M3 10l2-6h14l2 6"/><path d="M10 20v-5h4v5"/>',
};
const initials = n => String(n || '?').trim().split(/\s+/).slice(0, 2).map(w => w[0]).join('').toUpperCase();
const topBar = (ph, btn) => `<div class="bar g-top"><label class="srch">${ico('search')}<input type="search" placeholder="${esc(ph)}" data-gq aria-label="${esc(ph)}"></label>${btn ? `<button class="btn pri" type="button" data-gnew>${ico('plus')}${esc(btn)}</button>` : ''}</div>`;
const chipsHTML = (list, sel) => `<div class="chips">${list.map(([k, t, n, c]) => `<button type="button" class="chip-a${sel === k ? ' on' : ''}" data-chip="${k}"${c ? ` style="--c:${c}"` : ''}>${c ? '<i></i>' : ''}${esc(t)} <small>${n}</small></button>`).join('')}</div>`;
const stepsHTML = (title, steps) => `<div class="box g-how"><h3>${esc(title)}</h3><ol class="steps3">${steps.map((t, i) => `<li><b>${i + 1}</b><span>${t}</span></li>`).join('')}</ol></div>`;
const emptyHTML = (icon, title, text, btn) => `<div class="g-empty"><span class="g-empty-ic">${icon}</span><h3>${esc(title)}</h3><p>${text}</p>${btn ? `<button class="btn pri" type="button" data-gnew>${ico('plus')}${esc(btn)}</button>` : ''}</div>`;
const moreMenu = items => items.length ? `<details class="g-more"><summary class="btn icon" aria-label="Más opciones" title="Más opciones">${SVG(I.dots)}</summary><div class="g-menu">${items.join('')}</div></details>` : '';
const waLink = ph => { const d = String(ph || '').replace(/\D/g, ''); return d.length >= 9 ? `https://wa.me/${d.length === 9 ? '51' + d : d}` : ''; };
document.addEventListener('click', e => { document.querySelectorAll('.g-more[open]').forEach(d => { if (!d.contains(e.target)) d.open = false; }); });

/* ---------- módulos simples (tarjetas + formulario) ---------- */
const SIMPLE = {
  cli: { table:'customers', one:'cliente', title:'Clientes', help:'Tus clientes guardados. Elígelos al hacer una cotización, guía o boleta y sus datos se llenan solos.',
    fields:[
      { k:'doc_type', l:'Documento', t:'select', opts:Object.entries(DOCS) },
      { k:'doc_number', l:'Número', max:15, re:/^[A-Za-z0-9-]{6,15}$/, reMsg:'El número de documento tiene de 6 a 15 caracteres.' },
      { k:'name', l:'Nombre o razón social', req:true, min:2, max:200, span:true },
      { k:'phone', l:'Teléfono / WhatsApp', max:30 }, { k:'email', l:'Correo', t:'email', max:120 },
      { k:'address', l:'Dirección', max:300, span:true }, { k:'notes', l:'Notas', t:'textarea', span:true }],
    tag: r => r.doc_number ? `${DOCS[r.doc_type]} ${r.doc_number}` : 'Sin documento',
    info: r => [[I.phone, r.phone, waLink(r.phone)], [I.mail, r.email, r.email ? 'mailto:' + r.email : ''], [I.pin, r.address]],
    empty: ['Todavía no tienes clientes guardados', 'Guárdalos una vez y luego elígelos en cotizaciones, guías y boletas sin volver a escribir sus datos.'],
    text: r => [r.name, r.doc_number, r.phone, r.email].join(' ') },
  prov: { table:'suppliers', one:'proveedor', title:'Proveedores', help:'A quién le compras tus insumos. Los eliges al registrar una compra.',
    fields:[
      { k:'ruc', l:'RUC o DNI', max:11, re:/^[0-9]{8,11}$/, reMsg:'El RUC tiene 11 números (DNI 8).' },
      { k:'name', l:'Razón social', req:true, min:2, max:200 },
      { k:'contact', l:'Persona de contacto', max:120 }, { k:'phone', l:'Teléfono', max:30 },
      { k:'email', l:'Correo', t:'email', max:120 }, { k:'address', l:'Dirección', max:300 },
      { k:'notes', l:'Notas', t:'textarea', span:true }],
    tag: r => r.ruc ? `RUC ${r.ruc}` : 'Sin RUC',
    info: r => [[I.user, r.contact], [I.phone, r.phone, waLink(r.phone)], [I.mail, r.email, r.email ? 'mailto:' + r.email : ''], [I.pin, r.address]],
    empty: ['Todavía no tienes proveedores', 'Agrega a quién le compras para elegirlo rápido al registrar tus compras.'],
    text: r => [r.name, r.ruc, r.contact, r.phone].join(' ') },
  emp: { table:'employees', one:'empleado', title:'Empleados', help:'Tu equipo. Al abrir la caja eliges quién atiende, así sabes cuánto vendió cada uno.',
    fields:[
      { k:'name', l:'Nombre completo', req:true, min:2, max:120, span:true },
      { k:'doc_number', l:'DNI', max:15 }, { k:'phone', l:'Teléfono', max:30 },
      { k:'email', l:'Correo', t:'email', max:120 }, { k:'address', l:'Dirección', max:300 },
      { k:'role', l:'Cargo', t:'select', opts:[['vendedor','Vendedor'],['cajero','Cajero'],['almacen','Almacén'],['administrador','Administrador'],['otro','Otro']] },
      { k:'active', l:'Activo (aparece al abrir caja)', t:'check', def:true },
      { k:'notes', l:'Notas', t:'textarea', span:true }],
    tag: r => ({ vendedor:'Vendedor', cajero:'Cajero', almacen:'Almacén', administrador:'Administrador' }[r.role] || 'Otro'),
    badge: r => r.active ? '' : '<span class="pill grey">Inactivo</span>',
    info: r => [[I.user, r.doc_number ? 'DNI ' + r.doc_number : ''], [I.phone, r.phone, waLink(r.phone)], [I.mail, r.email, r.email ? 'mailto:' + r.email : ''], [I.pin, r.address], [I.doc, (r.documents || []).length ? `${r.documents.length} ${r.documents.length === 1 ? 'documento' : 'documentos'}` : '']],
    extra: r => `<button class="btn ghost sm" type="button" data-gdocs>Documentos</button><button class="btn ghost sm" type="button" data-gacc>${STAFF.some(x => x.employee_id === r.id) ? 'Acceso ✓' : 'Dar acceso'}</button>`,
    onExtra: (e, r, reload) => { if (e.target.closest('[data-gdocs]')) openDocs(r, reload); if (e.target.closest('[data-gacc]')) openAccess(r, reload); },
    before: () => loadStaff(),
    empty: ['Todavía no registraste a tu equipo', 'Agrega a quienes atienden para elegirlos al abrir la caja.'],
    text: r => [r.name, r.doc_number, r.role].join(' ') },
};
SIMPLE.suc = { table:'branches', one:'sucursal', title:'Sucursales', help:'Tus locales y almacenes. La principal sale como punto de partida en las guías de remisión.',
  fields:[
    { k:'name', l:'Nombre', req:true, max:120, ph:'Ej.: Almacén San Juan de Miraflores' },
    { k:'phone', l:'Teléfono', max:30 },
    { k:'address', l:'Dirección', max:300, span:true },
    { k:'ubigeo', l:'Ubigeo (6 números)', max:6, re:/^\d{6}$/, reMsg:'El ubigeo tiene 6 números (por ejemplo 150133).' },
    { k:'is_main', l:'Es la dirección principal', t:'check', def:false },
    { k:'notes', l:'Notas', t:'textarea', span:true }],
  tag: r => r.is_main ? 'Principal' : 'Sucursal',
  badge: r => r.is_main ? '<span class="pill green">Principal</span>' : '',
  info: r => [[I.pin, r.address], [I.store, r.ubigeo ? 'Ubigeo ' + r.ubigeo : ''], [I.phone, r.phone, waLink(r.phone)]],
  empty: ['Todavía no registraste tus locales', 'Agrega tu almacén principal: su dirección se usa como punto de partida en las guías de remisión.'],
  text: r => [r.name, r.address].join(' ') };
const cache = {};
/* ---------- documentos de empleados (bucket privado "empleados") ---------- */
async function openDocs(r, reload){
  const draw = () => {
    const docs = r.documents || [];
    $('#gBody').querySelector('[data-gdl]').innerHTML = docs.length ? `<div class="g-docs">${docs.map((d, i) => `<div><span class="g-doc-ic">${SVG(I.doc)}</span><span><b>${esc(d.name)}</b><small>${esc(d.label || '')}${d.size ? ' · ' + Math.max(1, Math.round(d.size / 1024)) + ' KB' : ''} · ${fDate(d.at)}</small></span><button class="btn sec sm" type="button" data-dview="${i}">Ver</button><button class="btn icon dan" type="button" data-ddel="${i}" aria-label="Eliminar ${esc(d.name)}">${ico('trash')}</button></div>`).join('')}</div>` : '<p class="aempty">Todavía no hay documentos.</p>';
  };
  drawer(`Documentos de ${r.name}`, `<p class="hint">Guarda aquí su DNI, CV, contrato u otros. Solo los ve quien administra el panel. PDF o imagen, hasta 10 MB.</p>
    <div class="grid2"><label class="af">Tipo<select class="a-in" data-dlab><option>DNI</option><option>CV</option><option>Contrato</option><option>Antecedentes</option><option>Otro</option></select></label>
    <label class="af">Archivo<input class="a-in" type="file" data-dfile accept="application/pdf,image/jpeg,image/png,image/webp"></label></div>
    <div class="row-end"><button class="btn pri" type="button" data-dup>Subir documento</button></div><div data-gdl></div>`, null);
  draw();
  const body = $('#gBody');
  body.querySelector('[data-dup]').addEventListener('click', async () => {
    const f = body.querySelector('[data-dfile]').files[0];
    if (!f) return aMsg('Elige un archivo primero.', 'warn');
    if (f.size > 10 * 1024 * 1024) return aMsg('El archivo pesa más de 10 MB.', 'err');
    if (!/^(application\/pdf|image\/(jpeg|png|webp))$/.test(f.type)) return aMsg('Solo PDF o imágenes (JPG, PNG, WebP).', 'err');
    const btn = body.querySelector('[data-dup]'); btn.disabled = true; btn.textContent = 'Subiendo…';
    try {
      const ext = (f.name.split('.').pop() || 'pdf').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 5);
      const path = `${r.id}/${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${ext}`;
      await sb(`/storage/v1/object/empleados/${path}`, { method:'POST', auth:true, raw:true, body:f, headers:{ 'Content-Type': f.type, 'x-upsert':'false' } });
      const docs = [...(r.documents || []), { name: f.name.slice(0, 120), label: body.querySelector('[data-dlab]').value, path, size: f.size, at: new Date().toISOString() }];
      await UPD('employees', r.id, { documents: docs }); r.documents = docs;
      body.querySelector('[data-dfile]').value = ''; aMsg('Documento guardado.'); draw(); reload();
    } catch (err) { aMsg('No se pudo subir. ' + gErr(err), 'err'); }
    finally { btn.disabled = false; btn.textContent = 'Subir documento'; }
  });
  body.addEventListener('click', async e => {
    const v = e.target.closest('[data-dview]'), d = e.target.closest('[data-ddel]');
    if (v){
      const doc = r.documents[+v.dataset.dview], w = window.open('', '_blank');
      try { const s = await sb(`/storage/v1/object/sign/empleados/${doc.path}`, { method:'POST', auth:true, body:{ expiresIn: 300 } }); const u = SB.supabaseUrl + '/storage/v1' + (s.signedURL || s.signedUrl); if (w) w.location = u; else location.href = u; }
      catch (err) { if (w) w.close(); aMsg('No se pudo abrir. ' + gErr(err), 'err'); }
    }
    if (d){
      const i = +d.dataset.ddel, doc = r.documents[i];
      if (!confirm(`¿Eliminar "${doc.name}"? Se borra para siempre.`)) return;
      try { await sb(`/storage/v1/object/empleados/${doc.path}`, { method:'DELETE', auth:true }).catch(() => null); const docs = r.documents.filter((_, k) => k !== i); await UPD('employees', r.id, { documents: docs }); r.documents = docs; aMsg('Documento eliminado.'); draw(); reload(); }
      catch (err) { aMsg('No se pudo eliminar. ' + gErr(err), 'err'); }
    }
  });
}

/* ---------- acceso al panel para vendedores ---------- */
let STAFF = [];
async function loadStaff(){ try { STAFF = await T('staff', 'select=*'); } catch { STAFF = []; } return STAFF; }
const userFn = body => sb('/functions/v1/gestionar-usuarios', { method:'POST', auth:true, body });
async function openAccess(r, reload){
  const st = STAFF.find(x => x.employee_id === r.id);
  if (st){
    drawer(`Acceso de ${r.name}`, `<div class="g-prod-h"><span>Entra con</span><b>${esc(st.email || '')}</b></div>
      <p class="hint">Con esta cuenta ve solo <b>Caja</b> (la suya), <b>Cotizaciones</b>, <b>Clientes</b> e <b>Inventario</b> (sin modificar el stock). No ve facturación, productos, compras ni los datos de la empresa.</p>
      <div class="g-acc-st">${st.active ? '<span class="pill green">Acceso activo</span>' : '<span class="pill grey">Acceso pausado</span>'}</div>
      <div class="row-end"><button class="btn sec" type="button" data-atog>${st.active ? 'Pausar acceso' : 'Reactivar acceso'}</button><button class="btn sec dan" type="button" data-adel>Quitar acceso</button></div>
      <h3 class="sub">Cambiar contraseña</h3><div class="grid2"><label class="af">Nueva contraseña<input class="a-in" type="password" data-apw minlength="8" autocomplete="new-password"></label><span></span></div>
      <div class="row-end"><button class="btn pri" type="button" data-apwb>Cambiar contraseña</button></div>`, null);
    const b = $('#gBody');
    const run = async (body, ok) => { try { const x = await userFn(body); if (!x?.ok) throw new Error(x?.message || 'No se pudo.'); aMsg(ok); await loadStaff(); reload(); return true; } catch (err) { aMsg(gErr(err), 'err'); return false; } };
    b.querySelector('[data-atog]').addEventListener('click', async () => { if (await run({ action:'set_active', user_id: st.user_id, active: !st.active }, st.active ? 'Acceso pausado.' : 'Acceso reactivado.')) closeDrawer(); });
    b.querySelector('[data-adel]').addEventListener('click', async () => { if (confirm(`¿Quitarle el acceso a ${r.name}? Su cuenta se borra; sus cajas y cotizaciones se mantienen.`) && await run({ action:'delete', user_id: st.user_id }, 'Acceso quitado.')) closeDrawer(); });
    b.querySelector('[data-apwb]').addEventListener('click', async () => { const pw = b.querySelector('[data-apw]').value; if (pw.length < 8) return aMsg('La contraseña debe tener al menos 8 caracteres.', 'warn'); if (await run({ action:'set_password', user_id: st.user_id, password: pw }, 'Contraseña cambiada.')) closeDrawer(); });
    return;
  }
  drawer(`Dar acceso a ${r.name}`, `<p class="hint">Crea una cuenta para que entre al panel desde su celular o computadora. Solo verá <b>Caja</b> (la suya), <b>Cotizaciones</b>, <b>Clientes</b> e <b>Inventario</b> (sin modificar el stock).</p><div class="grid2">
    <label class="af">Correo con el que entrará *<input class="a-in" name="em" type="email" maxlength="120" value="${esc(r.email || '')}" autocomplete="off"></label>
    <label class="af">Contraseña (mínimo 8) *<input class="a-in" name="pw" type="password" minlength="8" autocomplete="new-password"></label></div>
    <p class="hint">Pásale la contraseña en persona. Él podrá entrar tocando 5 veces el logo de la página, como tú.</p>`, async () => {
    const em = gForm.em.value.trim(), pw = gForm.pw.value;
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(em)) return bad('Revisa el correo.');
    if (pw.length < 8) return bad('La contraseña debe tener al menos 8 caracteres.');
    const x = await userFn({ action:'create', email: em, password: pw, employee_id: r.id });
    if (!x?.ok) return bad(x?.message || 'No se pudo crear la cuenta.');
    if (!r.email) await UPD('employees', r.id, { email: em }).catch(() => {});
    aMsg(`Listo: ${r.name} ya puede entrar con ${em}.`); await loadStaff(); reload(); return true;
  }, 'Crear acceso');
}

async function renderSimple(key){
  const m = SIMPLE[key], box = $(`#gv_${key}`);
  box.innerHTML = topBar(`Buscar ${m.title.toLowerCase()}…`, `Agregar ${m.one}`) + '<div data-glist><p class="aempty">Cargando…</p></div>';
  const card = r => `<article class="g-card" data-id="${r.id}"><div class="g-card-h"><span class="g-av">${esc(initials(r.name))}</span><div><h3>${esc(r.name)}</h3><span class="g-tag">${esc(m.tag(r))}</span></div>${m.badge ? m.badge(r) : ''}</div>
    <ul class="g-info">${m.info(r).filter(x => x[1]).map(([ic, t, href]) => `<li>${SVG(ic)}${href ? `<a href="${esc(href)}" target="_blank" rel="noopener">${esc(t)}</a>` : `<span>${esc(t)}</span>`}</li>`).join('') || '<li class="muted">Sin datos de contacto</li>'}</ul>
    ${m.extra ? `<div class="g-card-x">${m.extra(r)}</div>` : ''}<div class="g-card-f"><button class="btn sec sm" type="button" data-gedit>Editar</button><button class="btn icon dan" type="button" data-gdel aria-label="Eliminar ${esc(r.name)}" title="Eliminar">${ico('trash')}</button></div></article>`;
  const draw = () => {
    const all = cache[key] || [], q = norm(box.querySelector('[data-gq]').value.trim());
    const rows = all.filter(r => !q || norm(m.text(r)).includes(q));
    box.querySelector('[data-glist]').innerHTML = !all.length ? emptyHTML(SVG(I.user), m.empty[0], m.empty[1], `Agregar ${m.one}`)
      : rows.length ? `<p class="g-count">${rows.length} ${rows.length === 1 ? m.one : m.title.toLowerCase()}</p><div class="g-cards">${rows.map(card).join('')}</div>` : '<p class="aempty">No hay resultados con esa búsqueda.</p>';
  };
  const open = r => drawer(r ? `Editar ${m.one}` : `Nuevo ${m.one}`, `<div class="grid2">${m.fields.map(f => fieldHTML(f, r?.[f.k])).join('')}</div>`, async () => {
    let o; try { o = readFields(m.fields); } catch (err) { return bad(err.message); }
    const saved = r ? (await UPD(m.table, r.id, o))[0] : (await INS(m.table, o))[0];
    if (key === 'suc' && o.is_main && saved) await sb(`/rest/v1/branches?id=neq.${saved.id}&is_main=is.true`, { method:'PATCH', auth:true, body:{ is_main:false } });
    aMsg(`Listo: ${m.one === 'sucursal' ? 'sucursal guardada' : m.one + ' guardado'}.`); await load(); return true;
  });
  const load = async () => { try { if (m.before) await m.before(); cache[key] = await T(m.table, 'select=*&order=name.asc&limit=2000'); draw(); } catch (err) { box.querySelector('[data-glist]').innerHTML = `<p class="aempty">${esc(gErr(err))}</p>`; } };
  box.querySelector('[data-gq]').addEventListener('input', draw);
  box.addEventListener('click', async e => {
    if (e.target.closest('[data-gnew]')) return open(null);
    const row = e.target.closest('[data-id]'); if (!row) return;
    const r = (cache[key] || []).find(x => String(x.id) === row.dataset.id); if (!r) return;
    if (e.target.closest('[data-gedit]')) open(r);
    if (m.onExtra) m.onExtra(e, r, load);
    if (e.target.closest('[data-gdel]') && confirm(`¿Eliminar a "${r.name}"?\n\nSe borra para siempre.`)){
      try { await DEL(m.table, r.id); aMsg(`Se eliminó a "${r.name}".`); await load(); } catch (err) { aMsg('No se pudo eliminar. ' + gErr(err), 'err'); }
    }
  });
  await load();
}

/* ---------- líneas de productos (cotizaciones, compras, guías) ----------
   El producto se escribe libre o se elige del inventario (sugerencias con su precio). Cada línea lleva su unidad (códigos SUNAT). */
const UNITS = [['NIU','Unidad','UND'],['KGM','Kilogramo','KG'],['SA','Saco','SACO'],['BX','Caja','CAJA'],['TNE','Tonelada','TN'],['BG','Bolsa','BOLSA'],['PK','Paquete','PAQ'],['ZZ','Servicio','SERV']];
const uShort = c => (UNITS.find(u => u[0] === c) || [, , 'UND'])[2];
const uOpts = sel => UNITS.map(([c, t]) => `<option value="${c}"${(sel || 'NIU') === c ? ' selected' : ''}>${t}</option>`).join('');
function linesHTML(items, priceLabel = 'Precio c/u', cur = 'PEN', noPrice = false){
  return `<div class="g-lines${noPrice ? ' np' : ''}" data-glines><div class="g-ln g-lh"><span>Producto o servicio</span><span>Unidad</span><span>Cant.</span><span>${priceLabel}</span><span>Importe</span><span></span></div>
    ${(items.length ? items : [{}]).map(lineHTML).join('')}</div>
    <button class="btn ghost sm" type="button" data-gadd>${ico('plus')}Agregar línea</button>
    <p class="hint">Escribe una palabra (por ejemplo <b>lúcuma</b> o <b>maca roja</b>) y elige de la lista: el nombre, la unidad${noPrice ? '' : ' y el precio'} se llenan solos y los puedes cambiar.</p>
    <div class="g-total"${noPrice ? ' hidden' : ''}>Total: <b data-gtotal data-cur="${esc(cur)}">S/ 0.00</b></div>`;
}
const lineHTML = (l = {}) => `<div class="g-ln" data-pid="${esc(l.pid || '')}"><input class="a-in" data-l="name" value="${esc(l.name || '')}" placeholder="Ej.: Harina de lúcuma (saco x 25 kg)" maxlength="250" aria-label="Producto o servicio">
  <select class="a-in" data-l="unit" aria-label="Unidad">${uOpts(l.unit)}</select>
  <input class="a-in" data-l="qty" inputmode="decimal" value="${esc(l.qty ?? 1)}" aria-label="Cantidad">
  <input class="a-in" data-l="price" inputmode="decimal" value="${l.price != null && l.price !== '' ? esc(S2(Number(l.price))) : ''}" placeholder="0.00" aria-label="Precio">
  <span class="lsum"></span><button class="btn icon" type="button" data-gldel aria-label="Quitar línea">${ico('x')}</button></div>`;
const prodByName = n => { const k = nz(n); return k ? PRODS.find(p => nz(dn(p)) === k || nz(p.name) === k) : null; };
function wireLines(priceKey = 'price', onCalc){
  const wrap = gForm.querySelector('[data-glines]');
  const sym = () => CUR[gForm.querySelector('[data-gtotal]').dataset.cur] || 'S/';
  const calc = () => { let t = 0; wrap.querySelectorAll('.g-ln:not(.g-lh)').forEach(r => { const s = num(r.querySelector('[data-l=qty]').value) * num(r.querySelector('[data-l=price]').value); t += s; r.querySelector('.lsum').textContent = sym() + ' ' + S2(s); }); gForm.querySelector('[data-gtotal]').textContent = sym() + ' ' + S2(t); onCalc?.(Math.round(t * 100) / 100); };
  const priceOf = p => priceKey === 'cost' ? (p.cost != null ? Number(p.cost) : null) : sp(p);
  const fill = (row, p) => {
    const nm = row.querySelector('[data-l=name]'); nm.value = dn(p); row.dataset.pid = p.id;
    if (p.doc_unit && row.querySelector(`[data-l=unit] option[value="${p.doc_unit}"]`)) row.querySelector('[data-l=unit]').value = p.doc_unit;
    const pr = row.querySelector('[data-l=price]'), v = priceOf(p);
    if (v != null && (!pr.value || pr.dataset.auto)){ pr.value = S2(v); pr.dataset.auto = '1'; }
    calc(); row.querySelector('[data-l=qty]').focus(); row.querySelector('[data-l=qty]').select();
  };
  const wire = row => { const nm = row.querySelector('[data-l=name]'); if (nm && !nm._sg){ nm._sg = 1; attachSuggest(nm, p => fill(row, p)); } };
  wrap.querySelectorAll('.g-ln:not(.g-lh)').forEach(wire);
  wrap.addEventListener('input', e => {
    if (e.target.matches('[data-l=name]')){ const row = e.target.closest('.g-ln'), p = prodByName(e.target.value); row.dataset.pid = p ? p.id : ''; }
    if (e.target.matches('[data-l=price]')) delete e.target.dataset.auto;
    calc();
  });
  wrap.addEventListener('change', calc);
  wrap.addEventListener('click', e => { if (e.target.closest('[data-gldel]')){ e.target.closest('.g-ln').remove(); calc(); } });
  gForm.querySelector('[data-gadd]').addEventListener('click', () => { wrap.insertAdjacentHTML('beforeend', lineHTML()); wire(wrap.lastElementChild); calc(); wrap.lastElementChild.querySelector('input').focus(); });
  calc(); return calc;
}
function readLines(){
  const ls = [...gForm.querySelectorAll('[data-glines] .g-ln:not(.g-lh)')].map(r => ({
    ...(r.dataset.pid ? { pid: r.dataset.pid } : {}),
    name: r.querySelector('[data-l=name]').value.trim(), unit: r.querySelector('[data-l=unit]').value,
    qty: num(r.querySelector('[data-l=qty]').value), price: num(r.querySelector('[data-l=price]').value) }))
    .filter(l => l.name || l.price);
  if (!ls.length) throw new Error('Agrega al menos un producto.');
  if (ls.some(l => !l.name)) throw new Error('Escribe el nombre del producto en cada línea (o quita la línea vacía).');
  if (ls.some(l => !(l.qty > 0))) throw new Error('Cada línea necesita una cantidad mayor a 0.');
  return ls;
}
const lineTotal = ls => Math.round(ls.reduce((s, l) => s + l.qty * l.price, 0) * 100) / 100;

/* ---------- impresión (cotización / guía) ---------- */
function printDoc(title, code, rows, items, total, foot = '', sym = 'S/'){
  const w = window.open('', '_blank'); if (!w){ aMsg('Permite las ventanas emergentes para imprimir.', 'err'); return; }
  const e = typeof empresa === 'object' ? empresa : {};
  w.document.write(`<!doctype html><html lang="es"><head><meta charset="utf-8"><title>${esc(title)} ${esc(code)}</title><style>
    body{font:14px/1.45 Arial,sans-serif;color:#1d2a20;margin:32px}h1{font-size:20px;margin:0}table{width:100%;border-collapse:collapse;margin:18px 0}
    th,td{border:1px solid #cfd8cc;padding:8px;text-align:left}th{background:#eef3ec}.r{text-align:right}.hd{display:flex;justify-content:space-between;gap:20px;align-items:flex-start}
    .bx{border:2px solid #1d4d2b;border-radius:10px;padding:10px 16px;text-align:center;font-weight:700}.meta td{border:0;padding:3px 8px 3px 0}.tot{font-size:16px;font-weight:700;text-align:right}
    @media print{button{display:none}}</style></head><body>
    <div class="hd"><div><img src="${location.origin}/assets/img/logo-512.png" alt="" style="height:70px"><h1>${esc(e.razon_social || "REYNA'S SUPERFOODS S.A.C.")}</h1><div>${e.ruc ? 'RUC ' + esc(e.ruc) + '<br>' : ''}${esc(e.direccion || '')}</div></div>
    <div class="bx">${esc(title)}<br>${esc(code)}</div></div>
    <table class="meta">${rows.filter(r => r[1]).map(([k, v]) => `<tr><td><b>${esc(k)}</b></td><td>${esc(v)}</td></tr>`).join('')}</table>
    <table><tr><th>Cant.</th><th>Unidad</th><th>Descripción</th>${total != null ? '<th class="r">P. unit.</th><th class="r">Importe</th>' : ''}</tr>
    ${items.map(i => `<tr><td>${esc(i.qty)}</td><td>${uShort(i.unit)}</td><td>${esc(i.name)}</td>${total != null ? `<td class="r">${S2(i.price)}</td><td class="r">${S2(i.qty * i.price)}</td>` : ''}</tr>`).join('')}</table>
    ${total != null ? `<p class="tot">Total: ${sym} ${S2(total)}</p>` : ''}${foot}
    <p><button type="button" data-print>Imprimir</button></p></body></html>`);
  w.document.close(); wirePrint(w); setTimeout(() => { try { w.focus(); w.print(); } catch {} }, 400);
}

/* ---------- INVENTARIO ---------- */
const fT = d => d ? new Date(d).toLocaleTimeString('es-PE', { hour:'numeric', minute:'2-digit', timeZone:'America/Lima' }) : '';
const qty = n => S2(Number(n)).replace(/\.00$/, '');
const stState = p => Number(p.stock) <= 0 ? ['red', 'Agotado'] : (p.min_stock != null && Number(p.stock) <= Number(p.min_stock)) ? ['amber', 'Poco stock'] : ['green', 'Disponible'];
async function renderInv(){
  const box = $('#gv_inv'); let sel = 'todos';
  box.innerHTML = '<div data-galert></div>' + topBar('Buscar producto (ej.: lúcuma, maca roja)…', 'Agregar producto') + '<div data-gchips></div><div data-glist><p class="aempty">Cargando…</p></div>';
  const card = p => {
    const [col, lab] = stState(p), min = p.min_stock != null ? Number(p.min_stock) : null;
    const pct = Math.max(4, Math.min(100, min ? Number(p.stock) / (min * 2) * 100 : Number(p.stock) > 0 ? 100 : 4));
    return `<article class="g-card g-inv" data-id="${p.id}">
      <div class="g-card-h"><div><h3>${esc(dn(p))}</h3><span class="g-tag">${esc(p.category)}${p.active ? '' : ' · solo inventario'}</span></div><span class="pill ${col}">${lab}</span></div>
      <button class="g-price${sp(p) == null ? ' empty' : ''}" type="button" data-gcfg title="Cambiar precio">${sp(p) != null ? `<b>S/ ${S2(sp(p))}</b><span>precio de venta sin IGV · con IGV S/ ${S2(sp(p) * 1.18)}</span>` : `<b>Poner precio</b><span>para que salga solo en cotizaciones y facturas</span>`}</button>
      <div class="g-stock"><b>${qty(p.stock)}</b><span>en stock</span></div>
      <div class="g-meter g-${col}"><i style="width:${pct}%"></i></div>
      <p class="g-meta">${min != null ? `Mínimo ${qty(min)}` : 'Sin mínimo'} · ${p.cost != null ? `Costo S/ ${S2(p.cost)}` : 'Sin costo'}</p>
      <div class="g-card-f"><button class="btn pri sm" type="button" data-gmv="entrada">${ico('plus')}Entrada</button><button class="btn sec sm" type="button" data-gmv="salida">− Salida</button>
      ${moreMenu(['<button type="button" data-gmv="ajuste">Ajustar con conteo físico</button>', '<button type="button" data-ghist>Ver historial</button>', '<button type="button" data-gcfg>Precio, costo y nombre</button>'])}</div></article>`;
  };
  /* agregar producto nuevo (solo inventario, no sale en la web) o editar precio, costo, nombre y mínimo */
  const CATS = () => [...new Set(PRODS.map(p => p.category))].sort((a, b) => a.localeCompare(b, 'es'));
  const prodForm = p => {
    const isNew = !p, web = p && p.active;
    drawer(isNew ? 'Agregar producto' : 'Precio, costo y nombre', `${isNew ? '<p class="hint">El producto queda en tu inventario, cotizaciones y comprobantes. <b>No aparece en la tienda web</b> (eso se hace en Productos).</p>' : `<div class="g-prod-h"><b>${esc(dn(p))}</b><span>Stock actual: <b>${qty(p.stock)}</b></span></div>`}
      <div class="grid2">
      <label class="af span2">Nombre en cotizaciones y comprobantes *<input class="a-in" name="dname" required maxlength="120" value="${esc(p ? dn(p) : '')}" placeholder="Ej.: Harina de curry"><small>${web ? `En la tienda web se sigue viendo como “${esc(p.name)}”.` : 'Así aparece en tus cotizaciones, facturas y boletas.'}</small></label>
      ${isNew || !web ? `<label class="af">Categoría<input class="a-in" name="cat" list="gCatList" maxlength="60" value="${esc(p ? p.category : 'Harinas naturales')}"><datalist id="gCatList">${CATS().map(c => `<option value="${esc(c)}">`).join('')}</datalist></label>` : ''}
      <label class="af">Unidad<select class="a-in" name="dunit">${uOpts(p?.doc_unit || 'KGM')}</select></label>
      <label class="af">Precio de venta sin IGV (S/)<input class="a-in" name="sprice" inputmode="decimal" value="${p?.sale_price ?? ''}" placeholder="Ej.: 9.00"><small data-gigv>Con IGV: —</small></label>
      <label class="af">Costo unitario (S/)<input class="a-in" name="cost" inputmode="decimal" value="${p?.cost ?? ''}" placeholder="Lo que te cuesta a ti"><small>Se actualiza solo con cada compra.</small></label>
      ${isNew ? '<label class="af">Stock inicial<input class="a-in" name="stock0" inputmode="decimal" placeholder="Ej.: 200"><small>Lo que tienes ahora en el almacén.</small></label>' : ''}
      <label class="af">Stock mínimo<input class="a-in" name="min" inputmode="decimal" value="${p?.min_stock ?? ''}"><small>Con esta cantidad o menos te avisamos arriba.</small></label>
      </div>`, async () => {
      const name = gForm.dname.value.trim(); if (!name) return bad('Escribe el nombre del producto.');
      const opt = (k, v) => gForm[k].value.trim() === '' ? null : num(gForm[k].value);
      const body = { doc_name: name, doc_unit: gForm.dunit.value, sale_price: opt('sprice'), cost: opt('cost'), min_stock: opt('min') };
      if (gForm.cat) body.category = gForm.cat.value.trim() || 'Otros';
      if (isNew){
        if (PRODS.some(x => nz(dn(x)) === nz(name))) return bad('Ya tienes un producto con ese nombre: búscalo en la lista.');
        const [row] = await INS('products', { ...body, name, active: false, sort: 999, show_price: false });
        const s0 = opt('stock0'); if (s0 > 0) await INS('stock_moves', { product_id: row.id, qty: s0, kind: 'entrada', note: 'Stock inicial' });
        aMsg(`Listo: agregaste "${name}"${s0 > 0 ? ` con ${qty(s0)} en stock` : ''}.`);
      } else {
        if (!web) body.name = name;
        await UPD('products', p.id, body); aMsg('Guardado.');
      }
      await loadProds(); draw(); return true;
    }, isNew ? 'Agregar producto' : 'Guardar');
    const upd = () => { const v = num(gForm.sprice.value); gForm.querySelector('[data-gigv]').textContent = v > 0 ? `Con IGV (18 %): S/ ${S2(v * 1.18)}` : 'Es el precio que sale solo al cotizar o facturar.'; };
    gForm.sprice.addEventListener('input', upd); upd();
  };
  const draw = () => {
    const q = norm(box.querySelector('[data-gq]').value.trim());
    const low = PRODS.filter(p => p.min_stock != null && stState(p)[1] !== 'Disponible'); // solo los que tienen stock mínimo puesto
    box.querySelector('[data-galert]').innerHTML = low.length ? `<div class="g-alert">${SVG(I.alert)}<div><b>${low.length} ${low.length === 1 ? 'producto necesita' : 'productos necesitan'} reponerse</b><span>${low.slice(0, 4).map(p => `${esc(dn(p))} (${qty(p.stock)})`).join(' · ')}${low.length > 4 ? '…' : ''}</span></div></div>` : '';
    const n = k => PRODS.filter(p => k === 'todos' || (k === 'bajo' ? stState(p)[1] === 'Poco stock' : k === 'agotado' ? stState(p)[1] === 'Agotado' : stState(p)[1] === 'Disponible')).length;
    box.querySelector('[data-gchips]').innerHTML = chipsHTML([['todos', 'Todos', n('todos')], ['ok', 'Disponibles', n('ok'), '#2E8B57'], ['bajo', 'Poco stock', n('bajo'), '#E0A100'], ['agotado', 'Agotados', n('agotado'), '#C0392B']], sel);
    const qs = box.querySelector('[data-gq]').value.trim();
    const rows = (qs ? findProds(qs, 999) : PRODS).filter(p => (sel === 'todos' || (sel === 'bajo' ? stState(p)[1] === 'Poco stock' : sel === 'agotado' ? stState(p)[1] === 'Agotado' : stState(p)[1] === 'Disponible')));
    box.querySelector('[data-glist]').innerHTML = rows.length ? `<div class="g-cards">${rows.map(card).join('')}</div>` : '<p class="aempty">No hay productos con ese filtro.</p>';
  };
  box.querySelector('[data-gq]').addEventListener('input', draw);
  box.addEventListener('click', async e => {
    const ch = e.target.closest('[data-chip]'); if (ch){ sel = ch.dataset.chip; return draw(); }
    if (e.target.closest('[data-gnew]')) return prodForm(null);
    const row = e.target.closest('[data-id]'); if (!row) return;
    const p = PRODS.find(x => x.id === row.dataset.id); if (!p) return;
    const mv = e.target.closest('[data-gmv]')?.dataset.gmv;
    if (mv){
      const lab = { entrada:'Entrada de mercadería', salida:'Salida de mercadería', ajuste:'Ajustar con conteo físico' }[mv];
      const tip = { entrada:'Úsalo cuando llega mercadería que no registraste como compra.', salida:'Úsalo para mermas, muestras o uso interno. Las ventas con boleta se descuentan solas.', ajuste:'Escribe cuánto contaste en el almacén y el sistema corrige la diferencia.' }[mv];
      drawer(`${lab}`, `<div class="g-prod-h"><b>${esc(dn(p))}</b><span>Stock actual: <b>${qty(p.stock)}</b></span></div><p class="hint">${tip}</p><div class="grid2">
        <label class="af">${mv === 'ajuste' ? 'Cantidad contada' : 'Cantidad'} *<input class="a-in" name="q" inputmode="decimal" required></label>
        <label class="af">Referencia<input class="a-in" name="ref" maxlength="60" placeholder="Ej.: guía 001-245"></label>
        <label class="af span2">Motivo<input class="a-in" name="note" maxlength="300" placeholder="${mv === 'salida' ? 'Ej.: merma, muestra para cliente' : 'Opcional'}"></label></div>`, async () => {
        const q = num(gForm.q.value); if (mv !== 'ajuste' && !(q > 0)) return bad('Escribe una cantidad mayor a 0.');
        if (mv === 'ajuste' && !(q >= 0)) return bad('Escribe cuánto contaste (0 o más).');
        const d = mv === 'entrada' ? q : mv === 'salida' ? -q : Math.round((q - Number(p.stock)) * 100) / 100;
        if (!d) return bad('El stock ya es ese número: no hay nada que ajustar.');
        await INS('stock_moves', { product_id: p.id, qty: d, kind: mv, note: gForm.note.value.trim() || null, ref: gForm.ref.value.trim() || null });
        aMsg(`Listo: "${dn(p)}" ahora tiene ${qty(Number(p.stock) + d)} en stock.`); await loadProds(); draw(); return true;
      }, mv === 'ajuste' ? 'Guardar conteo' : 'Guardar');
    }
    if (e.target.closest('[data-gcfg]')) return prodForm(p);
    if (e.target.closest('[data-ghist]')){
      drawer('Historial de movimientos', `<div class="g-prod-h"><b>${esc(dn(p))}</b><span>Stock actual: <b>${qty(p.stock)}</b></span></div><div data-gh><p class="aempty">Cargando…</p></div>`, null);
      const KL = { entrada:'Entrada', salida:'Salida', ajuste:'Ajuste', venta:'Venta', compra:'Compra', devolucion:'Devolución (nota de crédito)' };
      try {
        const ms = await T('stock_moves', `select=*&product_id=eq.${p.id}&order=created_at.desc&limit=200`);
        $('#gBody').querySelector('[data-gh]').innerHTML = ms.length ? `<div class="g-hist">${ms.map(m => `<div><span class="g-q ${m.qty > 0 ? 'up' : 'down'}">${m.qty > 0 ? '+' : ''}${qty(m.qty)}</span><span><b>${KL[m.kind] || m.kind}</b>${m.ref ? ' · ' + esc(m.ref) : ''}<small>${esc(m.note || '')}</small></span><span class="g-when">${fDT(m.created_at)}</span></div>`).join('')}</div>` : '<p class="aempty">Todavía no hay movimientos de este producto.</p>';
      } catch (err) { $('#gBody').querySelector('[data-gh]').innerHTML = `<p class="aempty">${esc(gErr(err))}</p>`; }
    }
  });
  try { await loadProds(); draw(); } catch (err) { box.querySelector('[data-glist]').innerHTML = `<p class="aempty">${esc(gErr(err))}</p>`; }
}

/* ---------- COTIZACIONES ---------- */
const QST = { pendiente:['amber','Pendiente','#E0A100'], aceptada:['blue','Aceptada','#2F6FD6'], facturada:['green','Facturada','#2E8B57'], anulada:['grey','Anulada','#9A9385'] };
const CUR = { PEN:'S/', USD:'US$' };
const cm = (v, c) => `${CUR[c] || 'S/'} ${S2(Number(v))}`;
/* Datos privados del PDF de cotización (tabla quote_settings, solo administradores) */
let QSET = null, LOGO = '/assets/img/logo-512.png';
fetch(LOGO).then(r => r.ok ? r.blob() : null).then(b => { if (!b) return; const fr = new FileReader(); fr.onload = () => { LOGO = fr.result; }; fr.readAsDataURL(b); }).catch(() => {});
async function loadQSet(){ if (QSET) return QSET; try { const r = await T('quote_settings', 'select=value&id=eq.1'); QSET = r[0]?.value || {}; } catch { QSET = {}; } return QSET; }
const qDefaults = () => { const e = typeof empresa === 'object' && empresa ? empresa : {}; const q = QSET || {}; return { email: q.email || e.correo || '', phone: q.phone || '', seller: q.seller || '', seller_email: q.seller_email || '' }; };
// una fila de cuenta bancaria en "Datos del PDF": banco, tipo y moneda se eligen de una lista
const BANKS = ['BCP', 'Interbank', 'BBVA', 'Scotiabank', 'Banco de la Nación', 'BanBif', 'Banco Pichincha', 'Caja Arequipa', 'Caja Huancayo', 'Yape', 'Plin'];
const ACC_TYPES = [['Cuenta corriente', 'Cuenta corriente'], ['Cuenta de ahorros', 'Cuenta de ahorros'], ['CCI', 'CCI (interbancaria)'], ['Cuenta de detracción', 'Cuenta de detracción'], ['Celular', 'Celular (Yape / Plin)']];
// tipo escrito a mano en la versión anterior -> opción de la lista
const accType = t => { const s = String(t || ''); return /cci|interban/i.test(s) ? 'CCI' : /detrac/i.test(s) ? 'Cuenta de detracción' : /ahorro/i.test(s) ? 'Cuenta de ahorros' : /corriente|cte/i.test(s) ? 'Cuenta corriente' : /yape|plin|celular/i.test(s) ? 'Celular' : s; };
const accCur = a => a.currency || (/d[oó]lar|usd|us\$/i.test(a.type || '') ? 'USD' : 'PEN');
// versión corta para el PDF (todo en una línea): "Cta. corriente · S/"
const accShort = a => [({ 'Cuenta corriente': 'Cta. corriente', 'Cuenta de ahorros': 'Cta. ahorros', 'Cuenta de detracción': 'Cta. detracción' })[a.type] || a.type,
  a.currency && a.type !== 'Celular' ? (a.currency === 'USD' ? 'US$' : 'S/') : ''].filter(Boolean).join(' · ');
const accOpt = (v, t, sel) => `<option value="${esc(v)}"${v === sel ? ' selected' : ''}>${esc(t)}</option>`;
const accRow = (a = {}) => {
  const bank = a.bank || '', known = !bank || BANKS.includes(bank), type = accType(a.type), cur = accCur(a);
  const types = !type || ACC_TYPES.some(([v]) => v === type) ? ACC_TYPES : [...ACC_TYPES, [type, type]];
  return `<div class="g-acc"><div class="g-bank"><select class="a-in" data-a="bank" aria-label="Banco"><option value="">Elige el banco</option>${BANKS.map(b => accOpt(b, b, bank)).join('')}<option value="otro"${known ? '' : ' selected'}>Otro banco…</option></select>`
    + `<input class="a-in" data-a="bank_other" maxlength="60" placeholder="Nombre del banco" aria-label="Nombre del banco" value="${known ? '' : esc(bank)}"${known ? ' hidden' : ''}></div>`
    + `<select class="a-in" data-a="type" aria-label="Tipo de cuenta"><option value="">Tipo de cuenta</option>${types.map(([v, t]) => accOpt(v, t, type)).join('')}</select>`
    + `<select class="a-in" data-a="currency" aria-label="Moneda">${accOpt('PEN', 'Soles', cur)}${accOpt('USD', 'Dólares', cur)}</select>`
    + `<input class="a-in" data-a="number" maxlength="40" placeholder="Número de cuenta" aria-label="Número de cuenta" value="${esc(a.number || '')}">`
    + `<input class="a-in" data-a="note" maxlength="80" placeholder="Nota (opcional)" aria-label="Nota" value="${esc(a.note || '')}">`
    + `<button class="btn icon" type="button" data-adel aria-label="Quitar cuenta">${ico('x')}</button></div>`;
};
// subtotal (sin IGV) − descuento = base; IGV 18 % opcional sobre la base
// con incl ("el precio ya incluye el IGV"): el total es lo escrito y el IGV sale de adentro; show = subtotal y descuento sin IGV para mostrar
const quoteTotals = (sub, disc, igvOn, incl = false) => {
  const R = x => Math.round(x * 100) / 100;
  if (igvOn && incl){ const total = Math.max(0, R(sub - disc)), ss = R(sub / 1.18), sd = R(disc / 1.18), base = R(ss - sd);
    return { subtotal: R(sub), discount: disc, igv: R(total - base), total, show: { sub: ss, disc: sd } }; }
  const base = Math.max(0, R(sub - disc)), igv = igvOn ? Math.round(base * 18) / 100 : 0;
  return { subtotal: R(sub), discount: disc, igv, total: R(base + igv), show: { sub: R(sub), disc } };
};
const igvModeOf = r => r?.with_igv === false ? 'sin' : r?.igv_included ? 'incl' : 'mas';

/* Diseño de los documentos impresos (cotización y guía): verde pastel, el mismo modelo de factura que aprobó Reyna (15/12) */
const DOC_CSS = `:root{--a:#2F6B35;--b:#3E8A43;--soft:#EAF4E4;--ink:#1F2A21;--mut:#526156;--line:#BFDDB2;--name:#2F6B35}
  *{box-sizing:border-box}body{font:12px/1.4 Arial,Helvetica,sans-serif;color:var(--ink);margin:0;padding:34px 34px 30px;position:relative}
  body::before{content:"";position:absolute;left:0;right:0;top:0;height:10px;background:linear-gradient(90deg,#2F6B35,#7DB86B 60%,#C9E3B8);-webkit-print-color-adjust:exact;print-color-adjust:exact}
  .hd{display:grid;grid-template-columns:150px 1fr 250px;gap:18px;align-items:center}.hd img{width:140px}
  .co{border-left:2px solid var(--line);padding-left:14px;color:var(--mut);line-height:1.55}.co b{display:block;font-size:14px;color:var(--name);margin-bottom:2px}
  .box{background:linear-gradient(160deg,#EAF4E4,#D9ECCF);border:1.6px solid #A9D09A;border-radius:14px;text-align:center;padding:12px 10px}
  .box .r{padding-bottom:7px;border-bottom:1px solid #A9D09A;font-size:12.5px}.box .t{color:var(--a);font-weight:700;font-size:16px;margin:9px 0 7px;line-height:1.25}.box .n{font-size:13px}
  .cl{display:grid;grid-template-columns:1fr 290px;gap:22px;margin:22px 0 4px}.kv{display:grid;grid-template-columns:92px 1fr;row-gap:7px;align-content:start}.kv2{grid-template-columns:130px 1fr}.kv span{font-weight:700;color:#444}
  table.it{width:100%;border-collapse:separate;border-spacing:0;margin-top:16px;border:1.4px solid var(--line);border-radius:10px;overflow:hidden}
  table.it th{background:var(--b);color:#fff;font-weight:400;padding:7px 6px;text-align:center}table.it td{padding:3px 6px;line-height:1.3;vertical-align:top;border-left:1px solid #D6EACC}table.it td:first-child{border-left:0}
  table.it tr:nth-child(even):not(.f) td{background:#F7FBF4}
  table.it tr.f td{height:60px}.r{text-align:right}.c{text-align:center}.box .r{text-align:center}
  .son{margin:9px 0 16px;font-size:11.5px}.son b{margin-right:16px;color:var(--a)}
  .bt{display:grid;grid-template-columns:1fr 250px;gap:26px;align-items:start}.obs b{display:block;margin-bottom:5px;color:var(--a)}.obs p{margin:0 0 5px;color:var(--mut)}.web{color:var(--name);font-weight:700}
  .tot{display:grid;grid-template-columns:1fr 1fr;gap:4px}.tot span{background:var(--soft);border-radius:8px;padding:4px 9px}.tot b{border:1px solid var(--line);border-radius:8px;padding:4px 9px;text-align:right;font-weight:400}
  .tot .T{background:var(--a);color:#fff;font-weight:700;font-size:13px}.tot .TV{border:1.6px solid var(--a);background:var(--soft);color:var(--a);font-weight:700;font-size:13px}
  .g2{display:grid;grid-template-columns:1fr 1fr;gap:14px;margin-top:16px}.cbox{border:1.4px solid var(--line);border-radius:10px;overflow:hidden}.cbox h4{margin:0;background:var(--b);color:#fff;padding:6px 11px;font-size:11.5px;font-weight:400}.cbox div{padding:9px 11px;line-height:1.6}.cbox i{font-style:normal;color:var(--mut)}
  .cbox table td{padding:2px 12px 2px 0}.acc div{padding:6px 11px;line-height:1.3}.acc table{border-collapse:collapse}.acc td{padding:1.5px 12px 1.5px 0;white-space:nowrap}.acc td:last-child{padding-right:0}.acc i{font-size:10.5px}.sig{display:grid;grid-template-columns:1fr 1fr;gap:70px;margin-top:56px;text-align:center}.sig div{border-top:1px solid var(--mut);padding-top:6px;color:var(--mut)}
  .foot{margin-top:28px;text-align:right;color:#666;font-size:10.5px;line-height:1.6}
  .bar{position:fixed;bottom:14px;right:14px;display:flex;gap:8px;z-index:5}.bar button{font:inherit;padding:8px 14px;border-radius:8px;border:1.5px solid var(--a);background:var(--a);color:#fff;cursor:pointer}.bar button.sec{background:#fff;color:var(--a)}.bar button:disabled{opacity:.6;cursor:wait}
  body.pdfx{width:794px;padding:38px 38px 30px;margin:0}
  *{-webkit-print-color-adjust:exact;print-color-adjust:exact}
  .qrz{display:flex;justify-content:flex-end;align-items:center;gap:14px;margin-top:22px;text-align:right;color:#555;font-size:10.5px;line-height:1.6}.qrz img{width:110px;height:110px;border:1.4px solid var(--line);border-radius:8px;padding:4px}.qrz small{color:#888}
  @media print{.bar{display:none}body{padding:14px 0 0}body::before{top:0}@page{size:A4;margin:12mm}}`;
function docHead(title, tipo, numero, over = {}){
  const e = typeof empresa === 'object' && empresa ? empresa : {}, b = typeof billing === 'object' && billing ? billing : {};
  const rs = b.razon_social || e.razon_social || "REYNA'S SUPERFOODS S.A.C.", ruc = b.ruc || e.ruc || '';
  const dir = b.direccion ? [b.direccion, [b.distrito, b.provincia, b.departamento].filter(Boolean).join(' - ')].filter(Boolean) : [e.direccion || ''];
  const c = qDefaults();
  for (const k of ['email', 'phone']) if (String(over[k] || '').trim()) c[k] = String(over[k]).trim();
  const mail = c.email || e.correo || '', pd = String(c.phone || '').replace(/\D/g, '');
  if (/^9\d{8}$/.test(pd)) c.phone = pd.replace(/(\d{3})(\d{3})(\d{3})/, '$1 $2 $3');
  const wa = String(window.REYNAS?.whatsapp || '').replace(/^51/, ''); if (!c.phone && /^9\d{8}$/.test(wa)) c.phone = wa.replace(/(\d{3})(\d{3})(\d{3})/, '$1 $2 $3');
  return { rs, ruc, html: `<!doctype html><html lang="es"><head><meta charset="utf-8"><title>${esc(title)}</title><style>${DOC_CSS}${over.css || ''}</style></head><body${over.bodyClass ? ` class="${over.bodyClass}"` : ''}><div class="bar" data-html2canvas-ignore><button type="button" data-pdf>Descargar PDF</button><button type="button" class="sec" data-print>Imprimir</button></div>
    <div class="hd"><img src="${LOGO.startsWith('data:') ? LOGO : location.origin + LOGO}" alt="Reyna's Superfoods"><div class="co"><b>${esc(rs)}</b>${dir.map(x => esc(x)).join('<br>')}${c.phone ? `<br>Cel: ${esc(c.phone)}` : ''}${mail ? `<br>${esc(mail)}` : ''}</div>
    <div class="box"><div class="r">${ruc ? 'RUC: ' + esc(ruc) : '&nbsp;'}</div><div class="t">${tipo}</div><div class="n">${over.numLabel || 'Nro.'} ${esc(numero)}</div>${over.boxExtra || ''}</div></div>` };
}
function printQuote(r){
  const w = window.open('', '_blank'); if (!w){ aMsg('Permite las ventanas emergentes para ver la cotización.', 'err'); return; }
  const c = { ...qDefaults(), ...(r.contact || {}) }, sym = CUR[r.currency] || 'S/', m = v => `${sym} ${S2(Number(v) || 0)}`;
  // las cuentas en la moneda de la cotización van primero
  const off = a => a.currency && a.currency !== (r.currency || 'PEN') ? 1 : 0, accs = [...(QSET?.accounts || [])].sort((a, b) => off(a) - off(b));
  // con "el precio ya incluye el IGV": precio e importe salen sin IGV y el IGV aparte, con el mismo total
  const incl = r.with_igv !== false && !!r.igv_included, k = incl ? 1 / 1.18 : 1;
  const sub = (r.subtotal ?? lineTotal(r.items)) * k, disc = (Number(r.discount) || 0) * k, igv = r.igv ?? 0;
  const H = docHead(`Cotización ${r.code}`, 'COTIZACIÓN', r.code, { email: c.email, phone: c.phone });
  const until = r.valid_until ? fDate(r.valid_until) : (r.valid_days != null ? fDate(new Date(new Date(r.created_at || Date.now()).getTime() + r.valid_days * 864e5)) : '-');
  const kvs = (rows, cls = '') => `<div class="kv ${cls}">${rows.filter(x => x[1]).map(([k, v]) => `<span>${esc(k)}</span><div>: ${esc(v)}</div>`).join('')}</div>`;
  const docL = DOCS[r.customer_doc_type] && r.customer_doc_type !== 'ninguno' ? DOCS[r.customer_doc_type] : r.customer_doc_type === 'extranjero' ? 'Doc. tributario' : 'Documento';
  const fill = Math.max(0, 4 - r.items.length);
  w.document.write(H.html + `
    <div class="cl">${kvs([['Señor(es)', r.customer_name || '-'], [docL, r.customer_doc || ''], ['Correo', c.customer_email], ['Teléfono', c.customer_phone]])}
    ${kvs([['Fecha', fDate(r.created_at || new Date())], ['Válida hasta', until + (r.valid_days != null ? ` (${r.valid_days} días)` : '')], ['Condición de pago', r.payment_type === 'credito' ? 'CRÉDITO' : 'CONTADO'], ['Moneda', r.currency === 'USD' ? 'DÓLARES' : 'SOLES']], 'kv2')}</div>
    <table class="it"><tr><th>Ítem</th><th>Descripción</th><th>Cantidad</th><th>U.M.</th><th>Precio Unit.</th><th>Importe</th></tr>
    ${r.items.map((i, n) => `<tr${n === r.items.length - 1 && fill ? ' class="f"' : ''}><td class="c">${n + 1}</td><td>${esc(String(i.name || '').toUpperCase())}</td><td class="r">${S2(Number(i.qty) || 0)}</td><td class="c">${esc(i.unit || 'NIU')}</td><td class="r">${incl ? V4((Number(i.price) || 0) * k) : S2(Number(i.price) || 0)}</td><td class="r">${S2((Number(i.qty) || 0) * (Number(i.price) || 0) * k)}</td></tr>`).join('')}</table>
    <div class="son"><b>SON:</b>${esc(letras(Number(r.total) || 0, r.currency))}</div>
    <div class="bt"><div class="obs"><b>Observaciones:</b>${r.notes ? `<p>${esc(r.notes)}</p>` : ''}<p>${r.with_igv !== false ? 'Precios unitarios sin IGV; el IGV se suma en el total.' : 'Precio unitario sin IGV.'}</p><p class="web">${esc(location.host)}</p></div>
    <div class="tot"><span>Subtotal</span><b>${m(sub)}</b>${disc ? `<span>Descuento</span><b>− ${m(disc)}</b>` : ''}${r.with_igv !== false ? `<span>IGV (18 %)</span><b>${m(igv)}</b>` : ''}<span class="T">TOTAL</span><b class="TV">${m(r.total)}</b></div></div>
    <div class="g2">${accs.length ? `<div class="cbox acc"><h4>Cuentas para el pago</h4><div><table>${accs.map(a => `<tr><td><b>${esc(a.bank)}</b> <i>${esc(accShort(a))}</i></td><td>${esc(a.number)}${a.note ? ` <i>${esc(a.note)}</i>` : ''}</td></tr>`).join('')}</table></div></div>` : ''}
    <div class="cbox"><h4>Condiciones</h4><div>Validez de la oferta: ${r.valid_days != null ? r.valid_days + ' días' : 'hasta ' + until}<br>Pago: ${r.payment_type === 'credito' ? 'al crédito' : 'al contado'}<br>${c.seller ? 'Atendido por: ' + esc(c.seller) + (c.seller_email ? ' · ' + esc(c.seller_email) : '') : 'Precios sujetos a stock'}</div></div></div>
    <div class="foot">Gracias por su preferencia<br>Cotización sin valor tributario</div></body></html>`);
  w.document.close(); wirePrint(w);
}
/* ---------- Representación impresa de boletas, facturas y notas de crédito (diseño verde aprobado) ----------
   El documento oficial es el XML que Factus firma y envía a SUNAT; esto es su versión para imprimir o mandar en PDF.
   Lleva lo que pide SUNAT: emisor, número, cliente, ítems, totales, monto en letras, forma de pago, QR y hash. */
let qrLib = null;
const loadQR = () => qrLib || (qrLib = new Promise((ok, fail) => { if (window.qrcode) return ok(window.qrcode); const sc = document.createElement('script'); sc.src = '/assets/js/vendor/qrcode.js'; sc.onload = () => ok(window.qrcode); sc.onerror = () => { qrLib = null; fail(new Error('qr')); }; document.head.appendChild(sc); }));
const limaDate = d => new Date(new Date(d).getTime() - 5 * 3600 * 1000).toISOString().slice(0, 10);
const dmy = iso => iso ? `${iso.slice(8, 10)}-${iso.slice(5, 7)}-${iso.slice(0, 4)}` : '';
async function printInvoice(inv){
  const w = window.open('', '_blank'); if (!w){ aMsg('Permite las ventanas emergentes para ver el PDF.', 'err'); return; }
  w.document.write('<p style="font:14px Arial;padding:30px">Preparando el comprobante…</p>');
  const b = typeof billing === 'object' && billing ? billing : {};
  const TIPO = { factura: ['01', 'FACTURA ELECTRÓNICA'], boleta: ['03', 'BOLETA DE VENTA ELECTRÓNICA'], nota_credito: ['07', 'NOTA DE CRÉDITO ELECTRÓNICA'] }[inv.doc_type] || ['01', 'FACTURA ELECTRÓNICA'];
  const num = `${inv.series}-${inv.number}`, ex = inv.extra || {}, usd = inv.currency === 'USD', sym = usd ? 'US$' : 'S/';
  const m = v => `${sym} ${S2(Number(v) || 0)}`;
  const fecha = limaDate(inv.issued_at || inv.created_at);
  const exo = inv.igv_type === 'exonerado';
  let grav = 0, exon = 0, inaf = 0, desc = 0;
  const rows = (inv.items || []).map((it, n) => {
    const qty = Number(it.qty) || 1, kind = ['gravado', 'exonerado', 'inafecto'].includes(it.igv) ? it.igv : (exo ? 'exonerado' : 'gravado'), g = kind === 'gravado';
    const val = it.value != null ? Number(it.value) : (g ? (Number(it.price) || 0) / 1.18 : Number(it.price) || 0);
    const d = Number(it.disc) || 0, vv = Math.round((val * qty - d) * 100) / 100; desc += d;
    if (kind === 'gravado') grav += vv; else if (kind === 'exonerado') exon += vv; else inaf += vv;
    return `<tr><td class="c">${n + 1}</td><td class="c">${esc(it.code || '')}</td><td>${esc(String(it.name || '').toUpperCase())}</td><td class="r">${S2(qty)}</td><td class="c">${esc(it.unit || 'NIU')}</td><td class="r">${S2(g ? val * 1.18 : val)}</td><td class="r">${V4(val)}</td><td class="r">${S2(vv)}</td></tr>`;
  });
  const op = ex.op || {}, G = op.gravadas ?? grav, E = op.exoneradas ?? exon, I = op.inafectas ?? inaf;
  const igv = inv.igv != null ? Number(inv.igv) : Math.round(G * 18) / 100;
  const docCode = { ruc: '6', dni: '1', ce: '4' }[inv.customer_doc_type] || '0';
  const hash = inv.pse_response?.respuesta?.hash || '';
  const qrText = [b.ruc, TIPO[0], inv.series, inv.number, S2(igv), S2(inv.total), fecha, docCode, inv.customer_doc || '-', hash].join('|') + '|';
  let qrImg = '';
  try { const Q = await loadQR(); const q = Q(0, 'M'); q.addData(qrText); q.make(); qrImg = q.createDataURL(4, 2); } catch {}
  const pago = ex.pago?.tipo === 'credito' ? 'CRÉDITO' : 'CONTADO';
  const cuotas = ex.pago?.tipo === 'credito' ? (ex.pago.cuotas || []) : [];
  const venc = cuotas.length ? cuotas.map(c => c.fecha).filter(Boolean).sort().pop() : fecha;
  const docL = DOCS[inv.customer_doc_type] && inv.customer_doc_type !== 'ninguno' ? DOCS[inv.customer_doc_type] : inv.customer_doc_type === 'extranjero' ? 'Doc. tributario' : 'Documento';
  const kv = (list, cls = '') => `<div class="kv ${cls}">${list.filter(x => x[1]).map(([k, v]) => `<span>${esc(k)}</span><div>: ${esc(v)}</div>`).join('')}</div>`;
  const refs = [];
  if (inv.doc_type === 'nota_credito' && ex.ref) refs.push(['Documento que modifica', `${ex.ref.serie}-${ex.ref.numero}`], ['Motivo', [ex.motivo, ex.motivo_txt].filter(Boolean).join(' - ')], ['Sustento', ex.sustento]);
  if (ex.doc_relacionado) refs.push(['Documento relacionado', ex.doc_relacionado]);
  if (inv.delivery_address) refs.push(['Lugar de entrega', inv.delivery_address]);
  const obs = [ex.observaciones];
  if (ex.detraccion?.on) obs.push(`Operación sujeta al Sistema de Pago de Obligaciones Tributarias${ex.detraccion.codigo ? ' (bien o servicio ' + ex.detraccion.codigo + ')' : ''}${ex.detraccion.cuenta ? '. Cta. Banco de la Nación: ' + ex.detraccion.cuenta : ''}${ex.detraccion.monto ? '. Monto: S/ ' + S2(Number(ex.detraccion.monto)) : ''}.`);
  const H = docHead(`${TIPO[1]} ${num}`, TIPO[1].replace(' ELECTRÓNICA', '<br>ELECTRÓNICA'), num);
  const fill = Math.max(0, 4 - rows.length);
  w.document.open();
  w.document.write(H.html + `
    <div class="cl">${kv([['Señor(es)', String(inv.customer_name || (docCode === '0' ? 'CLIENTES VARIOS' : '-')).toUpperCase()], [docL, inv.customer_doc || ''], ['Dirección', String(inv.customer_address || '').toUpperCase()]])}
    ${kv([['Fecha de emisión', dmy(fecha)], ['Fecha de vencimiento', dmy(venc)], ['Condición de pago', pago], ['Moneda', usd ? 'DÓLARES AMERICANOS' : 'SOLES']], 'kv2')}</div>
    ${refs.length ? `<div class="cbox" style="margin-top:12px"><div>${refs.filter(x => x[1]).map(([k, v]) => `<i>${esc(k)}:</i> ${esc(v)}`).join(' &nbsp;·&nbsp; ')}</div></div>` : ''}
    <table class="it"><tr><th>Ítem</th><th>Código</th><th>Descripción</th><th>Cantidad</th><th>U.M.</th><th>Precio Unit.</th><th>Valor Unit.</th><th>Valor Venta</th></tr>
    ${rows.map((r, n) => n === rows.length - 1 && fill ? r.replace('<tr>', '<tr class="f">') : r).join('')}</table>
    <div class="son"><b>SON:</b>${esc(letras(Number(inv.total) || 0, inv.currency))}</div>
    <div class="bt"><div class="obs">${obs.filter(Boolean).length ? `<b>Observaciones:</b>${obs.filter(Boolean).map(o => `<p>${esc(o)}</p>`).join('')}` : ''}
      ${cuotas.length ? `<b>Cuotas del crédito:</b><p>${cuotas.map((c, i) => `Cuota ${i + 1}: ${m(c.monto)} vence ${dmy(c.fecha)}`).join('<br>')}</p>` : ''}<p class="web">${esc(location.host)}</p></div>
    <div class="tot"><span>Op. Gravadas</span><b>${m(G)}</b><span>Op. Inafectas</span><b>${m(I)}</b><span>Op. Exoneradas</span><b>${m(E)}</b><span>Op. Gratuitas</span><b>${m(0)}</b><span>Total Descuentos</span><b>${m(desc)}</b><span>IGV (18 %)</span><b>${m(igv)}</b><span class="T">TOTAL</span><b class="TV">${m(inv.total)}</b></div></div>
    <div class="qrz">${qrImg ? `<img src="${qrImg}" alt="Código QR del comprobante">` : ''}<div>Representación impresa de la ${esc(TIPO[1])}<br>Consulte su comprobante en www.sunat.gob.pe${hash ? `<br><small>Resumen: ${esc(hash)}</small>` : ''}</div></div>
    </body></html>`);
  w.document.close(); wirePrint(w);
}
// 885.80 -> "OCHOCIENTOS OCHENTA Y CINCO CON 80/100 SOLES"
function letras(n, cur){
  const U = ['', 'UNO', 'DOS', 'TRES', 'CUATRO', 'CINCO', 'SEIS', 'SIETE', 'OCHO', 'NUEVE', 'DIEZ', 'ONCE', 'DOCE', 'TRECE', 'CATORCE', 'QUINCE', 'DIECISEIS', 'DIECISIETE', 'DIECIOCHO', 'DIECINUEVE', 'VEINTE', 'VEINTIUNO', 'VEINTIDOS', 'VEINTITRES', 'VEINTICUATRO', 'VEINTICINCO', 'VEINTISEIS', 'VEINTISIETE', 'VEINTIOCHO', 'VEINTINUEVE'];
  const D = ['', '', '', 'TREINTA', 'CUARENTA', 'CINCUENTA', 'SESENTA', 'SETENTA', 'OCHENTA', 'NOVENTA'];
  const C = ['', 'CIENTO', 'DOSCIENTOS', 'TRESCIENTOS', 'CUATROCIENTOS', 'QUINIENTOS', 'SEISCIENTOS', 'SETECIENTOS', 'OCHOCIENTOS', 'NOVECIENTOS'];
  const l100 = x => x < 30 ? U[x] : D[Math.floor(x / 10)] + (x % 10 ? ' Y ' + U[x % 10] : '');
  const l1000 = x => x === 100 ? 'CIEN' : (C[Math.floor(x / 100)] + ' ' + l100(x % 100)).trim();
  const w = x => { if (!x) return 'CERO'; const mi = Math.floor(x / 1e6), k = Math.floor(x % 1e6 / 1000), r = x % 1000; let s = '';
    if (mi) s += mi === 1 ? 'UN MILLON ' : w(mi).replace(/UNO$/, 'UN') + ' MILLONES '; if (k) s += k === 1 ? 'MIL ' : l1000(k).replace(/UNO$/, 'UN') + ' MIL '; if (r) s += l1000(r); return s.trim(); };
  const t = Math.round(n * 100), e = Math.floor(t / 100);
  return `${w(e)} CON ${String(t % 100).padStart(2, '0')}/100 ${cur === 'USD' ? 'DOLARES AMERICANOS' : 'SOLES'}`;
}

async function renderQuo(){
  const box = $('#gv_quo'); let sel = 'todas', rows = [], clients = [];
  // el vendedor ve solo sus cotizaciones (lo controla la base); la administradora ve todas, con el nombre de quien la hizo
  const who = {}; let ME = null;
  const loadWho = async () => { try {
    if (typeof aRole !== 'undefined' && aRole === 'staff'){
      if (ME) return; const [s] = await T('staff', 'select=employee_id,email');
      const [e] = s?.employee_id ? await T('employees', `select=name,email&id=eq.${Number(s.employee_id)}`) : [];
      ME = { seller: e?.name || '', seller_email: e?.email || s?.email || '' };
    } else if (!Object.keys(who).length){
      const [st, em] = await Promise.all([T('staff', 'select=user_id,employee_id,email'), T('employees', 'select=id,name')]);
      for (const x of st) who[x.user_id] = em.find(e => e.id === x.employee_id)?.name || x.email || 'Vendedor';
    }
  } catch {} };
  box.innerHTML = `<div class="bar g-top"><label class="srch">${ico('search')}<input type="search" placeholder="Buscar por cliente o número…" data-gq aria-label="Buscar cotizaciones"></label>
    <button class="btn sec" type="button" data-gqset>Datos del PDF</button><button class="btn pri" type="button" data-gnew>${ico('plus')}Nueva cotización</button></div>` + '<div data-gaccw></div><div data-gchips></div><div data-glist><p class="aempty">Cargando…</p></div><div data-ghow></div>';
  const row = r => {
    const acts = [];
    if (['pendiente','aceptada'].includes(r.status)) acts.push('<button type="button" data-gedit>Editar</button>');
    acts.push('<button type="button" data-gdup>Duplicar</button>');
    if (r.status === 'aceptada') acts.push('<button type="button" data-gdone>Marcar como facturada</button>');
    if (!['anulada','facturada'].includes(r.status)) acts.push('<button type="button" data-gvoid class="dan">Anular</button>');
    return `<article class="g-row" data-id="${r.id}">
      <div class="g-row-id"><b>${esc(r.code)}</b><small>${fDate(r.created_at)}</small></div>
      <div class="g-row-main"><b>${esc(r.customer_name || 'Cliente sin nombre')}</b><small>${r.customer_doc ? esc((DOCS[r.customer_doc_type] || '') + ' ' + r.customer_doc) + ' · ' : ''}${r.items.length} ${r.items.length === 1 ? 'producto' : 'productos'} · ${r.payment_type === 'credito' ? 'crédito' : 'contado'}${r.with_igv === false ? ' · sin IGV' : r.igv_included ? ' · IGV incluido' : ''}${who[r.created_by] ? ` · <b class="g-by">hecha por ${esc(who[r.created_by])}</b>` : ''}</small></div>
      <div class="g-row-amt">${cm(r.total, r.currency)}</div>
      <div><span class="pill ${QST[r.status][0]}">${QST[r.status][1]}</span></div>
      <div class="g-row-act">${['pendiente','aceptada'].includes(r.status) ? '<button class="btn pri sm" type="button" data-gbill>Pasar a boleta / factura</button>' : ''}<button class="btn sec sm" type="button" data-gprint>${SVG(I.print)}Ver PDF</button>${moreMenu(acts)}</div></article>`;
  };
  const draw = () => {
    const q = norm(box.querySelector('[data-gq]').value.trim());
    // si no hay cuentas bancarias guardadas, las cotizaciones salen sin ellas: se avisa
    box.querySelector('[data-gaccw]').innerHTML = QSET && !(QSET.accounts || []).length ? (typeof aRole !== 'undefined' && aRole === 'staff'
      ? '<p class="g-note warn">Las cotizaciones todavía no muestran las cuentas bancarias. Pídele a la administradora que las agregue en “Datos del PDF”.</p>'
      : '<p class="g-note warn">Tus cotizaciones todavía <b>no muestran tus cuentas bancarias</b>. <button type="button" class="lnk" data-gaccgo>Agrégalas aquí</button> (solo una vez).</p>') : '';
    box.querySelector('[data-gchips]').innerHTML = rows.length ? chipsHTML([['todas', 'Todas', rows.length], ...Object.entries(QST).map(([k, v]) => [k, v[1] + 's', rows.filter(r => r.status === k).length, v[2]])], sel) : '';
    const rs = rows.filter(r => (sel === 'todas' || r.status === sel) && (!q || norm(`${r.code} ${r.customer_name || ''} ${r.customer_doc || ''}`).includes(q)));
    box.querySelector('[data-glist]').innerHTML = !rows.length ? emptyHTML(SVG('<path d="M7 3h8l4 4v14H7z"/><path d="M15 3v4h4"/><path d="M10 12h6M10 16h6"/>'), 'Todavía no hay cotizaciones', 'Arma un presupuesto con tus productos, descárgalo en PDF y envíalo por WhatsApp. Si el cliente acepta, lo pasas a boleta o factura con un clic.', 'Nueva cotización')
      : rs.length ? `<div class="g-rows">${rs.map(row).join('')}</div>` : '<p class="aempty">No hay cotizaciones con ese filtro.</p>';
    box.querySelector('[data-ghow]').innerHTML = rows.length < 3 ? stepsHTML('Así funciona una cotización', ['Toca <b>“Nueva cotización”</b>, escribe el cliente y los productos.', 'Toca <b>“Ver PDF”</b> para guardarla o imprimirla y enviarla.', 'Si el cliente acepta, toca <b>“Pasar a boleta / factura”</b> y se llena sola.']) : '';
  };
  const load = async () => { try { [rows, clients] = await Promise.all([T('quotes', 'select=*&order=created_at.desc&limit=1000'), T('customers', 'select=id,name,doc_type,doc_number,phone,email&order=name.asc&limit=2000'), loadProds(), loadQSet(), loadWho()]); draw(); } catch (err) { box.querySelector('[data-glist]').innerHTML = `<p class="aempty">${esc(gErr(err))}</p>`; } };

  const openSettings = async () => {
    await loadQSet(); const d = qDefaults();
    drawer('Datos del PDF de cotización', `<p class="hint">Salen en cada cotización. Puedes cambiarlos en una cotización puntual sin tocar estos. Solo los ve quien entra al panel.</p><div class="grid2">
      <label class="af">Correo de contacto<input class="a-in" name="email" type="email" maxlength="120" value="${esc(d.email)}"></label>
      <label class="af">Teléfono / WhatsApp<input class="a-in" name="phone" maxlength="30" value="${esc(d.phone)}"></label>
      <label class="af">Vendedor (firma)<input class="a-in" name="seller" maxlength="120" value="${esc(d.seller)}" placeholder="Ej.: Flor Huamán"></label>
      <label class="af">Correo del vendedor<input class="a-in" name="seller_email" type="email" maxlength="120" value="${esc(d.seller_email)}"></label>
      </div>
      <h3 class="sub">Cuentas bancarias</h3><p class="hint">Salen en cada cotización para que tu cliente te pague. Agrega una fila por cuenta (también el CCI y la de detracción si quieres).</p>
      <div class="g-accs" data-accs>${((QSET.accounts || []).length ? QSET.accounts : [{}]).map(accRow).join('')}</div>
      <button class="btn ghost sm" type="button" data-aadd>${ico('plus')}Agregar cuenta</button>`, async () => {
      const rowsA = [...gForm.querySelectorAll('[data-accs] .g-acc')].map(r => { const g = k => r.querySelector(`[data-a="${k}"]`).value.trim(), b = g('bank');
        return { bank: b === 'otro' ? g('bank_other') : b, other: b === 'otro', type: g('type'), currency: g('currency') || 'PEN', number: g('number'), note: g('note') }; })
        .filter(a => a.bank || a.other || a.number || a.note);
      if (rowsA.some(a => !a.bank)) return bad(rowsA.some(a => a.other && !a.bank) ? 'Escribe el nombre del banco.' : 'Elige el banco de cada cuenta.');
      if (rowsA.some(a => !a.type)) return bad('Elige el tipo de cada cuenta (corriente, ahorros, CCI…).');
      if (rowsA.some(a => !a.number)) return bad('Escribe el número de cada cuenta.');
      const accounts = rowsA.map(({ other, ...a }) => a);
      const v = { email: gForm.email.value.trim(), phone: gForm.phone.value.trim(), seller: gForm.seller.value.trim(), seller_email: gForm.seller_email.value.trim(), accounts };
      await sb('/rest/v1/quote_settings?on_conflict=id', { method:'POST', auth:true, prefer:'resolution=merge-duplicates,return=minimal', body:{ id:1, value:v, updated_at:new Date().toISOString() } });
      QSET = v; aMsg(accounts.length ? `Listo: ${accounts.length === 1 ? 'la cuenta ya sale' : 'las ' + accounts.length + ' cuentas ya salen'} en tus cotizaciones.` : 'Listo: los datos del PDF quedaron guardados.'); draw(); return true;
    }, 'Guardar datos');
    const accBox = gForm.querySelector('[data-accs]');
    gForm.querySelector('[data-aadd]').addEventListener('click', () => { accBox.insertAdjacentHTML('beforeend', accRow()); accBox.lastElementChild.querySelector('select').focus(); });
    // "Otro banco…" muestra el campo para escribirlo; Yape o Plin ponen el tipo "Celular"
    accBox.addEventListener('change', e => { const s = e.target.closest('[data-a="bank"]'); if (!s) return; const row = s.closest('.g-acc'), o = row.querySelector('[data-a="bank_other"]'), t = row.querySelector('[data-a="type"]');
      o.hidden = s.value !== 'otro'; if (!o.hidden) o.focus(); if (/^(Yape|Plin)$/.test(s.value) && !t.value) t.value = 'Celular'; });
    accBox.addEventListener('click', e => { const b = e.target.closest('[data-adel]'); if (!b) return; b.closest('.g-acc').remove(); if (!accBox.children.length) accBox.insertAdjacentHTML('beforeend', accRow()); });
  };

  const open = (r, copy) => {
    // la cotización del vendedor sale "Atendido por" él (su nombre de Empleados)
    const d = { ...qDefaults(), ...(ME?.seller ? ME : {}) }, c = { ...d, ...(r?.contact || {}) };
    const title = copy ? `Copia de ${r.code}` : r ? `Editar ${r.code}` : 'Nueva cotización';
    drawer(title, `<h3 class="sub">Cliente</h3><datalist id="gCliList">${clients.map(x => `<option value="${esc(x.name)}">${esc(x.doc_number || '')}</option>`).join('')}</datalist><div class="grid2">
      <label class="af span2">Nombre o razón social<input class="a-in" name="cname" list="gCliList" maxlength="200" value="${esc(r?.customer_name || '')}" placeholder="Escríbelo o elige uno de tus clientes guardados"></label>
      <label class="af">Documento<select class="a-in" name="dt">${Object.entries(DOCS).map(([k, v]) => `<option value="${k}"${(r?.customer_doc_type || 'ruc') === k ? ' selected' : ''}>${v}</option>`).join('')}</select></label>
      <label class="af">Número<input class="a-in" name="doc" maxlength="15" value="${esc(r?.customer_doc || '')}"><small class="doc-st" data-gdst>Con RUC o DNI completo se llena solo el nombre.</small></label>
      <label class="af">Correo del cliente<input class="a-in" name="cmail" type="email" maxlength="120" value="${esc(c.customer_email || '')}"></label>
      <label class="af">Teléfono del cliente<input class="a-in" name="cphone" maxlength="30" value="${esc(c.customer_phone || '')}"></label></div>
      <h3 class="sub">Productos</h3>${linesHTML(r?.items || [], 'Precio c/u', r?.currency || 'PEN')}
      <h3 class="sub">Condiciones</h3><div class="grid2">
      <label class="af">Moneda<select class="a-in" name="cur"><option value="PEN"${(r?.currency || 'PEN') === 'PEN' ? ' selected' : ''}>Soles (S/)</option><option value="USD"${r?.currency === 'USD' ? ' selected' : ''}>Dólares (US$)</option></select></label>
      <label class="af">Tipo de pago<select class="a-in" name="pay"><option value="contado">Contado</option><option value="credito"${r?.payment_type === 'credito' ? ' selected' : ''}>Crédito</option></select></label>
      <label class="af">Validez de la oferta (días)<input class="a-in" name="vdays" inputmode="numeric" maxlength="3" value="${esc(r?.valid_days ?? 10)}"></label>
      <label class="af">Descuento (monto)<input class="a-in" name="disc" inputmode="decimal" value="${r?.discount ? S2(Number(r.discount)) : ''}" placeholder="0.00"></label>
      <label class="af span2">IGV<select class="a-in" name="igvMode">${[['mas', 'Precios sin IGV: se suma el 18 % al total'], ['sin', 'Sin IGV (acuerdo sin factura)'], ['incl', 'El precio ya incluye el IGV (el total no cambia)']].map(([v, t]) => `<option value="${v}"${igvModeOf(r) === v ? ' selected' : ''}>${t}</option>`).join('')}</select></label></div>
      <div class="g-qtot" data-gqtot></div>
      <details class="g-det"><summary>Contacto y vendedor que salen en esta cotización</summary><div class="grid2">
      <label class="af">Correo<input class="a-in" name="email" type="email" maxlength="120" value="${esc(c.email)}"></label>
      <label class="af">Teléfono<input class="a-in" name="phone" maxlength="30" value="${esc(c.phone)}"></label>
      <label class="af">Vendedor<input class="a-in" name="seller" maxlength="120" value="${esc(c.seller)}"></label>
      <label class="af">Correo del vendedor<input class="a-in" name="semail" type="email" maxlength="120" value="${esc(c.seller_email)}"></label></div>
      <p class="hint">Cámbialos si cotizas a nombre de otra persona. Los datos de siempre se editan en “Datos del PDF”.</p></details>
      <label class="af">Observaciones para el cliente<textarea class="a-in" name="notes" rows="2" maxlength="1000" placeholder="Ej.: envío a coordinar · entrega en 48 h">${esc(r?.notes || '')}</textarea></label>`, async () => {
      let ls; try { ls = readLines(); } catch (err) { return bad(err.message); }
      const vd = gForm.vdays.value.trim() === '' ? null : Math.round(num(gForm.vdays.value));
      if (vd != null && (vd < 0 || vd > 365)) return bad('La validez va de 0 a 365 días.');
      const mode = gForm.igvMode.value, tt = quoteTotals(lineTotal(ls), num(gForm.disc.value), mode !== 'sin', mode === 'incl');
      if (tt.discount > tt.subtotal) return bad('El descuento no puede ser mayor que el subtotal.');
      const cname = gForm.cname.value.trim(), cl = clients.find(x => x.name === cname);
      const body = { customer_id: cl ? cl.id : null, customer_name: cname || null, customer_doc_type: gForm.dt.value,
        customer_doc: gForm.dt.value === 'ninguno' ? null : (gForm.doc.value.trim() || null), items: ls, currency: gForm.cur.value, payment_type: gForm.pay.value,
        valid_days: vd, valid_until: vd != null ? new Date(Date.now() - 5 * 3600e3 + vd * 864e5).toISOString().slice(0, 10) : null,
        with_igv: mode !== 'sin', igv_included: mode === 'incl', discount: tt.discount, subtotal: tt.subtotal, igv: tt.igv, total: tt.total, notes: gForm.notes.value.trim() || null,
        contact: { email: gForm.email.value.trim(), phone: gForm.phone.value.trim(), seller: gForm.seller.value.trim(), seller_email: gForm.semail.value.trim(), customer_email: gForm.cmail.value.trim(), customer_phone: gForm.cphone.value.trim() } };
      const saved = r && !copy ? (await UPD('quotes', r.id, body))[0] : (await INS('quotes', body))[0];
      if (!cl) rememberCustomer({ doc_type: body.customer_doc_type, doc_number: body.customer_doc, name: cname, phone: gForm.cphone.value, email: gForm.cmail.value });
      aMsg(`Listo: cotización ${saved?.code || ''} guardada.`); await load();
      if (saved) printQuote(saved);
      return true;
    }, 'Guardar y ver PDF');
    const sym = () => CUR[gForm.cur.value] || 'S/';
    const showTot = sub => {
      const mode = gForm.igvMode.value, on = mode !== 'sin', tt = quoteTotals(sub ?? 0, num(gForm.disc.value), on, mode === 'incl'), y = sym();
      const igvIn = R2 => S2(tt.total - Math.round(tt.total / 1.18 * 100) / 100);
      gForm.querySelector('[data-gqtot]').innerHTML = `<div><span>Subtotal${mode === 'incl' ? ' (sin IGV)' : ''}</span><b>${y} ${S2(tt.show.sub)}</b></div>${tt.discount ? `<div><span>Descuento</span><b>− ${y} ${S2(tt.show.disc)}</b></div>` : ''}<div><span>IGV (18 %)</span><b>${on ? y + ' ' + S2(tt.igv) : 'No incluye'}</b></div><div class="big"><span>Total</span><b>${y} ${S2(tt.total)}</b></div>`
        + (!(tt.total > 0) ? '' : mode === 'sin'
          ? `<p class="g-note">Si después el cliente pide factura, cambia el IGV a <b>“El precio ya incluye el IGV”</b> y guarda: el total sigue en ${y} ${S2(tt.total)} y la cotización muestra el IGV (${y} ${igvIn()}).</p>`
          : mode === 'incl' ? `<p class="g-note">Los precios que escribiste ya traen el IGV: en el PDF salen sin IGV y el IGV (${y} ${S2(tt.igv)}) se suma hasta el mismo total de ${y} ${S2(tt.total)}.</p>` : '');
    };
    let lastSub = 0;
    const recalc = wireLines('price', sub => { lastSub = sub; showTot(sub); });
    gForm.querySelector('.g-total').hidden = true;
    ['disc', 'igvMode'].forEach(k => gForm[k].addEventListener(k === 'disc' ? 'input' : 'change', () => showTot(lastSub)));
    gForm.cur.addEventListener('change', () => { gForm.querySelector('[data-gtotal]').dataset.cur = gForm.cur.value; recalc(); });
    wireDocLookup({ typeOf: () => gForm.dt.value, numEl: gForm.doc, nameEl: gForm.cname, stEl: gForm.querySelector('[data-gdst]') });
    gForm.cname.addEventListener('change', () => { const x = clients.find(y => y.name === gForm.cname.value.trim()); if (x){ gForm.dt.value = x.doc_type || 'dni'; gForm.doc.value = x.doc_number || ''; if (x.email && !gForm.cmail.value) gForm.cmail.value = x.email; if (x.phone && !gForm.cphone.value) gForm.cphone.value = x.phone; } });
  };

  box.querySelector('[data-gq]').addEventListener('input', draw);
  box.querySelector('[data-gqset]').addEventListener('click', openSettings);
  box.querySelector('[data-gaccw]').addEventListener('click', e => { if (e.target.closest('[data-gaccgo]')) openSettings(); });
  box.addEventListener('click', async e => {
    if (e.target.closest('[data-gnew]')) return open(null);
    const ch = e.target.closest('[data-chip]'); if (ch){ sel = ch.dataset.chip; return draw(); }
    const el = e.target.closest('[data-id]'); if (!el) return;
    const r = rows.find(x => String(x.id) === el.dataset.id); if (!r) return;
    try {
      if (e.target.closest('[data-gedit]')) open(r);
      if (e.target.closest('[data-gdup]')) open(r, true);
      if (e.target.closest('[data-gprint]')) printQuote(r);
      if (e.target.closest('[data-gbill]')){
        // en la cotización los precios van sin IGV: pasan como "valor unitario" (igual que SUNAT), con el descuento repartido
        const sub = r.subtotal ?? lineTotal(r.items), f = sub > 0 ? Math.max(0, 1 - (Number(r.discount) || 0) / sub) : 1;
        openBill({ code: r.code, customer_name: r.customer_name || '', cdt: r.customer_doc_type && r.customer_doc_type !== 'ninguno' ? r.customer_doc_type : (r.customer_doc_type || 'dni'), cdoc: r.customer_doc || '',
          doc: r.customer_doc_type === 'ruc' ? 'factura' : 'boleta', currency: r.currency || 'PEN', pago: r.payment_type,
          items: r.items.map(i => ({ name: i.name, qty: i.qty, unit: i.unit, pid: i.pid, value: r.with_igv === false || r.igv_included ? Math.round(i.price * f / 1.18 * 1e6) / 1e6 : Math.round(i.price * f * 1e6) / 1e6, igv: 'gravado' })) });
        if (r.status === 'pendiente'){ await UPD('quotes', r.id, { status:'aceptada' }); r.status = 'aceptada'; draw(); }
        aMsg(`La cotización ${r.code} se copió a la ${r.customer_doc_type === 'ruc' ? 'factura' : 'boleta'}${r.with_igv === false || r.igv_included ? ` con el mismo precio (${CUR[r.currency] || 'S/'} ${S2(Number(r.total) || 0)}, el IGV va incluido)` : ''}. Revisa y toca “Emitir”.`);
      }
      if (e.target.closest('[data-gdone]')){ await UPD('quotes', r.id, { status:'facturada' }); aMsg(`${r.code} marcada como facturada.`); await load(); }
      if (e.target.closest('[data-gvoid]') && confirm(`¿Anular la cotización ${r.code}?`)){ await UPD('quotes', r.id, { status:'anulada' }); aMsg(`${r.code} anulada.`); await load(); }
    } catch (err) { aMsg('No se pudo completar. ' + gErr(err), 'err'); }
  });
  await load();
}

/* ---------- COMPRAS ---------- */
const METHODS = [['efectivo','Efectivo'],['yape','Yape'],['plin','Plin'],['transferencia','Transferencia'],['tarjeta','Tarjeta'],['otro','Otro']];
const ECATS = ['Transporte y delivery','Envases y bolsas','Servicios (luz, agua, internet)','Alquiler','Sueldos','Publicidad','Impuestos y trámites','Materia prima','Otros'];
const monthKey = d => new Date(new Date(String(d).length === 10 ? d + 'T12:00:00' : d).getTime() - (String(d).length === 10 ? 0 : 5 * 3600e3)).toISOString().slice(0, 7);
const monthName = k => { const t = new Intl.DateTimeFormat('es-PE', { month:'long', year:'numeric' }).format(new Date(k + '-15T12:00:00')); return t.charAt(0).toUpperCase() + t.slice(1); };
async function renderCom(){
  const box = $('#gv_com'); let rows = [], exps = [], sups = [], tab = 'compras', mon = monthKey(new Date().toISOString());
  box.innerHTML = `<div class="g-kpis" data-gk></div><div class="bar g-top"><select class="a-in g-mon" data-gmon aria-label="Mes"></select><label class="srch">${ico('search')}<input type="search" placeholder="Buscar…" data-gq aria-label="Buscar"></label>
    <button class="btn sec" type="button" data-gexp>${ico('plus')}Registrar gasto</button><button class="btn pri" type="button" data-gnew>${ico('plus')}Registrar compra</button></div><div data-gchips></div><div data-glist><p class="aempty">Cargando…</p></div><div data-ghow></div>`;
  const inMon = d => mon === 'todos' || monthKey(d) === mon;
  const sumPEN = (list, f) => list.filter(x => (x.currency || 'PEN') === 'PEN').reduce((t, x) => t + Number(f(x)), 0);
  const purRow = r => `<article class="g-row" data-id="${r.id}" data-k="p">
    <div class="g-row-id"><b>${fDate(r.created_at)}</b><small>${r.doc_ref ? 'Doc. ' + esc(r.doc_ref) : 'Sin documento'}</small></div>
    <div class="g-row-main"><b>${esc(r.supplier_name || 'Sin proveedor')}</b><small>${r.items.slice(0, 3).map(i => `${qty(i.qty)} ${uShort(i.unit).toLowerCase()} ${esc(i.name)}`).join(', ')}${r.items.length > 3 ? '…' : ''}</small></div>
    <div class="g-row-amt">${cm(r.total, r.currency)}</div><div><span class="pill blue">Compra</span></div>
    <div class="g-row-act"><button class="btn sec sm" type="button" data-gview>Ver detalle</button></div></article>`;
  const expRow = r => `<article class="g-row" data-id="${r.id}" data-k="e">
    <div class="g-row-id"><b>${fDate(r.date)}</b><small>${esc(r.method || '')}</small></div>
    <div class="g-row-main"><b>${esc(r.description)}</b><small>${esc(r.category)}${r.notes ? ' · ' + esc(r.notes) : ''}</small></div>
    <div class="g-row-amt neg">${cm(r.amount, r.currency)}</div><div><span class="pill amber">Gasto</span></div>
    <div class="g-row-act">${moreMenu(['<button type="button" data-gedit>Editar</button>', '<button type="button" data-gdel class="dan">Eliminar</button>'])}</div></article>`;
  const draw = () => {
    const q = norm(box.querySelector('[data-gq]').value.trim());
    const months = [...new Set([...rows.map(r => monthKey(r.created_at)), ...exps.map(r => monthKey(r.date)), monthKey(new Date().toISOString())])].sort().reverse();
    box.querySelector('[data-gmon]').innerHTML = '<option value="todos">Todos los meses</option>' + months.map(k => `<option value="${k}"${k === mon ? ' selected' : ''}>${monthName(k)}</option>`).join('');
    const P = rows.filter(r => inMon(r.created_at)), E = exps.filter(r => inMon(r.date));
    const tp = sumPEN(P, x => x.total), te = sumPEN(E, x => x.amount);
    box.querySelector('[data-gk]').innerHTML = `<div class="g-kpi"><span>Compras ${mon === 'todos' ? '(todo)' : 'del mes'}</span><b>S/ ${S2(tp)}</b></div><div class="g-kpi"><span>Gastos ${mon === 'todos' ? '(todo)' : 'del mes'}</span><b>S/ ${S2(te)}</b></div><div class="g-kpi big"><span>Total que salió</span><b>S/ ${S2(tp + te)}</b></div>`;
    box.querySelector('[data-gchips]').innerHTML = chipsHTML([['compras', 'Compras', P.length, '#2F6FD6'], ['gastos', 'Gastos', E.length, '#E0A100'], ['todo', 'Todo', P.length + E.length]], tab);
    const list = [...(tab !== 'gastos' ? P.map(r => ({ d: r.created_at, h: purRow(r), t: `${r.supplier_name || ''} ${r.doc_ref || ''} ${r.items.map(i => i.name).join(' ')}` })) : []),
      ...(tab !== 'compras' ? E.map(r => ({ d: r.date + 'T12:00:00', h: expRow(r), t: `${r.description} ${r.category}` })) : [])]
      .filter(x => !q || norm(x.t).includes(q)).sort((x, y) => String(y.d).localeCompare(String(x.d)));
    box.querySelector('[data-glist]').innerHTML = !rows.length && !exps.length ? emptyHTML(SVG(ICONS.com), 'Todavía no registraste compras ni gastos', 'Registra lo que le compras a tus proveedores (sube el stock) y tus gastos del mes (delivery, bolsas, servicios). Así sabes cuánto sale cada mes.', 'Registrar compra')
      : list.length ? `<div class="g-rows">${list.map(x => x.h).join('')}</div>` : '<p class="aempty">No hay movimientos con ese filtro.</p>';
    box.querySelector('[data-ghow]').innerHTML = rows.length + exps.length < 3 ? stepsHTML('¿Compra o gasto?', ['<b>Compra:</b> mercadería o insumos de un proveedor. Sube el stock de tu inventario.', '<b>Gasto:</b> todo lo demás que pagas (delivery, bolsas, luz, publicidad). No toca el stock.', 'Arriba ves cuánto salió en el mes que elijas.']) : '';
  };
  const load = async () => { try { [rows, exps, sups] = await Promise.all([T('purchases', 'select=*&order=created_at.desc&limit=2000'), T('expenses', 'select=*&order=date.desc,id.desc&limit=3000'), T('suppliers', 'select=id,name&order=name.asc'), loadProds()]); draw(); } catch (err) { box.querySelector('[data-glist]').innerHTML = `<p class="aempty">${esc(gErr(err))}</p>`; } };
  const openPur = () => {
    drawer('Registrar compra', `<div class="grid2"><label class="af">Proveedor<select class="a-in" name="sid"><option value="">— Sin proveedor —</option>${sups.map(s => `<option value="${s.id}">${esc(s.name)}</option>`).join('')}</select>${sups.length ? '' : '<small>Agrégalos en “Proveedores”.</small>'}</label>
      <label class="af">N.° de factura o guía del proveedor<input class="a-in" name="ref" maxlength="60" placeholder="Ej.: F001-2345"></label>
      <label class="af">Moneda<select class="a-in" name="cur"><option value="PEN">Soles (S/)</option><option value="USD">Dólares (US$)</option></select></label>
      <label class="af">Notas<input class="a-in" name="notes" maxlength="1000"></label></div>
      <h3 class="sub">Productos comprados</h3>${linesHTML([], 'Costo c/u')}<p class="hint">Al guardar, sube el stock de los productos de tu inventario. Si la compra es en soles, también se actualiza su costo.</p>`, async () => {
      let ls; try { ls = readLines(); } catch (err) { return bad(err.message); }
      const sup = sups.find(s => String(s.id) === gForm.sid.value), ref = gForm.ref.value.trim() || null, cur = gForm.cur.value;
      // compra + stock + costo en un solo paso: si algo falla no queda nada a medias
      await sb('/rest/v1/rpc/register_purchase', { method:'POST', auth:true, body:{ p: { supplier_id: sup ? sup.id : null, supplier_name: sup ? sup.name : null, doc_ref: ref,
        items: ls, total: lineTotal(ls), currency: cur, notes: gForm.notes.value.trim() || null, note: sup ? `Compra a ${sup.name}` : 'Compra' } } });
      aMsg('Compra registrada: el stock ya se actualizó.'); await load(); return true;
    }, 'Guardar compra');
    gForm.cur.addEventListener('change', () => { gForm.querySelector('[data-gtotal]').dataset.cur = gForm.cur.value; gForm.querySelector('[data-glines]').dispatchEvent(new Event('input')); });
    wireLines('cost');
  };
  const openExp = r => {
    drawer(r ? 'Editar gasto' : 'Registrar gasto', `<p class="hint">Todo lo que pagas y no es mercadería: delivery, bolsas, servicios, publicidad…</p><div class="grid2">
      <label class="af span2">¿En qué se gastó? *<input class="a-in" name="desc" maxlength="300" required value="${esc(r?.description || '')}" placeholder="Ej.: Delivery a Surco (pedido R-120)"></label>
      <label class="af">Categoría<select class="a-in" name="cat">${ECATS.map(c => `<option${(r?.category || 'Otros') === c ? ' selected' : ''}>${c}</option>`).join('')}</select></label>
      <label class="af">Fecha<input class="a-in" name="date" type="date" value="${r?.date || today()}"></label>
      <label class="af">Monto *<input class="a-in" name="amt" inputmode="decimal" required value="${r ? S2(Number(r.amount)) : ''}"></label>
      <label class="af">Moneda<select class="a-in" name="cur"><option value="PEN">Soles (S/)</option><option value="USD"${r?.currency === 'USD' ? ' selected' : ''}>Dólares (US$)</option></select></label>
      <label class="af">¿Cómo se pagó?<select class="a-in" name="met">${METHODS.map(([v, t]) => `<option value="${t}"${r?.method === t ? ' selected' : ''}>${t}</option>`).join('')}</select></label>
      <label class="af">Notas<input class="a-in" name="notes" maxlength="500" value="${esc(r?.notes || '')}"></label></div>`, async () => {
      const a = num(gForm.amt.value), d = gForm.desc.value.trim();
      if (!d) return bad('Escribe en qué se gastó.'); if (!(a > 0)) return bad('Escribe un monto mayor a 0.');
      const body = { description: d, category: gForm.cat.value, date: gForm.date.value || today(), amount: a, currency: gForm.cur.value, method: gForm.met.value, notes: gForm.notes.value.trim() || null };
      if (r) await UPD('expenses', r.id, body); else await INS('expenses', body);
      aMsg('Gasto guardado.'); await load(); return true;
    }, 'Guardar gasto');
  };
  box.querySelector('[data-gq]').addEventListener('input', draw);
  box.querySelector('[data-gmon]').addEventListener('change', e => { mon = e.target.value; draw(); });
  box.querySelector('[data-gexp]').addEventListener('click', () => openExp(null));
  box.addEventListener('click', async e => {
    if (e.target.closest('[data-gnew]')) return openPur();
    const ch = e.target.closest('[data-chip]'); if (ch){ tab = ch.dataset.chip; return draw(); }
    const el = e.target.closest('[data-id]'); if (!el) return;
    if (el.dataset.k === 'e'){
      const r = exps.find(x => String(x.id) === el.dataset.id); if (!r) return;
      if (e.target.closest('[data-gedit]')) openExp(r);
      if (e.target.closest('[data-gdel]') && confirm(`¿Eliminar el gasto "${r.description}"?`)){ try { await DEL('expenses', r.id); aMsg('Gasto eliminado.'); await load(); } catch (err) { aMsg('No se pudo eliminar. ' + gErr(err), 'err'); } }
      return;
    }
    if (!e.target.closest('[data-gview]')) return;
    const r = rows.find(x => String(x.id) === el.dataset.id); if (!r) return;
    drawer(`Compra · ${r.supplier_name || 'Sin proveedor'}`, `<div class="g-prod-h"><b>${fDT(r.created_at)}</b><span>${r.doc_ref ? 'Doc. ' + esc(r.doc_ref) : 'Sin documento'}</span></div>
      <div class="g-hist">${r.items.map(i => `<div><span class="g-q up">${qty(i.qty)}</span><span><b>${esc(i.name)}</b><small>${uShort(i.unit)} · ${cm(i.price, r.currency)} c/u</small></span><span class="g-when">${cm(i.qty * i.price, r.currency)}</span></div>`).join('')}</div>
      <p class="g-total">Total: <b>${cm(r.total, r.currency)}</b></p>${r.notes ? `<p class="hint">${esc(r.notes)}</p>` : ''}`, null);
  });
  await load();
}

/* ---------- CAJA ---------- */
const MV = { venta:['green','Venta','+'], ingreso:['blue','Ingreso','+'], egreso:['amber','Gasto','−'] };
async function renderCaja(){
  const box = $('#gv_caja'); box.innerHTML = '<p class="aempty">Cargando…</p>';
  let sessions, emps, moves = [];
  try { [sessions, emps] = await Promise.all([T('cash_sessions', 'select=*&order=opened_at.desc&limit=200'), T('employees', 'select=id,name&active=eq.true&order=name.asc')]); }
  catch (err) { box.innerHTML = `<p class="aempty">${esc(gErr(err))}</p>`; return; }
  const open = sessions.find(s => !s.closed_at), closed = sessions.filter(s => s.closed_at);
  if (open) try { moves = await T('cash_moves', `select=*&session_id=eq.${open.id}&order=created_at.desc`); } catch {}
  const sum = (k, m) => moves.filter(x => x.kind === k && (!m || x.method === m)).reduce((s, x) => s + Number(x.amount), 0);
  const efectivo = open ? Number(open.opening_amount) + sum('venta', 'efectivo') + sum('ingreso', 'efectivo') - sum('egreso', 'efectivo') : 0;
  const byMethod = METHODS.map(([k, t]) => [t, sum('venta', k)]).filter(x => x[1]);
  const hist = closed.length ? `<h3 class="g-h">Cajas anteriores</h3><div class="g-rows">${closed.slice(0, 30).map(s => { const d = /Diferencia S\/ (-?[\d.]+)/.exec(s.notes || ''); return `<article class="g-row g-row-c">
      <div class="g-row-id"><b>${fDate(s.opened_at)}</b><small>${fT(s.opened_at)} a ${fT(s.closed_at)}</small></div>
      <div class="g-row-main"><b>${esc(s.employee_name || 'Sin asignar')}</b><small>Empezó con S/ ${S2(s.opening_amount)} · contó S/ ${S2(s.closing_amount ?? 0)}</small></div>
      <div><span class="pill ${d ? 'amber' : 'green'}">${d ? 'Diferencia S/ ' + d[1] : 'Cuadró'}</span></div></article>`; }).join('')}</div>` : '';
  box.innerHTML = open ? `<div class="g-caja on">
      <div class="g-caja-h"><span class="g-dot-live" aria-hidden="true"></span><div><h3>Caja abierta · ${esc(open.employee_name || 'Sin asignar')}</h3><p>Desde ${fDT(open.opened_at)} · empezó con S/ ${S2(open.opening_amount)}</p></div></div>
      <div class="g-kpis"><div class="g-kpi big"><span>Debe haber en efectivo</span><b>S/ ${S2(efectivo)}</b></div><div class="g-kpi"><span>Ventas</span><b>S/ ${S2(sum('venta'))}</b></div><div class="g-kpi"><span>Otros ingresos</span><b>S/ ${S2(sum('ingreso'))}</b></div><div class="g-kpi"><span>Gastos</span><b>S/ ${S2(sum('egreso'))}</b></div></div>
      ${byMethod.length ? `<div class="g-methods">${byMethod.map(([t, v]) => `<span>${t} <b>S/ ${S2(v)}</b></span>`).join('')}</div>` : ''}
      <div class="g-caja-act"><button class="btn pri" type="button" data-cm="venta">${ico('plus')}Registrar venta</button><button class="btn sec" type="button" data-cm="ingreso">+ Otro ingreso</button><button class="btn sec" type="button" data-cm="egreso">− Gasto</button><button class="btn ghost" type="button" data-cclose>Cerrar caja</button></div></div>
      <h3 class="g-h">Movimientos de hoy</h3>${moves.length ? `<div class="g-rows">${moves.map(m => `<article class="g-row g-row-c"><div class="g-row-id"><b>${fT(m.created_at)}</b><small>${esc((METHODS.find(x => x[0] === m.method) || [, m.method])[1])}</small></div>
        <div class="g-row-main"><b>${MV[m.kind][1]}</b><small>${esc(m.note || '')}</small></div><div class="g-row-amt ${m.kind === 'egreso' ? 'neg' : ''}">${MV[m.kind][2]} S/ ${S2(m.amount)}</div></article>`).join('')}</div>` : '<p class="aempty">Todavía no hay movimientos. Toca “Registrar venta” cuando vendas algo.</p>'}${hist}`
    : `<div class="g-caja"><span class="g-empty-ic">${SVG(ICONS.caja)}</span><h3>La caja está cerrada</h3><p>Elige quién atiende hoy y con cuánto efectivo empieza. Al final del día la cierras y el sistema te dice si cuadró.</p>
      <div class="g-caja-form"><label class="af">¿Quién atiende?<select class="a-in" id="cEmp"><option value="">— Elige —</option>${emps.map(e => `<option value="${e.id}"${emps.length === 1 ? ' selected' : ''}>${esc(e.name)}</option>`).join('')}</select>${emps.length ? '' : '<small>Agrega tu equipo en “Empleados”.</small>'}</label>
      <label class="af">Efectivo inicial (S/)<input class="a-in" id="cIni" inputmode="decimal" value="0.00"></label>
      <button class="btn pri" type="button" data-copen>Abrir caja</button></div></div>${hist}`;
  box.querySelector('[data-copen]')?.addEventListener('click', async () => {
    const e = emps.find(x => String(x.id) === $('#cEmp').value);
    try { await INS('cash_sessions', { employee_id: e ? e.id : null, employee_name: e ? e.name : null, opening_amount: num($('#cIni').value) }); aMsg('Caja abierta.'); renderCaja(); }
    catch (err) { aMsg('No se pudo abrir la caja. ' + gErr(err), 'err'); }
  });
  box.querySelectorAll('[data-cm]').forEach(b => b.addEventListener('click', () => {
    const k = b.dataset.cm;
    drawer({ venta:'Registrar venta', ingreso:'Registrar otro ingreso', egreso:'Registrar gasto' }[k], `<div class="grid2">
      <label class="af">Monto (S/) *<input class="a-in" name="amt" inputmode="decimal" required></label>
      <label class="af">¿Cómo se pagó?<select class="a-in" name="met">${METHODS.map(([v, t]) => `<option value="${v}">${t}</option>`).join('')}</select></label>
      <label class="af span2">Detalle<input class="a-in" name="note" maxlength="300" placeholder="${k === 'egreso' ? 'Ej.: pasajes, bolsas, delivery' : 'Ej.: boleta B002-15'}"></label></div>`, async () => {
      const a = num(gForm.amt.value); if (!(a > 0)) return bad('Escribe un monto mayor a 0.');
      await INS('cash_moves', { session_id: open.id, kind: k, amount: a, method: gForm.met.value, note: gForm.note.value.trim() || null });
      aMsg('Movimiento registrado.'); renderCaja(); return true;
    });
  }));
  box.querySelector('[data-cclose]')?.addEventListener('click', () => {
    drawer('Cerrar caja', `<div class="g-prod-h"><span>Debería haber en efectivo</span><b>S/ ${S2(efectivo)}</b></div><p class="hint">Cuenta el efectivo de la caja y escribe cuánto hay. Yape, Plin y tarjeta no se cuentan aquí.</p><div class="grid2">
      <label class="af">Efectivo contado (S/) *<input class="a-in" name="cnt" inputmode="decimal" required></label>
      <label class="af">Observación<input class="a-in" name="note" maxlength="1000"></label></div>`, async () => {
      const c = gForm.cnt.value.trim(); if (c === '') return bad('Escribe cuánto efectivo contaste.');
      const diff = Math.round((num(c) - efectivo) * 100) / 100;
      const note = [gForm.note.value.trim(), diff ? `Diferencia S/ ${S2(diff)}` : 'Cuadró exacto'].filter(Boolean).join(' · ');
      await UPD('cash_sessions', open.id, { closed_at: new Date().toISOString(), closing_amount: num(c), notes: note });
      aMsg(diff ? `Caja cerrada con diferencia de S/ ${S2(diff)}.` : 'Caja cerrada: cuadró exacto.', diff ? 'warn' : 'ok'); renderCaja(); return true;
    }, 'Cerrar caja');
  });
}

/* ---------- GUÍAS DE REMISIÓN (electrónicas con Factus, como en SUNAT) ---------- */
let BRANCHES = [];
async function loadBranches(){ try { BRANCHES = await T('branches', 'select=*&order=is_main.desc,name.asc'); } catch { BRANCHES = []; } return BRANCHES; }
function printGuide(r){
  const w = window.open('', '_blank'); if (!w){ aMsg('Permite las ventanas emergentes para ver la guía.', 'err'); return; }
  const pub = r.transport_mode === 'publico', num = r.number ? `${r.series}-${r.number}` : r.code;
  const H = docHead(`Guía ${num}`, r.number ? 'GUÍA DE REMISIÓN<br>ELECTRÓNICA REMITENTE' : 'GUÍA DE REMISIÓN<br>REMITENTE', num);
  const kv = rows => rows.filter(x => x[1] != null && x[1] !== '').map(([k, v]) => `<i>${esc(k)}:</i> ${esc(v)}`).join('<br>');
  const items = r.items || [], fill = Math.max(0, 4 - items.length);
  w.document.write(H.html + `
    <div class="g2"><div class="cbox"><h4>Datos del traslado</h4><div>${kv([['Fecha de emisión', fDate(r.issued_at || r.created_at || new Date())], ['Fecha de inicio del traslado', fDate(r.date)], ['Motivo', String(r.reason || '').toUpperCase()], ['Peso bruto total', r.gross_weight != null ? `${S2(Number(r.gross_weight))} ${r.weight_unit === 'TNE' ? 'TNE' : 'KGM'}` : ''], ['Bultos', r.packages], ['Documento relacionado', r.related_doc]])}</div></div>
    <div class="cbox"><h4>Destinatario</h4><div>${kv([['Razón social', String(r.customer_name || '').toUpperCase()], [DOCS[r.customer_doc_type] || 'Documento', r.customer_doc]])}</div></div>
    ${r.supplier_name ? `<div class="cbox"><h4>Proveedor</h4><div>${kv([['Razón social', String(r.supplier_name).toUpperCase()], [DOCS[r.supplier_doc_type] || 'Documento', r.supplier_doc]])}</div></div>` : ''}
    <div class="cbox"><h4>Punto de partida</h4><div>${esc(String(r.origin || '').toUpperCase())}${r.origin_ruc ? `<br><i>RUC:</i> ${esc(r.origin_ruc)}` : ''}${r.origin_ubigeo ? `<br><i>Ubigeo:</i> ${esc(r.origin_ubigeo)}` : ''}</div></div>
    <div class="cbox"><h4>Punto de llegada</h4><div>${esc(String(r.destination || '').toUpperCase())}${r.destination_ubigeo ? `<br><i>Ubigeo:</i> ${esc(r.destination_ubigeo)}` : ''}</div></div></div>
    <div class="cbox" style="margin-top:14px"><h4>Transporte ${pub ? 'público' : 'privado'}</h4><div>${pub ? kv([['Agencia', String(r.carrier || '').toUpperCase()], ['RUC', r.carrier_ruc], ['Registro MTC', r.carrier_mtc], ['Entrega a la agencia', r.delivery_date ? fDate(r.delivery_date) : '']]).replace(/<br>/g, ' &nbsp;&nbsp; ')
      : r.m1l ? 'Vehículo categoría M1 o L (auto pequeño o moto)' + (r.plate ? ` &nbsp;&nbsp; <i>Placa:</i> ${esc(r.plate)}` : '') : kv([['Placa', r.plate], ['Conductor', [r.driver, r.driver_lastname].filter(Boolean).join(' ').toUpperCase()], ['DNI', r.driver_doc], ['Licencia', r.driver_license]]).replace(/<br>/g, ' &nbsp;&nbsp; ')}</div></div>
    <table class="it"><tr><th>Ítem</th><th>Descripción</th><th>Cantidad</th><th>U.M.</th></tr>
    ${items.map((i, n) => `<tr${n === items.length - 1 && fill ? ' class="f"' : ''}><td class="c">${n + 1}</td><td>${esc(String(i.name || '').toUpperCase())}</td><td class="r">${S2(Number(i.qty) || 0)}</td><td class="c">${esc(i.unit || 'NIU')}</td></tr>`).join('')}</table>
    ${r.notes ? `<div class="obs" style="margin-top:12px"><b>Observaciones:</b><p>${esc(r.notes)}</p></div>` : ''}
    <div class="sig"><div>Remitente</div><div>Recibí conforme</div></div>
    <div class="foot">${r.status === 'emitida' ? 'Representación impresa de la GUÍA DE REMISIÓN ELECTRÓNICA REMITENTE<br>Consulte su comprobante en www.sunat.gob.pe' : 'Documento interno para acompañar la carga (aún no emitida ante SUNAT)'}</div></body></html>`);
  w.document.close(); wirePrint(w);
}
const GST = { borrador:['amber','Borrador','#E0A100'], pendiente:['amber','Enviada','#C98A00'], emitida:['green','Emitida','#2E8B57'], rechazada:['red','Con error','#C0392B'], anulada:['grey','Anulada','#9A9385'] };
async function sendGuide(r){
  aMsg('Enviando la guía a SUNAT…');
  const res = await sb('/functions/v1/emitir-comprobante', { method:'POST', auth:true, body:{ action:'guia', guide_id: r.id, reintentar: r.status === 'rechazada' } });
  if (res?.ok){ aMsg(`Guía ${res.guide.series}-${res.guide.number} emitida en SUNAT.`); return res.guide; }
  aMsg(res?.message || 'No se pudo emitir la guía.', ['enviado', 'en_espera'].includes(res?.code) ? 'warn' : 'err'); return null;
}
async function renderGui(){
  const box = $('#gv_gui'); let rows = [], clients = [], sel = 'todas';
  box.innerHTML = `<p class="g-note">Llénala como en SUNAT: motivo, destinatario, bienes, partida y llegada, y transporte. Primero se guarda como <b>borrador</b>; con <b>Emitir en SUNAT</b> sale la guía electrónica con su número (T…).</p>` + topBar('Buscar por guía, destinatario o destino…', 'Nueva guía') + '<div data-gchips></div><div data-glist><p class="aempty">Cargando…</p></div>';
  const row = r => {
    const acts = ['<button type="button" data-gprint>Imprimir</button>'];
    if (['borrador', 'rechazada'].includes(r.status)) acts.unshift('<button type="button" data-gedit>Editar</button>');
    if (['borrador', 'rechazada'].includes(r.status) && !r.number) acts.push('<button type="button" data-gvoid class="dan">Anular</button>');
    return `<article class="g-row" data-id="${r.id}">
      <div class="g-row-id"><b>${esc(r.number ? r.series + '-' + r.number : r.code)}</b><small>${fDate(r.date)}</small></div>
      <div class="g-row-main"><b>${esc(r.customer_name || 'Sin destinatario')}</b><small>${esc(r.destination || 'Sin punto de llegada')} · ${esc(r.reason || '')}${r.related_doc ? ' · ' + esc(r.related_doc) : ''} · ${r.transport_mode === 'publico' ? 'por agencia' : 'transporte privado'}</small></div>
      <div class="g-row-amt">${r.items.length} ${r.items.length === 1 ? 'ítem' : 'ítems'}</div>
      <div><span class="pill ${GST[r.status][0]}" title="${esc(r.message || '')}">${GST[r.status][1]}</span>${r.status === 'emitida' && window.rsfSunat ? window.rsfSunat.tag(r) : ''}${r.message && r.status !== 'emitida' ? `<small class="g-gmsg">${esc(r.message)}</small>` : ''}</div>
      <div class="g-row-act">${['borrador', 'rechazada', 'pendiente'].includes(r.status) ? `<button class="btn pri sm" type="button" data-gsend>${r.status === 'borrador' ? 'Emitir en SUNAT' : 'Reintentar'}</button>` : '<button class="btn sec sm" type="button" data-gprint>' + SVG(I.print) + 'Imprimir</button>'}${moreMenu(acts)}</div></article>`;
  };
  const draw = () => {
    const q = norm(box.querySelector('[data-gq]').value.trim());
    box.querySelector('[data-gchips]').innerHTML = rows.length ? chipsHTML([['todas', 'Todas', rows.length], ...Object.entries(GST).filter(([k]) => rows.some(r => r.status === k)).map(([k, v]) => [k, v[1] + 's', rows.filter(r => r.status === k).length, v[2]])], sel) : '';
    const rs = rows.filter(r => (sel === 'todas' || r.status === sel) && (!q || norm(`${r.code} ${r.series || ''}-${r.number || ''} ${r.customer_name || ''} ${r.destination || ''}`).includes(q)));
    box.querySelector('[data-glist]').innerHTML = !rows.length ? emptyHTML(SVG(ICONS.gui), 'Todavía no hay guías', 'Registra el traslado de mercadería (a un cliente, entre locales o una devolución) e imprímelo para que acompañe la carga.', 'Nueva guía')
      : rs.length ? `<div class="g-rows">${rs.map(row).join('')}</div>` : '<p class="aempty">No hay guías con ese filtro.</p>';
  };
  const load = async () => { try { [rows, clients] = await Promise.all([T('dispatch_guides', 'select=*&order=created_at.desc&limit=1000'), T('customers', 'select=id,name,doc_type,doc_number,address&order=name.asc'), loadProds(), loadBranches()]); draw(); } catch (err) { box.querySelector('[data-glist]').innerHTML = `<p class="aempty">${esc(gErr(err))}</p>`; } };
  // avisos de SUNAT del agente: si llegó alguno, se vuelve a cargar la lista
  const sunat = () => window.rsfSunat?.check().then(n => { if (n) load(); });
  const MOTIVOS = ['Venta','Compra','Venta con entrega a terceros','Traslado entre establecimientos de la misma empresa','Consignación','Devolución','Venta sujeta a confirmación del comprador','Traslado de bienes para transformación','Recojo de bienes transformados','Exportación','Importación','Otros'];
  // Reglas de SUNAT (RS 123-2022, anexo 12): con motivo 02, 04 o 07 el destinatario es el mismo remitente,
  // y con 02 (Compra) o 07 (Recojo de bienes transformados) se informan los datos del proveedor.
  const SELF_DEST = ['Compra', 'Traslado entre establecimientos de la misma empresa', 'Recojo de bienes transformados'];
  const WITH_SUP = ['Compra', 'Recojo de bienes transformados'];
  const open = r => {
    const e = typeof empresa === 'object' && empresa ? empresa : {}, bl = typeof billing === 'object' && billing ? billing : {};
    const main = BRANCHES.find(x => x.is_main) || BRANCHES[0];
    // tu dirección (sucursal principal o domicilio fiscal) con su ubigeo, y tu razón social y RUC
    const myAddr = main?.address || (bl.direccion ? [bl.direccion, [bl.distrito, bl.provincia, bl.departamento].filter(Boolean).join(' - ')].filter(Boolean).join(' ') : (e.direccion || ''));
    const myUbi = main?.ubigeo || bl.ubigeo || '';
    const myName = bl.razon_social || e.razon_social || "REYNA'S SUPERFOODS S.A.C.", myRuc = bl.ruc || e.ruc || '';
    const pub = r?.transport_mode === 'publico';
    drawer(r ? `Editar ${r.code}` : 'Nueva guía de remisión', `
      <ol class="g-steps"><li>Motivo</li><li>Destinatario</li><li>Bienes</li><li>Partida y llegada</li><li>Transporte</li></ol>
      <h3 class="sub">1. Datos del traslado</h3><div class="grid2">
      <label class="af">Motivo del traslado<select class="a-in" name="reason">${MOTIVOS.map(m => `<option${(r?.reason || 'Venta') === m ? ' selected' : ''}>${m}</option>`).join('')}</select></label>
      <label class="af">Fecha de inicio del traslado<input class="a-in" name="date" type="date" value="${r?.date || today()}"></label>
      <label class="af span2">Documento relacionado (opcional)<input class="a-in" name="rel" maxlength="60" value="${esc(r?.related_doc || '')}" placeholder="Ej.: F002-00000123"><small>La factura o boleta de la venta (serie y número). Si no hay, déjalo vacío.</small></label></div>
      <h3 class="sub">2. Destinatario</h3><p class="hint" data-gself hidden>Con este motivo SUNAT pone como destinatario a <b>tu propia empresa</b>: se llena solo.</p>
      <datalist id="gCliList2">${clients.map(c => `<option value="${esc(c.name)}">${esc(c.doc_number || '')}</option>`).join('')}</datalist><div class="grid2">
      <label class="af span2">Nombre o razón social<input class="a-in" name="cname" list="gCliList2" maxlength="200" value="${esc(r?.customer_name || '')}" placeholder="Escríbelo o elige uno de tus clientes"></label>
      <label class="af">Documento<select class="a-in" name="cdt">${['ruc','dni','ce'].map(k => `<option value="${k}"${(r?.customer_doc_type || 'ruc') === k ? ' selected' : ''}>${DOCS[k]}</option>`).join('')}</select></label>
      <label class="af">Número<input class="a-in" name="cdoc" maxlength="15" inputmode="numeric" value="${esc(r?.customer_doc || '')}"><small class="doc-st" data-gdst>Con el RUC o DNI completo se llenan solos el nombre y el punto de llegada.</small></label></div>
      <div data-gsup hidden><h3 class="sub">Datos del proveedor</h3><p class="hint">Quien te vende o te maquila (por ejemplo, la planta que hizo tu harina). Con su RUC se llenan solos su nombre y el punto de partida.</p><div class="grid2">
      <label class="af">Documento<select class="a-in" name="sdt"><option value="ruc"${(r?.supplier_doc_type || 'ruc') === 'ruc' ? ' selected' : ''}>RUC</option><option value="dni"${r?.supplier_doc_type === 'dni' ? ' selected' : ''}>DNI</option></select></label>
      <label class="af">Número<input class="a-in" name="sdoc" maxlength="11" inputmode="numeric" value="${esc(r?.supplier_doc || '')}"><small class="doc-st" data-gsst>Escribe el RUC completo (11 números).</small></label>
      <label class="af span2">Nombre o razón social del proveedor<input class="a-in" name="sname" maxlength="200" value="${esc(r?.supplier_name || '')}"></label></div></div>
      <h3 class="sub">3. Bienes a trasladar</h3>${linesHTML(r?.items || [], 'Precio ref.', 'PEN', true)}
      <div class="grid2"><label class="af">Peso bruto total<input class="a-in" name="gw" inputmode="decimal" value="${r?.gross_weight ?? ''}" placeholder="Ej.: 329"></label>
      <label class="af">Unidad del peso<select class="a-in" name="wu"><option value="KGM"${(r?.weight_unit || 'KGM') === 'KGM' ? ' selected' : ''}>Kilogramos</option><option value="TNE"${r?.weight_unit === 'TNE' ? ' selected' : ''}>Toneladas</option></select></label>
      <label class="af">N.° de bultos (opcional)<input class="a-in" name="pk" inputmode="numeric" value="${r?.packages ?? ''}" placeholder="Ej.: 13"></label></div>
      <h3 class="sub">4. Punto de partida y de llegada</h3><div class="grid2">
      <label class="af">RUC del punto de partida<input class="a-in" name="oruc" maxlength="11" inputmode="numeric" value="${esc(r?.origin_ruc || '')}" placeholder="Opcional"><small class="doc-st" data-gost>Escribe el RUC y se llenan solos la dirección y el ubigeo.</small></label>
      <label class="af">Ubigeo de partida<input class="a-in" name="oubi" maxlength="6" inputmode="numeric" value="${esc(r?.origin_ubigeo || '')}" placeholder="Ej.: 150133"><small>6 números (San Juan de Miraflores = 150133).</small></label>
      <label class="af span2">Dirección del punto de partida<input class="a-in" name="origin" maxlength="300" value="${esc(r?.origin || '')}">${BRANCHES.length > 1 ? `<small>Tus locales: ${BRANCHES.map(x => `<button type="button" class="lnk" data-gbr="${x.id}">${esc(x.name)}</button>`).join(' · ')}</small>` : ''}</label>
      <label class="af">RUC del punto de llegada<input class="a-in" name="druc" maxlength="11" inputmode="numeric" placeholder="Opcional"><small class="doc-st" data-gdlst>Escribe el RUC y se llenan solos la dirección y el ubigeo.</small></label>
      <label class="af">Ubigeo de llegada<input class="a-in" name="dubi" maxlength="6" inputmode="numeric" value="${esc(r?.destination_ubigeo || '')}" placeholder="Ej.: 150114"></label>
      <label class="af span2">Dirección del punto de llegada<input class="a-in" name="dest" maxlength="300" value="${esc(r?.destination || '')}" placeholder="Dirección del cliente u otra"></label>
      <label class="af" data-gest${r?.reason === 'Traslado entre establecimientos de la misma empresa' ? '' : ' hidden'}>Código SUNAT del local de llegada<input class="a-in" name="dest_est" data-x maxlength="4" inputmode="numeric" value="${esc(r?.dest_establishment || '')}" placeholder="0001"><small>El código de anexo del local en tu ficha RUC.</small></label></div>
      <h3 class="sub">5. Transporte</h3>
      <div class="seg g-seg" role="radiogroup" aria-label="Modalidad de traslado"><label><input type="radio" name="tm" value="privado"${pub ? '' : ' checked'}><span>Transporte privado<small>Con tu vehículo o uno contratado sin agencia</small></span></label><label><input type="radio" name="tm" value="publico"${pub ? ' checked' : ''}><span>Transporte público<small>Por agencia (por ejemplo, a provincia)</small></span></label></div>
      <div data-tpriv${pub ? ' hidden' : ''}><label class="g-chk"><input type="checkbox" name="m1l"${r?.m1l ? ' checked' : ''}> Es un auto pequeño o una moto (vehículo categoría M1 o L): solo se pone la placa</label>
      <div class="grid2"><label class="af">Placa del vehículo<input class="a-in" name="plate" maxlength="10" value="${esc(r?.plate || '')}" placeholder="ABC123"></label><span></span></div>
      <div class="grid2" data-tcond${r?.m1l ? ' hidden' : ''}>
      <label class="af">DNI del conductor<input class="a-in" name="ddoc" maxlength="8" inputmode="numeric" value="${esc(r?.driver_doc || '')}"></label>
      <label class="af">Licencia de conducir<input class="a-in" name="lic" maxlength="10" value="${esc(r?.driver_license || '')}" placeholder="Q12345678"></label>
      <label class="af">Nombres del conductor<input class="a-in" name="driver" maxlength="120" value="${esc(r?.driver || '')}"></label>
      <label class="af">Apellidos del conductor<input class="a-in" name="dln" maxlength="120" value="${esc(r?.driver_lastname || '')}"></label></div></div>
      <div class="grid2" data-tpub${pub ? '' : ' hidden'}>
      <label class="af">RUC de la agencia<input class="a-in" name="cruc" maxlength="11" inputmode="numeric" value="${esc(r?.carrier_ruc || '')}"><small class="doc-st" data-gcst>Con el RUC completo se llena solo el nombre.</small></label>
      <label class="af">Razón social de la agencia<input class="a-in" name="carrier" maxlength="200" value="${esc(r?.carrier || '')}" placeholder="Ej.: Transportes Mar del Sur"></label>
      <label class="af">N.° de registro MTC (opcional)<input class="a-in" name="mtc" maxlength="20" value="${esc(r?.carrier_mtc || '')}"></label>
      <label class="af">Fecha de entrega a la agencia<input class="a-in" name="ddate" type="date" value="${r?.delivery_date || ''}"></label></div>
      <label class="af">Observaciones (opcional)<textarea class="a-in" name="notes" rows="2" maxlength="500" placeholder="Ej.: harina maquilada, 13 sacos de 25 kg">${esc(r?.notes || '')}</textarea></label>`, async () => {
      let ls; try { ls = readLines(); } catch (err) { return bad(err.message); }
      const tm = gForm.querySelector('[name=tm]:checked').value, f = k => gForm[k].value.trim() || null;
      const reason = gForm.reason.value, self = SELF_DEST.includes(reason), sup = WITH_SUP.includes(reason);
      if (!self && !f('cname')) return bad('Escribe el destinatario.');
      if (!self && gForm.cdt.value === 'ruc' && f('cdoc') && !/^(10|15|16|17|20)\d{9}$/.test(f('cdoc'))) return bad('El RUC del destinatario tiene 11 números.');
      if (sup && (!f('sdoc') || !f('sname'))) return bad('Escribe el RUC y el nombre del proveedor (quien te vende o te maquila).');
      if (sup && gForm.sdt.value === 'ruc' && !/^(10|15|16|17|20)\d{9}$/.test(f('sdoc'))) return bad('El RUC del proveedor tiene 11 números.');
      if (sup && gForm.sdt.value === 'dni' && !/^\d{8}$/.test(f('sdoc'))) return bad('El DNI del proveedor tiene 8 números.');
      if (f('oruc') && !/^\d{11}$/.test(f('oruc'))) return bad('El RUC del punto de partida tiene 11 números.');
      if (tm === 'publico' && f('cruc') && !/^(10|20)\d{9}$/.test(f('cruc'))) return bad('El RUC de la agencia tiene 11 números.');
      if (f('oubi') && !/^\d{6}$/.test(f('oubi')) || f('dubi') && !/^\d{6}$/.test(f('dubi'))) return bad('El ubigeo tiene 6 números (por ejemplo 150133).');
      const est = gForm.querySelector('[data-x]').value.trim(); if (est && !/^\d{4}$/.test(est)) return bad('El código del local tiene 4 números (ej.: 0001).');
      const m1l = tm === 'privado' && gForm.m1l.checked, plate = (f('plate') || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
      if (m1l && !/^[A-Z0-9]{6,8}$/.test(plate)) return bad('Escribe la placa del auto o la moto (6 a 8 letras y números, sin guion).');
      const body = { reason, date: gForm.date.value || today(), related_doc: f('rel'),
        customer_name: self ? myName : f('cname'), customer_doc_type: self ? 'ruc' : gForm.cdt.value, customer_doc: self ? myRuc : f('cdoc'),
        supplier_doc_type: sup ? gForm.sdt.value : null, supplier_doc: sup ? f('sdoc') : null, supplier_name: sup ? f('sname') : null,
        items: ls, gross_weight: gForm.gw.value.trim() === '' ? null : num(gForm.gw.value), weight_unit: gForm.wu.value,
        origin: f('origin'), origin_ubigeo: f('oubi'), origin_ruc: f('oruc'), destination: f('dest'), destination_ubigeo: f('dubi'), transport_mode: tm,
        packages: gForm.pk.value.trim() === '' ? null : num(gForm.pk.value), m1l, dest_establishment: est || null,
        plate: tm === 'privado' ? plate || null : null, driver: tm === 'privado' && !m1l ? f('driver') : null, driver_lastname: tm === 'privado' && !m1l ? f('dln') : null,
        driver_doc: tm === 'privado' && !m1l ? f('ddoc') : null, driver_license: tm === 'privado' && !m1l ? (f('lic') || '').toUpperCase() || null : null,
        carrier: tm === 'publico' ? f('carrier') : null, carrier_ruc: tm === 'publico' ? f('cruc') : null, carrier_mtc: tm === 'publico' ? f('mtc') : null, delivery_date: tm === 'publico' ? (gForm.ddate.value || null) : null, notes: f('notes') };
      const saved = r ? (await UPD('dispatch_guides', r.id, body))[0] : (await INS('dispatch_guides', body))[0];
      if (!self) rememberCustomer({ doc_type: body.customer_doc_type, doc_number: body.customer_doc, name: body.customer_name });
      aMsg('Guía guardada como borrador. Revisa y toca "Emitir en SUNAT".'); await load(); return true;
    }, 'Guardar borrador');
    // lo que se llena solo queda marcado (data-auto); si la dueña lo escribe a mano, ya no se reemplaza
    const autoSet = (el, v) => { if (!el) return; if (!el.value.trim() || el.dataset.auto){ el.value = v || ''; if (v) el.dataset.auto = '1'; else delete el.dataset.auto; } };
    gForm.addEventListener('input', ev => { if (ev.target.dataset?.auto) delete ev.target.dataset.auto; });
    const ownFields = [gForm.cname, gForm.cdoc];
    // como en SUNAT: según el motivo cambian el destinatario, el proveedor y los puntos de partida y llegada
    const applyReason = () => {
      const reason = gForm.reason.value, self = SELF_DEST.includes(reason), sup = WITH_SUP.includes(reason);
      gForm.querySelector('[data-gself]').hidden = !self; gForm.querySelector('[data-gsup]').hidden = !sup;
      gForm.querySelector('[data-gest]').hidden = reason !== 'Traslado entre establecimientos de la misma empresa';
      if (self){ gForm.cname.value = myName; gForm.cdt.value = 'ruc'; gForm.cdoc.value = myRuc; ownFields.forEach(x => { x.readOnly = true; x.dataset.own = '1'; }); gForm.cdt.disabled = true; }
      else { ownFields.forEach(x => { x.readOnly = false; if (x.dataset.own){ x.value = ''; delete x.dataset.own; } }); gForm.cdt.disabled = false; }
      if (sup){ autoSet(gForm.dest, myAddr); autoSet(gForm.dubi, myUbi); autoSet(gForm.origin, ''); autoSet(gForm.oubi, ''); }
      else if (reason !== 'Traslado entre establecimientos de la misma empresa'){ autoSet(gForm.origin, myAddr); autoSet(gForm.oubi, myUbi); if (gForm.dest.dataset.auto && gForm.dest.value === myAddr){ autoSet(gForm.dest, ''); autoSet(gForm.dubi, ''); } }
      else { autoSet(gForm.origin, myAddr); autoSet(gForm.oubi, myUbi); }
    };
    applyReason();
    gForm.reason.addEventListener('change', applyReason);
    gForm.m1l.addEventListener('change', () => { gForm.querySelector('[data-tcond]').hidden = gForm.m1l.checked; });
    gForm.querySelectorAll('[name=tm]').forEach(x => x.addEventListener('change', () => { const p = gForm.querySelector('[name=tm]:checked').value === 'publico'; gForm.querySelector('[data-tpub]').hidden = !p; gForm.querySelector('[data-tpriv]').hidden = p; }));
    gForm.querySelectorAll('[data-gbr]').forEach(x => x.addEventListener('click', () => { const br = BRANCHES.find(y => String(y.id) === x.dataset.gbr); if (br){ gForm.origin.value = br.address || ''; gForm.oubi.value = br.ubigeo || ''; } }));
    // destinatario: con su RUC se llenan el nombre y (si está vacío) el punto de llegada
    wireDocLookup({ typeOf: () => gForm.cdt.value, numEl: gForm.cdoc, nameEl: gForm.cname, stEl: gForm.querySelector('[data-gdst]'), needUbigeo: true,
      onFill: x => { if (SELF_DEST.includes(gForm.reason.value)) return; autoSet(gForm.dest, x.direccion); autoSet(gForm.dubi, x.ubigeo); } });
    // proveedor: con su RUC se llenan su nombre y el punto de partida (su planta o domicilio fiscal)
    wireDocLookup({ typeOf: () => gForm.sdt.value, numEl: gForm.sdoc, nameEl: gForm.sname, stEl: gForm.querySelector('[data-gsst]'), needUbigeo: true,
      onFill: x => { autoSet(gForm.origin, x.direccion); autoSet(gForm.oubi, x.ubigeo); if (gForm.sdt.value === 'ruc') autoSet(gForm.oruc, gForm.sdoc.value.replace(/\D/g, '')); } });
    // RUC del punto de partida o de llegada: trae la dirección y el ubigeo de SUNAT
    wireDocLookup({ typeOf: () => 'ruc', numEl: gForm.oruc, addrEl: gForm.origin, ubiEl: gForm.oubi, stEl: gForm.querySelector('[data-gost]') });
    wireDocLookup({ typeOf: () => 'ruc', numEl: gForm.druc, addrEl: gForm.dest, ubiEl: gForm.dubi, stEl: gForm.querySelector('[data-gdlst]') });
    // agencia de transporte: con su RUC se llena la razón social
    wireDocLookup({ typeOf: () => 'ruc', numEl: gForm.cruc, nameEl: gForm.carrier, stEl: gForm.querySelector('[data-gcst]') });
    gForm.cname.addEventListener('change', () => { if (gForm.cname.readOnly) return; const c = clients.find(x => x.name === gForm.cname.value.trim()); if (c){ gForm.cdt.value = c.doc_type === 'dni' || c.doc_type === 'ce' ? c.doc_type : 'ruc'; gForm.cdoc.value = c.doc_number || ''; if (c.address) autoSet(gForm.dest, c.address); } });
    wireLines('price');
  };
  box.querySelector('[data-gq]').addEventListener('input', draw);
  box.addEventListener('click', async e => {
    if (e.target.closest('[data-gnew]')) return open(null);
    const ch = e.target.closest('[data-chip]'); if (ch){ sel = ch.dataset.chip; return draw(); }
    const el = e.target.closest('[data-id]'); if (!el) return;
    const r = rows.find(x => String(x.id) === el.dataset.id); if (!r) return;
    try {
      if (e.target.closest('[data-gedit]')) open(r);
      if (e.target.closest('[data-gprint]')) printGuide(r);
      if (e.target.closest('[data-gsend]')){
        const b = e.target.closest('[data-gsend]'); b.disabled = true;
        if (!confirm(`¿Emitir la guía para ${r.customer_name || 'el destinatario'} en SUNAT? Después ya no se puede editar.`)){ b.disabled = false; return; }
        try { const g = await sendGuide(r); await load(); if (g) printGuide(g); } finally { b.disabled = false; }
      }
      if (e.target.closest('[data-gvoid]') && confirm(`¿Anular ${r.code}?`)){ await UPD('dispatch_guides', r.id, { status:'anulada' }); aMsg(`${r.code} anulada.`); await load(); }
    } catch (err) { aMsg('No se pudo completar. ' + gErr(err), 'err'); }
  });
  await load(); sunat();
}

/* ---------- REPORTES (datos reales de la página) ---------- */
async function renderRep(){
  const box = $('#gv_rep'); box.innerHTML = '<p class="aempty">Cargando…</p>';
  const since = new Date(Date.now() - 400 * 864e5).toISOString();
  let inv, quo, pur, exp, ord;
  try {
    [inv, quo, pur, exp, ord] = await Promise.all([
      T('invoices', `select=created_at,issued_at,total,currency,doc_type,items&status=eq.aceptado&created_at=gte.${since}&limit=5000`),
      T('quotes', `select=created_at,total,currency,status&created_at=gte.${since}&limit=5000`),
      T('purchases', `select=created_at,total,currency&created_at=gte.${since}&limit=5000`),
      T('expenses', `select=date,amount,currency&date=gte.${since.slice(0, 10)}&limit=5000`).catch(() => []),
      T('orders', `select=created_at&created_at=gte.${since}&limit=5000`).catch(() => [])]);
  } catch (err) { box.innerHTML = `<p class="aempty">${esc(gErr(err))}</p>`; return; }
  const now = monthKey(new Date().toISOString());
  const keys = [...Array(6)].map((_, i) => { const d = new Date(now + '-15T12:00:00'); d.setMonth(d.getMonth() - (5 - i)); return d.toISOString().slice(0, 7); });
  let mon = now;
  const pen = x => (x.currency || 'PEN') === 'PEN';
  const sumBy = (list, dk, vk, k) => list.filter(x => pen(x) && monthKey(x[dk]) === k).reduce((t, x) => t + (x.doc_type === 'nota_credito' ? -1 : 1) * Number(x[vk]), 0);
  const draw = () => {
    const sales = k => sumBy(inv, 'created_at', 'total', k), outs = k => sumBy(pur, 'created_at', 'total', k) + sumBy(exp, 'date', 'amount', k);
    const mInv = inv.filter(x => monthKey(x.created_at) === mon && x.doc_type !== 'nota_credito'), mQuo = quo.filter(x => monthKey(x.created_at) === mon);
    const s = sales(mon), o = outs(mon), n = mInv.length, usd = mInv.filter(x => !pen(x)).reduce((t, x) => t + Number(x.total), 0);
    const won = mQuo.filter(x => ['aceptada','facturada'].includes(x.status)).length, sent = mQuo.filter(x => x.status !== 'anulada').length;
    const prev = (() => { const d = new Date(mon + '-15T12:00:00'); d.setMonth(d.getMonth() - 1); return d.toISOString().slice(0, 7); })(), sp = sales(prev);
    const diff = sp ? Math.round((s - sp) / sp * 100) : null;
    const top = {}; mInv.filter(pen).forEach(x => (x.items || []).forEach(i => { const k = String(i.name || '').trim(); if (!k) return; top[k] = top[k] || { q: 0, t: 0 }; top[k].q += Number(i.qty) || 0; top[k].t += (Number(i.qty) || 0) * (Number(i.price) || 0); }));
    const topL = Object.entries(top).sort((a, b) => b[1].t - a[1].t).slice(0, 6), topMax = topL[0]?.[1].t || 1;
    const max = Math.max(1, ...keys.map(k => Math.max(sales(k), outs(k))));
    box.innerHTML = `<div class="bar g-top"><select class="a-in g-mon" data-rmon aria-label="Mes">${[...new Set([...keys].reverse())].map(k => `<option value="${k}"${k === mon ? ' selected' : ''}>${monthName(k)}</option>`).join('')}</select></div>
      <div class="g-kpis"><div class="g-kpi big"><span>Ventas facturadas</span><b>S/ ${S2(s)}</b><small class="g-trend ${diff == null ? '' : diff >= 0 ? 'up' : 'down'}">${diff == null ? 'Sin datos del mes anterior' : (diff >= 0 ? '▲ ' : '▼ ') + Math.abs(diff) + ' % vs. mes anterior'}</small></div>
      <div class="g-kpi"><span>Comprobantes emitidos</span><b>${n}</b><small>${n ? 'Ticket promedio S/ ' + S2(s / Math.max(1, mInv.filter(pen).length)) : '—'}</small></div>
      <div class="g-kpi"><span>Compras y gastos</span><b>S/ ${S2(o)}</b><small>Lo que salió en el mes</small></div>
      <div class="g-kpi"><span>Diferencia aproximada</span><b class="${s - o >= 0 ? '' : 'neg'}">S/ ${S2(s - o)}</b><small>Ventas − compras − gastos</small></div></div>
      ${usd ? `<p class="hint">Además se facturaron <b>US$ ${S2(usd)}</b> en dólares (no se suman a los soles).</p>` : ''}
      <div class="g-rep2"><div class="box"><h3>Ventas y salidas · últimos 6 meses</h3><p class="hint">Verde: ventas facturadas. Ámbar: compras y gastos.</p>
        <div class="g-bars">${keys.map(k => `<div class="g-bcol${k === mon ? ' on' : ''}" title="${monthName(k)}: ventas S/ ${S2(sales(k))} · salidas S/ ${S2(outs(k))}"><div class="g-bpair"><i style="height:${sales(k) / max * 100}%"></i><i class="o" style="height:${outs(k) / max * 100}%"></i></div><span>${monthName(k).slice(0, 3)}</span></div>`).join('')}</div></div>
      <div class="box"><h3>Lo más vendido en ${monthName(mon).toLowerCase()}</h3>${topL.length ? `<div class="g-top5">${topL.map(([k, v]) => `<div><span><b>${esc(k)}</b><small>${qty(v.q)} unidades</small></span><span>S/ ${S2(v.t)}</span><i style="width:${v.t / topMax * 100}%"></i></div>`).join('')}</div>` : '<p class="aempty">Todavía no hay ventas facturadas este mes.</p>'}</div></div>
      <div class="g-kpis"><div class="g-kpi"><span>Cotizaciones del mes</span><b>${sent}</b></div><div class="g-kpi"><span>Aceptadas o facturadas</span><b>${won}</b><small>${sent ? Math.round(won / sent * 100) + ' % de cierre' : '—'}</small></div><div class="g-kpi"><span>Pedidos por la web</span><b>${ord.filter(x => monthKey(x.created_at) === mon).length}</b><small>Llegaron por WhatsApp</small></div></div>
      <p class="hint">Las cifras salen de lo que registras en el panel: comprobantes emitidos, cotizaciones, compras y gastos. Los montos en soles incluyen IGV.</p>`;
    box.querySelector('[data-rmon]').addEventListener('change', e => { mon = e.target.value; draw(); });
  };
  draw();
}

/* ---------- ÓRDENES DE COMPRA (a proveedores) ---------- */
const OST = { pendiente:['amber','Pendiente','#E0A100'], enviada:['blue','Enviada','#2F6FD6'], recibida:['green','Recibida','#2E8B57'], anulada:['grey','Anulada','#9A9385'] };
function printOrder(r){
  const w = window.open('', '_blank'); if (!w){ aMsg('Permite las ventanas emergentes para ver la orden.', 'err'); return; }
  const sym = CUR[r.currency] || 'S/', m = v => `${sym} ${S2(Number(v) || 0)}`, c = qDefaults();
  const H = docHead(`Orden de compra ${r.code}`, 'ORDEN DE COMPRA', r.code);
  const kv = (list, cls = '') => `<div class="kv ${cls}">${list.filter(x => x[1]).map(([k, v]) => `<span>${esc(k)}</span><div>: ${esc(v)}</div>`).join('')}</div>`;
  const items = r.items || [], fill = Math.max(0, 4 - items.length);
  w.document.write(H.html + `
    <div class="cl">${kv([['Proveedor', String(r.supplier_name || '-').toUpperCase()], ['RUC', r.supplier_ruc], ['Dirección', String(r.supplier_address || '').toUpperCase()], ['Contacto', r.supplier_contact]])}
    ${kv([['Fecha', dmy(r.date)], ['Fecha de entrega', r.delivery_date ? dmy(r.delivery_date) : 'A coordinar'], ['Condición de pago', r.payment_type === 'credito' ? `CRÉDITO${r.credit_days ? ' ' + r.credit_days + ' DÍAS' : ''}` : 'CONTADO'], ['Moneda', r.currency === 'USD' ? 'DÓLARES' : 'SOLES']], 'kv2')}</div>
    <table class="it"><tr><th>Ítem</th><th>Descripción</th><th>Cantidad</th><th>U.M.</th><th>Precio Unit.</th><th>Importe</th></tr>
    ${items.map((i, n) => `<tr${n === items.length - 1 && fill ? ' class="f"' : ''}><td class="c">${n + 1}</td><td>${esc(String(i.name || '').toUpperCase())}</td><td class="r">${S2(Number(i.qty) || 0)}</td><td class="c">${esc(i.unit || 'NIU')}</td><td class="r">${S2(Number(i.price) || 0)}</td><td class="r">${S2((Number(i.qty) || 0) * (Number(i.price) || 0))}</td></tr>`).join('')}</table>
    <div class="son"><b>SON:</b>${esc(letras(Number(r.total) || 0, r.currency))}</div>
    <div class="bt"><div class="obs"><b>Observaciones:</b>${r.notes ? `<p>${esc(r.notes)}</p>` : ''}<p>${r.with_igv ? 'Precios unitarios sin IGV; el IGV se suma en el total.' : 'Precios con IGV incluido.'}</p></div>
    <div class="tot"><span>Subtotal</span><b>${m(r.subtotal)}</b>${r.with_igv ? `<span>IGV (18 %)</span><b>${m(r.igv)}</b>` : ''}<span class="T">TOTAL</span><b class="TV">${m(r.total)}</b></div></div>
    <div class="g2"><div class="cbox"><h4>Lugar de entrega</h4><div>${esc(String(r.delivery_place || '').toUpperCase() || 'A coordinar')}</div></div>
    <div class="cbox"><h4>Facturar a</h4><div>${esc(H.rs)}${H.ruc ? '<br>RUC ' + esc(H.ruc) : ''}${c.seller ? '<br>Contacto: ' + esc(c.seller) : ''}</div></div></div>
    <div class="sig"><div>Elaborado por</div><div>Autorizado por</div></div>
    <div class="foot">Por favor indique el número ${esc(r.code)} en su factura y guía de remisión.</div></body></html>`);
  w.document.close(); wirePrint(w);
}
async function renderOc(){
  const box = $('#gv_oc'); let sel = 'todas', rows = [], sups = [];
  box.innerHTML = topBar('Buscar por número, proveedor o producto…', 'Nueva orden de compra') + '<div data-gchips></div><div data-glist><p class="aempty">Cargando…</p></div>';
  const row = r => {
    const acts = ['<button type="button" data-gdup>Duplicar</button>'];
    if (['pendiente', 'enviada'].includes(r.status)) acts.unshift('<button type="button" data-gedit>Editar</button>');
    if (r.status === 'pendiente') acts.push('<button type="button" data-gsent>Marcar como enviada</button>');
    if (['pendiente', 'enviada'].includes(r.status)) acts.push('<button type="button" data-gvoid class="dan">Anular</button>');
    return `<article class="g-row" data-id="${r.id}">
      <div class="g-row-id"><b>${esc(r.code)}</b><small>${fDate(r.date)}</small></div>
      <div class="g-row-main"><b>${esc(r.supplier_name || 'Sin proveedor')}</b><small>${r.items.slice(0, 3).map(i => `${qty(i.qty)} ${uShort(i.unit).toLowerCase()} ${esc(i.name)}`).join(', ')}${r.items.length > 3 ? '…' : ''}${r.delivery_date ? ' · entrega ' + fDate(r.delivery_date) : ''}</small></div>
      <div class="g-row-amt">${cm(r.total, r.currency)}</div>
      <div><span class="pill ${OST[r.status][0]}">${OST[r.status][1]}</span></div>
      <div class="g-row-act">${['pendiente', 'enviada'].includes(r.status) ? '<button class="btn pri sm" type="button" data-grec>Recibir mercadería</button>' : ''}<button class="btn sec sm" type="button" data-gprint>${SVG(I.print)}Ver PDF</button>${moreMenu(acts)}</div></article>`;
  };
  const draw = () => {
    const q = norm(box.querySelector('[data-gq]').value.trim());
    box.querySelector('[data-gchips]').innerHTML = rows.length ? chipsHTML([['todas', 'Todas', rows.length], ...Object.entries(OST).filter(([k]) => rows.some(r => r.status === k)).map(([k, v]) => [k, v[1] + 's', rows.filter(r => r.status === k).length, v[2]])], sel) : '';
    const rs = rows.filter(r => (sel === 'todas' || r.status === sel) && (!q || norm(`${r.code} ${r.supplier_name || ''} ${r.supplier_ruc || ''} ${r.items.map(i => i.name).join(' ')}`).includes(q)));
    box.querySelector('[data-glist]').innerHTML = !rows.length ? emptyHTML(SVG(ICONS.oc), 'Todavía no hay órdenes de compra', 'Arma el pedido para tu proveedor con los productos, cantidades y precios, mándale el PDF y, cuando llegue la mercadería, tócala en “Recibir mercadería”: se registra la compra y sube tu stock.', 'Nueva orden de compra')
      : rs.length ? `<div class="g-rows">${rs.map(row).join('')}</div>` : '<p class="aempty">No hay órdenes con ese filtro.</p>';
  };
  const load = async () => { try { [rows, sups] = await Promise.all([T('purchase_orders', 'select=*&order=created_at.desc&limit=1000'), T('suppliers', 'select=*&order=name.asc'), loadProds(), loadQSet(), loadBranches()]); draw(); } catch (err) { box.querySelector('[data-glist]').innerHTML = `<p class="aempty">${esc(gErr(err))}</p>`; } };
  const open = (r, copy) => {
    const e = typeof empresa === 'object' && empresa ? empresa : {}, bl = typeof billing === 'object' && billing ? billing : {};
    const main = BRANCHES.find(x => x.is_main) || BRANCHES[0], edit = r && !copy;
    drawer(edit ? `Editar ${r.code}` : 'Nueva orden de compra', `
      <h3 class="sub">1. Proveedor</h3><datalist id="gSupList">${sups.map(x => `<option value="${esc(x.name)}">${esc(x.ruc || '')}</option>`).join('')}</datalist><div class="grid2">
      <label class="af">RUC<input class="a-in" name="sruc" inputmode="numeric" maxlength="11" value="${esc(r?.supplier_ruc || '')}"><small class="doc-st" data-gdst>Con el RUC completo se llenan solos la razón social y la dirección.</small></label>
      <label class="af">Razón social *<input class="a-in" name="sname" list="gSupList" maxlength="200" value="${esc(r?.supplier_name || '')}" placeholder="Escríbelo o elige uno de tus proveedores"></label>
      <label class="af span2">Dirección<input class="a-in" name="saddr" maxlength="300" value="${esc(r?.supplier_address || '')}"></label>
      <label class="af span2">Contacto (nombre y teléfono)<input class="a-in" name="scon" maxlength="200" value="${esc(r?.supplier_contact || '')}"></label></div>
      <h3 class="sub">2. Productos que pides</h3>${linesHTML(r?.items || [], 'Precio c/u', r?.currency || 'PEN')}
      <label class="g-chk"><input type="checkbox" name="wigv"${r && !r.with_igv ? '' : ' checked'}> Los precios son sin IGV (se suma el 18 % al total)</label>
      <div class="g-qtot" data-gqt></div>
      <h3 class="sub">3. Entrega y pago</h3><div class="grid2">
      <label class="af">Fecha<input class="a-in" name="date" type="date" value="${edit ? r.date : today()}"></label>
      <label class="af">Fecha de entrega<input class="a-in" name="ddate" type="date" value="${r?.delivery_date || ''}"></label>
      <label class="af span2">Lugar de entrega<input class="a-in" name="dplace" maxlength="300" value="${esc(r?.delivery_place || main?.address || bl.direccion || e.direccion || '')}"></label>
      <label class="af">Condición de pago<select class="a-in" name="pay"><option value="contado">Contado</option><option value="credito"${r?.payment_type === 'credito' ? ' selected' : ''}>Crédito</option></select></label>
      <label class="af">Días de crédito<input class="a-in" name="cdays" inputmode="numeric" maxlength="3" value="${r?.credit_days ?? ''}" placeholder="Ej.: 30"></label>
      <label class="af">Moneda<select class="a-in" name="cur"><option value="PEN">Soles (S/)</option><option value="USD"${r?.currency === 'USD' ? ' selected' : ''}>Dólares (US$)</option></select></label><span></span>
      <label class="af span2">Observaciones<input class="a-in" name="notes" maxlength="1000" value="${esc(r?.notes || '')}" placeholder="Ej.: Entregar en sacos de 25 kg, con lote y fecha de vencimiento"></label></div>`, async () => {
      let ls; try { ls = readLines(); } catch (err) { return bad(err.message); }
      const f = k => gForm[k].value.trim() || null, ruc = (f('sruc') || '').replace(/\D/g, '') || null;
      if (!f('sname')) return bad('Escribe el proveedor.');
      if (ruc && !/^(\d{8}|\d{11})$/.test(ruc)) return bad('El RUC tiene 11 números (o el DNI 8).');
      const sub = lineTotal(ls), wi = gForm.wigv.checked, igv = wi ? Math.round(sub * 18) / 100 : 0, cd = gForm.cdays.value.trim();
      const sup = sups.find(x => (ruc && x.ruc === ruc) || nz(x.name) === nz(f('sname')));
      const body = { date: gForm.date.value || today(), supplier_id: sup ? sup.id : null, supplier_name: f('sname'), supplier_ruc: ruc, supplier_address: f('saddr'), supplier_contact: f('scon'),
        items: ls, with_igv: wi, subtotal: sub, igv, total: Math.round((sub + igv) * 100) / 100, currency: gForm.cur.value,
        payment_type: gForm.pay.value, credit_days: gForm.pay.value === 'credito' && cd ? Math.min(365, parseInt(cd, 10) || 0) : null,
        delivery_date: gForm.ddate.value || null, delivery_place: f('dplace'), notes: f('notes') };
      // proveedor nuevo: se guarda en tu agenda de proveedores
      if (!sup){ try { const [ns] = await INS('suppliers', { name: body.supplier_name, ruc, address: body.supplier_address, contact: body.supplier_contact }); if (ns) body.supplier_id = ns.id; } catch {} }
      const saved = edit ? (await UPD('purchase_orders', r.id, body))[0] : (await INS('purchase_orders', body))[0];
      aMsg(`Orden ${saved?.code || ''} guardada.`); await load(); if (saved) printOrder(saved); return true;
    }, 'Guardar y ver PDF');
    const qt = gForm.querySelector('[data-gqt]');
    const calcT = sub => { const wi = gForm.wigv.checked, igv = wi ? Math.round(sub * 18) / 100 : 0, sy = CUR[gForm.cur.value] || 'S/';
      qt.innerHTML = `<div><span>Subtotal</span><b>${sy} ${S2(sub)}</b></div>${wi ? `<div><span>IGV (18 %)</span><b>${sy} ${S2(igv)}</b></div>` : ''}<div class="big"><span>Total</span><b>${sy} ${S2(sub + igv)}</b></div>`; };
    const recalc = wireLines('cost', calcT);
    gForm.wigv.addEventListener('change', () => recalc());
    gForm.cur.addEventListener('change', () => { gForm.querySelector('[data-gtotal]').dataset.cur = gForm.cur.value; recalc(); });
    const fillSup = x => { if (!x) return; gForm.sname.value = x.name; if (x.ruc) gForm.sruc.value = x.ruc; if (x.address) gForm.saddr.value = x.address; if (x.contact || x.phone) gForm.scon.value = [x.contact, x.phone].filter(Boolean).join(' · '); };
    gForm.sname.addEventListener('change', () => fillSup(sups.find(x => x.name === gForm.sname.value.trim())));
    wireDocLookup({ typeOf: () => gForm.sruc.value.replace(/\D/g, '').length === 8 ? 'dni' : 'ruc', numEl: gForm.sruc, nameEl: gForm.sname, addrEl: gForm.saddr, stEl: gForm.querySelector('[data-gdst]') });
  };
  // Al llegar la mercadería: se registra la compra, sube el stock y se guarda el costo
  const receive = async r => {
    if (!confirm(`¿Llegó la mercadería de ${r.code}? Se registrará la compra y subirá el stock de los productos de tu inventario.`)) return;
    const ref = prompt('N.° de factura o guía del proveedor (opcional):', '') || null;
    // compra + stock + costo + OC recibida en un solo paso en la base de datos: si se corta internet no queda a medias
    // y si se toca dos veces la segunda se rechaza (no duplica el stock)
    await sb('/rest/v1/rpc/receive_purchase_order', { method:'POST', auth:true, body:{ p_id: r.id, p_ref: ref ? ref.trim().slice(0, 60) : null } });
    aMsg(`${r.code} recibida: se registró la compra y el stock ya subió.`); await load();
  };
  box.querySelector('[data-gq]').addEventListener('input', draw);
  box.addEventListener('click', async e => {
    if (e.target.closest('[data-gnew]')) return open(null);
    const ch = e.target.closest('[data-chip]'); if (ch){ sel = ch.dataset.chip; return draw(); }
    const el = e.target.closest('[data-id]'); if (!el) return;
    const r = rows.find(x => String(x.id) === el.dataset.id); if (!r) return;
    try {
      if (e.target.closest('[data-gprint]')) printOrder(r);
      if (e.target.closest('[data-gedit]')) open(r);
      if (e.target.closest('[data-gdup]')) open(r, true);
      if (e.target.closest('[data-gsent]')){ await UPD('purchase_orders', r.id, { status: 'enviada' }); aMsg(`${r.code} marcada como enviada.`); await load(); }
      if (e.target.closest('[data-grec]')){ const b = e.target.closest('[data-grec]'); b.disabled = true; try { await receive(r); } finally { b.disabled = false; } }
      if (e.target.closest('[data-gvoid]') && confirm(`¿Anular ${r.code}?`)){ await UPD('purchase_orders', r.id, { status: 'anulada' }); aMsg(`${r.code} anulada.`); await load(); }
    } catch (err) { aMsg('No se pudo completar. ' + gErr(err), 'err'); }
  });
  await load();
}

/* ---------- Calidad: fichas técnicas y certificados de calidad (contenido de los modelos de Reyna, diseño verde aprobado) ---------- */
let SHEETS = [], CERTS = [], PENDING_CERT = null, QSIG = null;
// firma virtual del certificado (la cambia solo la administradora; el vendedor la ve al imprimir)
const loadQSig = async () => { try { const r = await T('quality_settings', 'select=value&id=eq.1'); QSIG = r[0]?.value || {}; } catch { QSIG = {}; } return QSIG; };
// firma subida: se achica (máx. 600×220) y el fondo claro se vuelve transparente para que se vea limpia sobre la línea
const sigFromFile = f => new Promise((ok, fail) => {
  const url = URL.createObjectURL(f), im = new Image();
  im.onload = () => { try {
    const k = Math.min(1, 600 / im.width, 220 / im.height), c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(im.width * k)); c.height = Math.max(1, Math.round(im.height * k));
    const x = c.getContext('2d'); x.drawImage(im, 0, 0, c.width, c.height);
    const px = x.getImageData(0, 0, c.width, c.height), a = px.data;
    for (let i = 0; i < a.length; i += 4){ const l = (a[i] + a[i + 1] + a[i + 2]) / 3; if (l > 200) a[i + 3] = 0; else if (l > 150) a[i + 3] = Math.round(a[i + 3] * (200 - l) / 50); }
    x.putImageData(px, 0, 0); URL.revokeObjectURL(url); ok(c.toDataURL('image/png'));
  } catch (e) { URL.revokeObjectURL(url); fail(e); } };
  im.onerror = () => { URL.revokeObjectURL(url); fail(new Error('img')); };
  im.src = url;
});
const loadSheets = async () => (SHEETS = await T('tech_sheets', 'select=*&order=product_name.asc'));
const loadCerts = async () => (CERTS = await T('quality_certs', 'select=*&order=created_at.desc&limit=2000'));
const UP = s => String(s || '').toUpperCase();
const cap = s => { const t = String(s || '').trim().toLowerCase(); return t ? t[0].toUpperCase() + t.slice(1) : ''; };
const dmyS = d => d ? String(d).slice(0, 10).split('-').reverse().join('/') : '';
const nl = t => esc(t || '').replace(/\n/g, '<br>');
const escRe = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const fv = k => String(gForm.querySelector(`[name="${k}"]`)?.value ?? '').trim();
// campo del formulario (o.ta = texto largo)
const qf = (k, l, v, o = {}) => o.ta
  ? `<label class="af${o.half ? '' : ' span2'}">${l}<textarea class="a-in" name="${k}" rows="${o.rows || 2}" maxlength="${o.max || 1500}"${o.ph ? ` placeholder="${esc(o.ph)}"` : ''}>${esc(v ?? '')}</textarea>${o.help ? `<small>${o.help}</small>` : ''}</label>`
  : `<label class="af${o.span ? ' span2' : ''}">${l}${o.mu ? '<span class="q-mu">' : ''}<input class="a-in" name="${k}"${o.type ? ` type="${o.type}"` : ''} maxlength="${o.max || 200}" value="${esc(v ?? '')}"${o.ph ? ` placeholder="${esc(o.ph)}"` : ''}>${o.mu ? '<button type="button" class="q-mubtn" data-mu title="Escribir µ (micras)" aria-label="Escribir el símbolo de micras µ">µ</button></span>' : ''}${o.help ? `<small>${o.help}</small>` : ''}</label>`;
// botón µ: escribe el símbolo de micras donde está el cursor (el teclado no lo tiene)
document.addEventListener('click', e => { const b = e.target.closest('[data-mu]'); if (!b) return; e.preventDefault();
  const el = b.parentElement.querySelector('input'); if (!el) return; const a = el.selectionStart ?? el.value.length, z = el.selectionEnd ?? a;
  el.value = el.value.slice(0, a) + 'µ' + el.value.slice(z); el.focus(); el.setSelectionRange(a + 1, a + 1); el.dispatchEvent(new Event('input', { bubbles: true })); });
// empaque del certificado: envase primario y secundario por separado (los antiguos venían en una sola línea)
const packParts = d => { if (d.pack1 != null || d.pack2 != null) return [d.pack1 || '', d.pack2 || ''];
  const t = String(d.packaging || ''), m1 = t.match(/^(.*?)\s*\(envase primario\)/i), m2 = t.match(/(?:\)\.?\s*|^)([^()]*?)\s*\(envase secundario\)/i);
  if (!m1 && !m2) return [t, ''];
  return [m1 ? m1[1].trim() : '', m2 ? m2[1].replace(/^[.\s]+/, '').trim() : '']; };
const cleanPack = t => (x => x ? x[0].toUpperCase() + x.slice(1) : '')(String(t || '').replace(/\.$/, '').replace(/\s*\(presentaci[oó]n[^)]*\)/i, '').replace(/^envase\s+/i, '').trim());
// filas editables (características): 2 columnas en la ficha, 3 en el certificado
const qRow = (ph, r = []) => `<div class="q-row c${ph.length}">${ph.map((p, i) => `<input class="a-in" maxlength="160" value="${esc(r[i] || '')}" placeholder="${esc(p)}" aria-label="${esc(p)}">`).join('')}<button class="btn icon" type="button" data-qdel aria-label="Quitar fila">${ico('x')}</button></div>`;
const qRows = (key, rows, ph) => `<div class="q-rows" data-qr="${key}" data-ph="${esc(ph.join('|'))}">${(rows && rows.length ? rows : [[]]).map(r => qRow(ph, r)).join('')}</div><button class="btn ghost sm" type="button" data-qadd="${key}">${ico('plus')}Agregar fila</button>`;
const readQ = key => [...gForm.querySelectorAll(`[data-qr="${key}"] .q-row`)].map(r => [...r.querySelectorAll('input')].map(i => i.value.trim())).filter(a => a.some(Boolean));
gForm.addEventListener('click', e => {
  const a = e.target.closest('[data-qadd]');
  if (a){ const b = gForm.querySelector(`[data-qr="${a.dataset.qadd}"]`), ph = b.dataset.ph.split('|'); b.insertAdjacentHTML('beforeend', qRow(ph)); b.lastElementChild.querySelector('input').focus(); return; }
  const x = e.target.closest('[data-qdel]'); if (!x) return;
  const b = x.closest('.q-rows'); x.closest('.q-row').remove(); if (!b.children.length) b.insertAdjacentHTML('beforeend', qRow(b.dataset.ph.split('|')));
});

// textos de partida: los de la ficha F-SGCIA-RS-121 de Reyna
const SHEET_DEF = {
  sensory: [['Aspecto', 'Polvo'], ['Color', ''], ['Olor', 'Característico libre de olores extraños'], ['Sabor', 'Característico libre de sabores extraños']],
  physchem: [['Humedad', '< 10%'], ['Granulometría', '80 mesh']], conservation: 'Deshidratado',
  storage: 'Debe almacenarse en sitios secos, frescos y en condiciones normales de almacenamiento a humedad relativa menor a 70% y temperaturas menores a 20 ºC. Evitar exponer al sol y/o fuentes de calor.',
  pack1: 'Envase bolsa de polietileno transparente de alta densidad (Presentación 10 kg).', pack2: 'Bolsas de papel kraft o cajas bicapa de 10 kg (opcional).',
  shelf: 'Tiempo de vida útil 2 años desde su fecha de elaboración, en empaque original y en condiciones adecuadas de almacenamiento, libre de humedad y alejado de fuentes de calor.',
  labeling: 'Nombre del producto.\nNombre y dirección de la empresa.\nIngredientes.\nFecha de vencimiento.\nLote.\nContenido neto.',
  distribution: 'Este producto se distribuye a nivel de exportación en contenedores y localmente al granel en vehículos adecuados para el transporte de alimentos.',
  usage: 'Producto destinado para el consumo como insumo para batidos, barras energéticas u otros fines para la industria alimentaria.',
  consumer: 'Público en general', made_by: 'Equipo CALIDAD', approved_by: 'G. G', origin: 'Perú',
};
// el certificado sale de la ficha, o del último certificado de ese producto (solo cambia el lote)
const certFromSheet = s => {
  const last = CERTS.find(c => c.sheet_id === s.id && c.status !== 'anulado');
  if (last){ const { production, quantity, ...keep } = last.data || {}; return { product_name: last.product_name, data: keep }; }
  const d = s.data || {}, shelf = (String(d.shelf || '').match(/\d+\s*(?:años?|meses|mes)/i) || [''])[0];
  return { product_name: cap(s.product_name), data: { sci: d.sci || '', part: d.part || '', origin: d.origin || 'Perú', shelf, storage: d.storage || '',
    pack1: cleanPack(d.pack1), pack2: cleanPack(d.pack2),
    org: (d.sensory || []).map(([k, v]) => [/^aspecto$/i.test(k) ? 'Apariencia' : k, v, 'Conforme']), fq: (d.physchem || []).map(([k, v]) => [k, v, 'Conforme']) } };
};
// siguiente número: continúa la numeración de Reyna (su último en Word: COA-00492-2026, Harina de berenjena)
// cada año empieza en 1 (COA-00001-2027); en 2026 sigue al último en Word (COA-00492-2026)
const yearNow = () => new Date(Date.now() - 5 * 3600e3).getUTCFullYear();
const nextCertCode = (y = yearNow()) => { y = Number(y) || yearNow();
  // si ya hay certificados con un año mayor (ej.: COA-00001-2027 hecho en diciembre), se sigue con ese año
  y = Math.max(y, ...CERTS.map(c => Number((String(c.code).match(/^COA-\d+-(\d{4})$/i) || [])[1]) || 0));
  const ns = CERTS.map(c => String(c.code).match(/^COA-(\d+)-(\d{4})$/i)).filter(m => m && Number(m[2]) === y).map(m => Number(m[1]));
  return `COA-${String(ns.length ? Math.max(...ns) + 1 : (y === 2026 ? 493 : 1)).padStart(5, '0')}-${y}`; };
// nombre científico de la materia prima y parte utilizada, sugeridos por el nombre del producto (se pueden corregir)
const SCI = [
  ['achiote', 'Bixa orellana', 'Semilla'], ['ajo', 'Allium sativum', 'Bulbo'], ['canela', 'Cinnamomum verum', 'Corteza'], ['cebolla', 'Allium cepa', 'Bulbo'],
  ['comino', 'Cuminum cyminum', 'Semilla'], ['aji amarillo', 'Capsicum baccatum', 'Fruto'], ['aji panca', 'Capsicum chinense', 'Fruto'], ['curcuma', 'Curcuma longa', 'Rizoma'],
  ['jengibre', 'Zingiber officinale', 'Rizoma'], ['kion', 'Zingiber officinale', 'Rizoma'], ['paprika', 'Capsicum annuum', 'Fruto'], ['pimienta negra', 'Piper nigrum', 'Fruto'],
  ['lucuma', 'Pouteria lucuma', 'Fruto'], ['acai', 'Euterpe oleracea', 'Fruto'], ['arandano azul', 'Vaccinium corymbosum', 'Fruto'], ['arandano rojo', 'Vaccinium macrocarpon', 'Fruto'],
  ['beterraga', 'Beta vulgaris', 'Raíz'], ['camu camu', 'Myrciaria dubia', 'Fruto'], ['fresa', 'Fragaria × ananassa', 'Fruto'], ['granada', 'Punica granatum', 'Fruto'],
  ['maracuya', 'Passiflora edulis', 'Fruto'], ['pitahaya', 'Hylocereus undatus', 'Fruto'], ['uva', 'Vitis vinifera', 'Fruto'], ['silimarina', 'Silybum marianum', 'Semilla'],
  ['matcha', 'Camellia sinensis', 'Hojas'], ['te negro', 'Camellia sinensis', 'Hojas'], ['te verde', 'Camellia sinensis', 'Hojas'], ['te rojo', 'Camellia sinensis', 'Hojas'],
  ['aguaymanto', 'Physalis peruviana', 'Fruto'], ['coco', 'Cocos nucifera', 'Fruto'], ['manzana', 'Malus domestica', 'Fruto'], ['naranja', 'Citrus sinensis', 'Fruto'],
  ['pina', 'Ananas comosus', 'Fruto'], ['ajonjoli', 'Sesamum indicum', 'Semilla'], ['almendra', 'Prunus dulcis', 'Semilla'], ['castana', 'Bertholletia excelsa', 'Semilla'],
  ['chia', 'Salvia hispanica', 'Semilla'], ['mani', 'Arachis hypogaea', 'Semilla'], ['cacao', 'Theobroma cacao', 'Semilla'], ['nuez', 'Juglans regia', 'Semilla'], ['nueces', 'Juglans regia', 'Semilla'],
  ['pecana', 'Carya illinoinensis', 'Semilla'], ['pistacho', 'Pistacia vera', 'Semilla'], ['canihua', 'Chenopodium pallidicaule', 'Grano'], ['kiwicha', 'Amaranthus caudatus', 'Grano'],
  ['maca', 'Lepidium meyenii', 'Raíz'], ['quinua', 'Chenopodium quinoa', 'Grano'], ['aguaje', 'Mauritia flexuosa', 'Fruto'], ['alcachofa', 'Cynara scolymus', 'Flor'],
  ['algarrobo', 'Prosopis pallida', 'Fruto'], ['arroz', 'Oryza sativa', 'Grano'], ['arveja', 'Pisum sativum', 'Semilla'], ['alverja', 'Pisum sativum', 'Semilla'],
  ['avena', 'Avena sativa', 'Grano'], ['camote', 'Ipomoea batatas', 'Raíz'], ['garbanzo', 'Cicer arietinum', 'Semilla'], ['huanarpo', 'Jatropha macrantha', ''],
  ['linaza', 'Linum usitatissimum', 'Semilla'], ['maiz morado', 'Zea mays', 'Grano'], ['maiz', 'Zea mays', 'Grano'], ['platano', 'Musa paradisiaca', 'Fruto'],
  ['soja', 'Glycine max', 'Semilla'], ['soya', 'Glycine max', 'Semilla'], ['zanahoria', 'Daucus carota', 'Raíz'], ['goma guar', 'Cyamopsis tetragonoloba', 'Semilla'],
  ['berenjena', 'Solanum melongena', 'Fruto'], ['yuca', 'Manihot esculenta', 'Raíz'], ['sacha inchi', 'Plukenetia volubilis', 'Semilla'], ['trigo', 'Triticum aestivum', 'Grano'],
  ['moringa', 'Moringa oleifera', 'Hojas'], ['muna', 'Minthostachys mollis', 'Hojas'], ['oregano', 'Origanum vulgare', 'Hojas'], ['apio', 'Apium graveolens', 'Tallo'],
  ['stevia', 'Stevia rebaudiana', 'Hojas'], ['tarwi', 'Lupinus mutabilis', 'Semilla'], ['mashua', 'Tropaeolum tuberosum', 'Tubérculo'], ['yacon', 'Smallanthus sonchifolius', 'Raíz'],
  ['sauco', 'Sambucus peruviana', 'Fruto'], ['noni', 'Morinda citrifolia', 'Fruto'], ['cebada', 'Hordeum vulgare', 'Grano'], ['fenogreco', 'Trigonella foenum-graecum', 'Semilla'],
  ['haba', 'Vicia faba', 'Semilla'], ['garcinia', 'Garcinia gummi-gutta', 'Fruto'], ['mango', 'Mangifera indica', 'Fruto'], ['higo', 'Ficus carica', 'Fruto'],
  ['nopal', 'Opuntia ficus-indica', 'Tallo'], ['arracacha', 'Arracacia xanthorrhiza', 'Raíz'], ['acelga', 'Beta vulgaris', 'Hojas'], ['alfalfa', 'Medicago sativa', 'Hojas'],
  ['cedron', 'Aloysia citrodora', 'Hojas'], ['eucalipto', 'Eucalyptus globulus', 'Hojas'], ['romero', 'Salvia rosmarinus', 'Hojas'], ['tomillo', 'Thymus vulgaris', 'Hojas'],
  ['toronjil', 'Melissa officinalis', 'Hojas'], ['clavo de olor', 'Syzygium aromaticum', 'Flor'], ['papa', 'Solanum tuberosum', 'Tubérculo'], ['papaya', 'Carica papaya', 'Fruto'],
  ['oca', 'Oxalis tuberosa', 'Tubérculo'], ['espinaca', 'Spinacia oleracea', 'Hojas'], ['espirulina', 'Arthrospira platensis', ''],
].map(([k, sci, part]) => ({ k, sci, part, re: new RegExp(`(^| )${k}(s|es)?( |$)`) }));
const suggestSci = name => {
  const n = nz(name); if (!n) return null;
  // lo que Reyna ya escribió en una ficha o certificado de ese producto va primero
  const own = SHEETS.find(x => nz(x.product_name) === n && x.data?.sci) || CERTS.find(x => nz(x.product_name) === n && x.data?.sci);
  if (own) return { sci: own.data.sci, part: own.data.part || '' };
  let best = null; for (const e of SCI) if (e.re.test(n) && (!best || e.k.length > best.k.length)) best = e;
  return best ? { sci: best.sci, part: best.part } : null;
};
const PARTS = ['Fruto', 'Semilla', 'Grano', 'Hojas', 'Tallo', 'Raíz', 'Rizoma', 'Tubérculo', 'Bulbo', 'Flor', 'Corteza', 'Planta entera'];
const partHTML = v => { v = v || ''; const known = !v || PARTS.includes(v);
  return `<label class="af">Parte utilizada<select class="a-in" name="partsel"><option value="">Elige la parte</option>${PARTS.map(p => `<option${p === v ? ' selected' : ''}>${p}</option>`).join('')}<option value="otra"${known ? '' : ' selected'}>Otra…</option></select>`
    + `<input class="a-in q-other" name="partother" maxlength="60" placeholder="Escribe la parte" aria-label="Otra parte" value="${known ? '' : esc(v)}"${known ? ' hidden' : ''}></label>`; };
const partVal = () => fv('partsel') === 'otra' ? fv('partother') : fv('partsel');
const setPart = v => { const sel = gForm.querySelector('[name="partsel"]'), o = gForm.querySelector('[name="partother"]'); if (!sel) return;
  if (!v){ sel.value = ''; o.hidden = true; return; } if (PARTS.includes(v)){ sel.value = v; o.hidden = true; } else { sel.value = 'otra'; o.value = v; o.hidden = false; } };
const wirePart = () => gForm.querySelector('[name="partsel"]')?.addEventListener('change', e => { const o = gForm.querySelector('[name="partother"]'); o.hidden = e.target.value !== 'otra'; if (!o.hidden) o.focus(); });
// al escribir o elegir el producto, se llenan el nombre científico y la parte (solo si están vacíos o los puso el sistema)
const autoSci = name => { const g = suggestSci(name); if (!g) return; const sci = gForm.querySelector('[name="sci"]');
  if (sci && (!sci.value.trim() || sci.dataset.auto)){ sci.value = g.sci; sci.dataset.auto = '1'; }
  if (g.part && (!partVal() || gForm.querySelector('[name="partsel"]')?.dataset.auto)){ setPart(g.part); const ps = gForm.querySelector('[name="partsel"]'); if (ps) ps.dataset.auto = '1'; } };
const wireAutoSci = () => { gForm.querySelector('[name="sci"]')?.addEventListener('input', e => { delete e.target.dataset.auto; });
  gForm.querySelector('[name="partsel"]')?.addEventListener('change', e => { delete e.target.dataset.auto; }); };
// versión 01 a 05 y revisión 00 a 05 (como en sus fichas)
const vrSel = (name, label, v, opts) => `<label class="af">${label}<select class="a-in" name="${name}">${[...new Set([...opts, v].filter(Boolean))].map(x => `<option${x === v ? ' selected' : ''}>${esc(x)}</option>`).join('')}</select></label>`;
// fichas: código correlativo F-SGCIA-RS-01, 02, 03… (Reyna empezó en el sistema con la 01)
const SHEET_PFX = 'F-SGCIA-RS-';
const nextSheetCode = () => { const ns = SHEETS.map(x => String(x.code).match(/^F-SGCIA-RS-(\d+)$/i)).filter(Boolean).map(m => Number(m[1]));
  return SHEET_PFX + String(ns.length ? Math.max(...ns) + 1 : 1).padStart(2, '0'); };
const canEditCode = () => typeof aRole === 'undefined' || aRole !== 'staff';
// productos del catálogo activo (sin combos ni packs)
const catProds = () => PRODS.filter(p => p.active && !/^(combo|pack)\b/i.test(dn(p)));

const QC_CSS = `.wm{position:fixed;left:50%;top:56%;transform:translate(-50%,-50%) rotate(-55deg);font:700 56px/1 Arial,Helvetica,sans-serif;color:#7DB86B;opacity:.12;white-space:nowrap;pointer-events:none;z-index:0;letter-spacing:3px}
  .hd,.qt,table,.q-h,.cbox,.q-sig,.q-end{position:relative;z-index:1}
  .box .vx{margin-top:7px;padding-top:7px;border-top:1px solid #A9D09A;font-size:11px;color:var(--mut);line-height:1.45}
  .qt{margin:22px 0 2px;text-align:center}.qt h1{margin:0;font-size:20px;letter-spacing:.6px;color:var(--a)}.qt .anul{margin:6px 0 0;color:#B3261E;font-weight:700;letter-spacing:3px}
  table.qk{width:100%;border-collapse:separate;border-spacing:0;border:1.4px solid var(--line);border-radius:10px;overflow:hidden;margin-top:14px}
  table.qk th{width:30%;text-align:left;background:var(--soft);color:var(--a);font-weight:700;padding:5px 10px;vertical-align:top;border-top:1px solid #D6EACC;font-size:10.5px;text-transform:uppercase;letter-spacing:.2px}
  table.qk td{padding:5px 10px;border-top:1px solid #D6EACC;border-left:1px solid #D6EACC;vertical-align:top;line-height:1.45;background:rgba(255,255,255,.55)}
  table.qk tr:first-child>*{border-top:0}table.qk p{margin:0 0 2px}.q-sub{font-weight:700;color:var(--a);margin:0 0 1px}.q-kv+.q-sub{margin-top:5px}
  .q-kv{display:grid;grid-template-columns:96px 1fr;column-gap:8px}
  .q-h{margin:16px 0 0;font-size:12.5px;color:var(--a)}table.q3{margin-top:6px}table.q3 td{text-align:center;padding:3px 6px;background:rgba(255,255,255,.55)}
  .q-st{margin-top:16px}.q-st div{line-height:1.45}
  .q-sig{display:grid;grid-template-columns:1fr 1fr;border:1.2px solid var(--line);border-radius:8px;overflow:hidden;text-align:center;font-size:11px;line-height:1.3}
  .q-sig div{padding:0 8px 3px;border-left:1px solid #D6EACC}.q-sig div:first-of-type{border-left:0}.q-sig span{display:block;background:var(--soft);color:var(--a);font-weight:700;margin:0 -8px 3px;padding:3px}
  .q-sig p{grid-column:1 / -1;margin:0;padding:3px;border-top:1px solid #D6EACC;font-style:italic;font-weight:700;font-size:9.5px;color:var(--mut)}
  .fk .qt{margin:14px 0 0}.fk .qt h1{font-size:18px}.fk table.qk{margin-top:10px}.fk table.qk th{padding:4px 9px}.fk table.qk td{padding:3.5px 9px;line-height:1.3;font-size:11.3px}
  .q-sig,.q-st,table.q3,.q-end{break-inside:avoid}
  .q-end{display:flex;justify-content:space-between;align-items:flex-end;gap:20px}.q-firma{min-width:230px;text-align:center}
  .q-firma img{display:block;max-width:220px;max-height:78px;margin:0 auto 2px;object-fit:contain}.q-line{border-top:1px solid var(--mut);padding-top:5px}.q-line small{display:block;color:var(--mut)}
  /* el cuadro de firmas va al pie de la hoja (en pantalla, al imprimir y en el PDF) */
  body.qpage{display:flex;flex-direction:column;min-height:262mm}body.qpage>.fk,body.qpage>.qc{flex:1 0 auto;display:flex;flex-direction:column}
  .fk .q-sig,.qc .q-end{margin-top:auto}.fk table.qk{margin-bottom:14px}.qc .q-st,.qc table.q3:last-of-type{margin-bottom:12px}
  /* certificado más compacto: con la firma tiene que entrar en una sola hoja */
  .qc .qt{margin:12px 0 0}.qc table.qk{margin-top:9px}.qc table.qk th{padding:3.5px 10px}.qc table.qk td{padding:3px 10px;line-height:1.35}
  .qc .q-h{margin:10px 0 0}.qc table.q3 th{padding:4px 6px}.qc table.q3 td{padding:2.5px 6px}.qc .q-st{margin-top:10px}.qc .cbox div{padding:6px 11px;line-height:1.45}
  .qc .q-firma img{max-height:62px}
  @media print{body.qpage{min-height:272mm}}body.qpage.pdfx{min-height:1118px}body.pdfx .wm{position:absolute;top:600px}`;

function printSheet(s, mode){
  const w = window.open('', '_blank'); if (!w){ aMsg('Permite las ventanas emergentes para ver la ficha técnica.', 'err'); return; }
  const d = s.data || {}, sci = String(d.sci || '').trim();
  const it = t => { const x = nl(t); return sci ? x.replace(new RegExp(escRe(esc(sci)), 'gi'), m => `<i>${m}</i>`) : x; };
  const kv = rows => (rows || []).filter(r => r[0] || r[1]).map(([k, v]) => `<div class="q-kv"><span>${esc(k)}:</span><span>${esc(v)}</span></div>`).join('');
  const H = docHead(`${s.code} ${UP(s.product_name)}`, 'FICHA TÉCNICA DE PRODUCTO TERMINADO', s.code, { numLabel: 'Código:', css: QC_CSS, bodyClass: 'qpage',
    boxExtra: `<div class="vx">Versión: ${esc(s.version)} · Revisión: ${esc(s.revision)}${s.approved_on ? `<br>Fecha de aprobación: ${dmyS(s.approved_on)}` : ''}</div>` });
  const rows = [
    ['Nombre del producto', `<b>${esc(UP(s.product_name))}</b>`], ['Nombre científico', sci ? `<i>${esc(sci)}</i>` : ''], ['Descripción', it(d.description)], ['Composición', nl(d.composition)],
    ['Características sensoriales y fisicoquímicas', (kv(d.sensory) ? `<div class="q-sub">Sensoriales</div>${kv(d.sensory)}` : '') + (kv(d.physchem) ? `<div class="q-sub">Características fisicoquímicas</div>${kv(d.physchem)}` : '')],
    ['Método de conservación', nl(d.conservation)], ['Condiciones de almacenamiento y distribución', nl(d.storage)],
    ['Presentación y características del envase y embalaje', [d.pack1 && `<p><u>Envase primario:</u> ${esc(d.pack1)}</p>`, d.pack2 && `<p><u>Envase secundario:</u> ${esc(d.pack2)}</p>`].filter(Boolean).join('')],
    ['Vida útil del producto', nl(d.shelf)], ['Etiquetado y rotulado', nl(d.labeling)], ['Sistema de distribución', nl(d.distribution)],
    ['Forma de uso', nl(d.usage)], ['Público consumidor', nl(d.consumer)],
  ].filter(([, v]) => v);
  w.document.write(H.html + `<div class="wm">${esc(H.rs)}</div><div class="fk">
    <div class="qt"><h1>${esc(UP(s.product_name))}</h1></div>
    <table class="qk">${rows.map(([k, v]) => `<tr><th>${esc(k)}</th><td>${v}</td></tr>`).join('')}</table>
    <div class="q-sig"><div><span>Elaborado por</span>${esc(d.made_by || '')}</div><div><span>Aprobado por</span>${esc(d.approved_by || '')}</div><p>Prohibida su reproducción total o parcial sin autorización de la Gerencia</p></div>
    </div></body></html>`);
  w.document.close(); wirePrint(w, mode);
}
function printCert(c, mode){
  const w = window.open('', '_blank'); if (!w){ aMsg('Permite las ventanas emergentes para ver el certificado.', 'err'); return; }
  const d = c.data || {}, H = docHead(`${c.code} ${UP(c.product_name)}`, 'CERTIFICADO DE CALIDAD', c.code, { css: QC_CSS, bodyClass: 'qpage' });
  const sg = QSIG || {}, signer = d.signer || '', img = signer && /^data:image\/(png|jpeg);base64,/.test(sg.signature || '') ? sg.signature : '';
  const info = [['N° certificado', esc(c.code)], ['Producto', esc(c.product_name)], ['Nombre científico', d.sci ? `<i>${esc(d.sci)}</i>` : ''], ['Parte utilizada', esc(d.part)],
    ['Origen', esc(d.origin)], ['Número de lote', esc(c.lot)], ['F. producción', esc(d.production)], ['Vida útil', esc(d.shelf)],
    ['Empaque', (([p1, p2]) => [p1 && `${esc(p1)} (envase primario)`, p2 && `${esc(p2)} (envase secundario)`].filter(Boolean).join('<br>'))(packParts(d))], ['Cantidad', esc(d.quantity)]].filter(([, v]) => v);
  const tbl = (h, rows) => `<table class="it q3"><tr>${h.map(x => `<th>${x}</th>`).join('')}</tr>${rows.map(r => `<tr>${h.map((_, i) => `<td>${esc(r[i] || '')}</td>`).join('')}</tr>`).join('')}</table>`;
  w.document.write(H.html + `<div class="wm">${esc(H.rs)}</div><div class="qc">
    <div class="qt"><h1>${esc(UP(c.product_name))}</h1>${c.status === 'anulado' ? '<p class="anul">ANULADO</p>' : ''}</div>
    <table class="qk">${info.map(([k, v]) => `<tr><th>${k}</th><td>${v}</td></tr>`).join('')}</table>
    ${d.org?.length ? `<h3 class="q-h">Características organolépticas</h3>${tbl(['Parámetro', 'Especificación', 'Resultado'], d.org)}` : ''}
    ${d.fq?.length ? `<h3 class="q-h">Características fisicoquímicas</h3>${tbl(['Prueba', 'Especificación', 'Resultado'], d.fq)}` : ''}
    ${d.storage ? `<div class="cbox q-st"><h4>Condiciones de almacenamiento</h4><div>${nl(d.storage)}</div></div>` : ''}
    <div class="q-end"><span><b>Fecha:</b> ${dmyS(c.date)}</span>${signer ? `<div class="q-firma">${img ? `<img src="${img}" alt="Firma">` : ''}<div class="q-line">${esc(signer)}<small>${esc(sg.role || 'Control de calidad')}</small></div></div>` : ''}</div>
    </div></body></html>`);
  w.document.close(); wirePrint(w, mode);
}

async function renderFic(){
  const box = $('#gv_fic');
  box.innerHTML = topBar('Buscar por producto o código…', 'Nueva ficha técnica') + '<div data-glist><p class="aempty">Cargando…</p></div><div data-ghow></div>';
  const row = s => { const n = CERTS.filter(c => c.sheet_id === s.id).length;
    return `<article class="g-row g-row-c" data-id="${s.id}">
      <div class="g-row-id"><b>${esc(s.code)}</b><small>Versión ${esc(s.version)} · Rev. ${esc(s.revision)}</small></div>
      <div class="g-row-main"><b>${esc(UP(s.product_name))}</b><small>${[s.data?.sci && `<i>${esc(s.data.sci)}</i>`, 'actualizada el ' + fDate(s.updated_at), n && `${n} ${n === 1 ? 'certificado' : 'certificados'}`].filter(Boolean).join(' · ')}</small></div>
      <div class="g-row-act"><button class="btn sec sm" type="button" data-gcert>Hacer certificado</button><button class="btn sec sm" type="button" data-gprint>Ver PDF</button><button class="btn sec sm" type="button" data-gdl>Descargar</button><button class="btn sec sm" type="button" data-gimp>${SVG(I.print)}Imprimir</button>${moreMenu(['<button type="button" data-gedit>Editar</button>', '<button type="button" data-gdup>Duplicar para otro producto</button>', '<button type="button" data-gdel class="dan">Eliminar</button>'])}</div></article>`; };
  const draw = () => {
    const q = nz(box.querySelector('[data-gq]').value);
    const rs = SHEETS.filter(s => !q || nz(`${s.code} ${s.product_name} ${s.data?.sci || ''}`).includes(q));
    box.querySelector('[data-glist]').innerHTML = !SHEETS.length ? emptyHTML(SVG(ICONS.fic), 'Todavía no hay fichas técnicas', 'Crea la ficha de cada producto terminado una sola vez. La descargas en PDF cuando un cliente te la pida y con ella los certificados de calidad se llenan solos.', 'Nueva ficha técnica')
      : rs.length ? `<div class="g-rows">${rs.map(row).join('')}</div>` : '<p class="aempty">No hay fichas con esa búsqueda.</p>';
    box.querySelector('[data-ghow]').innerHTML = SHEETS.length < 3 ? stepsHTML('Así funciona una ficha técnica', ['Toca <b>“Nueva ficha técnica”</b>: ya viene con tus textos de siempre, solo cambia lo del producto.', 'Toca <b>“Ver PDF”</b> para descargarla o imprimirla.', 'Toca <b>“Hacer certificado”</b> para sacar el certificado de calidad de un lote con los datos de la ficha.']) : '';
  };
  const load = async () => { try { await Promise.all([loadSheets(), loadCerts().catch(() => []), loadProds()]); draw(); } catch (err) { box.querySelector('[data-glist]').innerHTML = `<p class="aempty">${esc(gErr(err))}</p>`; } };
  const open = (s, copy) => {
    const edit = s && !copy, last = SHEETS.find(x => x.data?.made_by);
    const d = { ...SHEET_DEF, ...(last ? { made_by: last.data.made_by, approved_by: last.data.approved_by } : {}), ...(s?.data || {}) };
    if (copy) Object.assign(d, { sci: '', description: '', composition: '' });
    const code = edit ? s.code : nextSheetCode();
    // lee el formulario (para guardar o para ver el PDF sin guardar)
    const buildSheet = () => {
      const name = fv('pname'), auto = !edit && !!gForm.querySelector('[name="code"]').dataset.auto, code = fv('code').toUpperCase();
      if (!name) return { err: 'Escribe el nombre del producto.' };
      if (code.length < 3 || /-$/.test(code)) return { err: 'Completa el código de la ficha (ej.: F-SGCIA-RS-02).' };
      const data = { sci: fv('sci'), part: partVal(), origin: fv('origin'), description: fv('desc'), composition: fv('comp'), sensory: readQ('sens'), physchem: readQ('fq'),
        conservation: fv('cons'), storage: fv('stor'), pack1: fv('pack1'), pack2: fv('pack2'), shelf: fv('shelf'), labeling: fv('label'), distribution: fv('dist'),
        usage: fv('use'), consumer: fv('cons2'), made_by: fv('made'), approved_by: fv('appr') };
      return { auto, body: { code, product_name: name, product_id: fv('pid') || null, version: fv('ver') || '01', revision: fv('rev') || '00', approved_on: fv('apr') || null, data, updated_at: new Date().toISOString() } };
    };
    drawer(edit ? `Editar ficha ${s.code}` : 'Nueva ficha técnica', `
      <p class="hint">Viene llena con los textos de tu ficha de cúrcuma: cambia solo lo de este producto.</p>
      <h3 class="sub">1. Producto</h3><div class="grid2">
      ${qf('pname', 'Nombre del producto *', copy ? '' : s?.product_name, { ph: 'Ej.: Harina de cúrcuma' })}
      <label class="af">Producto de tu catálogo<select class="a-in" name="pid"><option value="">— Elige el producto —</option>${catProds().map(p => `<option value="${p.id}"${p.id === (copy ? '' : s?.product_id) ? ' selected' : ''}>${esc(dn(p))}</option>`).join('')}</select><small>Al elegirlo se llenan solos el nombre, el nombre científico y la parte utilizada.</small></label>
      <label class="af">Código de la ficha<input class="a-in" name="code" maxlength="40" value="${esc(code)}" readonly${edit ? '' : ' data-auto="1"'}><small>${edit ? 'Código de la ficha.' : 'Automático: es el que sigue (correlativo).'}${canEditCode() ? ' <button type="button" class="lnk" data-codeedit>Cambiar</button>' : ''}</small></label>
      ${qf('apr', 'Fecha de aprobación', edit ? s.approved_on : '', { type: 'date' })}
      ${vrSel('ver', 'Versión', s?.version || '01', ['01', '02', '03', '04', '05'])}${vrSel('rev', 'Revisión', s?.revision || '00', ['00', '01', '02', '03', '04', '05'])}</div>
      <h3 class="sub">2. Descripción y composición</h3><div class="grid2">
      ${qf('desc', 'Descripción', d.description, { ta: true, rows: 3, ph: 'Ej.: La harina de cúrcuma (Curcuma longa) se obtiene mediante selección, lavado, secado y molido…' })}
      ${qf('comp', 'Composición', d.composition, { ph: 'Ej.: Cúrcuma 100%' })}
      ${qf('sci', 'Nombre científico', d.sci, { ph: 'Ej.: Curcuma longa', help: 'Sale en cursiva en el PDF. Se llena solo al elegir el producto; puedes corregirlo.' })}</div>
      <h3 class="sub">3. Características sensoriales</h3>${qRows('sens', d.sensory, ['Característica', 'Valor'])}
      <h3 class="sub">4. Características fisicoquímicas</h3>${qRows('fq', d.physchem, ['Característica', 'Valor'])}
      <h3 class="sub">5. Conservación, envase y vida útil</h3><div class="grid2">
      ${qf('cons', 'Método de conservación', d.conservation, { span: true })}
      ${qf('stor', 'Condiciones de almacenamiento y distribución', d.storage, { ta: true })}
      ${qf('pack1', 'Envase primario', d.pack1, { span: true, max: 300, mu: true })}${qf('pack2', 'Envase secundario', d.pack2, { span: true, max: 300, mu: true, help: 'Para las micras toca el botón <b>µ</b>.' })}
      ${qf('shelf', 'Vida útil del producto', d.shelf, { ta: true })}</div>
      <h3 class="sub">6. Rotulado, distribución y uso</h3><div class="grid2">
      ${qf('label', 'Etiquetado y rotulado', d.labeling, { ta: true, rows: 4, help: 'Un dato por línea.' })}
      ${qf('dist', 'Sistema de distribución', d.distribution, { ta: true })}${qf('use', 'Forma de uso', d.usage, { ta: true })}
      ${qf('cons2', 'Público consumidor', d.consumer, { span: true })}
      ${qf('made', 'Elaborado por', d.made_by)}${qf('appr', 'Aprobado por', d.approved_by)}</div>
      <h3 class="sub">7. Para el certificado de calidad</h3><p class="hint">No salen en la ficha: se usan para llenar solos los certificados de este producto.</p><div class="grid2">
      ${partHTML(d.part)}${qf('origin', 'Origen', d.origin)}</div>`, async () => {
      const b = buildSheet(); if (b.err) return bad(b.err);
      const { body, auto } = b; let code = body.code;
      // código automático: se vuelve a calcular justo antes de guardar; si alguien tomó el mismo, se usa el siguiente
      let saved;
      for (let k = 0; ; k++){
        if (auto){ try { await loadSheets(); } catch {} code = nextSheetCode(); body.code = code; }
        try { saved = edit ? (await UPD('tech_sheets', s.id, body))[0] : (await INS('tech_sheets', body))[0]; break; }
        catch (err) { const dup = /tech_sheets_code_key|duplicate/i.test(String(err?.message || err)); if (dup && auto && k < 3) continue; if (dup) return bad(`Ya hay una ficha con el código ${code}.`); throw err; }
      }
      aMsg(`Ficha ${saved?.code || code} guardada. Para verla o descargarla usa los botones de la lista.`); await load(); return true;
    }, 'Guardar', { text: 'Ver PDF', fn: () => { const b = buildSheet(); if (b.err) return bad(b.err); printSheet({ ...(edit ? s : {}), ...b.body }); } });
    wirePart(); wireAutoSci();
    gForm.querySelector('[data-codeedit]')?.addEventListener('click', () => { const ce = gForm.querySelector('[name="code"]'); ce.readOnly = false; delete ce.dataset.auto; ce.focus(); ce.select(); });
    const pn = gForm.querySelector('[name="pname"]');
    gForm.querySelector('[name="pid"]').addEventListener('change', e => { const p = PRODS.find(x => x.id === e.target.value); if (!p) return;
      if (!pn.value.trim() || pn.dataset.auto){ pn.value = dn(p); pn.dataset.auto = '1'; } autoSci(dn(p)); });
    pn.addEventListener('input', () => { delete pn.dataset.auto; });
    pn.addEventListener('change', () => autoSci(pn.value));
  };
  box.querySelector('[data-gq]').addEventListener('input', draw);
  box.addEventListener('click', async e => {
    if (e.target.closest('[data-gnew]')) return open(null);
    const el = e.target.closest('[data-id]'); if (!el) return;
    const s = SHEETS.find(x => String(x.id) === el.dataset.id); if (!s) return;
    try {
      if (e.target.closest('[data-gprint]')) printSheet(s);
      if (e.target.closest('[data-gdl]')) printSheet(s, 'pdf');
      if (e.target.closest('[data-gimp]')) printSheet(s, 'print');
      if (e.target.closest('[data-gedit]')) open(s);
      if (e.target.closest('[data-gdup]')) open(s, true);
      if (e.target.closest('[data-gcert]')){ PENDING_CERT = s.id; aGo('coa'); }
      if (e.target.closest('[data-gdel]') && confirm(`¿Eliminar la ficha ${s.code} (${s.product_name})? Los certificados que ya hiciste se mantienen.`)){ await DEL('tech_sheets', s.id); aMsg(`Ficha ${s.code} eliminada.`); await load(); }
    } catch (err) { aMsg('No se pudo completar. ' + gErr(err), 'err'); }
  });
  await load();
}

async function renderCoa(){
  const box = $('#gv_coa');
  box.innerHTML = topBar('Buscar por número, producto o lote…', 'Nuevo certificado') + '<div data-glist><p class="aempty">Cargando…</p></div><div data-ghow></div>';
  box.querySelector('[data-gnew]').insertAdjacentHTML('beforebegin', '<button class="btn sec" type="button" data-gsig>Firma del certificado</button>');
  const row = c => { const off = c.status === 'anulado', acts = off ? [] : ['<button type="button" data-gedit>Editar</button>'];
    acts.push('<button type="button" data-gdup>Duplicar para otro lote</button>'); if (!off) acts.push('<button type="button" data-gvoid class="dan">Anular</button>');
    return `<article class="g-row g-row-c${off ? ' off' : ''}" data-id="${c.id}">
      <div class="g-row-id"><b>${esc(c.code)}</b><small>${fDate(c.date)}</small></div>
      <div class="g-row-main"><b>${esc(c.product_name)}</b><small>${['Lote ' + esc(c.lot || '-'), c.data?.quantity && esc(c.data.quantity)].filter(Boolean).join(' · ')}${off ? ' <span class="pill grey">Anulado</span>' : ''}</small></div>
      <div class="g-row-act"><button class="btn sec sm" type="button" data-gprint>Ver PDF</button><button class="btn sec sm" type="button" data-gdl>Descargar</button><button class="btn sec sm" type="button" data-gimp>${SVG(I.print)}Imprimir</button>${moreMenu(acts)}</div></article>`; };
  const draw = () => {
    const q = nz(box.querySelector('[data-gq]').value);
    const rs = CERTS.filter(c => !q || nz(`${c.code} ${c.product_name} ${c.lot || ''}`).includes(q));
    box.querySelector('[data-glist]').innerHTML = !CERTS.length ? emptyHTML(SVG(ICONS.coa), 'Todavía no hay certificados de calidad', 'Haz el certificado de cada lote que vendes. Si el producto tiene ficha técnica, los datos y las características se llenan solos.', 'Nuevo certificado')
      : rs.length ? `<div class="g-rows">${rs.map(row).join('')}</div>` : '<p class="aempty">No hay certificados con esa búsqueda.</p>';
    box.querySelector('[data-ghow]').innerHTML = CERTS.length < 3 ? stepsHTML('Así funciona un certificado', ['Toca <b>“Nuevo certificado”</b> y elige la ficha técnica del producto: se llena solo.', 'Escribe el <b>lote</b>, la fecha de producción y la cantidad, y revisa los resultados.', 'Toca <b>“Guardar y ver PDF”</b>. Para el siguiente lote usa <b>“Duplicar”</b>.']) : '';
  };
  const load = async () => { try { await Promise.all([loadCerts(), loadSheets().catch(() => []), loadQSig()]); draw(); } catch (err) { box.querySelector('[data-glist]').innerHTML = `<p class="aempty">${esc(gErr(err))}</p>`; } };
  const openSig = () => {
    const s = QSIG || {}; let sig = s.signature || '';
    drawer('Firma del certificado de calidad', `<p class="hint">Sale al pie de cada certificado, sobre el nombre del responsable. Sube una foto o imagen de la firma, mejor en papel blanco: el fondo se quita solo.</p><div class="grid2">
      ${qf('signer', 'Responsable *', s.signer || '', { ph: 'Ej.: Flor Huamán' })}${qf('role', 'Cargo', s.role || 'Control de calidad')}</div>
      <div class="q-sigbox"><div class="q-sigprev" data-sigprev>${sig ? `<img src="${sig}" alt="Firma actual">` : '<span>Todavía no hay firma</span>'}</div>
      <label class="btn sec">Subir firma<input type="file" accept="image/png,image/jpeg" data-sigfile hidden></label>
      <button class="btn ghost sm" type="button" data-sigdel${sig ? '' : ' hidden'}>Quitar firma</button></div>`, async () => {
      const signer = fv('signer'); if (!signer) return bad('Escribe el nombre del responsable.');
      if (sig.length > 350000) return bad('La firma quedó muy pesada. Prueba con una foto más pequeña o recortada.');
      const value = { ...(QSIG || {}), signer, role: fv('role') || 'Control de calidad', signature: sig || null };
      await sb('/rest/v1/quality_settings?on_conflict=id', { method:'POST', auth:true, prefer:'resolution=merge-duplicates,return=minimal', body:{ id:1, value, updated_at:new Date().toISOString() } });
      QSIG = value; aMsg('Firma guardada: ya sale en los certificados.'); return true;
    }, 'Guardar firma');
    const prev = gForm.querySelector('[data-sigprev]'), del = gForm.querySelector('[data-sigdel]');
    gForm.querySelector('[data-sigfile]').addEventListener('change', async e => {
      const f = e.target.files?.[0]; if (!f) return;
      if (f.size > 8e6) return bad('La imagen pesa mucho (máximo 8 MB).');
      try { sig = await sigFromFile(f); prev.innerHTML = `<img src="${sig}" alt="Firma nueva">`; del.hidden = false; $('#gErr').textContent = ''; }
      catch { bad('No se pudo leer la imagen. Prueba con una foto en JPG o PNG.'); }
    });
    del.addEventListener('click', () => { sig = ''; prev.innerHTML = '<span>Sin firma</span>'; del.hidden = true; });
  };
  const open = (c, mode = 'new') => {
    const edit = mode === 'edit', d = c?.data || {};
    // lee el formulario (para guardar o para ver el PDF sin guardar)
    const buildCert = () => {
      const auto = !edit && !!gForm.querySelector('[name="code"]').dataset.auto, name = fv('pname'), lot = fv('lot'), code = fv('code').toUpperCase();
      if (!name) return { err: 'Escribe el producto.' };
      if (code.length < 3) return { err: 'Escribe el número del certificado (ej.: COA-00492-2026).' };
      if (!fv('date')) return { err: 'Elige la fecha del certificado.' };
      if (!lot) return { err: 'Escribe el número de lote.' };
      const pk1 = fv('pack1'), pk2 = fv('pack2');
      const data = { sci: fv('sci'), part: partVal(), origin: fv('origin'), production: fv('prod'), shelf: fv('shelf'), quantity: fv('qty'), pack1: pk1, pack2: pk2,
        packaging: [pk1 && `${pk1} (envase primario)`, pk2 && `${pk2} (envase secundario)`].filter(Boolean).join('. '),
        org: readQ('org'), fq: readQ('fq'), storage: fv('stor'), signer: fv('signer') };
      return { auto, body: { code, product_name: name, lot, date: fv('date'), sheet_id: Number(fv('sheet')) || null, data } };
    };
    drawer(edit ? `Editar ${c.code}` : 'Nuevo certificado de calidad', `
      <h3 class="sub">1. Producto y lote</h3><div class="grid2">
      <label class="af span2">Ficha técnica del producto<select class="a-in" name="sheet"><option value="">— Sin ficha (lo escribo yo) —</option>${SHEETS.map(s => `<option value="${s.id}"${s.id === c?.sheet_id ? ' selected' : ''}>${esc(UP(s.product_name))} · ${esc(s.code)}</option>`).join('')}</select><small>Al elegirla se llenan solos los datos y las características (o los del último certificado de ese producto).</small></label>
      <label class="af">Producto *<input class="a-in" name="pname" list="gCatNames" maxlength="200" value="${esc(c?.product_name || '')}" placeholder="Ej.: Harina de soya"><datalist id="gCatNames">${catProds().map(p => `<option value="${esc(dn(p))}">`).join('')}</datalist></label>
      <label class="af">N° de certificado<input class="a-in" name="code" maxlength="40" value="${esc(edit ? c.code : nextCertCode((c?.date || today()).slice(0, 4)))}" readonly${edit ? '' : ' data-auto="1"'}><small>${edit ? 'Número del certificado.' : 'Automático: es el que sigue (cada año empieza en 1).'}${canEditCode() ? ' <button type="button" class="lnk" data-codeedit>Cambiar</button>' : ''}</small></label>
      ${qf('date', 'Fecha *', c?.date || today(), { type: 'date' })}
      ${qf('lot', 'Número de lote *', c?.lot, { max: 60, ph: 'Ej.: HSNN211027' })}
      ${qf('prod', 'F. producción', d.production, { ph: 'Ej.: Octubre 2026' })}
      ${qf('qty', 'Cantidad', d.quantity, { ph: 'Ej.: 2 kg / 2 bolsas de 1 kg' })}</div>
      <h3 class="sub">2. Datos del producto</h3><div class="grid2">
      ${qf('sci', 'Nombre científico', d.sci, { ph: 'Ej.: Glycine max', help: 'Sale en cursiva. Se llena solo con el producto; puedes corregirlo.' })}${partHTML(d.part)}
      ${qf('origin', 'Origen', d.origin ?? 'Perú')}${qf('shelf', 'Vida útil', d.shelf, { ph: 'Ej.: 1 año' })}
      ${(([p1, p2]) => qf('pack1', 'Envase primario', p1, { span: true, max: 200, mu: true, ph: 'Ej.: Bolsa de polietileno transparente 4µ de alta densidad' })
        + qf('pack2', 'Envase secundario', p2, { span: true, max: 200, mu: true, ph: 'Ej.: Saco kraft bicapa (déjalo vacío si no lleva)', help: 'Para las micras toca el botón <b>µ</b>.' }))(packParts(d))}</div>
      <h3 class="sub">3. Características organolépticas</h3>${qRows('org', d.org || [['Apariencia', '', 'Conforme'], ['Color', '', 'Conforme'], ['Olor', 'Característico', 'Conforme'], ['Sabor', 'Característico', 'Conforme']], ['Parámetro', 'Especificación', 'Resultado'])}
      <h3 class="sub">4. Características fisicoquímicas</h3>${qRows('fq', d.fq || [['Humedad', '< 10%', 'Conforme'], ['Granulometría', '80 mesh', 'Conforme']], ['Prueba', 'Especificación', 'Resultado'])}
      <h3 class="sub">5. Almacenamiento y firma</h3><div class="grid2">
      ${qf('stor', 'Condiciones de almacenamiento', d.storage ?? 'Entre 18 y 20 °C. Mantener en lugar fresco y seco, evitar el contacto directo con la luz solar.', { ta: true })}
      ${qf('signer', 'Responsable de calidad (opcional)', d.signer ?? (QSIG?.signer || ''), { span: true, ph: 'Si lo escribes, sale con su firma al pie de la hoja', help: QSIG?.signature ? 'Con la firma virtual guardada en “Firma del certificado”.' : '' })}</div>`, async () => {
      const b = buildCert(); if (b.err) return bad(b.err);
      const { body, auto } = b; let code = body.code;
      // número automático: se vuelve a calcular justo antes de guardar; si otra persona tomó el mismo, se usa el siguiente
      let saved;
      for (let k = 0; ; k++){
        if (auto){ try { await loadCerts(); } catch {} code = nextCertCode(body.date.slice(0, 4)); body.code = code; }
        try { saved = edit ? (await UPD('quality_certs', c.id, body))[0] : (await INS('quality_certs', body))[0]; break; }
        catch (err) { const dup = /quality_certs_code_key|duplicate/i.test(String(err?.message || err)); if (dup && auto && k < 3) continue; if (dup) return bad(`Ya existe el certificado ${code}. Usa el número que sigue.`); throw err; }
      }
      aMsg(`Certificado ${saved?.code || code} guardado. Para verlo o descargarlo usa los botones de la lista.`); await load(); return true;
    }, 'Guardar', { text: 'Ver PDF', fn: () => { const b = buildCert(); if (b.err) return bad(b.err); printCert({ status: edit ? c.status : 'emitido', ...b.body }); } });
    wirePart(); wireAutoSci();
    const codeEl = gForm.querySelector('[name="code"]'), dateEl = gForm.querySelector('[name="date"]'), pn = gForm.querySelector('[name="pname"]');
    dateEl.addEventListener('change', () => { if (codeEl.dataset.auto) codeEl.value = nextCertCode((dateEl.value || today()).slice(0, 4)); });
    gForm.querySelector('[data-codeedit]')?.addEventListener('click', () => { codeEl.readOnly = false; delete codeEl.dataset.auto; codeEl.focus(); codeEl.select(); });
    pn.addEventListener('change', () => autoSci(pn.value));
    gForm.querySelector('[name="sheet"]').addEventListener('change', e => {
      const s = SHEETS.find(x => String(x.id) === e.target.value); if (!s) return;
      const keep = { code: fv('code'), date: fv('date'), lot: fv('lot') }, pre = certFromSheet(s);
      open({ ...(c || {}), ...pre, ...keep, sheet_id: s.id, data: { ...pre.data, production: fv('prod'), quantity: fv('qty') } }, mode);
    });
  };
  box.querySelector('[data-gq]').addEventListener('input', draw);
  box.addEventListener('click', async e => {
    if (e.target.closest('[data-gsig]')) return openSig();
    if (e.target.closest('[data-gnew]')) return open(null);
    const el = e.target.closest('[data-id]'); if (!el) return;
    const c = CERTS.find(x => String(x.id) === el.dataset.id); if (!c) return;
    try {
      if (e.target.closest('[data-gprint]')) printCert(c);
      if (e.target.closest('[data-gdl]')) printCert(c, 'pdf');
      if (e.target.closest('[data-gimp]')) printCert(c, 'print');
      if (e.target.closest('[data-gedit]')) open(c, 'edit');
      if (e.target.closest('[data-gdup]')){ const { production, quantity, ...keep } = c.data || {}; open({ product_name: c.product_name, sheet_id: c.sheet_id, data: keep }); }
      if (e.target.closest('[data-gvoid]') && confirm(`¿Anular el certificado ${c.code}? Seguirá en la lista marcado como anulado.`)){ await UPD('quality_certs', c.id, { status: 'anulado' }); aMsg(`${c.code} anulado.`); await load(); }
    } catch (err) { aMsg('No se pudo completar. ' + gErr(err), 'err'); }
  });
  await load();
  // viene de "Hacer certificado" en una ficha técnica
  if (PENDING_CERT){ const s = SHEETS.find(x => x.id === PENDING_CERT); PENDING_CERT = null; if (s){ const pre = certFromSheet(s); open({ ...pre, sheet_id: s.id }); } }
}

/* ---------- registro de secciones en el panel ---------- */
const ICONS = {
  cli: '<circle cx="12" cy="8" r="4"/><path d="M4 21c1-4 4-6 8-6s7 2 8 6"/>',
  inv: '<path d="M3 7l9-4 9 4-9 4z"/><path d="M3 7v10l9 4 9-4V7"/><path d="M12 11v10"/>',
  quo: '<path d="M7 3h8l4 4v14H7z"/><path d="M15 3v4h4"/><path d="M10 12h6M10 16h6"/>',
  com: '<path d="M3 4h3l2 11h11l2-8H7"/><circle cx="10" cy="19" r="1.6"/><circle cx="17" cy="19" r="1.6"/>',
  oc: '<path d="M6 3h9l4 4v14H6z"/><path d="M15 3v4h4"/><path d="M9 12h7M9 16h5"/><path d="M3 8h3"/>',
  prov: '<path d="M3 17V7h11v10"/><path d="M14 10h4l3 3v4h-7"/><circle cx="7" cy="18" r="2"/><circle cx="17" cy="18" r="2"/>',
  caja: '<rect x="3" y="8" width="18" height="12" rx="2"/><path d="M7 8V5h10v3"/><path d="M8 14h8"/>',
  emp: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c.8-3.5 3.3-5.5 6.5-5.5s5.7 2 6.5 5.5"/><path d="M16 4.5a3.5 3.5 0 0 1 0 7M18 14.8c2 .7 3.2 2.5 3.6 5.2"/>',
  suc: '<path d="M4 10h16v10H4z"/><path d="M3 10l2-6h14l2 6"/><path d="M10 20v-5h4v5"/>',
  rep: '<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>',
  cyv: '<path d="M4 4h16v16H4z"/><path d="M4 9h16M9 9v11"/><path d="M12.5 13h4M12.5 16.5h4"/>',
  fic: '<path d="M6 3h9l4 4v14H6z"/><path d="M15 3v4h4"/><path d="M9 11h1.5M9 15h1.5M13 11h3M13 15h3"/>',
  coa: '<circle cx="12" cy="9" r="5.5"/><path d="M9.6 14L8 21l4-2.2 4 2.2-1.6-7"/><path d="M9.8 9.2l1.6 1.6 2.9-3"/>',
  gui: '<path d="M3 6h11v10H3z"/><path d="M14 9h4l3 3v4h-7"/><circle cx="7" cy="18" r="2"/><circle cx="17" cy="18" r="2"/><path d="M6 9h5M6 12h3"/>',
};
/* ---------- COMPRAS Y VENTAS DEL MES (el "balance" de Reyna: IGV a pagar y renta del mes) ---------- */
// Compras: facturas que recibe (proveedor, gravado, IGV). Ventas: las emitidas desde el panel se suman solas;
// las hechas en SUNAT o Phuyusoft se agregan a mano. Igual que su Excel: IGV del mes = IGV ventas − IGV compras,
// renta = (ventas gravadas + ventas sin IGV) × 1.5 %.
const rr = n => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
const RENTA_KEY = 'rsf.renta.pct';
const rentaPct = () => { try { const v = Number(localStorage.getItem(RENTA_KEY)); return v > 0 && v < 30 ? v : 1.5; } catch { return 1.5; } };
const limaDay = d => String(d || '').length === 10 ? d : new Date(new Date(d).getTime() - 5 * 3600e3).toISOString().slice(0, 10);
const NUM_DOC = r => `${r.series}-${Number(r.number)}`;
// comprobantes del panel aceptados (sin los rechazados o anulados en SUNAT); la nota de crédito resta
const invToLedger = i => { const s = i.doc_type === 'nota_credito' ? -1 : 1, sinIgv = !(Number(i.igv) > 0);
  return { auto: true, id: 'i' + i.id, kind: 'venta', date: limaDay(i.issued_at || i.created_at), doc: NUM_DOC(i), party: i.customer_name || 'Clientes varios',
    ruc: i.customer_doc || '', base: rr(s * Number(i.subtotal || 0)), igv: rr(s * Number(i.igv || 0)), total: rr(s * Number(i.total || 0)), no_igv: sinIgv,
    cur: i.currency || 'PEN', nc: s < 0, expo: i.igv_type === 'exportacion' }; };
const ledgerCalc = rows => {
  const sum = (l, f) => rr(l.reduce((t, x) => t + Number(f(x) || 0), 0));
  const C = rows.filter(r => r.kind === 'compra' && (r.cur || 'PEN') === 'PEN'), V = rows.filter(r => r.kind === 'venta' && (r.cur || 'PEN') === 'PEN');
  const o = { cBase: sum(C, x => x.base), cIgv: sum(C, x => x.igv), cTot: sum(C, x => x.total),
    vGrav: sum(V.filter(x => !x.no_igv), x => x.base), vIgv: sum(V, x => x.igv), vSin: sum(V.filter(x => x.no_igv), x => x.base), vTot: sum(V, x => x.total), pct: rentaPct() };
  o.igvMes = rr(o.vIgv - o.cIgv); o.paraRenta = rr(o.vGrav + o.vSin); o.renta = rr(o.paraRenta * o.pct / 100);
  o.usd = rows.filter(r => (r.cur || 'PEN') !== 'PEN').length;
  return o;
};
const LEDGER_CSS = `.qt{margin:18px 0 4px;text-align:center}.qt h1{margin:0;font-size:19px;letter-spacing:.5px;color:var(--a)}.qt p{margin:3px 0 0;color:var(--mut);font-size:11px}
  .lh{margin:16px 0 0;font-size:12.5px;color:var(--a)}table.it.lt{margin-top:6px}table.lt td{text-align:right;white-space:nowrap}table.lt td.l{text-align:left;white-space:normal}
  table.lt tr.f td{height:auto;font-weight:700;background:var(--soft);border-top:1.2px solid var(--line);padding:5px 6px}table.it.lt tr.sin td{background:#FFF6CC}table.lt tr.nc td{color:#B3261E}.lsum,.lsum .cbox,table.lt tr{break-inside:avoid}
  .lsum{display:grid;grid-template-columns:1fr 1fr;gap:12px;margin-top:16px}.lsum .cbox div{line-height:1.7}.lsum b{float:right}.lsum .big{font-size:13px;color:var(--a)}
  .lnote{margin-top:10px;font-size:10px;color:var(--mut)}`;
function printLedger(mon, rows){
  const w = window.open('', '_blank'); if (!w){ aMsg('Permite las ventanas emergentes para ver el balance.', 'err'); return; }
  const c = ledgerCalc(rows), mes = monthName(mon), m = v => `S/ ${S2(v)}`;
  const H = docHead(`Balance ${mes}`, 'COMPRAS Y VENTAS', mes, { numLabel: 'Mes:', css: LEDGER_CSS });
  const sorted = k => rows.filter(r => r.kind === k).sort((a, b) => String(a.date).localeCompare(String(b.date)) || String(a.doc || '').localeCompare(String(b.doc || '')));
  const tr = r => `<tr class="${r.no_igv && r.kind === 'venta' ? 'sin' : ''}${r.nc ? ' nc' : ''}"><td class="l">${dmyS(r.date)}</td><td class="l">${esc(r.doc || '-')}</td><td class="l">${esc(r.party || '')}${(r.cur || 'PEN') !== 'PEN' ? ' <i>(en dólares, no se suma)</i>' : ''}</td><td>${S2(r.base)}</td><td>${S2(r.igv)}</td><td>${S2(r.total)}</td></tr>`;
  const tbl = (k, who) => { const l = sorted(k); return l.length ? `<table class="it lt"><tr><th>Fecha</th><th>Factura</th><th>${who}</th><th>Gravado</th><th>IGV</th><th>Total</th></tr>${l.map(tr).join('')}
    <tr class="f"><td class="l" colspan="3">Total</td><td>${S2(k === 'compra' ? c.cBase : rr(c.vGrav + c.vSin))}</td><td>${S2(k === 'compra' ? c.cIgv : c.vIgv)}</td><td>${S2(k === 'compra' ? c.cTot : c.vTot)}</td></tr></table>` : '<p class="lnote">Sin registros este mes.</p>'; };
  w.document.write(H.html + `<div class="qt"><h1>BALANCE DE ${esc(mes.toUpperCase())}</h1><p>Compras y ventas del mes · IGV y renta</p></div>
    <h3 class="lh">Compras</h3>${tbl('compra', 'Proveedor')}
    <h3 class="lh">Ventas</h3>${tbl('venta', 'Cliente')}
    <div class="lsum"><div class="cbox"><h4>IGV del mes</h4><div>IGV de ventas<b>${m(c.vIgv)}</b><br>IGV de compras<b>− ${m(c.cIgv)}</b><br><span class="big">${c.igvMes >= 0 ? 'IGV a pagar' : 'Saldo a favor'}<b>${m(Math.abs(c.igvMes))}</b></span></div></div>
      <div class="cbox"><h4>Renta del mes</h4><div>Ventas netas gravadas<b>${m(c.vGrav)}</b><br>Ventas sin IGV (exportación)<b>${m(c.vSin)}</b><br>Ventas para renta<b>${m(c.paraRenta)}</b><br><span class="big">Renta (${String(c.pct).replace('.', ',')} %)<b>${m(c.renta)}</b></span></div></div></div>
    <p class="lnote">Las ventas sin IGV (exportación, exoneradas o inafectas) van resaltadas. Montos en soles.${c.usd ? ' Los comprobantes en dólares no se suman: agrégalos en soles con el tipo de cambio del día.' : ''}</p>
    </body></html>`);
  w.document.close(); wirePrint(w);
}
async function renderCyv(){
  const box = $('#gv_cyv'); let rows = [], invs = [], mon = monthKey(new Date().toISOString()), tab = 'todo';
  box.innerHTML = `<div class="g-kpis" data-gk></div><div class="bar g-top"><input class="a-in g-mon" type="month" data-gmon aria-label="Mes" value="${mon}"><label class="srch">${ico('search')}<input type="search" placeholder="Buscar proveedor, cliente o factura…" data-gq aria-label="Buscar"></label>
    <button class="btn sec" type="button" data-gpdf>${SVG(I.print)}Balance en PDF</button><button class="btn sec" type="button" data-gventa>${ico('plus')}Agregar venta</button><button class="btn pri" type="button" data-gnew>${ico('plus')}Agregar compra</button></div>
    <div data-gsum></div><div data-gchips></div><div data-glist><p class="aempty">Cargando…</p></div><div data-ghow></div>`;
  const all = () => [...rows.map(r => ({ ...r, cur: 'PEN' })), ...invs.map(invToLedger)].filter(r => monthKey(r.date) === mon);
  const row = r => `<article class="g-row" data-id="${r.id}">
    <div class="g-row-id"><b>${esc(r.doc || 'Sin número')}</b><small>${fDate(r.date)}</small></div>
    <div class="g-row-main"><b>${esc(r.party || (r.kind === 'compra' ? 'Proveedor' : 'Cliente'))}</b><small>${r.ruc ? esc(r.ruc) + ' · ' : ''}Gravado ${S2(r.base)} · IGV ${S2(r.igv)}${(r.cur || 'PEN') !== 'PEN' ? ' · <b>en dólares: no se suma</b>' : ''}</small></div>
    <div class="g-row-amt${r.nc ? ' neg' : ''}">${cm(r.total, r.cur || 'PEN')}</div>
    <div>${r.kind === 'compra' ? '<span class="pill blue">Compra</span>' : '<span class="pill green">Venta</span>'}${r.no_igv && r.kind === 'venta' ? ' <span class="pill amber">Sin IGV</span>' : ''}${r.auto ? ' <span class="pill">Del panel</span>' : ''}</div>
    <div class="g-row-act">${r.auto ? '' : moreMenu(['<button type="button" data-gedit>Editar</button>', '<button type="button" data-gdel class="dan">Eliminar</button>'])}</div></article>`;
  const draw = () => {
    const q = norm(box.querySelector('[data-gq]').value.trim()), list = all(), c = ledgerCalc(list);
    box.querySelector('[data-gk]').innerHTML = `<div class="g-kpi"><span>Compras del mes</span><b>S/ ${S2(c.cTot)}</b></div><div class="g-kpi"><span>Ventas del mes</span><b>S/ ${S2(c.vTot)}</b></div>
      <div class="g-kpi"><span>${c.igvMes >= 0 ? 'IGV a pagar' : 'Saldo a favor de IGV'}</span><b>S/ ${S2(Math.abs(c.igvMes))}</b></div><div class="g-kpi"><span>Renta del mes (${String(c.pct).replace('.', ',')} %)</span><b>S/ ${S2(c.renta)}</b></div>`;
    box.querySelector('[data-gsum]').innerHTML = `<div class="g2 cyv-sum"><div class="box"><h3>IGV del mes</h3><p>IGV de ventas <b>S/ ${S2(c.vIgv)}</b></p><p>IGV de compras <b>− S/ ${S2(c.cIgv)}</b></p><p class="cyv-big">${c.igvMes >= 0 ? 'IGV a pagar' : 'Saldo a favor'} <b>S/ ${S2(Math.abs(c.igvMes))}</b></p></div>
      <div class="box"><h3>Renta del mes</h3><p>Ventas netas gravadas <b>S/ ${S2(c.vGrav)}</b></p><p>Ventas sin IGV (exportación) <b>S/ ${S2(c.vSin)}</b></p><p>Ventas para renta <b>S/ ${S2(c.paraRenta)}</b></p>
      <p class="cyv-big">Renta <input class="a-in cyv-pct" data-gpct inputmode="decimal" value="${String(c.pct).replace('.', ',')}" aria-label="Porcentaje de renta"> % <b>S/ ${S2(c.renta)}</b></p></div></div>
      ${c.usd ? '<p class="hint">Hay comprobantes en dólares este mes: no se suman. Agrégalos como venta en soles con el tipo de cambio del día.</p>' : ''}`;
    const C = list.filter(r => r.kind === 'compra'), V = list.filter(r => r.kind === 'venta');
    box.querySelector('[data-gchips]').innerHTML = chipsHTML([['todo', 'Todo', list.length], ['compra', 'Compras', C.length, '#2F6FD6'], ['venta', 'Ventas', V.length, '#3F8F3A']], tab);
    const shown = list.filter(r => (tab === 'todo' || r.kind === tab) && (!q || norm(`${r.doc || ''} ${r.party || ''} ${r.ruc || ''}`).includes(q)))
      .sort((a, b) => String(b.date).localeCompare(String(a.date)) || (a.kind === b.kind ? 0 : a.kind === 'venta' ? -1 : 1));
    box.querySelector('[data-glist]').innerHTML = !list.length
      ? emptyHTML(SVG(ICONS.cyv), `Sin compras ni ventas en ${monthName(mon)}`, 'Agrega las facturas que te dieron tus proveedores y las ventas que hiciste fuera del panel. Las facturas y boletas que emites desde el panel se suman solas.', '<button class="btn pri" type="button" data-gnew2>' + ico('plus') + 'Agregar compra</button>')
      : shown.length ? `<div class="g-rows">${shown.map(row).join('')}</div>` : '<p class="aempty">No hay registros con ese filtro.</p>';
    box.querySelector('[data-ghow]').innerHTML = rows.length < 3 ? stepsHTML('¿Cómo se usa?', ['<b>Agregar compra:</b> cada factura que te dan (luz, insumos, farmacia, ferretería…). Escribe el total y se calculan solos el gravado y el IGV.',
      '<b>Ventas:</b> las facturas y boletas del panel aparecen solas. Las que haces en SUNAT o Phuyusoft agrégalas con <b>Agregar venta</b> (marca <b>Sin IGV</b> si es exportación).',
      '<b>Balance en PDF:</b> sale como tu Excel, con el IGV a pagar o el saldo a favor y la renta del mes.']) : '';
  };
  const load = async () => {
    try {
      [rows, invs] = await Promise.all([T('tax_ledger', 'select=*&order=date.desc,id.desc&limit=5000'),
        T('invoices', 'select=id,doc_type,series,number,status,sunat_status,customer_name,customer_doc,subtotal,igv,total,currency,igv_type,issued_at,created_at&status=eq.aceptado&order=issued_at.desc&limit=5000').catch(() => [])]);
      rows = rows.map(r => ({ ...r, base: Number(r.base), igv: Number(r.igv), total: Number(r.total) }));
      invs = invs.filter(i => i.series && i.number && !['rechazado', 'anulado'].includes(i.sunat_status));
      draw();
    } catch (err) { box.querySelector('[data-glist]').innerHTML = `<p class="aempty">${esc(gErr(err))}</p>`; }
  };
  const open = (kind, r) => {
    const parties = [...new Set(rows.filter(x => x.kind === kind && x.party).map(x => x.party))].slice(0, 300);
    const venta = kind === 'venta';
    drawer(r ? `Editar ${venta ? 'venta' : 'compra'}` : (venta ? 'Agregar venta' : 'Agregar compra'), `
      <p class="hint">${venta ? 'Ventas hechas fuera del panel (SUNAT o Phuyusoft). Las emitidas desde el panel ya se suman solas.' : 'La factura que te dio tu proveedor. Escribe el total y se calculan solos el gravado y el IGV (18 %).'}</p>
      <div class="grid2">
      <label class="af">Fecha<input class="a-in" type="date" name="date" value="${esc(r?.date || (monthKey(today()) === mon ? today() : mon + '-01'))}"></label>
      <label class="af">N.° de factura<input class="a-in" name="doc" maxlength="40" value="${esc(r?.doc || '')}" placeholder="${venta ? 'Ej.: E001-350' : 'Ej.: F001-2345'}"></label>
      <label class="af span2">${venta ? 'Cliente' : 'Proveedor'}<input class="a-in" name="party" maxlength="200" list="gLedP" value="${esc(r?.party || '')}" placeholder="${venta ? 'Ej.: Greenergy S.A.C.' : 'Ej.: Sodimac'}"><datalist id="gLedP">${parties.map(p => `<option value="${esc(p)}">`).join('')}</datalist></label>
      <label class="af">RUC (opcional)<input class="a-in" name="ruc" maxlength="15" inputmode="numeric" value="${esc(r?.ruc || '')}"></label>
      <label class="af g-chk"><input type="checkbox" name="noigv"${r?.no_igv ? ' checked' : ''}> Sin IGV${venta ? ' (exportación, exonerada o inafecta)' : ' (exonerado o inafecto)'}</label>
      <label class="af">Total<input class="a-in" name="tot" inputmode="decimal" value="${r ? S2(r.total) : ''}" placeholder="0.00"><small>Lo que dice la factura en total.</small></label>
      <label class="af">Gravado (sin IGV)<input class="a-in" name="base" inputmode="decimal" value="${r ? S2(r.base) : ''}" placeholder="0.00"></label>
      <label class="af">IGV<input class="a-in" name="igv" inputmode="decimal" value="${r ? S2(r.igv) : ''}" placeholder="0.00"><small>Si tu factura dice otro número, corrígelo aquí.</small></label>
      <label class="af">Notas (opcional)<input class="a-in" name="notes" maxlength="500" value="${esc(r?.notes || '')}"></label></div>`, async () => {
      const base = rr(num(fv('base'))), igv = rr(num(fv('igv'))), tot = fv('tot') ? rr(num(fv('tot'))) : rr(base + igv), date = fv('date');
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return bad('Elige la fecha.');
      if (!fv('party') && !fv('doc')) return bad(`Escribe ${venta ? 'el cliente' : 'el proveedor'} o el número de la factura.`);
      if (!tot && !base) return bad('Escribe el total de la factura.');
      if (Math.abs(rr(base + igv) - tot) > 0.05) return bad(`El gravado más el IGV (${S2(base + igv)}) no da el total (${S2(tot)}). Revisa los números.`);
      const body = { kind, date, doc: fv('doc') || null, party: fv('party') || null, ruc: fv('ruc').replace(/\s/g, '') || null, base, igv, total: tot,
        no_igv: gForm.querySelector('[name="noigv"]').checked, notes: fv('notes') || null };
      if (body.ruc && !/^[A-Za-z0-9-]{1,15}$/.test(body.ruc)) return bad('Revisa el RUC (solo números).');
      if (r) await UPD('tax_ledger', r.id, body); else await INS('tax_ledger', body);
      if (monthKey(date) !== mon){ mon = monthKey(date); box.querySelector('[data-gmon]').value = mon; }
      aMsg(`${venta ? 'Venta' : 'Compra'} guardada.`); await load(); return true;
    }, 'Guardar');
    // escribir el total calcula el gravado y el IGV; escribir el gravado calcula el IGV y el total
    const g = n => gForm.querySelector(`[name="${n}"]`), sin = () => g('noigv').checked;
    const fromTot = () => { const t = num(g('tot').value); if (!g('tot').value.trim()) return; const b = sin() ? t : t / 1.18; g('base').value = S2(b); g('igv').value = S2(rr(t - rr(b))); };
    const fromBase = () => { const b = num(g('base').value); if (!g('base').value.trim()) return; const i = sin() ? 0 : rr(b * 0.18); g('igv').value = S2(i); g('tot').value = S2(rr(b + i)); };
    g('tot').addEventListener('input', fromTot); g('base').addEventListener('input', fromBase);
    g('igv').addEventListener('input', () => { if (g('base').value.trim()) g('tot').value = S2(rr(num(g('base').value) + num(g('igv').value))); });
    g('noigv').addEventListener('change', () => { if (g('tot').value.trim()) fromTot(); else fromBase(); });
  };
  box.querySelector('[data-gmon]').addEventListener('change', e => { if (/^\d{4}-\d{2}$/.test(e.target.value)){ mon = e.target.value; draw(); } });
  box.querySelector('[data-gq]').addEventListener('input', draw);
  box.querySelector('[data-gnew]').addEventListener('click', () => open('compra'));
  box.querySelector('[data-gventa]').addEventListener('click', () => open('venta'));
  box.querySelector('[data-gpdf]').addEventListener('click', () => printLedger(mon, all()));
  box.addEventListener('click', async e => {
    if (e.target.closest('[data-gnew2]')) return open('compra');
    const ch = e.target.closest('[data-chip]'); if (ch){ tab = ch.dataset.chip; draw(); return; }
    const a = e.target.closest('.g-row'); if (!a) return; const r = rows.find(x => String(x.id) === a.dataset.id); if (!r) return;
    if (e.target.closest('[data-gedit]')) open(r.kind, r);
    if (e.target.closest('[data-gdel]') && confirm(`¿Eliminar ${r.kind === 'compra' ? 'la compra' : 'la venta'} ${r.doc || r.party || ''}?`)){ try { await DEL('tax_ledger', r.id); aMsg('Eliminado.'); await load(); } catch (err) { aMsg(gErr(err), 'err'); } }
  });
  box.addEventListener('change', e => { if (!e.target.matches('[data-gpct]')) return; const v = num(e.target.value);
    if (v > 0 && v < 30){ try { localStorage.setItem(RENTA_KEY, String(v)); } catch {} } draw(); });
  await load();
}

const MODS = [
  ['cli', SIMPLE.cli.title, SIMPLE.cli.help, () => renderSimple('cli')],
  ['inv', 'Inventario', 'Stock de cada producto. Las compras lo suben y las boletas emitidas lo bajan solas; también puedes registrar entradas, salidas y ajustes.', renderInv],
  ['quo', 'Cotizaciones', 'Presupuestos para tus clientes. Se imprimen o envían, y con un clic pasan a boleta o factura.', renderQuo],
  ['fic', 'Fichas técnicas', 'La ficha técnica de cada producto terminado, en PDF con tu diseño.', renderFic],
  ['coa', 'Certificados de calidad', 'El certificado de calidad de cada lote, en PDF con tu diseño. Se llena solo con la ficha técnica.', renderCoa],
  ['oc', 'Órdenes de compra', 'Pedidos a tus proveedores en PDF. Cuando llega la mercadería, con un clic se registra la compra y sube el stock.', renderOc],
  ['cyv', 'Compras y ventas', 'Tu balance del mes: compras, ventas, IGV a pagar o saldo a favor y la renta, como tu Excel.', renderCyv],
  ['com', 'Compras y gastos', 'Lo que entra (compras a proveedores) y lo que pagas (gastos), con el total de cada mes.', renderCom],
  ['prov', SIMPLE.prov.title, SIMPLE.prov.help, () => renderSimple('prov')],
  ['caja', 'Caja', 'Apertura y cierre de caja por empleado, con ventas, ingresos y egresos del día.', renderCaja],
  ['emp', SIMPLE.emp.title, SIMPLE.emp.help, () => renderSimple('emp')],
  ['gui', 'Guías de remisión', 'Guías de remisión electrónicas para trasladar mercadería, emitidas en SUNAT.', renderGui],
  ['suc', SIMPLE.suc.title, SIMPLE.suc.help, () => renderSimple('suc')],
  ['rep', 'Reportes', 'Cómo va tu negocio, con los datos reales que registras en el panel.', renderRep],
];
const nav = admin.querySelector('.adm-nav'), main = admin.querySelector('.adm-main');
nav.insertAdjacentHTML('beforeend', '<p class="adm-nav-h">Gestión</p>' + MODS.map(([k, t]) => `<button type="button" data-view="${k}"><svg class="ic" viewBox="0 0 24 24" aria-hidden="true">${ICONS[k]}</svg><span>${esc(t)}</span></button>`).join(''));
const INTRO = {
  cli: 'Tu <b>agenda de clientes</b>: teléfonos, correos y direcciones para dar seguimiento. <b>No es obligatorio</b> registrarlos para cotizar o facturar; si ya están aquí, sus datos se llenan solos al escribir su nombre.',
  inv: 'Cuánto tienes de cada producto. <b>Sube solo</b> con cada compra y <b>baja solo</b> con cada boleta o factura emitida. Usa <b>Entrada</b> o <b>Salida</b> para mermas, muestras o mercadería que llegó sin compra, y <b>Ajustar</b> cuando cuentes el almacén.',
  quo: 'Presupuestos para tus clientes con tu logo y tus cuentas. Escribe los productos libres o elígelos del inventario, con su unidad (kg, saco, caja, tonelada). El IGV se puede quitar con una casilla. Cuando el cliente acepte, toca <b>Pasar a boleta / factura</b>. En <b>Datos del PDF</b> guardas tu correo, teléfono, vendedor y cuentas bancarias.',
  fic: 'La <b>ficha técnica</b> de cada producto terminado, con tu código (F-SGCIA-RS-…), versión y revisión: descripción, composición, características, envase, vida útil y rotulado. Se descarga en PDF con tu diseño. Desde aquí también sacas el <b>certificado de calidad</b> de un lote.',
  coa: 'El <b>certificado de calidad</b> de cada lote que vendes (COA-…-año): lote, fecha de producción, cantidad y los resultados organolépticos y fisicoquímicos. Si el producto tiene ficha técnica, <b>los datos se llenan solos</b>; si ya hiciste uno de ese producto, se copian del último y solo cambias el lote.',
  oc: 'El <b>pedido formal a tu proveedor</b>: qué productos, cuánto, a qué precio, cuándo y dónde entregar. Se manda en PDF con tu logo. Cuando llega la mercadería toca <b>Recibir mercadería</b>: se registra la compra en “Compras y gastos”, <b>sube el stock</b> y se guarda el costo.',
  com: 'Todo lo que sale de tu negocio. <b>Compras:</b> mercadería de tus proveedores, que sube el stock y guarda el costo. <b>Gastos:</b> delivery, bolsas, servicios, publicidad. Arriba ves el total de cada mes.',
  prov: 'Tu <b>agenda de proveedores</b>: a quién le compras, su RUC y cómo contactarlo. Los eliges al registrar una compra.',
  caja: 'El control del día por cada vendedor: se <b>abre</b> con el efectivo inicial, se registran las <b>ventas</b>, los otros ingresos y los gastos, y al <b>cerrar</b> te dice si cuadró. Yape, Plin y transferencias se anotan, pero no se cuentan como efectivo.',
  emp: 'Los datos de tu equipo. Al abrir la caja eliges quién atiende, así sabes cuánto vendió cada uno.',
  suc: 'Tus locales y almacenes. La dirección <b>principal</b> se usa como punto de partida en las guías de remisión.',
  cyv: 'Tu <b>balance del mes</b>, como tu Excel: las <b>compras</b> (facturas de tus proveedores) y las <b>ventas</b>, con el <b>IGV a pagar</b> (o saldo a favor) y la <b>renta</b>. Las facturas y boletas que emites desde el panel se suman solas; las de SUNAT o Phuyusoft las agregas tú. Sale en PDF.',
  rep: 'Un resumen de cómo va tu negocio: lo que vendiste (comprobantes emitidos), lo que salió (compras y gastos), lo más vendido y cuántas cotizaciones se cerraron. Elige el mes arriba.',
  gui: 'El documento que acompaña la mercadería cuando la trasladas (a un cliente, entre locales o por agencia). Se emite en SUNAT desde aquí (con Factus) y se puede imprimir para que acompañe la carga.',
};
const INFO_IC = '<svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h.01"/></svg>';
main.insertAdjacentHTML('beforeend', MODS.map(([k]) => `<section data-v="${k}" hidden><div class="g-intro">${INFO_IC}<p><b>¿Para qué sirve?</b> ${INTRO[k]}</p></div><div id="gv_${k}"></div></section>`).join(''));
MODS.forEach(([k, t, h, fn]) => { VIEWS[k] = [t, h]; nav.querySelector(`[data-view="${k}"]`).addEventListener('click', () => aGo(k)); });
const RENDER = Object.fromEntries(MODS.map(([k, , , fn]) => [k, fn]));
const baseGo = aGo;
aGo = function(v){ baseGo(v); if (RENDER[view]) RENDER[view](); };
})();
