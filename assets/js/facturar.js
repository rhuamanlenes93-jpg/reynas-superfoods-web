/* Reyna's Superfoods · facturar.js
   Emisión de boletas y facturas con el MISMO procedimiento de SUNAT (Emitir Factura del portal SOL):
     1. Datos del comprobante (contado/crédito, detracción, cliente, lugar de entrega, moneda)
     2. Ítems ("Nuevo ítem": bien o servicio, cantidad, unidad, código, descripción, valor unitario, IGV gravado/exonerado/inafecto)
     3. Información adicional (observaciones, documentos relacionados, datos de la detracción)
     4. Vista previa → Emitir
   Se carga después de admin.js y gestion.js; reemplaza openBill() para que Pedidos, Cotizaciones y "Nueva boleta" usen este flujo. */
(() => {
const UNIDADES = [['NIU','Unidad'],['KGM','Kilogramo'],['SA','Saco'],['BX','Caja'],['TNE','Tonelada'],['BG','Bolsa'],['PK','Paquete'],['GRM','Gramo'],['LTR','Litro'],['ZZ','Servicio']];
const uName = c => (UNIDADES.find(u => u[0] === c) || [, 'Unidad'])[1];
const AFECT = { gravado:'Gravado', exonerado:'Exonerado', inafecto:'Inafecto' };
// para mostrar (la exportación no se elige por ítem: la marca toda la factura)
const AFL = { ...AFECT, exportacion:'Exportación' };
// países más comunes para exportar (código ISO de 2 letras, como lo pide SUNAT)
const PAISES = [['US','Estados Unidos'],['CA','Canadá'],['MX','México'],['GT','Guatemala'],['CR','Costa Rica'],['PA','Panamá'],['CO','Colombia'],['EC','Ecuador'],['BO','Bolivia'],
  ['CL','Chile'],['AR','Argentina'],['UY','Uruguay'],['PY','Paraguay'],['BR','Brasil'],['VE','Venezuela'],['ES','España'],['PT','Portugal'],['FR','Francia'],['DE','Alemania'],['IT','Italia'],
  ['NL','Países Bajos'],['BE','Bélgica'],['GB','Reino Unido'],['CH','Suiza'],['SE','Suecia'],['PL','Polonia'],['RU','Rusia'],['TR','Turquía'],['AE','Emiratos Árabes Unidos'],['IL','Israel'],
  ['CN','China'],['JP','Japón'],['KR','Corea del Sur'],['TW','Taiwán'],['HK','Hong Kong'],['SG','Singapur'],['IN','India'],['AU','Australia'],['NZ','Nueva Zelanda']];
// Catálogo 54 de SUNAT (bienes y servicios sujetos a detracción) con su porcentaje habitual
const DET_COD = [['001','Azúcar y melaza de caña',10],['003','Alcohol etílico',10],['004','Recursos hidrobiológicos',4],['005','Maíz amarillo duro',4],['008','Madera',4],['009','Arena y piedra',10],['010','Residuos, subproductos, desechos',15],['012','Intermediación laboral y tercerización',12],['014','Carnes y despojos comestibles',4],['016','Aceite de pescado',10],['017','Harina, polvo y pellets de pescado',4],['019','Arrendamiento de bienes muebles',10],['020','Mantenimiento y reparación de bienes muebles',12],['021','Movimiento de carga',10],['022','Otros servicios empresariales',12],['024','Comisión mercantil',10],['025','Fabricación de bienes por encargo',10],['026','Servicio de transporte de personas',10],['027','Servicio de transporte de carga',4],['030','Contratos de construcción',4],['035','Bienes exonerados del IGV',1.5],['037','Demás servicios gravados con el IGV',12],['039','Minerales no metálicos',10],['040','Bien inmueble gravado con IGV',4]];
const MEDIOS = [['001','Depósito en cuenta'],['003','Transferencia de fondos'],['004','Orden de pago'],['999','Otros']];
const r2 = n => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
// Valor unitario sin IGV con hasta 6 decimales: S/ 50.00 con IGV = 42.372881 sin IGV, y 100 kg dan S/ 5,000.00 exactos (no 4,999.66).
// A Factus se envía con 4 decimales, como su ejemplo oficial; en pantalla se muestra igual que en el comprobante.
const r6 = n => Math.round((Number(n) + Number.EPSILON) * 1e6) / 1e6;
const vtx = (v, d = 4) => { const s = (Math.round((Number(v) + Number.EPSILON) * 10 ** d) / 10 ** d).toFixed(d); const [a, b] = s.split('.'); return a + '.' + (b.replace(/0+$/, '').padEnd(2, '0')); };
const n2 = v => { const x = Number(String(v ?? '').replace(',', '.')); return Number.isFinite(x) ? x : 0; };
const today = () => new Date(Date.now() - 5 * 3600e3).toISOString().slice(0, 10);
const fD = d => d ? d.split('-').reverse().join('/') : '';
const STEPS = ['Comprobante', 'Ítems', 'Información adicional', 'Vista previa'];

let F = null, step = 0, editIdx = -1, DET_ACC = '';
// cuenta de detracción guardada en "Datos del PDF" (tabla privada)
const loadDetAcc = async () => { try { const r = await sb('/rest/v1/quote_settings?select=value&id=eq.1', { auth:true }); const a = (r[0]?.value?.accounts || []).find(x => /naci/i.test(x.bank)); DET_ACC = a ? String(a.number || '').replace(/\D/g, '') : (r[0]?.value?.det_account || ''); } catch {} };

admin.insertAdjacentHTML('beforeend', `<div class="drawer-a" id="fWiz" hidden><div class="scrim-a" data-fclose></div>
  <form class="panel-a wide f-panel" id="fForm" novalidate>
    <div class="panel-h"><h2 id="fTitle">Emitir comprobante</h2><button class="x-a" type="button" data-fclose aria-label="Cerrar">${ico('x')}</button></div>
    <ol class="f-steps" id="fSteps"></ol>
    <div class="panel-b" id="fBody"></div>
    <div class="panel-f"><span class="a-err" id="fErr" role="alert"></span><button class="btn ghost" type="button" id="fBack">Retroceder</button><button class="btn pri" type="submit" id="fNext">Continuar</button></div>
  </form></div>`);
const W = $('#fWiz'), body = $('#fBody'), err = m => { $('#fErr').textContent = m || ''; return false; };
const close = () => { W.hidden = true; };
W.querySelectorAll('[data-fclose]').forEach(b => b.addEventListener('click', close));
W.addEventListener('keydown', e => { if (e.key === 'Escape'){ e.stopPropagation(); close(); } });

/* ---------- cálculo como SUNAT: valor unitario sin IGV × cantidad = valor de venta; IGV 18 % solo en gravados ---------- */
function calc(){
  const its = F.items.map(i => {
    const vv = r2(i.qty * i.value - (i.disc || 0)), igv = i.igv === 'gravado' ? r2(vv * 0.18) : 0;
    return { ...i, vv, igvAmt: igv, total: r2(vv + igv) };
  });
  const sum = k => r2(its.filter(i => i.igv === k).reduce((t, i) => t + i.vv, 0));
  const igv = r2(its.reduce((t, i) => t + i.igvAmt, 0)), grav = sum('gravado'), exo = sum('exonerado'), ina = sum('inafecto'), exp = sum('exportacion');
  const total = r2(grav + exo + ina + exp + igv);
  const det = F.det.on ? r2(total * (F.currency === 'USD' ? (F.tc || 0) : 1) * (n2(F.det.pct) / 100)) : 0;
  return { its, grav, exo, ina, exp, igv, total, det };
}
const sym = () => F.currency === 'USD' ? 'US$' : 'S/';
const m = v => `${sym()} ${r2(v).toFixed(2)}`;

/* ---------- abrir ---------- */
function openWizard(o){
  const pend = o && o.id && typeof aInvoices !== 'undefined' && aInvoices.find(i => i.order_id === o.id && ['pendiente','rechazado','error'].includes(i.status));
  if (pend){ aGo('bill'); aMsg('Este pedido ya tiene un comprobante preparado. Tócalo en la lista para emitirlo.'); return; }
  const doc = o?.doc === 'factura' || o?.cdt === 'ruc' ? 'factura' : 'boleta';
  F = { order: o && o.id ? o : null, from: o ? (o.code || (o.id && typeof oCode === 'function' ? oCode(o) : '')) : '',
    doc, pago: o?.pago === 'credito' ? 'credito' : 'contado', cuotas: [], det: { on:false, cod:'035', pct:'1.5', medio:'001', cta: DET_ACC }, entrega: { on:false, dir:'' },
    exp: false, pais: '', cdt: o?.cdt || (doc === 'factura' ? 'ruc' : 'dni'), cdoc: o?.cdoc || '', cname: o?.customer_name || '', caddr: o?.caddr || '', currency: o?.currency || 'PEN', tc: '', obs: '', rel: o?.code || '',
    items: (o?.items || []).filter(i => i.name).map(i => {
      const p = n2(i.price), igv = (billing.igv_type || 'gravado') === 'exonerado' ? 'exonerado' : 'gravado';
      const srv = /delivery|env[ií]o|flete|servicio/i.test(i.name);
      return { kind: srv ? 'servicio' : 'bien', qty: n2(i.qty) || 1, unit: i.unit || (srv ? 'ZZ' : 'NIU'), code: '', name: String(i.name + (i.size ? ` (${i.size})` : '')).toUpperCase(),
        value: i.value != null ? r6(i.value) : r6(igv === 'gravado' ? p / 1.18 : p), igv: i.igv || igv, pid: i.pid || '' };
    }) };
  step = 0; editIdx = -1; err('');
  loadDetAcc().then(() => { if (!F.det.cta) F.det.cta = DET_ACC; });
  W.hidden = false; render();
}
// Pedidos, Cotizaciones y el botón "Nueva boleta" llaman a openBill(): ahora usan este flujo
openBill = function(o){ openWizard(o || null); };

/* ---------- pintar ---------- */
function render(){
  const fac = F.doc === 'factura';
  $('#fTitle').textContent = (fac ? 'Emitir factura' : 'Emitir boleta') + (F.from ? ` · desde ${F.from}` : '');
  $('#fSteps').innerHTML = STEPS.map((s, i) => `<li class="${i === step ? 'on' : i < step ? 'ok' : ''}"><b>${i < step ? '✓' : i + 1}</b><span>${s}</span></li>`).join('');
  $('#fBack').hidden = step === 0; $('#fNext').textContent = step === 3 ? (fac ? 'Emitir factura' : 'Emitir boleta') : 'Continuar';
  err('');
  body.innerHTML = [s1, s2, s3, s4][step](); body.scrollTop = 0;
  wire();
}
const yn = (name, val, a = 'Sí', b = 'No') => `<div class="f-yn"><label><input type="radio" name="${name}" value="1"${val ? ' checked' : ''}><span>${a}</span></label><label><input type="radio" name="${name}" value="0"${val ? '' : ' checked'}><span>${b}</span></label></div>`;
const q = (label, ctl, hint = '') => `<div class="f-q"><div><b>${label}</b>${hint ? `<small>${hint}</small>` : ''}</div>${ctl}</div>`;

function s1(){
  const fac = F.doc === 'factura';
  return `<div class="seg" role="radiogroup" aria-label="Tipo de comprobante">
      <label><input type="radio" name="fdoc" value="boleta"${fac ? '' : ' checked'}><span>Boleta<small>Para personas</small></span></label>
      <label><input type="radio" name="fdoc" value="factura"${fac ? ' checked' : ''}><span>Factura<small>Para empresas con RUC</small></span></label></div>
    <h3 class="sub">Indique los datos del comprobante</h3>
    <div class="f-qs">
      ${q('Tipo de transacción', yn('fpago', F.pago === 'contado', 'Al contado', 'Al crédito'), 'Al crédito te pedirá las cuotas y sus fechas.')}
      ${fac ? q('¿Es una exportación?', yn('fexp', F.exp), 'Venta a un cliente del extranjero: va sin IGV (operación de exportación).') : ''}
      ${fac && !F.exp ? q('¿Existen operaciones sujetas a detracción?', yn('fdet', F.det.on), 'Por ejemplo, venta de materia prima exonerada (código 035).') : ''}
      ${q('Indique el tipo de moneda', `<select class="a-in" name="fcur"><option value="PEN"${F.currency === 'PEN' ? ' selected' : ''}>Soles</option><option value="USD"${F.currency === 'USD' ? ' selected' : ''}>Dólares americanos</option></select>`)}
      ${q('¿Indicar el lugar donde se entrega el bien o se presta el servicio?', yn('fent', F.entrega.on), 'Algunos clientes lo piden en su factura.')}
    </div>
    ${F.pago === 'credito' ? `<div class="f-card"><h4>Cuotas del crédito</h4><p class="hint">La suma de las cuotas debe ser igual al monto pendiente de pago${F.det.on ? ' (total menos la detracción)' : ''}. Se revisa en el último paso.</p>
      <div class="f-cuotas">${(F.cuotas.length ? F.cuotas : [{ monto:'', fecha:'' }]).map((c, i) => `<div><span>Cuota ${i + 1}</span><input class="a-in" data-cm="${i}" inputmode="decimal" placeholder="Monto" value="${c.monto}"><input class="a-in" type="date" data-cf="${i}" value="${c.fecha}"><button class="btn icon" type="button" data-cdel="${i}" aria-label="Quitar cuota">${ico('x')}</button></div>`).join('')}</div>
      <button class="btn ghost sm" type="button" data-cadd>${ico('plus')}Agregar cuota</button></div>` : ''}
    ${F.currency === 'USD' && F.det.on ? `<label class="af">Tipo de cambio del día (para la detracción en soles)<input class="a-in" name="ftc" inputmode="decimal" value="${F.tc}" placeholder="Ej.: 3.75"></label>` : ''}
    ${F.exp ? `<h3 class="sub">Datos del cliente del extranjero</h3><div class="grid2">
      <label class="af span2">Razón social o nombre<input class="a-in" name="fcname" maxlength="200" value="${esc(F.cname)}"></label>
      <label class="af">País<select class="a-in" name="fpais"><option value="">Elige el país</option>${PAISES.map(([k, t]) => `<option value="${k}"${F.pais === k ? ' selected' : ''}>${t}</option>`).join('')}</select></label>
      <label class="af">Identificación tributaria (opcional)<input class="a-in" name="fcdoc" maxlength="15" value="${esc(F.cdoc)}"><small>El número de impuestos del cliente en su país, si lo tienes. Si no, se envía “-”.</small></label>
      <label class="af span2">Dirección del cliente<input class="a-in" name="fcaddr" maxlength="300" value="${esc(F.caddr)}"></label>
      ${F.entrega.on ? `<label class="af span2">Dirección donde se entrega el bien o se presta el servicio<input class="a-in" name="fdir" maxlength="300" value="${esc(F.entrega.dir)}"></label>` : ''}
    </div>` : `<h3 class="sub">Datos del cliente</h3><div class="grid2">
      <label class="af">Documento<select class="a-in" name="fcdt">${(fac ? [['ruc','RUC']] : [['dni','DNI'],['ce','Carné de extranjería'],['ruc','RUC'],['ninguno','Sin documento']]).map(([k, t]) => `<option value="${k}"${F.cdt === k ? ' selected' : ''}>${t}</option>`).join('')}</select></label>
      <label class="af">Número<input class="a-in" name="fcdoc" inputmode="numeric" maxlength="11" value="${esc(F.cdoc)}"${F.cdt === 'ninguno' ? ' disabled' : ''}><small class="doc-st" data-fcst>${(fac ? 'ruc' : F.cdt) === 'ruc' ? 'Escribe el RUC y se llenan solos la razón social y la dirección.' : F.cdt === 'dni' ? 'Escribe el DNI y se llena solo el nombre.' : ''}</small></label>
      <label class="af span2">${fac ? 'Razón social' : 'Nombre completo'}<input class="a-in" name="fcname" maxlength="200" value="${esc(F.cname)}"></label>
      ${fac ? `<label class="af span2">Dirección fiscal del cliente<input class="a-in" name="fcaddr" maxlength="300" value="${esc(F.caddr)}"><small>Si el RUC empieza con 10 y SUNAT no tiene dirección, déjala vacía.</small></label>` : ''}
      ${F.entrega.on ? `<label class="af span2">Dirección donde se entrega el bien o se presta el servicio<input class="a-in" name="fdir" maxlength="300" value="${esc(F.entrega.dir)}"></label>` : ''}
    </div>`}`;
}

function s2(){
  const c = calc(), e = editIdx >= 0 ? F.items[editIdx] : null;
  const editor = editIdx !== -1 ? `<div class="f-card f-item"><h4>${editIdx === -2 ? 'Nuevo ítem' : 'Editar ítem'}</h4>
      <div class="f-yn f-bs"><label><input type="radio" name="ikind" value="bien"${(e?.kind || 'bien') === 'bien' ? ' checked' : ''}><span>Bien</span></label><label><input type="radio" name="ikind" value="servicio"${e?.kind === 'servicio' ? ' checked' : ''}><span>Servicio</span></label></div>
      <div class="grid2">
        <label class="af">Cantidad<input class="a-in" name="iqty" inputmode="decimal" value="${e?.qty ?? 1}"></label>
        <label class="af">Unidad de medida<select class="a-in" name="iunit">${UNIDADES.map(([k, t]) => `<option value="${k}"${(e?.unit || (e?.kind === 'servicio' ? 'ZZ' : 'KGM')) === k ? ' selected' : ''}>${t}</option>`).join('')}</select></label>
        <label class="af">Código (opcional)<input class="a-in" name="icode" maxlength="30" value="${esc(e?.code || '')}"></label><span></span>
        <label class="af span2">Descripción<textarea class="a-in" name="iname" rows="2" maxlength="250" placeholder="Ej.: HARINA DE LÚCUMA (SACO X 25 KG)">${esc(e?.name || '')}</textarea><small>Escribe una palabra (ej.: <b>lúcuma</b>) y elige de tu inventario: se llenan el nombre, la unidad y el precio. También puedes escribirlo libre.</small></label>
        <label class="af">Valor unitario (sin IGV)<input class="a-in" name="ival" inputmode="decimal" value="${e ? vtx(e.value, 6) : ''}" placeholder="0.00"><small data-ipre></small></label>
        <label class="af">o precio con IGV<input class="a-in" name="ipre" inputmode="decimal" placeholder="0.00"><small>Escribe el precio final y el valor sin IGV se calcula exacto.</small></label>
        <label class="af">Descuento (opcional)<input class="a-in" name="idisc" inputmode="decimal" value="${e?.disc ? r2(e.disc).toFixed(2) : ''}" placeholder="0.00"><small>Se resta del valor unitario (así lo recibe Factus hoy).</small></label><span></span>
      </div>
      ${F.exp ? `<div class="f-q"><div><b>IGV</b><small>Exportación: sin IGV.</small></div><div class="f-yn"><label><input type="radio" name="iigv" value="exportacion" checked><span>Exportación</span></label></div></div>` : `<div class="f-q"><div><b>IGV</b><small>Gravado = con IGV 18 %. Exonerado e inafecto = sin IGV.</small></div><div class="f-yn f-three">${Object.entries(AFECT).map(([k, t]) => `<label><input type="radio" name="iigv" value="${k}"${(e?.igv || ((billing.igv_type || 'gravado') === 'exonerado' ? 'exonerado' : 'gravado')) === k ? ' checked' : ''}><span>${t}</span></label>`).join('')}</div></div>`}
      <p class="f-itot" data-itot></p>
      <div class="row-end"><button class="btn ghost" type="button" data-icancel>Cancelar</button><button class="btn pri" type="button" data-iok>Aceptar</button></div></div>` : '';
  return `${editor}${editIdx === -1 ? `<div class="row-end f-addrow"><button class="btn sec" type="button" data-iadd>${ico('plus')}Adicionar ítem</button></div>` : ''}
    ${F.items.length ? `<div class="f-items"><div class="f-ir f-ih"><span>Cant.</span><span>Unidad</span><span>Descripción</span><span>Valor unit.</span><span>IGV</span><span>Importe</span><span></span></div>
      ${c.its.map((i, k) => `<div class="f-ir"><span>${i.qty}</span><span>${uName(i.unit)}</span><span><b>${esc(i.name)}</b><small>${i.kind === 'servicio' ? 'Servicio' : 'Bien'}${i.code ? ' · ' + esc(i.code) : ''}</small></span><span>${vtx(i.value)}</span><span>${AFL[i.igv]}</span><span>${m(i.total)}</span>
        <span><button class="btn ghost sm" type="button" data-iedit="${k}">Editar</button><button class="btn icon dan" type="button" data-idel="${k}" aria-label="Quitar">${ico('trash')}</button></span></div>`).join('')}</div>`
      : (editIdx === -1 ? '<p class="aempty">Todavía no hay ítems. Toca <b>“Adicionar ítem”</b>.</p>' : '')}
    ${F.items.length ? totalsHTML(c) : ''}`;
}
const totalsHTML = c => `<div class="f-tot"><div><span>Op. gravadas</span><b>${m(c.grav)}</b></div>${c.exo ? `<div><span>Op. exoneradas</span><b>${m(c.exo)}</b></div>` : ''}${c.ina ? `<div><span>Op. inafectas</span><b>${m(c.ina)}</b></div>` : ''}${c.exp ? `<div><span>Op. exportación</span><b>${m(c.exp)}</b></div>` : ''}<div><span>IGV (18 %)</span><b>${m(c.igv)}</b></div><div class="big"><span>Importe total</span><b>${m(c.total)}</b></div></div>`;

function s3(){
  const c = calc(), fac = F.doc === 'factura';
  return `<p class="hint">En esta pantalla puedes consignar observaciones, documentos relacionados${fac ? ' y la información de la detracción' : ''}, igual que en SUNAT.</p>
    <label class="af">Observaciones de la ${fac ? 'factura' : 'boleta'}<textarea class="a-in" name="fobs" rows="2" maxlength="500">${esc(F.obs)}</textarea></label>
    <label class="af">Documentos relacionados (opcional)<input class="a-in" name="frel" maxlength="60" value="${esc(F.rel)}" placeholder="Ej.: Guía de remisión T001-45 · Orden de compra 120"></label>
    ${F.det.on ? `<div class="f-card f-det"><h4>Información de la detracción</h4><p class="hint">La detracción siempre se registra en soles, aunque el comprobante esté en dólares.</p>
      <div class="grid2"><label class="af span2">Tipo de operación<input class="a-in" value="Operación sujeta al Sistema de Pago de Obligaciones Tributarias" disabled></label>
      <label class="af span2">Código de bien o servicio sujeto a detracción<select class="a-in" name="dcod">${DET_COD.map(([k, t, p]) => `<option value="${k}"${F.det.cod === k ? ' selected' : ''} data-p="${p}">${k} – ${t}</option>`).join('')}</select></label>
      <label class="af">N.° de cuenta en el Banco de la Nación<input class="a-in" name="dcta" inputmode="numeric" maxlength="20" value="${esc(F.det.cta)}"><small>Se llena sola con la cuenta de “Datos del PDF”.</small></label>
      <label class="af">Medio de pago<select class="a-in" name="dmed">${MEDIOS.map(([k, t]) => `<option value="${k}"${F.det.medio === k ? ' selected' : ''}>${k} – ${t}</option>`).join('')}</select></label>
      <label class="af">Porcentaje de detracción (%)<input class="a-in" name="dpct" inputmode="decimal" value="${esc(F.det.pct)}"></label>
      <label class="af">Monto de la detracción (S/)<input class="a-in" value="${c.det.toFixed(2)}" disabled data-dmonto></label></div>
      ${c.total * (F.currency === 'USD' ? n2(F.tc) : 1) <= 700 ? '<p class="f-warn">Ojo: en general la detracción aplica a operaciones mayores a S/ 700.</p>' : ''}</div>` : ''}`;
}

function s4(){
  const c = calc(), fac = F.doc === 'factura', e = typeof empresa === 'object' && empresa ? empresa : {};
  const pend = r2(c.total - (F.det.on ? (F.currency === 'USD' ? r2(c.det / (n2(F.tc) || 1)) : c.det) : 0));
  return `<p class="hint">Revisa que todo esté correcto. Si algo falta, toca <b>Retroceder</b>.</p>
    <div class="f-prev"><div class="f-ph"><div><b>${esc(billing.razon_social || e.razon_social || '')}</b><small>${esc(billing.direccion || e.direccion || '')}</small></div>
      <div class="f-pbox">${fac ? 'FACTURA' : 'BOLETA DE VENTA'} ELECTRÓNICA<br><small>RUC ${esc(billing.ruc || '')}</small></div></div>
    <div class="f-pkv"><span>Fecha de emisión</span><b>${fD(today())}</b><span>${fac ? 'Señor(es)' : 'Cliente'}</span><b>${esc(F.cname || 'CLIENTES VARIOS')}</b>
      <span>${F.exp ? 'Doc. tributario' : F.cdt === 'ninguno' ? 'Documento' : F.cdt.toUpperCase()}</span><b>${esc(F.cdoc || '-')}</b>${F.exp ? `<span>País</span><b>${esc((PAISES.find(x => x[0] === F.pais) || [, F.pais])[1])}</b><span>Tipo de operación</span><b>Exportación</b>` : ''}${fac && F.caddr ? `<span>Dirección del cliente</span><b>${esc(F.caddr)}</b>` : ''}
      ${F.entrega.on ? `<span>Lugar de entrega</span><b>${esc(F.entrega.dir)}</b>` : ''}<span>Tipo de moneda</span><b>${F.currency === 'USD' ? 'DÓLARES AMERICANOS' : 'SOLES'}</b>
      <span>Forma de pago</span><b>${F.pago === 'credito' ? 'Crédito' : 'Contado'}</b>${F.obs ? `<span>Observación</span><b>${esc(F.obs)}</b>` : ''}${F.rel ? `<span>Doc. relacionado</span><b>${esc(F.rel)}</b>` : ''}</div>
    <table class="f-ptbl"><tr><th>Cantidad</th><th>Unidad</th><th>Descripción</th><th>Valor unit.</th><th>Importe</th></tr>${c.its.map(i => `<tr><td>${i.qty}</td><td>${uName(i.unit).toUpperCase()}</td><td>${esc(i.name)}${i.igv !== 'gravado' ? ` <i>(${AFL[i.igv].toLowerCase()})</i>` : ''}</td><td>${vtx(i.value)}</td><td>${r2(i.vv).toFixed(2)}</td></tr>`).join('')}</table>
    ${totalsHTML(c)}
    ${F.pago === 'credito' ? `<div class="f-pdet"><b>Crédito · monto pendiente de pago ${m(pend)}</b>${F.cuotas.map((q, i) => `<span>Cuota ${i + 1}: ${m(n2(q.monto))} · vence ${fD(q.fecha)}</span>`).join('')}</div>` : ''}
    ${F.det.on ? `<div class="f-pdet"><b>Información de la detracción</b><span>Leyenda: Operación sujeta al Sistema de Pago de Obligaciones Tributarias con el Gobierno Central</span><span>Bien o servicio: ${F.det.cod} ${esc((DET_COD.find(x => x[0] === F.det.cod) || [, ''])[1])} · Medio de pago: ${F.det.medio} ${esc((MEDIOS.find(x => x[0] === F.det.medio) || [, ''])[1])}</span><span>Cta. Banco de la Nación: ${esc(F.det.cta)} · Porcentaje: ${n2(F.det.pct).toFixed(2)} % · Monto: S/ ${c.det.toFixed(2)}</span></div>` : ''}
    </div>
    `;
}

/* ---------- leer lo escrito en cada paso ---------- */
function read(){
  const v = n => body.querySelector(`[name="${n}"]`);
  if (step === 0){
    const doc = body.querySelector('[name=fdoc]:checked')?.value || F.doc;
    if (doc !== F.doc){ F.doc = doc; F.cdt = doc === 'factura' ? 'ruc' : 'dni'; if (doc === 'boleta'){ F.det.on = false; if (F.exp){ F.exp = false; F.pais = ''; F.items.forEach(i => { if (i.igv === 'exportacion') i.igv = 'gravado'; }); } } }
    F.pago = body.querySelector('[name=fpago]:checked')?.value === '0' ? 'credito' : 'contado';
    const exp = F.doc === 'factura' && body.querySelector('[name=fexp]:checked')?.value === '1';
    if (exp !== F.exp){
      F.exp = exp;
      // la exportación va toda sin IGV; al quitarla, los ítems vuelven a gravado
      F.items.forEach(i => { if (exp) i.igv = 'exportacion'; else if (i.igv === 'exportacion') i.igv = 'gravado'; });
      if (exp){ F.cdt = 'extranjero'; F.cdoc = ''; F.det.on = false; }
      else { F.cdt = 'ruc'; F.cdoc = ''; F.pais = ''; }
    }
    if (F.doc === 'factura' && !F.exp) F.det.on = body.querySelector('[name=fdet]:checked')?.value === '1';
    if (v('fpais')) F.pais = v('fpais').value;
    F.entrega.on = body.querySelector('[name=fent]:checked')?.value === '1';
    F.currency = v('fcur')?.value || F.currency; if (v('ftc')) F.tc = v('ftc').value.trim();
    if (v('fcdt')) F.cdt = v('fcdt').value; if (v('fcdoc')) F.cdoc = v('fcdoc').value.trim(); if (v('fcname')) F.cname = v('fcname').value.trim();
    if (v('fcaddr')) F.caddr = v('fcaddr').value.trim(); if (v('fdir')) F.entrega.dir = v('fdir').value.trim();
    F.cuotas = [...body.querySelectorAll('[data-cm]')].map((x, i) => ({ monto: x.value.trim(), fecha: body.querySelector(`[data-cf="${i}"]`).value }));
  }
  if (step === 2){
    F.obs = v('fobs')?.value.trim() || ''; F.rel = v('frel')?.value.trim() || '';
    if (v('dcod')){ F.det.cod = v('dcod').value; F.det.cta = v('dcta').value.trim(); F.det.medio = v('dmed').value; F.det.pct = v('dpct').value.trim(); }
  }
}
function validate(){
  const fac = F.doc === 'factura';
  if (step === 0){
    if (F.exp){
      if (!F.cname) return err('Escribe la razón social o el nombre del cliente del extranjero.');
      if (!F.pais) return err('Elige el país del cliente.');
      if (!F.caddr) return err('Escribe la dirección del cliente del extranjero.');
    }
    if (fac && !F.exp && !/^(10|20)\d{9}$/.test(F.cdoc)) return err('El RUC tiene 11 números y empieza con 10 o 20.');
    if (fac && !F.cname) return err('Para una factura escribe la razón social del cliente.');
    // RUC 20 (empresa): SUNAT siempre tiene su dirección fiscal. RUC 10 (persona con negocio) puede no tenerla: se deja vacía.
    if (fac && !F.exp && !F.caddr && /^20/.test(F.cdoc)) return err('Para una factura a una empresa escribe su dirección fiscal.');
    if (F.cdt === 'dni' && !/^\d{8}$/.test(F.cdoc)) return err('El DNI tiene 8 números.');
    if (F.cdt === 'ce' && !/^[A-Z0-9]{8,12}$/i.test(F.cdoc)) return err('Revisa el número del carné de extranjería.');
    if (F.cdt === 'ruc' && !fac && !/^(10|20)\d{9}$/.test(F.cdoc)) return err('El RUC tiene 11 números y empieza con 10 o 20.');
    if (F.entrega.on && !F.entrega.dir) return err('Escribe la dirección de entrega o marca “No”.');
    if (F.currency === 'USD' && F.det.on && !(n2(F.tc) > 0)) return err('Escribe el tipo de cambio para calcular la detracción en soles.');
    if (F.pago === 'credito' && (!F.cuotas.length || F.cuotas.some(c => !(n2(c.monto) > 0) || !c.fecha))) return err('Escribe el monto y la fecha de cada cuota.');
    if (F.pago === 'credito' && F.cuotas.some(c => c.fecha <= today())) return err('Las fechas de las cuotas deben ser posteriores a hoy.');
  }
  if (step === 1){
    if (editIdx !== -1) return err('Toca “Aceptar” o “Cancelar” en el ítem que estás editando.');
    if (!F.items.length) return err('Agrega al menos un ítem.');
    const c = calc();
    if (!(c.total > 0)) return err('El importe total debe ser mayor a 0.');
    // SUNAT pide el documento del cliente desde S/ 700; en dólares se usa el tipo de cambio si está escrito, si no US$ 180 (igual que el resto del panel)
    if (F.cdt === 'ninguno' && c.total >= (F.currency === 'USD' ? (n2(F.tc) > 0 ? 700 / n2(F.tc) : 180) : 700)) return err('Para ventas desde S/ 700, SUNAT pide el documento del cliente. Retrocede y escríbelo.');
  }
  if (step === 2 && F.det.on){
    if (!/^\d{8,20}$/.test(F.det.cta)) return err('Escribe la cuenta del Banco de la Nación (solo números).');
    if (!(n2(F.det.pct) > 0 && n2(F.det.pct) <= 15)) return err('Revisa el porcentaje de detracción.');
  }
  if (step === 3 && F.pago === 'credito'){
    const c = calc(), pend = r2(c.total - (F.det.on ? (F.currency === 'USD' ? r2(c.det / (n2(F.tc) || 1)) : c.det) : 0));
    const sum = r2(F.cuotas.reduce((t, q) => t + n2(q.monto), 0));
    if (Math.abs(sum - pend) > 0.01) return err(`La suma de las cuotas (${m(sum)}) debe ser igual al monto pendiente (${m(pend)}). Retrocede al paso 1 para corregirlas.`);
  }
  if (!billing.ruc || !billing.razon_social) return err('Primero completa los datos de tu empresa en Facturación (RUC y razón social).');
  return true;
}

/* ---------- eventos ---------- */
function wire(){
  body.querySelectorAll('[name=fdoc],[name=fpago],[name=fdet],[name=fexp],[name=fent],[name=fcur],[name=fcdt]').forEach(x => x.addEventListener('change', () => { read(); render(); }));
  // en exportación no hay RUC que buscar (cliente del extranjero)
  if (body.querySelector('[name=fcdoc]') && body.querySelector('[name=fcdt]') && window.rsfDoc) window.rsfDoc.wire({ typeOf: () => body.querySelector('[name=fcdt]').value, numEl: body.querySelector('[name=fcdoc]'),
    nameEl: body.querySelector('[name=fcname]'), addrEl: body.querySelector('[name=fcaddr]'), stEl: body.querySelector('[data-fcst]'), onFill: () => read() });
  body.querySelector('[data-cadd]')?.addEventListener('click', () => { read(); F.cuotas.push({ monto:'', fecha:'' }); render(); });
  body.querySelectorAll('[data-cdel]').forEach(b => b.addEventListener('click', () => { read(); F.cuotas.splice(+b.dataset.cdel, 1); render(); }));
  body.querySelector('[name=dcod]')?.addEventListener('change', e => { const p = e.target.selectedOptions[0].dataset.p; read(); F.det.pct = p; render(); });
  body.querySelector('[name=dpct]')?.addEventListener('input', () => { read(); body.querySelector('[data-dmonto]').value = calc().det.toFixed(2); });
  // ítems
  body.querySelector('[data-iadd]')?.addEventListener('click', () => { editIdx = -2; render(); body.querySelector('[name=iname]').focus(); });
  body.querySelectorAll('[data-iedit]').forEach(b => b.addEventListener('click', () => { editIdx = +b.dataset.iedit; render(); }));
  body.querySelectorAll('[data-idel]').forEach(b => b.addEventListener('click', () => { F.items.splice(+b.dataset.idel, 1); render(); }));
  const ed = body.querySelector('.f-item'); if (!ed) return;
  const g = n => ed.querySelector(`[name="${n}"]`);
  const upd = () => {
    const igv = ed.querySelector('[name=iigv]:checked').value, val = n2(g('ival').value), qn = n2(g('iqty').value), vv = r2(qn * val - n2(g('idisc').value));
    ed.querySelector('[data-ipre]').textContent = val && igv !== 'gravado' ? 'Sin IGV' : '';
    ed.querySelector('[data-itot]').innerHTML = `Valor de venta <b>${m(vv)}</b> · IGV <b>${m(igv === 'gravado' ? vv * 0.18 : 0)}</b> · Importe total del ítem <b>${m(igv === 'gravado' ? vv * 1.18 : vv)}</b>`;
  };
  const gravOn = () => ed.querySelector('[name=iigv]:checked').value === 'gravado';
  const syncPre = () => { const v = n2(g('ival').value); g('ipre').value = v ? r2(gravOn() ? v * 1.18 : v).toFixed(2) : ''; };
  const syncVal = () => { const p = n2(g('ipre').value); g('ival').value = p ? vtx(gravOn() ? p / 1.18 : p, 6) : ''; };
  ed.addEventListener('input', e => { if (e.target.name === 'ipre') syncVal(); else if (e.target.name === 'ival') syncPre(); upd(); });
  ed.addEventListener('change', e => { if (e.target.name === 'iigv') syncPre(); upd(); });
  syncPre(); upd();
  ed.querySelectorAll('[name=ikind]').forEach(x => x.addEventListener('change', () => { g('iunit').value = x.value === 'servicio' ? 'ZZ' : (g('iunit').value === 'ZZ' ? 'NIU' : g('iunit').value); }));
  // buscador del inventario dentro de la misma descripción (sin tildes ni mayúsculas, con errores pequeños)
  const RP = window.rsfProds;
  if (RP){
    const fill = p => {
      g('iname').value = RP.dn(p).toUpperCase(); ed.dataset.pid = p.id;
      if (p.doc_unit && g('iunit').querySelector(`option[value="${p.doc_unit}"]`)) g('iunit').value = p.doc_unit;
      if (RP.sp(p) != null){ g('ival').value = vtx(RP.sp(p), 6); syncPre(); }
      upd(); g('iqty').focus(); g('iqty').select();
    };
    RP.attach(g('iname'), fill);
    if (!RP.list().length) RP.load().catch(() => {});
  }
  ed.querySelector('[data-icancel]').addEventListener('click', () => { editIdx = -1; render(); });
  ed.querySelector('[data-iok]').addEventListener('click', () => {
    const it = { kind: ed.querySelector('[name=ikind]:checked').value, qty: n2(g('iqty').value), unit: g('iunit').value, code: g('icode').value.trim(),
      name: g('iname').value.trim(), value: r6(n2(g('ival').value)), disc: n2(g('idisc').value), igv: ed.querySelector('[name=iigv]:checked').value,
      pid: ed.dataset.pid || (editIdx >= 0 ? F.items[editIdx].pid : '') };
    if (!it.name) return err('Escribe la descripción del ítem.');
    if (!(it.qty > 0)) return err('La cantidad debe ser mayor a 0.');
    if (!(it.value > 0)) return err('Escribe el valor unitario.');
    if (it.disc < 0 || it.disc >= it.qty * it.value) return err('El descuento debe ser menor al valor de venta del ítem.');
    // Factus aún no confirma cómo recibir el descuento por ítem: se resta del valor unitario (el total no cambia)
    if (it.disc > 0){ it.value = r6((it.qty * it.value - it.disc) / it.qty); it.disc = 0; }
    if (editIdx >= 0) F.items[editIdx] = it; else F.items.push(it);
    editIdx = -1; render();
  });
}
$('#fBack').addEventListener('click', () => { read(); if (step > 0){ step--; render(); } });
$('#fForm').addEventListener('submit', async e => {
  e.preventDefault(); read();
  if (validate() === false) return;
  if (step < 3){ step++; render(); return; }
  await emit();
});

/* ---------- guardar y emitir ---------- */
async function emit(){
  const c = calc(), fac = F.doc === 'factura', btn = $('#fNext');
  const kinds = [...new Set(c.its.map(i => i.igv))];
  // "price" = precio final por unidad (lo que usa la función de emisión); "value" = valor unitario sin IGV (como en SUNAT)
  const items = c.its.map(i => ({ ...(i.pid ? { pid: i.pid } : {}), name: i.name, qty: i.qty, unit: i.unit, kind: i.kind, code: i.code || undefined, igv: i.igv,
    value: r6(i.value), disc: i.disc || 0, price: r2(i.total / i.qty) }));
  const extra = { pago: { tipo: F.pago, cuotas: F.pago === 'credito' ? F.cuotas.map(q => ({ monto: r2(n2(q.monto)), fecha: q.fecha })) : [] },
    detraccion: F.det.on ? { on: true, codigo: F.det.cod, cuenta: F.det.cta, medio: F.det.medio, porcentaje: n2(F.det.pct), monto: c.det, tc: F.currency === 'USD' ? n2(F.tc) : null } : { on: false },
    observaciones: F.obs || null, doc_relacionado: F.rel || null, op: { gravadas: c.grav, exoneradas: c.exo, inafectas: c.ina, exportacion: c.exp },
    ...(F.exp ? { exportacion: { on: true, pais: F.pais } } : {}) };
  btn.disabled = true; err('Guardando…');
  try {
    const [inv] = await sb('/rest/v1/invoices', { method:'POST', auth:true, prefer:'return=representation', body:{
      order_id: F.order?.id ?? null, doc_type: F.doc, customer_doc_type: F.exp ? 'extranjero' : F.cdt, customer_doc: F.cdt === 'ninguno' || (F.exp && !F.cdoc) ? null : F.cdoc,
      customer_name: F.cname || null, customer_address: fac ? F.caddr : null, items, igv_type: kinds.length > 1 ? 'mixto' : kinds[0],
      subtotal: r2(c.grav + c.exo + c.ina + c.exp), igv: c.igv, total: c.total, currency: F.currency,
      delivery_address: F.entrega.on ? F.entrega.dir : null, extra } });
    if (typeof aInvoices !== 'undefined') aInvoices.unshift(inv);
    if (!F.exp) window.rsfCustomer?.remember({ doc_type: F.cdt, doc_number: F.cdoc, name: F.cname, address: fac ? F.caddr : null });
    close(); err('');
    // detracción y crédito ya se emiten (formato confirmado por Factus el 17/12/2026)
    await sendInvoice(inv);
    if (view === 'bill' && typeof renderBilling === 'function') renderBilling();
  } catch (ex) { err('No se pudo guardar. ' + friendly(ex)); }
  finally { btn.disabled = false; }
}

/* ---------- NOTA DE CRÉDITO (igual que SUNAT: documento que modifica, motivo, sustento, ítems) ---------- */
// Catálogo 09 de SUNAT
const MOTIVOS_NC = [['01','Anulación de la operación',true],['02','Anulación por error en el RUC',true],['03','Corrección por error en la descripción',false],
  ['04','Descuento global',false],['05','Descuento por ítem',false],['06','Devolución total',true],['07','Devolución por ítem',false],['09','Disminución en el valor',false],['10','Otros conceptos',false]];
admin.insertAdjacentHTML('beforeend', `<div class="drawer-a" id="ncWiz" hidden><div class="scrim-a" data-ncclose></div>
  <form class="panel-a wide f-panel" id="ncForm" novalidate>
    <div class="panel-h"><h2 id="ncTitle">Nota de crédito</h2><button class="x-a" type="button" data-ncclose aria-label="Cerrar">${ico('x')}</button></div>
    <div class="panel-b" id="ncBody"></div>
    <div class="panel-f"><span class="a-err" id="ncErr" role="alert"></span><button class="btn ghost" type="button" data-ncclose>Cancelar</button><button class="btn pri" type="submit" id="ncOk">Emitir nota de crédito</button></div>
  </form></div>`);
const NW = $('#ncWiz'), nb = $('#ncBody'), nerr = t => { $('#ncErr').textContent = t || ''; return false; };
NW.querySelectorAll('[data-ncclose]').forEach(b => b.addEventListener('click', () => { NW.hidden = true; }));
NW.addEventListener('keydown', e => { if (e.key === 'Escape'){ e.stopPropagation(); NW.hidden = true; } });
let NC = null;
// ítems de la factura original con su valor unitario sin IGV (si no lo guardó, se calcula del precio final)
const baseItems = inv => (inv.items || []).map(i => { const g = (i.igv || inv.igv_type || 'gravado') === 'gravado' && inv.igv_type !== 'exonerado';
  return { pid: i.pid || '', name: i.name, qty: n2(i.qty) || 1, unit: i.unit || 'NIU', kind: i.kind || 'bien', igv: i.igv || (inv.igv_type === 'exonerado' ? 'exonerado' : 'gravado'), value: i.value != null ? r6(i.value) : r6(g ? n2(i.price) / 1.18 : n2(i.price)), on: true }; });
window.openNC = function(inv){
  NC = { inv, motivo: '01', sustento: '', items: baseItems(inv) };
  $('#ncTitle').textContent = `Nota de crédito · ${inv.series}-${inv.number}`; nerr(''); NW.hidden = false; drawNC();
};
const ncCalc = () => { const its = NC.items.filter(i => i.on).map(i => { const vv = r2(i.qty * i.value), t = i.igv === 'gravado' ? r2(vv * 0.18) : 0; return { ...i, vv, igvAmt: t, total: r2(vv + t) }; });
  const igv = r2(its.reduce((t, i) => t + i.igvAmt, 0)), sub = r2(its.reduce((t, i) => t + i.vv, 0)); return { its, igv, sub, total: r2(sub + igv) }; };
function drawNC(){
  const inv = NC.inv, full = (MOTIVOS_NC.find(m => m[0] === NC.motivo) || [])[2], c = ncCalc(), s = inv.currency === 'USD' ? 'US$' : 'S/';
  nb.innerHTML = `<div class="f-card"><h4>Documento que modifica</h4><div class="f-pkv"><span>${inv.doc_type === 'factura' ? 'Factura' : 'Boleta'}</span><b>${esc(inv.series)}-${esc(inv.number)}</b>
      <span>Fecha</span><b>${fmtDate.format(new Date(inv.issued_at || inv.created_at))}</b><span>Cliente</span><b>${esc(inv.customer_name || 'Clientes varios')}${inv.customer_doc ? ' · ' + esc(inv.customer_doc) : ''}</b><span>Total</span><b>${s} ${n2(inv.total).toFixed(2)}</b></div></div>
    <div class="grid2"><label class="af span2">Tipo de nota de crédito (motivo)<select class="a-in" name="ncm">${MOTIVOS_NC.map(([k, t]) => `<option value="${k}"${NC.motivo === k ? ' selected' : ''}>${k} – ${t}</option>`).join('')}</select></label>
      <label class="af span2">Sustento (por qué se emite)<textarea class="a-in" name="ncs" rows="2" maxlength="250" placeholder="Ej.: El cliente devolvió 2 kg de harina de lúcuma por empaque dañado">${esc(NC.sustento)}</textarea></label></div>
    <h3 class="sub">Ítems ${full ? '<small class="f-note">Con este motivo va la factura completa.</small>' : '<small class="f-note">Desmarca lo que no va y ajusta cantidad o valor.</small>'}</h3>
    <div class="f-items"><div class="f-ir f-ih f-nc"><span></span><span>Cant.</span><span>Descripción</span><span>Valor unit.</span><span>IGV</span><span>Importe</span></div>
    ${NC.items.map((i, k) => `<div class="f-ir f-nc${i.on ? '' : ' off'}"><span><input type="checkbox" data-ncon="${k}"${i.on ? ' checked' : ''}${full ? ' disabled' : ''} aria-label="Incluir ${esc(i.name)}"></span>
      <span><input class="a-in" data-ncq="${k}" inputmode="decimal" value="${i.qty}"${full ? ' disabled' : ''} aria-label="Cantidad"></span><span><b>${esc(i.name)}</b><small>${uName(i.unit)}</small></span>
      <span><input class="a-in" data-ncv="${k}" inputmode="decimal" value="${vtx(i.value, 6)}"${full ? ' disabled' : ''} aria-label="Valor unitario"></span><span>${AFL[i.igv]}</span><span>${s} ${r2((i.igv === 'gravado' ? 1.18 : 1) * i.qty * i.value).toFixed(2)}</span></div>`).join('')}</div>
    <div class="f-tot"><div><span>Valor de venta</span><b>${s} ${c.sub.toFixed(2)}</b></div><div><span>IGV (18 %)</span><b>${s} ${c.igv.toFixed(2)}</b></div><div class="big"><span>Total de la nota</span><b>${s} ${c.total.toFixed(2)}</b></div></div>
    <p class="hint">${['01','02','06','07'].includes(NC.motivo) ? 'Cuando SUNAT la acepte, los productos de tu inventario vuelven al stock.' : 'Este motivo no mueve el stock.'}</p>`;
  nb.querySelector('[name=ncm]').addEventListener('change', e => { NC.motivo = e.target.value; if ((MOTIVOS_NC.find(m => m[0] === NC.motivo) || [])[2]) NC.items = baseItems(NC.inv); drawNC(); });
  nb.querySelector('[name=ncs]').addEventListener('input', e => { NC.sustento = e.target.value; });
  nb.querySelectorAll('[data-ncon]').forEach(x => x.addEventListener('change', () => { NC.items[+x.dataset.ncon].on = x.checked; drawNC(); }));
  nb.querySelectorAll('[data-ncq],[data-ncv]').forEach(x => x.addEventListener('change', () => { const k = +(x.dataset.ncq ?? x.dataset.ncv), o = baseItems(NC.inv)[k];
    if (x.dataset.ncq != null) NC.items[k].qty = Math.min(n2(x.value), o.qty); else NC.items[k].value = Math.min(n2(x.value), o.value); drawNC(); }));
}
$('#ncForm').addEventListener('submit', async e => {
  e.preventDefault();
  const c = ncCalc(), inv = NC.inv;
  if (!NC.sustento.trim() || NC.sustento.trim().length < 5) return nerr('Escribe el sustento (el motivo en tus palabras).');
  if (!c.its.length || !(c.total > 0)) return nerr('La nota necesita al menos un ítem con valor.');
  if (c.total > n2(inv.total) + 0.01) return nerr('La nota no puede ser mayor que el comprobante original.');
  const kinds = [...new Set(c.its.map(i => i.igv))], btn = $('#ncOk'); btn.disabled = true; nerr('Guardando…');
  try {
    const [nc] = await sb('/rest/v1/invoices', { method:'POST', auth:true, prefer:'return=representation', body:{
      doc_type: 'nota_credito', customer_doc_type: inv.customer_doc_type, customer_doc: inv.customer_doc, customer_name: inv.customer_name, customer_address: inv.customer_address,
      items: c.its.map(i => ({ ...(i.pid ? { pid: i.pid } : {}), name: i.name, qty: i.qty, unit: i.unit, kind: i.kind, igv: i.igv, value: i.value, price: r2(i.total / i.qty) })),
      igv_type: kinds.length > 1 ? 'mixto' : kinds[0], subtotal: c.sub, igv: c.igv, total: c.total, currency: inv.currency || 'PEN',
      extra: { motivo: NC.motivo, motivo_txt: (MOTIVOS_NC.find(m => m[0] === NC.motivo) || [, ''])[1], sustento: NC.sustento.trim(),
        ref: { id: inv.id, tipo: inv.doc_type === 'factura' ? '01' : '03', serie: inv.series, numero: inv.number, fecha: (inv.issued_at || inv.created_at) } } } });
    if (typeof aInvoices !== 'undefined') aInvoices.unshift(nc);
    NW.hidden = true; nerr('');
    await sendInvoice(nc);
    if (typeof renderBilling === 'function') renderBilling();
  } catch (ex) { nerr('No se pudo guardar. ' + friendly(ex)); }
  finally { btn.disabled = false; }
});
})();
