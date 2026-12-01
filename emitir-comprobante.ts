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
// Mientras FACTUS_URL no exista, la función responde { ok:false, code:'sin_api' }
// y el comprobante queda "pendiente" para emitirse después desde el panel.
//
// Solo la usan administradores: se revisa el usuario en la tabla public.admins.

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.45.4';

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
    'Access-Control-Allow-Origin': allowed(origin) ? origin : 'https://reynasuperfoods.pages.dev',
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
  if (body.action === 'estado') return json({ ok: true, configurado: base !== '/' });

  const invoiceId = Number(body.invoice_id);
  if (!invoiceId) return json({ ok: false, message: 'Falta invoice_id' }, 400);
  const { data: inv } = await db.from('invoices').select('*').eq('id', invoiceId).maybeSingle();
  if (!inv) return json({ ok: false, message: 'Comprobante no encontrado' }, 404);
  if (inv.status === 'aceptado') return json({ ok: true, invoice: inv });

  const { data: st } = await db.from('settings').select('value').eq('key', 'billing').maybeSingle();
  const billing = st?.value || {};

  // 2) ¿Ya está conectado el agente?
  if (base === '/') {
    await db.from('invoices').update({ message: 'Esperando la conexión con el agente de facturación.' }).eq('id', inv.id);
    return json({ ok: false, code: 'sin_api', message: 'La facturación se activará cuando el agente Factus esté conectado.' });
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

  // 4) Enviar al agente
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

// deno-lint-ignore no-explicit-any
export function buildFactusPayload(inv: any, billing: any, now = new Date()) {
  const exo = inv.igv_type === 'exonerado';
  const lima = new Date(now.getTime() - 5 * 3600 * 1000).toISOString(); // Perú UTC-5, sin horario de verano
  const tax = exo
    ? { id: 'VAT', 'sunat-id': '9997', nombre: 'EXO', porcentaje: 0.0, 'afectacion-igv': '20' }
    : { id: 'VAT', 'sunat-id': '1000', nombre: 'IGV', porcentaje: 18.0, 'afectacion-igv': '10' };

  let base = 0, igv = 0;
  // deno-lint-ignore no-explicit-any
  const items = (inv.items || []).map((it: any, i: number) => {
    const qty = Number(it.qty) || 1;
    const price = Number(it.price) || 0; // precio final con IGV (lo que paga el cliente)
    const unit = exo ? price : price / 1.18;
    const lineBase = r2(unit * qty);
    const lineTax = exo ? 0 : r2(price * qty - lineBase);
    base += lineBase; igv += lineTax;
    return {
      id: i + 1,
      cantidad: qty,
      'unidad-medida': 'NIU',
      'codigo-producto': String(it.id || it.code || `P${i + 1}`).slice(0, 30),
      descripcion: String(it.name || 'Producto').toUpperCase().slice(0, 250),
      'precio-unitario': r2(unit),
      'precio-venta': r2(price),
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
    'tipo-moneda': 'PEN',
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
    impuestos: [{ id: tax.id, 'sunat-id': tax['sunat-id'], nombre: tax.nombre, 'base-imponible': base, 'total-impuesto': igv }],
    totales: {
      'total-impuestos': igv, 'total-descuentos': 0.0, 'total-cargos': 0.0,
      'importe-total': total, 'total-items': base, 'total-con-impuestos': total, 'total-anticipo': 0.0,
    },
    'propiedades-adicionales': [{ id: '1000', valor: montoEnLetras(total), nombre: 'MONTO EN LETRAS' }],
  };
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

// 25.00 -> "VEINTICINCO CON 00/100 SOLES"
export function montoEnLetras(n: number) {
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
  return `${words(ent)} CON ${String(cent).padStart(2, '0')}/100 SOLES`;
}
