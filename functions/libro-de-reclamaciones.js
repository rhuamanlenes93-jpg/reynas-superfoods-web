import { loadEmpresa, SB_URL, SB_KEY } from './_lib/seo.js';
import { libroPage, hojaPage } from './_lib/legal.js';

export async function onRequestGet({ request }){
  return libroPage({ origin: new URL(request.url).origin, data: await loadEmpresa() });
}

// Recibe el formulario (funciona sin JavaScript) y lo registra con public.submit_complaint
export async function onRequestPost({ request }){
  const origin = new URL(request.url).origin;
  const ref = request.headers.get('Origin');
  const data = await loadEmpresa();
  if (ref && ref !== origin) return new Response('Origen no permitido', { status: 403 });
  let f;
  try { f = await request.formData(); } catch { return libroPage({ origin, data, error: 'No se pudo leer el formulario.' }); }
  const g = k => String(f.get(k) || '').trim();
  const v = {
    kind: g('kind') === 'queja' ? 'queja' : 'reclamo', name: g('name'), doc_type: g('doc_type') || 'dni', doc_number: g('doc_number'),
    address: g('address'), phone: g('phone'), email: g('email'), guardian: g('guardian'),
    item_type: g('item_type') === 'servicio' ? 'servicio' : 'producto', item: g('item'), amount: g('amount').replace(',', '.'),
    order_code: g('order_code'), detail: g('detail'), request: g('request'),
  };
  if (g('website')) return libroPage({ origin, data, values: v, error: 'No se pudo enviar.' }); // trampa para robots
  const err =
    v.name.length < 3 ? 'Escribe tu nombre completo.' :
    !/^[A-Za-z0-9-]{6,15}$/.test(v.doc_number) ? 'Revisa tu número de documento.' :
    (v.doc_type === 'dni' && !/^\d{8}$/.test(v.doc_number)) ? 'El DNI tiene 8 números.' :
    v.address.length < 5 ? 'Escribe tu domicilio.' :
    (!v.phone && !v.email) ? 'Déjanos un teléfono o un correo para responderte.' :
    (v.phone && !/^[0-9+ -]{6,20}$/.test(v.phone)) ? 'Revisa tu teléfono.' :
    (v.email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v.email)) ? 'Revisa tu correo.' :
    (v.amount && !/^\d{1,7}(\.\d{1,2})?$/.test(v.amount)) ? 'Escribe el monto solo con números (ej.: 45.50).' :
    v.item.length < 2 ? 'Describe el producto o servicio.' :
    v.detail.length < 10 ? 'Cuéntanos el detalle (al menos 10 caracteres).' :
    v.request.length < 5 ? 'Indica qué solución esperas.' :
    !f.get('acepto') ? 'Marca la casilla de declaración para enviar.' : '';
  if (err) return libroPage({ origin, data, values: v, error: err });
  try {
    const r = await fetch(`${SB_URL}/rest/v1/rpc/submit_complaint`, {
      method: 'POST', headers: { apikey: SB_KEY, Authorization: `Bearer ${SB_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ p: v }),
    });
    const out = await r.json().catch(() => null);
    const row = Array.isArray(out) ? out[0] : out;
    if (!r.ok || !row?.code) {
      const busy = JSON.stringify(out || '').includes('demasiados');
      return libroPage({ origin, data, values: v, error: busy ? 'Hay muchos envíos en este momento. Inténtalo en unos minutos.' : 'No se pudo registrar. Revisa los datos e inténtalo otra vez, o escríbenos por WhatsApp.' });
    }
    return hojaPage({ origin, data, c: { ...v, amount: v.amount || null, code: row.code, created_at: row.created_at } });
  } catch {
    return libroPage({ origin, data, values: v, error: 'No se pudo conectar. Inténtalo otra vez o escríbenos por WhatsApp.' });
  }
}
