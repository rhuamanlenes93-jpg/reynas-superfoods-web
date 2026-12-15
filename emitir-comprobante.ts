// Reyna's Superfoods · Edge Function "emitir-comprobante"
// Emite una boleta o factura electrónica con el agente Factus (PSE Complexless).
//
// El agente Factus corre en Docker (puerto 11770) y NO tiene autenticación propia,
// así que debe publicarse detrás de un túnel/proxy que exija una clave.
//
// Secretos de Supabase (Edge Functions → Secrets), NUNCA en el código:
//   FACTUS_URL     dirección base del agente, p. ej. https://factus.reynassuperfoods.com/v1.0.0/
//   FACTUS_TOKEN   clave que pide el proxy delante del agente (se envía como "Authorization: Bearer")
//   CF_ACCESS_CLIENT_ID / CF_ACCESS_CLIENT_SECRET  (opcional) si el agente está detrás de Cloudflare Access
// Modo S3 (el que pidió Phuyusoft): con FACTUS_MODE=s3 el comprobante se deja como archivo en su bucket
//   AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY  credenciales que solo permiten ESCRIBIR en inbox/
//   FACTUS_S3_BUCKET  phuyusoft-reynas-ecommerce   ·   FACTUS_S3_REGION (us-east-1 por defecto)
//   Su proceso revisa inbox/ cada minuto y emite. Un archivo por intento; reintento = mismo número con -r2, -r3…
//   El estado se confirma después con la API de Factus (pendiente de que nos pasen la URL).
// Mientras FACTUS_URL no exista (y no esté el modo S3), la función responde { ok:false, code:'sin_api' }
// y el comprobante queda "pendiente" para emitirse después desde el panel.
//
// Solo la usan administradores: se revisa el usuario en la tabla public.admins.

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.45.4';
import { AwsClient } from 'https://esm.sh/aws4fetch@1.0.20';

const allowed = (origin: string) =>
  /^https:\/\/([a-z0-9-]+\.)?reynasuperfoods\.pages\.dev$/.test(origin) ||
  /^https:\/\/(www\.)?reynassuperfoods\.com$/.test(origin) ||
  (Deno.env.get('SITE_ORIGINS') || '').split(',').map((s) => s.trim()).filter(Boolean).includes(origin);
let cors: Record<string, string> = {};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json', 'X-Content-Type-Options': 'nosniff' } });

Deno.serve(async (req) => {
  const origin = req.headers.get('Origin') || '';
  cors = {
    'Access-Control-Allow-Origin': allowed(origin) ? origin : 'https://reynassuperfoods.com',
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Vary': 'Origin',
  };
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (origin && !allowed(origin)) return json({ ok: false, message: 'Origen no permitido' }, 403);
  if (req.method !== 'POST') return json({ ok: false, message: 'Método no permitido' }, 405);

  const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } });

  // 1) ¿Quién llama? Debe ser un administrador.
  const jwt = (req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '');
  const { data: userData } = await db.auth.getUser(jwt);
  const user = userData?.user;
  if (!user) return json({ ok: false, message: 'Sesión no válida' }, 401);
  const { data: adm } = await db.from('admins').select('user_id').eq('user_id', user.id).maybeSingle();
  if (!adm) return json({ ok: false, message: 'Sin permiso' }, 403);

  // deno-lint-ignore no-explicit-any
  let body: any = {};
  try { body = await req.json(); } catch { /* sin cuerpo */ }
  const base = (Deno.env.get('FACTUS_URL') || '').replace(/\/?$/, '/');
  const s3 = (Deno.env.get('FACTUS_MODE') || '').toLowerCase() === 's3';
  if (body.action === 'estado') return json({ ok: true, configurado: base !== '/' || s3, modo: s3 ? 's3' : 'api' });

  const invoiceId = Number(body.invoice_id);
  if (!invoiceId) return json({ ok: false, message: 'Falta invoice_id' }, 400);
  const { data: inv } = await db.from('invoices').select('*').eq('id', invoiceId).maybeSingle();
  if (!inv) return json({ ok: false, message: 'Comprobante no encontrado' }, 404);

  // PDF oficial desde la API del portal de Factus (token -> v2/resultado -> v2/pdf/{uuid})
  if (body.action === 'pdf') {
    const { data: stp } = await db.from('settings').select('value').eq('key', 'billing').maybeSingle();
    const r = await factusPortalPdf(inv, stp?.value || {});
    return r.ok ? json({ ok: true, pdf: r.pdf, file: r.file }) : json({ ok: false, code: r.code, message: r.message });
  }
  if (inv.status === 'aceptado') return json({ ok: true, invoice: inv });

  const { data: st } = await db.from('settings').select('value').eq('key', 'billing').maybeSingle();
  const billing = st?.value || {};

  // 2) ¿Ya está conectado el agente?
  if (base === '/' && !s3) {
    await db.from('invoices').update({ message: 'Esperando la conexión con el agente de facturación.' }).eq('id', inv.id);
    return json({ ok: false, code: 'sin_api', message: 'La facturación se activará cuando el agente Factus esté conectado.' });
  }

  // 2b) Detracción, crédito y nota de crédito: Factus confirmó que los acepta (15/12/2026). Se guardan completos
  //     y se envían en cuanto lleguen sus ejemplos de formato (FORMATOS_LISTOS se activa al adaptarlos).
  const FORMATOS_LISTOS = { detraccion: false, credito: false, nota_credito: false };
  const espera = (inv.extra?.detraccion?.on && !FORMATOS_LISTOS.detraccion) || (inv.extra?.pago?.tipo === 'credito' && !FORMATOS_LISTOS.credito)
    || (inv.doc_type === 'nota_credito' && !FORMATOS_LISTOS.nota_credito);
  if (espera) {
    const msg = inv.doc_type === 'nota_credito'
      ? 'Nota de crédito guardada con todos sus datos. Se emitirá en cuanto Factus envíe el ejemplo de su formato.'
      : 'Guardado con todos sus datos. La detracción y el crédito se emitirán en cuanto Factus envíe el ejemplo de su formato.';
    await db.from('invoices').update({ message: msg }).eq('id', inv.id);
    return json({ ok: false, code: 'en_espera', message: msg });
  }

  // 3) Serie y número: se asignan una sola vez (si se reintenta, se usa el mismo número)
  const series = inv.series || (inv.doc_type === 'factura' ? billing.serie_factura || 'F002' : billing.serie_boleta || 'B002');
  let number = inv.number;
  if (!number) {
    const { data: n, error } = await db.rpc('next_invoice_number', { p_series: series });
    if (error || !n) return json({ ok: false, code: 'error', message: 'No se pudo asignar el número del comprobante.' }, 500);
    number = String(n).padStart(8, '0');
    await db.from('invoices').update({ series, number }).eq('id', inv.id);
  }

  // 4a) Modo S3: dejar el archivo en el bucket de Phuyusoft
  if (s3) {
    const prev = inv.pse_response && typeof inv.pse_response === 'object' ? inv.pse_response : {};
    if (prev.s3_file && !body.reintentar) {
      return json({ ok: false, code: 'enviado', message: `Ya se envió (${prev.s3_file}). Espera la confirmación de Factus antes de reintentar.` });
    }
    const attempt = prev.s3_file ? Number(prev.attempt || 1) + 1 : 1;
    const tipo = inv.doc_type === 'factura' ? '01' : '03';
    const file = `${billing.ruc}-${tipo}-${series}-${number}${attempt > 1 ? `-r${attempt}` : ''}.yaml`;
    if (!/^[A-Za-z0-9._-]{1,120}\.yaml$/.test(file)) return json({ ok: false, code: 'error', message: 'Nombre de archivo inválido.' }, 500);
    // Mismo comprobante que ya se probó con el agente, escrito en YAML como el manual de Factus (ISO-8859-1)
    const content = latin1(toFactusYaml(buildFactusPayload({ ...inv, series, number }, billing)));
    if (content.length > 64 * 1024) return json({ ok: false, code: 'error', message: 'El comprobante supera 64 KB.' }, 400);
    try {
      const aws = new AwsClient({ accessKeyId: Deno.env.get('AWS_ACCESS_KEY_ID')!, secretAccessKey: Deno.env.get('AWS_SECRET_ACCESS_KEY')!, region: Deno.env.get('FACTUS_S3_REGION') || 'us-east-1', service: 's3' });
      const bucket = Deno.env.get('FACTUS_S3_BUCKET')!, region = Deno.env.get('FACTUS_S3_REGION') || 'us-east-1';
      const url = `https://${bucket}.s3.${region}.amazonaws.com/inbox/${encodeURIComponent(file)}`;
      const res = await aws.fetch(url, { method: 'PUT', body: content, headers: { 'Content-Type': 'application/x-yaml; charset=iso-8859-1' } });
      if (!res.ok) {
        const t = (await res.text()).slice(0, 300);
        await db.from('invoices').update({ status: 'error', message: `No se pudo dejar el archivo (${res.status}).`, pse_response: { ...prev, s3_error: t } }).eq('id', inv.id);
        return json({ ok: false, code: 'error', message: `El servidor de facturación no aceptó el archivo (${res.status}).` }, 502);
      }
      const sent_at = new Date().toISOString();
      const { data: saved } = await db.from('invoices').update({
        status: 'pendiente', message: `Enviado a Factus (${file}). Se confirma en unos minutos.`,
        pse_response: { ...prev, s3_file: file, attempt, sent_at },
      }).eq('id', inv.id).select().single();
      return json({ ok: false, code: 'enviado', message: 'Comprobante enviado. Factus lo emite en 1 a 5 minutos.', invoice: saved });
    } catch (err) {
      await db.from('invoices').update({ status: 'error', message: String(err).slice(0, 300) }).eq('id', inv.id);
      return json({ ok: false, code: 'error', message: 'No se pudo conectar con el servidor de facturación.' }, 502);
    }
  }

  // 4b) Envío directo al agente (modo API)
  try {
    const payload = { Comprobante: buildFactusPayload({ ...inv, series, number }, billing) };
    const headers: Record<string, string> = { 'Content-Type': 'application/json; charset=utf-8' };
    const token = Deno.env.get('FACTUS_TOKEN');
    if (token) headers.Authorization = `Bearer ${token}`;
    const cfId = Deno.env.get('CF_ACCESS_CLIENT_ID'), cfSecret = Deno.env.get('CF_ACCESS_CLIENT_SECRET');
    if (cfId && cfSecret) { headers['CF-Access-Client-Id'] = cfId; headers['CF-Access-Client-Secret'] = cfSecret; }

    const res = await fetch(base + 'comprobantes/generar', { method: 'POST', headers, body: JSON.stringify(payload), signal: AbortSignal.timeout(30000) });
    const resp = await res.json().catch(() => ({}));
    const r = readFactusResponse(resp);
    if (!res.ok || !r.ok) {
      await db.from('invoices').update({ status: 'rechazado', message: r.message || `Error ${res.status}`, pse_response: resp }).eq('id', inv.id);
      return json({ ok: false, code: 'rechazado', message: r.message || `El agente respondió con error ${res.status}` });
    }
    const issued_at = new Date().toISOString();
    const { data: saved } = await db.from('invoices').update({
      status: 'aceptado', message: 'Firmado y enviado a Factus' + (r.hash ? ` (hash ${r.hash})` : ''),
      pdf_url: r.pdf ? r.pdf.replace(/^https?:\/\/localhost:\d+\/v1\.0\.0\//, base) : null,
      xml_url: r.xml ? r.xml.replace(/^https?:\/\/localhost:\d+\/v1\.0\.0\//, base) : null,
      pse_response: resp, issued_at,
    }).eq('id', inv.id).select().single();
    if (inv.order_id) {
      await db.from('orders').update({ status: 'facturado', invoice_series: series, invoice_number: number, invoice_pdf_url: saved?.pdf_url ?? null, invoiced_at: issued_at }).eq('id', inv.order_id);
    }
    return json({ ok: true, invoice: saved });
  } catch (err) {
    await db.from('invoices').update({ status: 'error', message: String(err).slice(0, 300) }).eq('id', inv.id);
    return json({ ok: false, code: 'error', message: 'No se pudo conectar con el agente de facturación.' }, 502);
  }
});

// ---------------------------------------------------------------------------
// Formato del agente Factus (Documento de Integración Técnico Funcional, cap. 4)
// ---------------------------------------------------------------------------
const r2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

// Afectación del IGV por ítem (catálogo 07 de SUNAT)
// deno-lint-ignore no-explicit-any
const AFE: Record<string, any> = {
  gravado: { id: 'VAT', 'sunat-id': '1000', nombre: 'IGV', porcentaje: 18.0, 'afectacion-igv': '10' },
  exonerado: { id: 'VAT', 'sunat-id': '9997', nombre: 'EXO', porcentaje: 0.0, 'afectacion-igv': '20' },
  inafecto: { id: 'FRE', 'sunat-id': '9998', nombre: 'INA', porcentaje: 0.0, 'afectacion-igv': '30' },
};
const UNITS = new Set(['NIU', 'KGM', 'SA', 'BX', 'TNE', 'BG', 'PK', 'GRM', 'LTR', 'ZZ']);

// deno-lint-ignore no-explicit-any
export function buildFactusPayload(inv: any, billing: any, now = new Date()) {
  const exo = inv.igv_type === 'exonerado';
  const lima = new Date(now.getTime() - 5 * 3600 * 1000).toISOString(); // Perú UTC-5, sin horario de verano

  let base = 0, igv = 0;
  const groups: Record<string, { base: number; tax: number }> = {};
  // deno-lint-ignore no-explicit-any
  const items = (inv.items || []).map((it: any, i: number) => {
    const qty = Number(it.qty) || 1;
    const kind = AFE[it.igv] ? it.igv : (exo ? 'exonerado' : 'gravado');
    const tax = AFE[kind], grav = kind === 'gravado';
    // "value" = valor unitario sin IGV (formulario tipo SUNAT); si no existe, se deriva del precio final con IGV
    const unit = it.value != null ? Number(it.value) : (grav ? (Number(it.price) || 0) / 1.18 : Number(it.price) || 0);
    const lineBase = r2(unit * qty - (Number(it.disc) || 0));
    const lineTax = grav ? (it.value != null ? r2(lineBase * 0.18) : r2((Number(it.price) || 0) * qty - lineBase)) : 0;
    const price = grav ? r2(unit * 1.18) : r2(unit);
    base += lineBase; igv += lineTax;
    groups[kind] = groups[kind] || { base: 0, tax: 0 }; groups[kind].base += lineBase; groups[kind].tax += lineTax;
    return {
      id: i + 1,
      cantidad: qty,
      'unidad-medida': UNITS.has(it.unit) ? it.unit : (it.kind === 'servicio' ? 'ZZ' : 'NIU'),
      'codigo-producto': String(it.id || it.code || `P${i + 1}`).slice(0, 30),
      descripcion: String(it.name || 'Producto').toUpperCase().slice(0, 250),
      'precio-unitario': r2(unit),
      'precio-venta': price,
      'tipo-precio': '01',
      'total-item': lineBase,
      'total-impuestos': lineTax,
      impuestos: [{ id: tax.id, 'sunat-id': tax['sunat-id'], nombre: tax.nombre, 'base-imponible': lineBase, 'total-impuesto': lineTax, porcentaje: tax.porcentaje, 'afectacion-igv': tax['afectacion-igv'] }],
    };
  });
  base = r2(base); igv = r2(igv);
  const total = r2(base + igv);

  const docCode = ({ dni: '1', ruc: '6', ce: '4', ninguno: '0' } as Record<string, string>)[inv.customer_doc_type] || '0';
  const cliente: Record<string, string> = docCode === '0'
    ? { 'numero-documento': '-', 'tipo-documento': '0', 'razon-social': 'CLIENTES VARIOS', pais: 'PE' }
    : { 'numero-documento': String(inv.customer_doc), 'tipo-documento': docCode, 'razon-social': String(inv.customer_name || 'CLIENTE').toUpperCase(), pais: 'PE' };
  if (inv.customer_address) cliente.direccion = String(inv.customer_address).toUpperCase();

  return {
    'tipo-comprobante': inv.doc_type === 'factura' ? '01' : '03',
    'serie-correlativo': `${inv.series}-${inv.number}`,
    'fecha-emision': lima.slice(0, 10),
    'hora-emision': lima.slice(11, 19),
    'tipo-moneda': inv.currency === 'USD' ? 'USD' : 'PEN',
    'tipo-operacion': '0101',
    emisor: {
      'numero-documento': billing.ruc,
      'tipo-documento': '6',
      'razon-social': String(billing.razon_social || '').toUpperCase(),
      'nombre-comercial': String(billing.nombre_comercial || billing.razon_social || '').toUpperCase(),
      urbanizacion: billing.urbanizacion || '-',
      ubigeo: billing.ubigeo || '150101',
      pais: 'PE',
      departamento: billing.departamento || 'LIMA',
      provincia: billing.provincia || 'LIMA',
      distrito: billing.distrito || 'LIMA',
      direccion: String(billing.direccion || 'LIMA').toUpperCase(),
      establecimiento: billing.establecimiento || '0000',
    },
    cliente,
    items,
    impuestos: Object.entries(groups).map(([k, g]) => ({ id: AFE[k].id, 'sunat-id': AFE[k]['sunat-id'], nombre: AFE[k].nombre, 'base-imponible': r2(g.base), 'total-impuesto': r2(g.tax) })),
    totales: {
      'total-impuestos': igv, 'total-descuentos': 0.0, 'total-cargos': 0.0,
      'importe-total': total, 'total-items': base, 'total-con-impuestos': total, 'total-anticipo': 0.0,
    },
    'propiedades-adicionales': [{ id: '1000', valor: montoEnLetras(total, inv.currency), nombre: 'MONTO EN LETRAS' }],
  };
}

// ---------------------------------------------------------------------------
// YAML para la carpeta inbox/ (Documento de Integración Factus, cap. 3.2 y 4):
// claves en la raíz (tipo-comprobante, serie-correlativo, emisor, cliente, items…),
// textos entre comillas simples y, en razon-social / direccion / descripcion, un "|" antes del valor.
// ---------------------------------------------------------------------------
const PIPE_KEYS = new Set(['razon-social', 'direccion', 'descripcion', 'direccion-partida', 'direccion-llegada']);
const q = (v: string) => `'${String(v).replace(/'/g, "''")}'`;
// deno-lint-ignore no-explicit-any
function yamlValue(key: string, v: any, ind: string): string {
  if (typeof v === 'number') return ' ' + (Number.isInteger(v) ? String(v) : String(r2(v)));
  if (typeof v === 'boolean') return ' ' + (v ? 'true' : 'false');
  const t = String(v ?? '').replace(/[\r\n]+/g, ' ');
  return PIPE_KEYS.has(key) ? ` |\n${ind}  ${q(t)}` : ' ' + q(t);
}
// deno-lint-ignore no-explicit-any
export function toFactusYaml(o: any, ind = ''): string {
  let out = '';
  for (const [k, v] of Object.entries(o)) {
    if (v === undefined || v === null) continue;
    if (Array.isArray(v)) {
      out += `${ind}${k}:\n`;
      for (const it of v) {
        const body = toFactusYaml(it, ind + '    ').split('\n').filter(Boolean);
        out += `${ind}  - ${body[0].trimStart()}\n` + body.slice(1).map((l) => l + '\n').join('');
      }
    } else if (typeof v === 'object') {
      out += `${ind}${k}:\n` + toFactusYaml(v, ind + '  ');
    } else {
      out += `${ind}${k}:${yamlValue(k, v, ind)}\n`;
    }
  }
  return out;
}
// Factus pide ASCII o ISO-8859-1: se convierte cada letra a un byte (lo que no entra se cambia por su letra simple)
export function latin1(text: string): Uint8Array {
  const t = text.normalize('NFC').replace(/[\u2018\u2019]/g, "''").replace(/[\u201C\u201D]/g, '"').replace(/[\u2013\u2014]/g, '-');
  const out = new Uint8Array(t.length);
  for (let i = 0; i < t.length; i++) {
    const c = t.charCodeAt(i);
    out[i] = c < 256 ? c : (t[i].normalize('NFD').charCodeAt(0) < 128 ? t[i].normalize('NFD').charCodeAt(0) : 63);
  }
  return out;
}

// ---------------------------------------------------------------------------
// PDF desde la API del portal de Factus (mismo flujo que el ejemplo de Phuyusoft)
//   FACTUS_API_URL          dirección base de la API del portal (sin barra final)
//   FACTUS_PORTAL_USER      usuario del portal (se antepone el RUC si no lo trae: 20610672435-usuario)
//   FACTUS_PORTAL_PASSWORD  contraseña de ese usuario
// ---------------------------------------------------------------------------
// deno-lint-ignore no-explicit-any
function findUuid(o: any): string | null {
  const re = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  if (!o || typeof o !== 'object') return null;
  for (const [k, v] of Object.entries(o)) {
    if (typeof v === 'string' && /uuid|^id$/i.test(k) && re.test(v.trim())) return v.trim();
  }
  for (const v of Object.values(o)) { const u = findUuid(v); if (u) return u; }
  return null;
}
// deno-lint-ignore no-explicit-any
async function factusPortalPdf(inv: any, billing: any): Promise<{ ok: boolean; pdf?: string; file?: string; code?: string; message?: string }> {
  const api = (Deno.env.get('FACTUS_API_URL') || '').replace(/\/+$/, '');
  let user = (Deno.env.get('FACTUS_PORTAL_USER') || '').trim();
  const pass = Deno.env.get('FACTUS_PORTAL_PASSWORD') || '';
  if (!api || !user || !pass) return { ok: false, code: 'sin_portal', message: 'La descarga directa del PDF aún no está configurada.' };
  if (inv.status !== 'aceptado' || !inv.series || !inv.number) return { ok: false, code: 'error', message: 'Este comprobante todavía no está emitido.' };
  const ruc = String(billing.ruc || '');
  if (!/^[0-9]{11}$/.test(ruc)) return { ok: false, code: 'error', message: 'Falta el RUC en los datos de la empresa.' };
  if (!/^[0-9]{11}-./.test(user)) user = `${ruc}-${user}`;
  const form = (o: Record<string, string>) => new URLSearchParams(o).toString();
  const FORM = { 'Content-Type': 'application/x-www-form-urlencoded' };
  try {
    // 1) token
    const t = await fetch(`${api}/oauth/token`, { method: 'POST', headers: FORM, signal: AbortSignal.timeout(20000),
      body: form({ grant_type: 'password', username: user, password: pass, client_id: 'factusApiWebApp_clientID', client_secret: 'factus_apiPASSWORD' }) });
    if (t.status !== 200) return { ok: false, code: 'error', message: `El portal de Factus no aceptó el usuario (${t.status}).` };
    const token = String((await t.json().catch(() => ({})))?.access_token || '').trim();
    if (!token || /\s/.test(token)) return { ok: false, code: 'error', message: 'El portal de Factus no devolvió un acceso válido.' };
    const auth = { Authorization: `Bearer ${token}` };
    // 2) uuid del comprobante (rucCliente = documento del cliente; si no hay o da 404, el RUC del emisor)
    const tipo = inv.doc_type === 'factura' ? '01' : '03';
    const serie = `${inv.series}-${Number(inv.number)}`;
    const d = new Date(new Date(inv.issued_at || inv.created_at).getTime() - 5 * 3600 * 1000).toISOString().slice(0, 10);
    const fecha = `${d.slice(8, 10)}-${d.slice(5, 7)}-${d.slice(0, 4)}`;
    const monto = Number(inv.total).toFixed(2);
    const cli = String(inv.customer_doc || '').replace(/\D/g, '');
    const cands = [/^([0-9]{8}|[0-9]{11})$/.test(cli) ? cli : '', ruc].filter((v, i, a) => v && a.indexOf(v) === i);
    let uuid: string | null = null, last = 0;
    for (const rc of cands) {
      const r = await fetch(`${api}/v2/resultado`, { method: 'POST', headers: { ...FORM, ...auth }, signal: AbortSignal.timeout(20000),
        body: form({ tipoComprobante: tipo, rucCliente: rc, fechaComprobante: fecha, serieCorrelativo: serie, montoTotal: monto }) });
      last = r.status;
      if (r.status === 200) { uuid = findUuid(await r.json().catch(() => null)); break; }
      if (r.status !== 404) break;
    }
    if (!uuid) return { ok: false, code: 'no_encontrado', message: last === 404 ? 'Factus todavía no tiene este comprobante en el portal. Inténtalo en unos minutos.' : `No se encontró el comprobante en el portal (${last}).` };
    // 3) PDF (POST con cuerpo vacío; si no, GET)
    let p = await fetch(`${api}/v2/pdf/${uuid}`, { method: 'POST', headers: { ...auth, 'Content-Type': 'application/json', Accept: '*/*' }, body: '', signal: AbortSignal.timeout(30000) });
    if (p.status !== 200) p = await fetch(`${api}/v2/pdf/${uuid}`, { headers: { ...auth, Accept: 'application/pdf' }, signal: AbortSignal.timeout(30000) });
    if (p.status !== 200) return { ok: false, code: 'error', message: `El portal no entregó el PDF (${p.status}).` };
    const bytes = new Uint8Array(await p.arrayBuffer());
    if (bytes.length < 100 || String.fromCharCode(...bytes.slice(0, 4)) !== '%PDF') return { ok: false, code: 'error', message: 'La respuesta del portal no es un PDF.' };
    let bin = ''; for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return { ok: true, pdf: btoa(bin), file: `${ruc}-${tipo}-${serie}.pdf` };
  } catch (_e) {
    return { ok: false, code: 'error', message: 'No se pudo conectar con el portal de Factus.' };
  }
}

// Respuesta del agente: { respuesta: { codigoError, mensajeError, hash, archivoXML, ... } }
// deno-lint-ignore no-explicit-any
export function readFactusResponse(b: any) {
  const r = b?.respuesta || {};
  const code = String(r.codigoError ?? '').trim();
  const ok = (code === '' || code === '0' || code === '00') && !!(r.hash || r.archivoXML || r.archivoEntrada);
  const msg = String(r.mensajeError || '').split('\n')[0].slice(0, 300);
  return { ok, code, hash: r.hash || '', pdf: r.archivoPDF || '', xml: r.archivoXML || '', message: ok ? '' : (code ? `${code}: ${msg}` : msg || 'Respuesta inválida del agente') };
}

// 25.00 -> "VEINTICINCO CON 00/100 SOLES" (en dólares: "... DOLARES AMERICANOS")
export function montoEnLetras(n: number, currency = 'PEN') {
  const U = ['', 'UNO', 'DOS', 'TRES', 'CUATRO', 'CINCO', 'SEIS', 'SIETE', 'OCHO', 'NUEVE', 'DIEZ', 'ONCE', 'DOCE', 'TRECE', 'CATORCE', 'QUINCE',
    'DIECISEIS', 'DIECISIETE', 'DIECIOCHO', 'DIECINUEVE', 'VEINTE', 'VEINTIUNO', 'VEINTIDOS', 'VEINTITRES', 'VEINTICUATRO', 'VEINTICINCO',
    'VEINTISEIS', 'VEINTISIETE', 'VEINTIOCHO', 'VEINTINUEVE'];
  const D = ['', '', '', 'TREINTA', 'CUARENTA', 'CINCUENTA', 'SESENTA', 'SETENTA', 'OCHENTA', 'NOVENTA'];
  const C = ['', 'CIENTO', 'DOSCIENTOS', 'TRESCIENTOS', 'CUATROCIENTOS', 'QUINIENTOS', 'SEISCIENTOS', 'SETECIENTOS', 'OCHOCIENTOS', 'NOVECIENTOS'];
  const lt100 = (x: number) => x < 30 ? U[x] : D[Math.floor(x / 10)] + (x % 10 ? ' Y ' + U[x % 10] : '');
  const lt1000 = (x: number) => x === 100 ? 'CIEN' : ((C[Math.floor(x / 100)] + ' ' + lt100(x % 100)).trim());
  const words = (x: number): string => {
    if (x === 0) return 'CERO';
    const mill = Math.floor(x / 1e6), miles = Math.floor((x % 1e6) / 1000), rest = x % 1000;
    let s = '';
    if (mill) s += mill === 1 ? 'UN MILLON ' : words(mill).replace(/UNO$/, 'UN') + ' MILLONES ';
    if (miles) s += miles === 1 ? 'MIL ' : lt1000(miles).replace(/UNO$/, 'UN') + ' MIL ';
    if (rest) s += lt1000(rest);
    return s.trim();
  };
  const ent = Math.floor(r2(n)), cent = Math.round((r2(n) - ent) * 100);
  return `${words(ent)} CON ${String(cent).padStart(2, '0')}/100 ${currency === 'USD' ? 'DOLARES AMERICANOS' : 'SOLES'}`;
}
