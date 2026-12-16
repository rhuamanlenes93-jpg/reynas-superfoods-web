// Reyna's Superfoods · Edge Function "consulta-documento"
// Escribe el RUC (o DNI) y devuelve razón social / nombre y dirección fiscal, como en Phuyusoft.
// Usa el servicio Decolecta (api.decolecta.com). El token va SOLO en Supabase Secrets: DECOLECTA_TOKEN.
// Solo la usan administradores o vendedores activos del panel.
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.45.4';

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

// dígito verificador del RUC (módulo 11)
const rucOk = (r: string) => {
  if (!/^(10|15|16|17|20)\d{9}$/.test(r)) return false;
  const f = [5, 4, 3, 2, 7, 6, 5, 4, 3, 2];
  const s = f.reduce((a, w, i) => a + w * Number(r[i]), 0);
  const d = (11 - (s % 11)) % 10;
  return d === Number(r[10]);
};
const clean = (v: unknown) => String(v ?? '').replace(/\s+/g, ' ').trim();

Deno.serve(async (req) => {
  let res: Response;
  try { res = await handle(req); } catch (_e) { res = json({ ok: false, code: 'error', message: 'Error interno de la función.' }, 500); }
  for (const [k, v] of Object.entries(corsFor(req.headers.get('Origin') || ''))) res.headers.set(k, v);
  return res;
});

async function handle(req: Request): Promise<Response> {
  const origin = req.headers.get('Origin') || '';
  if (req.method === 'OPTIONS') return new Response('ok');
  if (origin && !allowed(origin)) return json({ ok: false, message: 'Origen no permitido' }, 403);
  if (req.method !== 'POST') return json({ ok: false, message: 'Método no permitido' }, 405);

  const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } });
  const jwt = (req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '');
  const { data: u } = await db.auth.getUser(jwt);
  if (!u?.user) return json({ ok: false, message: 'Sesión no válida' }, 401);
  const { data: adm } = await db.from('admins').select('user_id').eq('user_id', u.user.id).maybeSingle();
  if (!adm) {
    const { data: st } = await db.from('staff').select('active').eq('user_id', u.user.id).maybeSingle();
    if (!st || st.active === false) return json({ ok: false, message: 'Sin permiso' }, 403);
  }

  // deno-lint-ignore no-explicit-any
  let b: any = {};
  try { b = await req.json(); } catch { /* vacío */ }
  const tipo = b.tipo === 'dni' ? 'dni' : 'ruc';
  const numero = String(b.numero || '').replace(/\D/g, '');
  if (tipo === 'ruc' && !rucOk(numero)) return json({ ok: false, code: 'invalido', message: 'Ese RUC no es válido: revisa los 11 números.' });
  if (tipo === 'dni' && !/^\d{8}$/.test(numero)) return json({ ok: false, code: 'invalido', message: 'El DNI tiene 8 números.' });

  const token = Deno.env.get('DECOLECTA_TOKEN');
  if (!token) return json({ ok: false, code: 'sin_servicio', message: 'La búsqueda automática aún no está activada. Escribe los datos a mano.' });

  const url = tipo === 'ruc'
    ? `https://api.decolecta.com/v1/sunat/ruc?numero=${numero}`
    : `https://api.decolecta.com/v1/reniec/dni?numero=${numero}`;
  let r: Response;
  try {
    r = await fetch(url, { headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' }, signal: AbortSignal.timeout(8000) });
  } catch {
    return json({ ok: false, code: 'caido', message: 'El servicio de consulta no respondió. Escribe los datos a mano o inténtalo otra vez.' });
  }
  // deno-lint-ignore no-explicit-any
  let d: any = {};
  try { d = await r.json(); } catch { /* vacío */ }
  if (r.status === 401 || r.status === 403) return json({ ok: false, code: 'token', message: 'El servicio de consulta rechazó la clave (token). Revisa DECOLECTA_TOKEN.' });
  if (r.status === 429) return json({ ok: false, code: 'limite', message: 'Se acabaron las consultas del plan este mes. Escribe los datos a mano.' });
  if (!r.ok) return json({ ok: false, code: 'no_encontrado', message: tipo === 'ruc' ? 'No encontramos ese RUC en SUNAT.' : 'No encontramos ese DNI.' });

  if (tipo === 'ruc') {
    const ubic = [d.distrito, d.provincia, d.departamento].map(clean).filter((x) => x && x !== '-').join(' - ');
    const dir = clean(d.direccion);
    return json({
      ok: true, tipo, numero,
      nombre: clean(d.razon_social),
      direccion: dir && dir !== '-' ? (ubic && !dir.toUpperCase().includes(ubic.split(' - ')[0].toUpperCase()) ? `${dir} ${ubic}` : dir) : '',
      ubigeo: clean(d.ubigeo),
      estado: clean(d.estado), condicion: clean(d.condicion),
    });
  }
  const nombre = clean(d.full_name) || [d.first_name, d.first_last_name, d.second_last_name].map(clean).filter(Boolean).join(' ');
  return json({ ok: true, tipo, numero, nombre, direccion: '' });
}
