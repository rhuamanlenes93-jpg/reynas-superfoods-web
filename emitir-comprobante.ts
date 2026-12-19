// Reyna's Superfoods · Edge Function "emitir-comprobante"
// Emite boletas, facturas (también con detracción y al crédito, en soles o dólares), notas de crédito y guías de remisión
// electrónicas con el agente Factus (PSE Complexless), y lee del agente si SUNAT los aceptó (action 'sunat').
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
// La usan los administradores (tabla public.admins); el vendedor activo (public.staff) solo para emitir guías.

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.45.4';
import { AwsClient } from 'https://esm.sh/aws4fetch@1.0.20';

const allowed = (origin: string) =>
  /^https:\/\/([a-z0-9-]+\.)?reynasuperfoods\.pages\.dev$/.test(origin) ||
  /^https:\/\/(www\.)?reynassuperfoods\.com$/.test(origin) ||
  (Deno.env.get('SITE_ORIGINS') || '').split(',').map((s) => s.trim()).filter(Boolean).includes(origin);
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', 'X-Content-Type-Options': 'nosniff' } });
// Cabeceras CORS calculadas en cada petición (antes era una variable global que dos pedidos simultáneos podían mezclar)
const corsFor = (origin: string): Record<string, string> => ({
  'Access-Control-Allow-Origin': allowed(origin) ? origin : 'https://reynassuperfoods.com',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Vary': 'Origin',
});

Deno.serve(async (req) => {
  let res: Response;
  try { res = await handle(req); } catch (e) { console.error('emitir-comprobante: error interno', String((e as Error)?.message || e).slice(0, 300)); res = json({ ok: false, code: 'error', message: 'Error interno de la función.' }, 500); }
  for (const [k, v] of Object.entries(corsFor(req.headers.get('Origin') || ''))) res.headers.set(k, v);
  return res;
});

async function handle(req: Request): Promise<Response> {
  const origin = req.headers.get('Origin') || '';
  if (req.method === 'OPTIONS') return new Response('ok');
  if (origin && !allowed(origin)) return json({ ok: false, message: 'Origen no permitido' }, 403);
  if (req.method !== 'POST') return json({ ok: false, message: 'Método no permitido' }, 405);

  const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } });

  // 1) ¿Quién llama? Un administrador; o el vendedor, que solo puede emitir guías de remisión (pedido de Reyna, 18/12/2026).
  const jwt = (req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '');
  const { data: userData } = await db.auth.getUser(jwt);
  const user = userData?.user;
  if (!user) return json({ ok: false, message: 'Sesión no válida' }, 401);
  // deno-lint-ignore no-explicit-any
  let body: any = {};
  try { body = await req.json(); } catch { /* sin cuerpo */ }
  const { data: adm } = await db.from('admins').select('user_id').eq('user_id', user.id).maybeSingle();
  if (!adm) {
    const { data: stf } = await db.from('staff').select('user_id').eq('user_id', user.id).eq('active', true).maybeSingle();
    if (!stf || body.action !== 'guia') return json({ ok: false, message: 'Sin permiso' }, 403);
  }
  const base = (Deno.env.get('FACTUS_URL') || '').replace(/\/?$/, '/');
  const s3 = (Deno.env.get('FACTUS_MODE') || '').toLowerCase() === 's3';
  if (body.action === 'estado') return json({ ok: true, configurado: base !== '/' || s3, modo: s3 ? 's3' : 'api' });
  // Estado en SUNAT: lee los avisos del agente (aceptado, rechazado, anulado) y los marca en cada comprobante y guía
  if (body.action === 'sunat') return await leerNotificaciones(db, base, s3);

  // Guía de remisión electrónica (remitente, tipo 09)
  if (body.action === 'guia') return await emitirGuia(db, Number(body.guide_id), !!body.reintentar, base, s3);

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

  // 2b) Formatos de Factus. Detracción, crédito con cuotas y nota de crédito: con los ejemplos oficiales que envió
  //     Factus (Carlos, 17/12/2026: F001-972 con detracción y crédito, F001-24 nota de crédito, F001-539 en dólares).
  //     El descuento por ítem no tiene formato confirmado: el panel lo resta del valor unitario; si llega uno separado,
  //     queda en espera en vez de emitirse mal. Detracción en dólares: confirmado por Carlos (18/12/2026) que es el mismo formato
  //     y solo cambia la moneda; el monto de la detracción va en soles (con el tipo de cambio del día).
  //     Factura de exportación (tipo de operación 0200, afectación 40): ejemplo F501-12420 que envió Factus (18/12/2026).
  //     La nota de crédito de una exportación no tiene ejemplo: queda en espera.
  const FORMATOS_LISTOS = { detraccion: true, credito: true, nota_credito: true, descuento: false, detraccion_usd: true, exportacion: true, nc_exportacion: false };
  // deno-lint-ignore no-explicit-any
  const conDescuento = (inv.items || []).some((it: any) => Number(it.disc) > 0);
  const detUsd = !!inv.extra?.detraccion?.on && inv.currency === 'USD';
  // deno-lint-ignore no-explicit-any
  const conExpo = esExportacion(inv) || (inv.items || []).some((it: any) => it.igv === 'exportacion');
  const ncExpo = conExpo && inv.doc_type === 'nota_credito';
  const espera = (inv.extra?.detraccion?.on && !FORMATOS_LISTOS.detraccion) || (inv.extra?.pago?.tipo === 'credito' && !FORMATOS_LISTOS.credito)
    || (inv.doc_type === 'nota_credito' && !FORMATOS_LISTOS.nota_credito) || (conDescuento && !FORMATOS_LISTOS.descuento) || (detUsd && !FORMATOS_LISTOS.detraccion_usd)
    || (conExpo && inv.doc_type === 'factura' && !FORMATOS_LISTOS.exportacion) || (ncExpo && !FORMATOS_LISTOS.nc_exportacion);
  if (espera) {
    const msg = conDescuento
      ? 'Tiene un descuento por ítem, que Factus aún no confirma cómo recibir. Bórralo y vuelve a hacerlo con el descuento restado del valor unitario.'
      : ncExpo
      ? 'Nota de crédito de una exportación: Factus aún no envió ese ejemplo. Guardada con todos sus datos; por ahora hazla en Phuyusoft.'
      : detUsd
        ? 'Factura en dólares con detracción: Factus aún no envió ese ejemplo. Guardada con todos sus datos; por ahora hazla en Phuyusoft.'
        : 'Guardado con todos sus datos. Se emitirá en cuanto Factus confirme el formato.';
    await db.from('invoices').update({ message: msg }).eq('id', inv.id);
    return json({ ok: false, code: 'en_espera', message: msg });
  }
  const malo = validarComprobante(inv);
  if (malo) return json({ ok: false, code: 'datos', message: malo });

  // 3) Serie y número: se asignan una sola vez (si se reintenta, se usa el mismo número).
  //    La nota de crédito usa la serie que se configure en Datos de la empresa (F… si modifica una factura, B… si es una boleta)
  //    y lleva su propio correlativo aunque la serie se llame igual que la de facturas (como en el ejemplo de Factus).
  const nc = inv.doc_type === 'nota_credito';
  const ncSerie = nc ? (inv.extra?.ref?.tipo === '01' ? billing.serie_nc_factura : billing.serie_nc_boleta) : null;
  if (nc && !inv.series && !/^[BF][A-Z0-9]{3}$/.test(ncSerie || '')) {
    const msg = 'Falta la serie de notas de crédito (Facturación → Datos de la empresa). Se pone cuando Factus la confirme.';
    await db.from('invoices').update({ message: msg }).eq('id', inv.id);
    return json({ ok: false, code: 'en_espera', message: msg });
  }
  if (nc && !inv.series && ncSerie[0] !== (inv.extra?.ref?.tipo === '01' ? 'F' : 'B')) {
    return json({ ok: false, code: 'datos', message: 'La serie de la nota de crédito debe empezar con F si modifica una factura y con B si modifica una boleta.' });
  }
  const series = inv.series || (nc ? ncSerie : inv.doc_type === 'factura' ? billing.serie_factura || 'F002' : billing.serie_boleta || 'B002');
  let number = inv.number;
  if (!number) {
    const { data: n, error } = await db.rpc(nc ? 'next_nc_number' : 'next_invoice_number', { p_series: series });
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
    const tipo = TIPO_DOC[inv.doc_type] || '03';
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
    const aviso = `Factus no respondió a tiempo y no sabemos si ${series}-${number} llegó a SUNAT. Antes de reintentar, revisa en Phuyusoft si ya salió.`;
    await db.from('invoices').update({ status: 'error', message: `${aviso} (${String(err).slice(0, 150)})` }).eq('id', inv.id);
    return json({ ok: false, code: 'error', message: aviso }, 502);
  }
}

// ---------------------------------------------------------------------------
// Formato del agente Factus (Documento de Integración Técnico Funcional, cap. 4)
// ---------------------------------------------------------------------------
const r2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
// El valor unitario va con hasta 4 decimales, igual que el ejemplo oficial de Factus (precio-unitario 50.8475):
// así un precio de S/ 50.00 con IGV no se convierte en S/ 49.99 al multiplicar por la cantidad.
const r4 = (n: number) => Math.round((n + Number.EPSILON) * 10000) / 10000;

// Afectación del IGV por ítem (catálogo 07 de SUNAT)
// deno-lint-ignore no-explicit-any
const AFE: Record<string, any> = {
  gravado: { id: 'VAT', 'sunat-id': '1000', nombre: 'IGV', porcentaje: 18.0, 'afectacion-igv': '10' },
  exonerado: { id: 'VAT', 'sunat-id': '9997', nombre: 'EXO', porcentaje: 0.0, 'afectacion-igv': '20' },
  inafecto: { id: 'FRE', 'sunat-id': '9998', nombre: 'INA', porcentaje: 0.0, 'afectacion-igv': '30' },
  // exportación (ejemplo F501-12420 de Factus): sin IGV, afectación 40
  exportacion: { id: 'FRE', 'sunat-id': '9995', nombre: 'EXP', porcentaje: 0.0, 'afectacion-igv': '40' },
};
// Factura de exportación: cliente del extranjero, todo con afectación 40 y tipo de operación 0200
// deno-lint-ignore no-explicit-any
export const esExportacion = (inv: any) => inv?.doc_type === 'factura' && (inv.igv_type === 'exportacion' || !!inv.extra?.exportacion?.on);
const UNITS = new Set(['NIU', 'KGM', 'SA', 'BX', 'TNE', 'BG', 'PK', 'GRM', 'LTR', 'ZZ']);
const TIPO_DOC: Record<string, string> = { factura: '01', boleta: '03', nota_credito: '07' };
const limaDate = (d: string | Date) => new Date(new Date(d).getTime() - 5 * 3600 * 1000).toISOString().slice(0, 10);
const upx = (v: unknown) => String(v ?? '').replace(/\s+/g, ' ').trim().toUpperCase();
// monto de la detracción en la moneda del comprobante (para el monto pendiente del crédito)
// deno-lint-ignore no-explicit-any
const detEnMoneda = (inv: any) => { const d = inv.extra?.detraccion; if (!d?.on) return 0; return inv.currency === 'USD' ? r2(Number(d.monto) / (Number(d.tc) || 1)) : r2(Number(d.monto)); };

// Revisa detracción, crédito y nota de crédito antes de gastar un número
// deno-lint-ignore no-explicit-any
export function validarComprobante(inv: any): string | null {
  const ex = inv.extra || {}, d = ex.detraccion;
  if (esExportacion(inv) && d?.on) return 'Una exportación no lleva detracción.';
  if (inv.doc_type === 'factura' && d?.on) {
    if (!/^\d{3}$/.test(String(d.codigo || ''))) return 'Falta el código del bien o servicio sujeto a detracción.';
    if (!/^\d{8,20}$/.test(String(d.cuenta || ''))) return 'Falta la cuenta del Banco de la Nación para la detracción.';
    if (!(Number(d.porcentaje) > 0) || !(Number(d.monto) > 0)) return 'Revisa el porcentaje y el monto de la detracción.';
    if (inv.currency === 'USD' && !(Number(d.tc) > 0)) return 'Falta el tipo de cambio del día para la detracción en dólares.';
  }
  if (esExportacion(inv)) {
    if (!/^[A-Z]{2}$/.test(String(ex.exportacion?.pais || ''))) return 'Falta el país del cliente (exportación).';
    if (!String(inv.customer_name || '').trim()) return 'Falta el nombre o la razón social del cliente del extranjero.';
  }
  if (inv.doc_type === 'factura' && ex.pago?.tipo === 'credito') {
    const cuotas = Array.isArray(ex.pago.cuotas) ? ex.pago.cuotas : [];
    // deno-lint-ignore no-explicit-any
    if (!cuotas.length || cuotas.some((c: any) => !(Number(c.monto) > 0) || !/^\d{4}-\d{2}-\d{2}$/.test(String(c.fecha || '')))) return 'Al crédito: cada cuota necesita su monto y su fecha.';
    // deno-lint-ignore no-explicit-any
    const suma = r2(cuotas.reduce((t: number, c: any) => t + Number(c.monto), 0)), pend = r2(Number(inv.total) - detEnMoneda(inv));
    if (Math.abs(suma - pend) > 0.01) return `La suma de las cuotas (${suma.toFixed(2)}) debe ser igual al monto pendiente (${pend.toFixed(2)}).`;
  }
  if (inv.doc_type === 'nota_credito') {
    const ref = ex.ref || {};
    if (!['01', '03'].includes(ref.tipo) || !ref.serie || !ref.numero) return 'Falta el comprobante que modifica la nota de crédito.';
    if (!/^\d{2}$/.test(String(ex.motivo || ''))) return 'Falta el motivo de la nota de crédito.';
    if (String(ex.sustento || '').trim().length < 5) return 'Falta el sustento de la nota de crédito.';
  }
  return null;
}

// deno-lint-ignore no-explicit-any
export function buildFactusPayload(inv: any, billing: any, now = new Date()) {
  const exo = inv.igv_type === 'exonerado', expo = esExportacion(inv);
  const lima = new Date(now.getTime() - 5 * 3600 * 1000).toISOString(); // Perú UTC-5, sin horario de verano

  let base = 0, igv = 0;
  const groups: Record<string, { base: number; tax: number }> = {};
  // deno-lint-ignore no-explicit-any
  const items = (inv.items || []).map((it: any, i: number) => {
    const qty = Number(it.qty) || 1;
    const kind = expo ? 'exportacion' : (AFE[it.igv] && it.igv !== 'exportacion' ? it.igv : (exo ? 'exonerado' : 'gravado'));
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
      'precio-unitario': r4(unit),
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
  const cliente: Record<string, string> = expo
    // exportación: cliente no domiciliado (tipo 0), su identificación tributaria si la hay y su país (ej.: BO, US)
    ? { 'numero-documento': String(inv.customer_doc || '-').slice(0, 15), 'tipo-documento': '0', 'razon-social': String(inv.customer_name || 'CLIENTE').toUpperCase(), pais: String(inv.extra?.exportacion?.pais || '') }
    : docCode === '0'
    ? { 'numero-documento': '-', 'tipo-documento': '0', 'razon-social': 'CLIENTES VARIOS', pais: 'PE' }
    : { 'numero-documento': String(inv.customer_doc), 'tipo-documento': docCode, 'razon-social': String(inv.customer_name || 'CLIENTE').toUpperCase(), pais: 'PE' };
  if (inv.customer_address) cliente.direccion = String(inv.customer_address).toUpperCase();

  // Detracción, crédito y nota de crédito: con los ejemplos oficiales de Factus (F001-972 y F001-24)
  const ex = inv.extra || {}, nc = inv.doc_type === 'nota_credito', fac = inv.doc_type === 'factura';
  const det = fac && ex.detraccion?.on ? ex.detraccion : null;
  // deno-lint-ignore no-explicit-any
  const doc: any = {
    'tipo-comprobante': TIPO_DOC[inv.doc_type] || '03',
    'serie-correlativo': `${inv.series}-${inv.number}`,
    'fecha-emision': lima.slice(0, 10),
  };
  if (nc) doc['fecha-vencimiento'] = lima.slice(0, 10);
  doc['hora-emision'] = lima.slice(11, 19);
  doc['tipo-moneda'] = inv.currency === 'USD' ? 'USD' : 'PEN';
  if (nc) { doc['motivo-nc-dc'] = String(ex.motivo || '01'); doc.sustento = upx(ex.sustento || ex.motivo_txt).slice(0, 250); }
  else doc['tipo-operacion'] = expo ? '0200' : det ? '1001' : '0101'; // 0200 = exportación, 1001 = operación sujeta a detracción
  Object.assign(doc, {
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
      'importe-total': total, ...(expo ? { 'total-sin-impuestos': base } : {}), 'total-items': base, 'total-con-impuestos': total, 'total-anticipo': 0.0,
    },
  });
  // Forma de pago (facturas): contado, o crédito con monto pendiente (total menos detracción) y cuotas 001, 002…
  if (fac) {
    const cuotas = ex.pago?.tipo === 'credito' && Array.isArray(ex.pago.cuotas) ? ex.pago.cuotas : [];
    doc['forma-pago'] = cuotas.length
      ? { 'medio-pago': 'Credito', 'monto-pendiente': r2(total - detEnMoneda(inv)),
          // deno-lint-ignore no-explicit-any
          cuota: cuotas.map((c: any, i: number) => ({ id: String(i + 1).padStart(3, '0'), 'fecha-pago': String(c.fecha), 'monto-cuota': r2(Number(c.monto)) })) }
      : { 'medio-pago': 'Contado' };
  }
  if (det) {
    doc.detracciones = { id: String(det.codigo), porcentaje: r2(Number(det.porcentaje)), monto: r2(Number(det.monto)),
      'numero-cuenta': String(det.cuenta), 'medio-pago': String(det.medio || '001') };
  }
  if (nc) {
    // montos por tipo de operación (catálogo 14 de SUNAT: 1001 gravadas, 1002 inafectas, 1003 exoneradas)
    const MA: Record<string, [string, string]> = { gravado: ['1001', 'Operacion Gravada'], inafecto: ['1002', 'Operacion Inafecta'], exonerado: ['1003', 'Operacion Exonerada'] };
    doc['montos-adicionales'] = Object.entries(groups).filter(([k]) => MA[k]).map(([k, g]) => ({ id: MA[k][0], nombre: MA[k][1], 'importe-total': r2(g.base).toFixed(2) }));
  }
  doc['propiedades-adicionales'] = [{ id: '1000', valor: montoEnLetras(total, inv.currency), nombre: 'MONTO EN LETRAS' }];
  if (det) doc['propiedades-adicionales'].push({ id: '2006', nombre: 'Leyenda "Operación sujeta a detracción"', valor: 'Operación sujeta a detracción' });
  if (nc && ex.ref) {
    doc['documentos-relacionados'] = [{ id: `${ex.ref.serie}-${ex.ref.numero}`, fecha: limaDate(ex.ref.fecha || now), 'tipo-documento': ex.ref.tipo, descripcion: upx(ex.motivo_txt || ex.sustento).slice(0, 250) }];
  }
  return doc;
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
  if (typeof v === 'number') return ' ' + (Number.isInteger(v) ? String(v) : String(r4(v)));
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
    const tipo = TIPO_DOC[inv.doc_type] || '03';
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

// ---------------------------------------------------------------------------
// Guía de remisión electrónica remitente (tipo 09), según los ejemplos YAML que envió Phuyusoft (15/12/2026)
//   transporte público  -> modalidad-traslado '01' + transportista + fecha-entrega
//   transporte privado  -> modalidad-traslado '02' + fecha-inicio + placa-vehiculo + conductores
//   vehículo M1 o L     -> indicador SUNAT_Envio_IndicadorTrasladoVehiculoM1L + solo la placa (sin conductor)
//   motivos 02, 04 y 07 -> el destinatario es el mismo remitente (RS 123-2022, anexo 12)
//   motivos 02 y 07     -> proveedor en "tercero" (ejemplos T001-3554 y T001-3601 de Factus, 18/12/2026); la partida es
//                          el local del proveedor (ruc-partida) y la llegada el de Reyna (ruc-llegada)
// La serie (T…) se configura en Facturación → Datos de la empresa (billing.serie_guia).
// ---------------------------------------------------------------------------
export const MOTIVOS_GRE: Record<string, string> = {
  'Venta': '01', 'Compra': '02', 'Venta con entrega a terceros': '03', 'Traslado entre establecimientos de la misma empresa': '04',
  'Consignación': '05', 'Devolución': '06', 'Recojo de bienes transformados': '07', 'Importación': '08', 'Exportación': '09',
  'Otros': '13', 'Venta sujeta a confirmación del comprador': '14', 'Traslado de bienes para transformación': '17',
};
const DOC_ID: Record<string, string> = { dni: '1', ruc: '6', ce: '4' };
// RS 123-2022 (anexo 12): con motivo 02, 04 o 07 el destinatario es el mismo remitente; con 02 o 07 se informa el proveedor
export const MOTIVO_DEST_PROPIO = ['02', '04', '07'];
export const MOTIVO_PROVEEDOR = ['02', '07'];
const up = (v: unknown) => String(v ?? '').replace(/\s+/g, ' ').trim().toUpperCase();
// "F002-00000123", "Factura E001-341", "B002-5" -> documento relacionado
export function parseRelDoc(t: string, ruc: string) {
  const m = String(t || '').toUpperCase().match(/\b((?:EB|[FBE])[A-Z0-9]{2,3})\s*-\s*0*(\d{1,8})\b/);
  if (!m) return null;
  const serie = m[1].length === 4 ? m[1] : null; if (!serie) return null;
  const bol = serie.startsWith('B') || serie.startsWith('EB');
  return { id: `${serie}-${m[2].padStart(8, '0')}`, descripcion: bol ? 'Boleta de Venta' : 'Factura', 'tipo-documento': bol ? '03' : '01', 'numero-documento': ruc, 'tipo-documento-ruc': '6' };
}
// Revisa lo que SUNAT exige antes de gastar un número
// deno-lint-ignore no-explicit-any
export function validarGuia(g: any): string | null {
  const motivo = MOTIVOS_GRE[g.reason];
  if (!motivo) return 'Elige el motivo del traslado.';
  if (!MOTIVO_DEST_PROPIO.includes(motivo)) {
    if (!g.customer_name || !DOC_ID[g.customer_doc_type] || !g.customer_doc) return 'Faltan los datos del destinatario (nombre y RUC o DNI).';
    if (g.customer_doc_type === 'ruc' && !/^(10|15|16|17|20)\d{9}$/.test(g.customer_doc)) return 'El RUC del destinatario no es válido.';
    if (g.customer_doc_type === 'dni' && !/^\d{8}$/.test(g.customer_doc)) return 'El DNI del destinatario tiene 8 números.';
  }
  if (MOTIVO_PROVEEDOR.includes(motivo) && (!g.supplier_name || !DOC_ID[g.supplier_doc_type] || !g.supplier_doc)) return 'Faltan los datos del proveedor (RUC y razón social).';
  if (!Array.isArray(g.items) || !g.items.length) return 'Agrega al menos un bien a trasladar.';
  if (!(Number(g.gross_weight) > 0)) return 'Escribe el peso bruto total.';
  if (!g.origin || !/^\d{6}$/.test(g.origin_ubigeo || '')) return 'Falta el punto de partida con su ubigeo (6 números).';
  if (!g.destination || !/^\d{6}$/.test(g.destination_ubigeo || '')) return 'Falta el punto de llegada con su ubigeo (6 números).';
  if (g.transport_mode === 'publico') {
    if (!/^(10|20)\d{9}$/.test(g.carrier_ruc || '') || !g.carrier) return 'Faltan el RUC y la razón social de la agencia de transporte.';
  } else if (!g.m1l) {
    if (!/^[A-Z0-9]{6,8}$/.test(String(g.plate || '').toUpperCase().replace(/[^A-Z0-9]/g, ''))) return 'Escribe la placa del vehículo (6 letras y números, sin guion).';
    if (!/^\d{8}$/.test(g.driver_doc || '') || !g.driver || !g.driver_lastname) return 'Faltan los datos del conductor: DNI, nombres y apellidos.';
    if (!/^[A-Z0-9]{9,10}$/.test(String(g.driver_license || '').toUpperCase().replace(/[^A-Z0-9]/g, ''))) return 'La licencia de conducir tiene 9 o 10 letras y números (ej.: Q12345678).';
  } else if (!/^[A-Z0-9]{6,8}$/.test(String(g.plate || '').toUpperCase().replace(/[^A-Z0-9]/g, ''))) {
    return 'Escribe la placa del auto o la moto (SUNAT la pide también en vehículos M1 o L).';
  }
  return null;
}
// deno-lint-ignore no-explicit-any
export function buildGuiaPayload(g: any, billing: any, now = new Date()) {
  const lima = new Date(now.getTime() - 5 * 3600 * 1000).toISOString();
  const ruc = String(billing.ruc || ''), pub = g.transport_mode === 'publico', motivo = MOTIVOS_GRE[g.reason] || '01';
  const tramo: Record<string, unknown> = { id: 1, 'modalidad-traslado': pub ? '01' : '02' };
  if (pub) {
    tramo['fecha-entrega'] = g.delivery_date || g.date;
    // deno-lint-ignore no-explicit-any
    const t: any = { 'numero-documento': String(g.carrier_ruc), 'tipo-documento': '6', 'razon-social': up(g.carrier) };
    const mtc = String(g.carrier_mtc || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (mtc && !/^0+$/.test(mtc)) t['registro-mtc'] = mtc.slice(0, 20);
    tramo.transportista = t;
  } else {
    tramo['fecha-inicio'] = g.date;
    if (!g.m1l) {
      tramo['placa-vehiculo'] = String(g.plate || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
      tramo.conductores = [{ 'tipo-conductor': 'Principal', 'numero-documento': String(g.driver_doc), 'tipo-documento': '1',
        nombres: up(g.driver), apellidos: up(g.driver_lastname), 'numero-licencia': String(g.driver_license || '').toUpperCase().replace(/[^A-Z0-9]/g, '') }];
    } else if (g.plate) {
      // M1 o L: solo la placa (sin conductor), como en el portal de SUNAT
      tramo['placa-vehiculo'] = String(g.plate).toUpperCase().replace(/[^A-Z0-9]/g, '');
    }
  }
  // deno-lint-ignore no-explicit-any
  const traslado: any = { id: 'SUNAT_Envio', 'motivo-traslado': motivo, 'descripcion-traslado': motivo === '13' ? up(g.notes || 'OTROS').slice(0, 100) : g.reason };
  if (!pub && g.m1l) traslado.indicadores = [{ 'indicador-traslado-vehiculo': 'SUNAT_Envio_IndicadorTrasladoVehiculoM1L' }];
  traslado['peso-bruto'] = r2(Number(g.gross_weight));
  traslado['unidad-peso-bruto'] = g.weight_unit === 'TNE' ? 'TNE' : 'KGM';
  if (Number(g.packages) > 0) traslado['numero-bultos'] = Math.round(Number(g.packages));
  traslado['direccion-partida'] = up(g.origin).slice(0, 200);
  traslado['ubigeo-partida'] = g.origin_ubigeo;
  const conProv = MOTIVO_PROVEEDOR.includes(motivo);
  // con proveedor, la mercadería sale del local del proveedor: su RUC (o el escrito en "RUC del punto de partida")
  const rucPartida = conProv ? (/^\d{11}$/.test(String(g.origin_ruc || '')) ? String(g.origin_ruc) : g.supplier_doc_type === 'ruc' ? String(g.supplier_doc) : '') : ruc;
  if (rucPartida) { traslado['ruc-partida'] = rucPartida; traslado['establecimiento-partida'] = conProv ? '0000' : (billing.establecimiento || '0000'); }
  traslado['direccion-llegada'] = up(g.destination).slice(0, 200);
  traslado['ubigeo-llegada'] = g.destination_ubigeo;
  if (motivo === '04') { traslado['ruc-llegada'] = ruc; traslado['establecimiento-llegada'] = g.dest_establishment || '0000'; }
  if (conProv) { traslado['ruc-llegada'] = ruc; traslado['establecimiento-llegada'] = g.dest_establishment || billing.establecimiento || '0000'; }
  traslado.tramos = [tramo];

  // deno-lint-ignore no-explicit-any
  const o: any = {
    'tipo-comprobante': '09',
    'serie-correlativo': `${g.series}-${g.number}`,
    'fecha-emision': lima.slice(0, 10),
    'hora-emision': lima.slice(11, 19),
    observaciones: String(g.notes || '').replace(/[\r\n\t]+/g, ' ').slice(0, 250),
    emisor: { 'numero-documento': ruc, 'tipo-documento': '6', 'razon-social': up(billing.razon_social) },
    cliente: MOTIVO_DEST_PROPIO.includes(motivo)
      ? { 'numero-documento': ruc, 'tipo-documento': '6', 'razon-social': up(billing.razon_social) }
      : { 'numero-documento': String(g.customer_doc), 'tipo-documento': DOC_ID[g.customer_doc_type] || '6', 'razon-social': up(g.customer_name) },
    ...(conProv ? { tercero: { 'numero-documento': String(g.supplier_doc), 'tipo-documento': DOC_ID[g.supplier_doc_type] || '6', 'razon-social': up(g.supplier_name) } } : {}),
    // deno-lint-ignore no-explicit-any
    items: (g.items || []).map((it: any, i: number) => ({
      id: i + 1, cantidad: Number(it.qty) || 1, 'unidad-medida': it.unit && /^[A-Z0-9]{2,3}$/.test(it.unit) ? it.unit : 'NIU',
      descripcion: up(it.name || 'PRODUCTO').slice(0, 250), 'codigo-producto': String(it.code || `P${i + 1}`).slice(0, 30),
      'otros-atributos': [{ grupo: 'Concepto', nombre: 'Indicador de bien normalizado', valor: 0 }],
    })),
    traslado,
  };
  if (!o.observaciones) delete o.observaciones;
  // la factura de la compra (02) o del servicio (07) la emite el proveedor: va con su RUC
  const rel = parseRelDoc(g.related_doc, conProv && g.supplier_doc_type === 'ruc' ? String(g.supplier_doc) : ruc);
  if (rel) o['documentos-relacionados'] = [rel];
  return o;
}
// deno-lint-ignore no-explicit-any
async function emitirGuia(db: any, id: number, reintentar: boolean, base: string, s3: boolean) {
  if (!id) return json({ ok: false, message: 'Falta guide_id' }, 400);
  const { data: g } = await db.from('dispatch_guides').select('*').eq('id', id).maybeSingle();
  if (!g) return json({ ok: false, message: 'Guía no encontrada' }, 404);
  if (g.status === 'emitida') return json({ ok: true, guide: g });
  if (g.status === 'anulada') return json({ ok: false, code: 'error', message: 'Esta guía está anulada.' });
  const { data: st } = await db.from('settings').select('value').eq('key', 'billing').maybeSingle();
  const billing = st?.value || {};
  const series = g.series || billing.serie_guia;
  if (!series || !/^T[A-Z0-9]{3}$/.test(series)) {
    const msg = 'Falta la serie de guías electrónicas (ej.: T002). Se pone en Facturación → Datos de la empresa cuando Factus la confirme.';
    await db.from('dispatch_guides').update({ message: msg }).eq('id', g.id);
    return json({ ok: false, code: 'en_espera', message: msg });
  }
  const err = validarGuia(g);
  if (err) return json({ ok: false, code: 'datos', message: err });
  // Datos del proveedor (motivos 02 Compra y 07 Recojo de bienes transformados): con los ejemplos de Factus del 18/12/2026.
  const FORMATOS_GUIA = { proveedor: true };
  if (MOTIVO_PROVEEDOR.includes(MOTIVOS_GRE[g.reason]) && !FORMATOS_GUIA.proveedor) {
    const msg = 'Guardada con los datos del proveedor. Las guías de Compra y de Recojo de bienes transformados se emitirán cuando Factus confirme cómo recibe al proveedor; mientras tanto hazla en Phuyusoft o en SUNAT.';
    await db.from('dispatch_guides').update({ message: msg }).eq('id', g.id);
    return json({ ok: false, code: 'en_espera', message: msg });
  }
  if (base === '/' && !s3) return json({ ok: false, code: 'sin_api', message: 'La facturación se activará cuando el agente Factus esté conectado.' });
  let number = g.number;
  if (!number) {
    const { data: n, error } = await db.rpc('next_invoice_number', { p_series: series });
    if (error || !n) return json({ ok: false, code: 'error', message: 'No se pudo asignar el número de la guía.' }, 500);
    number = String(n).padStart(8, '0');
    await db.from('dispatch_guides').update({ series, number }).eq('id', g.id);
  }
  const doc = buildGuiaPayload({ ...g, series, number }, billing);
  const prev = g.pse_response && typeof g.pse_response === 'object' ? g.pse_response : {};
  if (s3) {
    if (prev.s3_file && !reintentar) return json({ ok: false, code: 'enviado', message: `Ya se envió (${prev.s3_file}). Espera la confirmación de Factus antes de reintentar.` });
    const attempt = prev.s3_file ? Number(prev.attempt || 1) + 1 : 1;
    const file = `${billing.ruc}-09-${series}-${number}${attempt > 1 ? `-r${attempt}` : ''}.yaml`;
    try {
      const aws = new AwsClient({ accessKeyId: Deno.env.get('AWS_ACCESS_KEY_ID')!, secretAccessKey: Deno.env.get('AWS_SECRET_ACCESS_KEY')!, region: Deno.env.get('FACTUS_S3_REGION') || 'us-east-1', service: 's3' });
      const bucket = Deno.env.get('FACTUS_S3_BUCKET')!, region = Deno.env.get('FACTUS_S3_REGION') || 'us-east-1';
      const res = await aws.fetch(`https://${bucket}.s3.${region}.amazonaws.com/inbox/${encodeURIComponent(file)}`, { method: 'PUT', body: latin1(toFactusYaml(doc)), headers: { 'Content-Type': 'application/x-yaml; charset=iso-8859-1' } });
      if (!res.ok) { await db.from('dispatch_guides').update({ status: 'rechazada', message: `No se pudo dejar el archivo (${res.status}).` }).eq('id', g.id); return json({ ok: false, code: 'error', message: `El servidor de facturación no aceptó el archivo (${res.status}).` }, 502); }
      const { data: saved } = await db.from('dispatch_guides').update({ status: 'pendiente', message: `Enviada a Factus (${file}). Se confirma en unos minutos.`, pse_response: { ...prev, s3_file: file, attempt, sent_at: new Date().toISOString() } }).eq('id', g.id).select().single();
      return json({ ok: false, code: 'enviado', message: 'Guía enviada. Factus la emite en 1 a 5 minutos.', guide: saved });
    } catch (e) {
      await db.from('dispatch_guides').update({ status: 'rechazada', message: String(e).slice(0, 300) }).eq('id', g.id);
      return json({ ok: false, code: 'error', message: 'No se pudo conectar con el servidor de facturación.' }, 502);
    }
  }
  try {
    const headers: Record<string, string> = { 'Content-Type': 'application/json; charset=utf-8' };
    const token = Deno.env.get('FACTUS_TOKEN'); if (token) headers.Authorization = `Bearer ${token}`;
    const cfId = Deno.env.get('CF_ACCESS_CLIENT_ID'), cfSecret = Deno.env.get('CF_ACCESS_CLIENT_SECRET');
    if (cfId && cfSecret) { headers['CF-Access-Client-Id'] = cfId; headers['CF-Access-Client-Secret'] = cfSecret; }
    const res = await fetch(base + 'comprobantes/generar', { method: 'POST', headers, body: JSON.stringify({ Comprobante: doc }), signal: AbortSignal.timeout(30000) });
    const resp = await res.json().catch(() => ({}));
    const r = readFactusResponse(resp);
    if (!res.ok || !r.ok) {
      await db.from('dispatch_guides').update({ status: 'rechazada', message: r.message || `Error ${res.status}`, pse_response: resp }).eq('id', g.id);
      return json({ ok: false, code: 'rechazado', message: r.message || `El agente respondió con error ${res.status}` });
    }
    const { data: saved } = await db.from('dispatch_guides').update({
      status: 'emitida', message: 'Firmada y enviada a SUNAT por Factus' + (r.hash ? ` (hash ${r.hash})` : ''),
      pdf_url: r.pdf ? r.pdf.replace(/^https?:\/\/localhost:\d+\/v1\.0\.0\//, base) : null, pse_response: resp, issued_at: new Date().toISOString(),
    }).eq('id', g.id).select().single();
    return json({ ok: true, guide: saved });
  } catch (e) {
    await db.from('dispatch_guides').update({ status: 'rechazada', message: String(e).slice(0, 300) }).eq('id', g.id);
    return json({ ok: false, code: 'error', message: 'No se pudo conectar con el agente de facturación.' }, 502);
  }
}

// ---------------------------------------------------------------------------
// Estado en SUNAT (documento de integración Factus, 3.1.2 y 3.1.3): el agente guarda avisos
//   GET  {FACTUS_URL}notificaciones          -> { notificaciones: [{ nid, tipo, comprobante, status, codigo, descripcion, cdr }], uuid }
//   DELETE {FACTUS_URL}notificaciones/{uuid} -> acuse de recibo (si no se da, devuelve siempre el mismo lote)
//   tipo: 0 = Factus Portal, 1 = SUNAT, 2 = SUNAT anulación · status 06 = aceptado en SUNAT · codigo 0 = OK
// Cada aviso se guarda en factus_notifications ANTES del acuse, para no perder ninguno.
// ---------------------------------------------------------------------------
const TIPO_DE: Record<string, string> = { '01': 'factura', '03': 'boleta', '07': 'nota_credito' };
const RANGO: Record<string, number> = { en_factus: 1, observado: 2, rechazado: 3, aceptado: 4, anulado: 5 };
const agentHeaders = (): Record<string, string> => {
  const h: Record<string, string> = { 'Content-Type': 'application/json; charset=utf-8' };
  const token = Deno.env.get('FACTUS_TOKEN'); if (token) h.Authorization = `Bearer ${token}`;
  const cfId = Deno.env.get('CF_ACCESS_CLIENT_ID'), cfSecret = Deno.env.get('CF_ACCESS_CLIENT_SECRET');
  if (cfId && cfSecret) { h['CF-Access-Client-Id'] = cfId; h['CF-Access-Client-Secret'] = cfSecret; }
  return h;
};
// SUNAT: código 0 = aceptado; 4000 o más = aceptado con observaciones; 2000 a 3999 = rechazado; otro = no llegó (se puede reenviar)
// deno-lint-ignore no-explicit-any
export function estadoNotificacion(n: any): { estado: string; mensaje: string; cdr: string | null } | null {
  const tipo = String(n?.tipo ?? '').trim(), cod = String(n?.codigo ?? '').trim(), num = Number(cod), ok = cod === '0' || cod === '';
  const mensaje = String(n?.descripcion ?? '').replace(/\s+/g, ' ').trim().slice(0, 1000), cdr = n?.cdr ? String(n.cdr).slice(0, 100) : null;
  if (tipo === '1') {
    if (ok) return { estado: String(n?.status) === '06' || cdr ? 'aceptado' : 'en_factus', mensaje, cdr };
    if (num >= 4000) return { estado: 'aceptado', mensaje, cdr };
    if (num >= 2000) return { estado: 'rechazado', mensaje, cdr };
    return { estado: 'observado', mensaje, cdr };
  }
  if (tipo === '2') return { estado: ok ? 'anulado' : 'observado', mensaje, cdr };
  if (tipo === '0') return { estado: ok ? 'en_factus' : 'observado', mensaje, cdr: null };
  return null;
}
// deno-lint-ignore no-explicit-any
async function aplicarNotificacion(db: any, n: any): Promise<string | null> {
  const m = String(n.comprobante || '').trim().match(/^(\d{11})-(\d{2})-([A-Z0-9]{4})-(\d{1,8})$/i), e = estadoNotificacion(n);
  if (!m || !e) return null;
  const tipo = m[2], series = m[3].toUpperCase(), number = m[4].padStart(8, '0');
  const tabla = tipo === '09' ? 'dispatch_guides' : TIPO_DE[tipo] ? 'invoices' : null;
  if (!tabla) return null;
  let q = db.from(tabla).select('id,sunat_status,sunat_cdr').eq('series', series).eq('number', number);
  if (tabla === 'invoices') q = q.eq('doc_type', TIPO_DE[tipo]);
  const { data: row } = await q.maybeSingle();
  if (!row) return null;
  // un aviso viejo o repetido no hace retroceder el estado (ej.: "ya tiene CDR" después de aceptado)
  if (row.sunat_status && RANGO[e.estado] < RANGO[row.sunat_status]) return `${tabla}:${row.id}`;
  await db.from(tabla).update({ sunat_status: e.estado, sunat_message: e.mensaje || null, sunat_cdr: e.cdr || row.sunat_cdr || null, sunat_at: new Date().toISOString() }).eq('id', row.id);
  return `${tabla}:${row.id}`;
}
// deno-lint-ignore no-explicit-any
async function leerNotificaciones(db: any, base: string, s3: boolean) {
  if (base === '/' || s3) return json({ ok: false, code: 'sin_api', message: 'El estado en SUNAT se lee del agente Factus, que todavía no está conectado.' });
  const headers = agentHeaders();
  let recibidas = 0, aplicadas = 0;
  try {
    for (let vuelta = 0; vuelta < 5; vuelta++) {
      const res = await fetch(base + 'notificaciones', { headers, signal: AbortSignal.timeout(20000) });
      if (!res.ok) return json({ ok: false, code: 'error', message: `El agente no entregó los avisos de SUNAT (${res.status}).`, recibidas, aplicadas }, 502);
      // deno-lint-ignore no-explicit-any
      const b: any = await res.json().catch(() => null);
      const lista = Array.isArray(b?.notificaciones) ? b.notificaciones : [], lote = String(b?.uuid || '');
      if (!lista.length) break;
      // deno-lint-ignore no-explicit-any
      const filas = lista.slice(0, 500).map((n: any, i: number) => ({ batch: lote, nid: String(n?.nid ?? `i${i}`).slice(0, 60), tipo: String(n?.tipo ?? '').slice(0, 5),
        comprobante: String(n?.comprobante ?? '').slice(0, 60), status: String(n?.status ?? '').slice(0, 5), codigo: String(n?.codigo ?? '').slice(0, 10),
        descripcion: String(n?.descripcion ?? '').slice(0, 1000), cdr: n?.cdr ? String(n.cdr).slice(0, 100) : null, event_time: String(n?.createTime ?? '').slice(0, 40), raw: n }));
      // 1) se guardan todos antes del acuse
      const { error } = await db.from('factus_notifications').upsert(filas, { onConflict: 'batch,nid', ignoreDuplicates: true });
      if (error) { console.error('avisos SUNAT: no se guardaron', String(error.message || error).slice(0, 300)); return json({ ok: false, code: 'error', message: 'No se pudieron guardar los avisos; no se confirmó la lectura al agente.', recibidas, aplicadas }, 500); }
      recibidas += filas.length;
      // 2) se aplican a comprobantes y guías
      for (const f of filas) {
        const t = await aplicarNotificacion(db, f);
        if (t) { aplicadas++; await db.from('factus_notifications').update({ applied_to: t }).eq('batch', f.batch).eq('nid', f.nid); }
      }
      // 3) acuse de recibo: el agente deja de devolver este lote (si hubo más de 500, se deja para la próxima)
      if (lista.length > 500 || !/^[0-9a-f-]{36}$/i.test(lote)) break;
      const d = await fetch(base + 'notificaciones/' + lote, { method: 'DELETE', headers, signal: AbortSignal.timeout(20000) });
      if (!d.ok) break;
    }
  } catch (_e) {
    return json({ ok: false, code: 'error', message: 'No se pudo conectar con el agente de facturación.', recibidas, aplicadas }, 502);
  }
  return json({ ok: true, recibidas, aplicadas });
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
