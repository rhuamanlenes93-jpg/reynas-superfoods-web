// Reyna's Superfoods · Edge Function "gestionar-usuarios"
// Crea y administra las cuentas de vendedores (acceso limitado al panel).
// Solo la usan administradores (tabla public.admins). Nunca toca cuentas de administradores.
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
  if (!adm) return json({ ok: false, message: 'Solo la administradora puede gestionar accesos.' }, 403);

  // deno-lint-ignore no-explicit-any
  let b: any = {};
  try { b = await req.json(); } catch { /* vacío */ }

  // Solo se permite tocar cuentas que están en la tabla staff (nunca un administrador)
  const staffRow = async (id: string) => {
    if (!/^[0-9a-f-]{36}$/i.test(String(id || ''))) return null;
    const { data: isAdm } = await db.from('admins').select('user_id').eq('user_id', id).maybeSingle();
    if (isAdm) return null;
    const { data } = await db.from('staff').select('*').eq('user_id', id).maybeSingle();
    return data;
  };

  if (b.action === 'create') {
    const email = String(b.email || '').trim().toLowerCase(), password = String(b.password || ''), emp = Number(b.employee_id);
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 120) return json({ ok: false, message: 'Revisa el correo.' });
    if (password.length < 8 || password.length > 72) return json({ ok: false, message: 'La contraseña debe tener entre 8 y 72 caracteres.' });
    const { data: e } = await db.from('employees').select('id').eq('id', emp).maybeSingle();
    if (!e) return json({ ok: false, message: 'No se encontró al empleado.' });
    const { data: dup } = await db.from('staff').select('user_id').eq('employee_id', emp).maybeSingle();
    if (dup) return json({ ok: false, message: 'Este empleado ya tiene acceso.' });
    const { data: created, error } = await db.auth.admin.createUser({ email, password, email_confirm: true, user_metadata: { role: 'vendedor' } });
    if (error || !created?.user) {
      const m = String(error?.message || '');
      return json({ ok: false, message: /registered|exists/i.test(m) ? 'Ese correo ya tiene una cuenta. Usa otro correo.' : 'No se pudo crear la cuenta.' });
    }
    const { error: e2 } = await db.from('staff').insert({ user_id: created.user.id, employee_id: emp, email, active: true });
    if (e2) { await db.auth.admin.deleteUser(created.user.id); return json({ ok: false, message: 'No se pudo guardar el acceso.' }); }
    return json({ ok: true });
  }
  if (b.action === 'set_active') {
    const s = await staffRow(b.user_id); if (!s) return json({ ok: false, message: 'Cuenta no encontrada.' });
    await db.from('staff').update({ active: !!b.active }).eq('user_id', s.user_id);
    return json({ ok: true });
  }
  if (b.action === 'set_password') {
    const s = await staffRow(b.user_id); if (!s) return json({ ok: false, message: 'Cuenta no encontrada.' });
    const pw = String(b.password || '');
    if (pw.length < 8 || pw.length > 72) return json({ ok: false, message: 'La contraseña debe tener entre 8 y 72 caracteres.' });
    const { error } = await db.auth.admin.updateUserById(s.user_id, { password: pw });
    return json(error ? { ok: false, message: 'No se pudo cambiar la contraseña.' } : { ok: true });
  }
  if (b.action === 'delete') {
    const s = await staffRow(b.user_id); if (!s) return json({ ok: false, message: 'Cuenta no encontrada.' });
    const { error } = await db.auth.admin.deleteUser(s.user_id);
    return json(error ? { ok: false, message: 'No se pudo quitar el acceso.' } : { ok: true });
  }
  return json({ ok: false, message: 'Acción no válida' }, 400);
}
