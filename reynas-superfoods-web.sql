-- ============================================================
-- Reyna's Superfoods: base de datos completa (Supabase / Postgres)
-- Proyecto Supabase: cauphvgvqtcvmcsvbyry
-- Este archivo junta todo en orden: tablas, seguridad (RLS),
-- fotos, ajustes, textos editables y el catálogo inicial.
-- Ya está aplicado en la base de datos; sirve como respaldo o
-- para recrear el proyecto desde cero (SQL Editor > Run).
-- ============================================================

-- ------------------------------------------------------------
-- 1. init
-- ------------------------------------------------------------
-- Reyna's Superfoods: catálogo, packs, pedidos y administradores
-- Lectura pública solo de lo activo; escritura solo para administradores.
-- Los pedidos los puede crear cualquiera (vienen de la web), pero solo los lee el admin.

create table public.admins (
  user_id uuid primary key references auth.users (id) on delete cascade,
  created_at timestamptz not null default now()
);

create or replace function public.is_admin()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from public.admins a where a.user_id = (select auth.uid()));
$$;

create table public.products (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(name) between 2 and 120),
  category text not null check (category in ('har', 'gel', 'con', 'ext', 'fru', 'sec')),
  price numeric(10, 2) check (price is null or price >= 0),
  unit text check (unit is null or char_length(unit) <= 40),
  image_url text,
  active boolean not null default true,
  sort integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index products_category_sort_idx on public.products (category, sort);

create table public.packs (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(name) between 2 and 120),
  description text,
  price numeric(10, 2) check (price is null or price >= 0),
  active boolean not null default true,
  sort integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.pack_items (
  pack_id uuid not null references public.packs (id) on delete cascade,
  product_id uuid not null references public.products (id) on delete cascade,
  qty integer not null default 1 check (qty > 0),
  primary key (pack_id, product_id)
);
create index pack_items_product_idx on public.pack_items (product_id);

create table public.orders (
  id bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  customer_name text check (customer_name is null or char_length(customer_name) <= 120),
  customer_city text check (customer_city is null or char_length(customer_city) <= 120),
  items jsonb not null check (jsonb_typeof(items) = 'array' and jsonb_array_length(items) between 1 and 100),
  status text not null default 'nuevo' check (status in ('nuevo', 'pagado', 'facturado', 'anulado')),
  invoice_series text,
  invoice_number text,
  invoice_pdf_url text,
  invoiced_at timestamptz
);
create index orders_created_idx on public.orders (created_at desc);

create or replace function public.touch_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;
create trigger products_touch before update on public.products for each row execute function public.touch_updated_at();
create trigger packs_touch before update on public.packs for each row execute function public.touch_updated_at();

alter table public.admins enable row level security;
alter table public.products enable row level security;
alter table public.packs enable row level security;
alter table public.pack_items enable row level security;
alter table public.orders enable row level security;

-- admins: cada admin puede ver su propia fila (para saber si es admin)
create policy "admins_self_select" on public.admins for select to authenticated
  using (user_id = (select auth.uid()));

-- products
create policy "products_public_read" on public.products for select to anon, authenticated
  using (active or (select public.is_admin()));
create policy "products_admin_insert" on public.products for insert to authenticated
  with check ((select public.is_admin()));
create policy "products_admin_update" on public.products for update to authenticated
  using ((select public.is_admin())) with check ((select public.is_admin()));
create policy "products_admin_delete" on public.products for delete to authenticated
  using ((select public.is_admin()));

-- packs
create policy "packs_public_read" on public.packs for select to anon, authenticated
  using (active or (select public.is_admin()));
create policy "packs_admin_insert" on public.packs for insert to authenticated
  with check ((select public.is_admin()));
create policy "packs_admin_update" on public.packs for update to authenticated
  using ((select public.is_admin())) with check ((select public.is_admin()));
create policy "packs_admin_delete" on public.packs for delete to authenticated
  using ((select public.is_admin()));

-- pack_items
create policy "pack_items_public_read" on public.pack_items for select to anon, authenticated
  using (true);
create policy "pack_items_admin_insert" on public.pack_items for insert to authenticated
  with check ((select public.is_admin()));
create policy "pack_items_admin_update" on public.pack_items for update to authenticated
  using ((select public.is_admin())) with check ((select public.is_admin()));
create policy "pack_items_admin_delete" on public.pack_items for delete to authenticated
  using ((select public.is_admin()));

-- orders: la web solo puede crear pedidos nuevos, sin datos de boleta
-- (sin INSERT público: los pedidos se guardan con public.create_order, sección 10)
create policy "orders_admin_read" on public.orders for select to authenticated
  using ((select public.is_admin()));
create policy "orders_admin_update" on public.orders for update to authenticated
  using ((select public.is_admin())) with check ((select public.is_admin()));
create policy "orders_admin_delete" on public.orders for delete to authenticated
  using ((select public.is_admin()));

-- permisos de tabla (RLS decide qué filas)
grant select on public.products, public.packs, public.pack_items to anon, authenticated;
grant insert, update, delete on public.products, public.packs, public.pack_items to authenticated;
-- (los visitantes no tienen INSERT directo en orders)
grant select, update, delete on public.orders to authenticated;
grant select on public.admins to authenticated;
revoke execute on function public.is_admin() from public;
grant execute on function public.is_admin() to anon, authenticated;

-- ------------------------------------------------------------
-- 2. move is admin private
-- ------------------------------------------------------------
-- La función is_admin() no debe ser llamable desde la API pública: se mueve a un esquema privado.
create schema if not exists private;
revoke all on schema private from public;
grant usage on schema private to anon, authenticated;
alter function public.is_admin() set schema private;
revoke execute on function private.is_admin() from public;
grant execute on function private.is_admin() to anon, authenticated;

-- ------------------------------------------------------------
-- 3. settings and product photos
-- ------------------------------------------------------------
-- Ajustes de la tienda (por ahora: mostrar u ocultar precios) y fotos de productos en Storage.
create table public.settings (
  key text primary key check (key ~ '^[a-z_]{2,40}$'),
  value jsonb not null,
  updated_at timestamptz not null default now()
);
alter table public.settings enable row level security;
create policy "settings_public_read" on public.settings for select to anon, authenticated using (true);
create policy "settings_admin_insert" on public.settings for insert to authenticated with check ((select private.is_admin()));
create policy "settings_admin_update" on public.settings for update to authenticated using ((select private.is_admin())) with check ((select private.is_admin()));
grant select on public.settings to anon, authenticated;
grant insert, update on public.settings to authenticated;
insert into public.settings (key, value) values ('show_prices', 'false'::jsonb);

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('productos', 'productos', true, 3145728, array['image/webp', 'image/jpeg', 'image/png'])
on conflict (id) do nothing;

create policy "productos_admin_insert" on storage.objects for insert to authenticated
  with check (bucket_id = 'productos' and (select private.is_admin()));
create policy "productos_admin_update" on storage.objects for update to authenticated
  using (bucket_id = 'productos' and (select private.is_admin())) with check (bucket_id = 'productos' and (select private.is_admin()));
create policy "productos_admin_delete" on storage.objects for delete to authenticated
  using (bucket_id = 'productos' and (select private.is_admin()));

update public.products set unit = 'Tambor de 25 kg' where category = 'ext';
update public.products set unit = 'Saco' where category in ('har', 'gel');

-- ------------------------------------------------------------
-- 4. align catalog v9
-- ------------------------------------------------------------
-- Se alinea la base de datos al catálogo del PDF (diseño claro v9):
-- categorías libres, descripción, packs como categoría "Packs y combos" y nota en los pedidos.
drop table if exists public.pack_items;
drop table if exists public.packs;
alter table public.products drop constraint if exists products_category_check;
alter table public.products add constraint products_category_check check (char_length(category) between 2 and 60);
alter table public.products add column if not exists description text check (description is null or char_length(description) <= 600);
alter table public.products add column if not exists is_example boolean not null default false;
alter table public.orders add column if not exists customer_note text check (customer_note is null or char_length(customer_note) <= 600);
delete from public.products;

-- ------------------------------------------------------------
-- 5. site texts and price per product
-- ------------------------------------------------------------
-- Textos editables de la página y precio visible por producto
create table if not exists public.site_texts (
  key text primary key check (key ~ '^[a-z0-9_.]{2,60}$'),
  value text not null check (char_length(value) <= 2000),
  updated_at timestamptz not null default now()
);
alter table public.site_texts enable row level security;
grant select on public.site_texts to anon, authenticated;
grant insert, update, delete on public.site_texts to authenticated;
create policy site_texts_public_read on public.site_texts for select to anon, authenticated using (true);
create policy site_texts_admin_insert on public.site_texts for insert to authenticated with check ((select private.is_admin()));
create policy site_texts_admin_update on public.site_texts for update to authenticated using ((select private.is_admin())) with check ((select private.is_admin()));
create policy site_texts_admin_delete on public.site_texts for delete to authenticated using ((select private.is_admin()));
create trigger site_texts_touch before update on public.site_texts for each row execute function public.touch_updated_at();

alter table public.products add column if not exists show_price boolean not null default true;

-- ------------------------------------------------------------
-- 6. Catálogo inicial (79 productos y 4 packs de ejemplo)
-- ------------------------------------------------------------
-- Catálogo del PDF (diseño v9). image_url guarda la clave de la foto en assets/products/ o una URL de Supabase Storage.
insert into public.products (name, category, image_url, description, is_example, sort) values
('Maca negra gelatinizada','Superalimentos andinos','feat_maca',null,false,0),
('Maca negra','Superalimentos andinos','h_maca_negra',null,false,1),
('Maca roja','Superalimentos andinos','h_maca_roja',null,false,2),
('Maca amarilla','Superalimentos andinos','h_maca_amarilla',null,false,3),
('Maca comercial','Superalimentos andinos','h_maca_comercial',null,false,4),
('Lúcuma','Superalimentos andinos','h_lucuma',null,false,5),
('Maíz morado','Superalimentos andinos','h_maiz_morado',null,false,6),
('Camu camu','Superalimentos andinos','h_camu_camu',null,false,7),
('Cacao','Superalimentos andinos','h_cacao',null,false,8),
('Quinua','Superalimentos andinos','h_quinua',null,false,9),
('Quinua negra','Superalimentos andinos','h_quinua_negra',null,false,10),
('Kiwicha','Superalimentos andinos','h_kiwicha',null,false,11),
('Cañihua','Superalimentos andinos','h_canihua',null,false,12),
('Tarwi desamargado','Superalimentos andinos','h_tarwi_desamargado',null,false,13),
('Aguaje','Superalimentos andinos','h_aguaje',null,false,14),
('Huanarpo','Superalimentos andinos','h_huanarpo',null,false,15),
('Mashua amarilla','Superalimentos andinos','h_mashua_amarilla',null,false,16),
('Espirulina','Superalimentos andinos','h_espirulina',null,false,17),
('Algas','Superalimentos andinos','h_algas',null,false,18),
('Sauco','Superalimentos andinos','h_sauco',null,false,19),
('Noni','Superalimentos andinos','h_noni',null,false,20),
('Algarrobo','Superalimentos andinos','h_algarrobo',null,false,21),
('Avena','Granos, semillas y menestras','h_avena',null,false,22),
('Linaza','Granos, semillas y menestras','h_linaza',null,false,23),
('Chía','Granos, semillas y menestras','h_chia',null,false,24),
('7 semillas','Granos, semillas y menestras','h_7_semillas',null,false,25),
('Almendras','Granos, semillas y menestras','h_almendras',null,false,26),
('Maní granulado','Granos, semillas y menestras','h_mani_granulado',null,false,27),
('Arroz','Granos, semillas y menestras','h_arroz',null,false,28),
('Soja','Granos, semillas y menestras','h_soja',null,false,29),
('Habas','Granos, semillas y menestras','h_habas',null,false,30),
('Habas tostadas','Granos, semillas y menestras','h_habas_tostadas',null,false,31),
('Cebada','Granos, semillas y menestras','h_cebada',null,false,32),
('Maíz amarillo','Granos, semillas y menestras','h_maiz_amarillo',null,false,33),
('Arveja','Granos, semillas y menestras','h_arveja',null,false,34),
('Garbanzo','Granos, semillas y menestras','h_garbanzo',null,false,35),
('Fenogreco','Granos, semillas y menestras','h_fenogreco',null,false,36),
('Plátano','Raíces, frutas y verduras','h_platano',null,false,37),
('Camote','Raíces, frutas y verduras','h_camote',null,false,38),
('Yuca','Raíces, frutas y verduras','h_yuca',null,false,39),
('Zanahoria','Raíces, frutas y verduras','h_zanahoria',null,false,40),
('Beterraga','Raíces, frutas y verduras','h_beterraga',null,false,41),
('Arracacha','Raíces, frutas y verduras','h_arracacha',null,false,42),
('Kion','Raíces, frutas y verduras','h_kion',null,false,43),
('Cúrcuma','Raíces, frutas y verduras','h_curcuma',null,false,44),
('Cebolla','Raíces, frutas y verduras','h_cebolla',null,false,45),
('Ajos','Raíces, frutas y verduras','h_ajos',null,false,46),
('Higo','Raíces, frutas y verduras','h_higo',null,false,47),
('Mango','Raíces, frutas y verduras','h_mango',null,false,48),
('Alcachofa','Raíces, frutas y verduras','h_alcachofa',null,false,49),
('Acelga','Raíces, frutas y verduras','h_acelga',null,false,50),
('Nopal','Raíces, frutas y verduras','h_nopal',null,false,51),
('Té verde','Hierbas e infusiones','h_te_verde',null,false,52),
('Té negro','Hierbas e infusiones','h_te_negro',null,false,53),
('Té rojo','Hierbas e infusiones','h_te_rojo',null,false,54),
('Stevia','Hierbas e infusiones','h_stevia',null,false,55),
('Cedrón','Hierbas e infusiones','h_cedron',null,false,56),
('Muña','Hierbas e infusiones','h_muna',null,false,57),
('Toronjil','Hierbas e infusiones','h_toronjil',null,false,58),
('Orégano','Hierbas e infusiones','h_oregano',null,false,59),
('Romero','Hierbas e infusiones','h_romero',null,false,60),
('Tomillo','Hierbas e infusiones','h_tomillo',null,false,61),
('Clavo de olor','Hierbas e infusiones','h_clavo_de_olor',null,false,62),
('Achiote','Hierbas e infusiones','h_achiote',null,false,63),
('Sen','Hierbas e infusiones','h_sen',null,false,64),
('Pasuchaca','Hierbas e infusiones','h_pasuchaca',null,false,65),
('Alfalfa','Hierbas e infusiones','h_alfalfa',null,false,66),
('Paico','Hierbas e infusiones','h_paico',null,false,67),
('Eucalipto','Hierbas e infusiones','h_eucalipto',null,false,68),
('Chancapiedra','Hierbas e infusiones','h_chancapiedra',null,false,69),
('Camu camu','Extractos en polvo','x_camu_camu',null,false,70),
('Arándano rojo','Extractos en polvo','x_arandano_rojo',null,false,71),
('Arándano azul','Extractos en polvo','x_arandano_azul',null,false,72),
('Maracuyá','Extractos en polvo','x_maracuya',null,false,73),
('Fresa','Extractos en polvo','x_fresa',null,false,74),
('Uva','Extractos en polvo','x_uva',null,false,75),
('Granada','Extractos en polvo','x_granada',null,false,76),
('Açaí','Extractos en polvo','x_acai',null,false,77),
('Pitahaya','Extractos en polvo','x_pitahaya',null,false,78),
('Pack Energía andina','Packs y combos','p_energia','Maca negra, maca roja, maca amarilla y cacao. Para batidos y desayunos con energía.',true,79),
('Pack Desayuno andino','Packs y combos','p_desayuno','Quinua, kiwicha, cañihua y avena. Para papillas, panqueques y bowls.',true,80),
('Combo Antioxidante','Packs y combos','p_antioxidante','Extractos en polvo de camu camu, arándano azul, açaí y maracuyá. Para jugos y smoothies.',true,81),
('Pack Repostería natural','Packs y combos','p_reposteria','Lúcuma, cacao, almendras y plátano. Para queques, galletas y helados.',true,82);

-- ------------------------------------------------------------
-- 7. Facturación electrónica y código de pedido
-- ------------------------------------------------------------
-- código corto del pedido (va en el mensaje de WhatsApp)
alter table public.orders add column if not exists code text check (code is null or code ~ '^R-[A-Z0-9]{4,8}$');

-- comprobantes electrónicos (boletas y facturas)
create table if not exists public.invoices (
  id bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  order_id bigint references public.orders(id) on delete set null,
  doc_type text not null check (doc_type in ('boleta','factura')),
  series text check (series is null or series ~ '^[BF][A-Z0-9]{3}$'),
  number text,
  customer_doc_type text not null default 'dni' check (customer_doc_type in ('dni','ruc','ce','ninguno')),
  customer_doc text check (customer_doc is null or char_length(customer_doc) <= 15),
  customer_name text check (customer_name is null or char_length(customer_name) <= 200),
  customer_address text check (customer_address is null or char_length(customer_address) <= 300),
  items jsonb not null default '[]'::jsonb,
  igv_type text not null default 'gravado' check (igv_type in ('gravado','exonerado')),
  subtotal numeric(12,2) not null default 0,
  igv numeric(12,2) not null default 0,
  total numeric(12,2) not null default 0,
  status text not null default 'pendiente' check (status in ('pendiente','aceptado','rechazado','anulado','error')),
  message text,
  pdf_url text, xml_url text,
  pse_response jsonb,
  issued_at timestamptz
);
create index if not exists invoices_order_idx on public.invoices(order_id);
alter table public.invoices enable row level security;
grant select, insert, update, delete on public.invoices to authenticated;
grant usage on sequence public.invoices_id_seq to authenticated;
create policy invoices_admin_all on public.invoices for all to authenticated
  using ((select private.is_admin())) with check ((select private.is_admin()));

-- ajustes de facturación (sin secretos: el token va como secreto de la Edge Function)
insert into public.settings (key, value) values
  ('billing', '{"ruc":"","razon_social":"","direccion":"","serie_boleta":"B002","serie_factura":"F002","igv_type":"gravado","ambiente":"pruebas"}'::jsonb)
on conflict (key) do nothing;

-- =========================================================
-- 8. Estadísticas del carrito (dashboard del panel)
--    Cada vez que un visitante agrega un producto al carrito se guarda
--    solo el producto y la cantidad (ningún dato del cliente).
-- =========================================================
create table if not exists public.cart_events (
  id bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  product_id text not null check (char_length(product_id) between 1 and 80),
  product_name text not null check (char_length(product_name) between 1 and 160),
  qty integer not null default 1 check (qty between 1 and 50)
);
create index if not exists cart_events_created_idx on public.cart_events (created_at desc);
alter table public.cart_events enable row level security;
grant select, delete on public.cart_events to authenticated;
-- (sin INSERT público: los visitantes registran el carrito con public.track_cart, sección 10)
create policy cart_events_admin_read on public.cart_events for select to authenticated using ((select private.is_admin()));
create policy cart_events_admin_delete on public.cart_events for delete to authenticated using ((select private.is_admin()));

-- =========================================================
-- 9. Datos de la empresa (panel → Inicio → Datos de tu empresa)
--    Se muestran en el pie de página, el Libro de Reclamaciones,
--    la política de privacidad y los términos. Lectura pública, sin secretos.
-- =========================================================
insert into public.settings (key, value) values
  ('empresa', '{"razon_social":"Reyna''s Superfoods S.A.C.","zona":"Lima y provincias"}'::jsonb)
on conflict (key) do nothing;

-- =========================================================
-- 10. Seguridad: escrituras públicas solo por funciones que validan
--     (los visitantes ya no pueden insertar directo en orders ni cart_events)
--     Nota: el asesor de Supabase avisa que anon puede ejecutar estas dos
--     funciones SECURITY DEFINER. Es intencional: los clientes no inician sesión
--     para pedir. Las funciones validan todo y limitan la cantidad por minuto.
-- =========================================================
create or replace function private.product_full_name(p public.products)
returns text language sql immutable set search_path = '' as $$
  select case
    when p.category in ('Superalimentos andinos','Granos, semillas y menestras','Raíces, frutas y verduras','Hierbas e infusiones')
      then 'Harina de ' || lower(left(p.name, 1)) || substr(p.name, 2)
    when p.category = 'Extractos en polvo' then 'Extracto en polvo de ' || lower(left(p.name, 1)) || substr(p.name, 2)
    when p.category = 'Doypacks' then p.name || ' en doypack'
    else p.name end;
$$;

create or replace function public.track_cart(p_product uuid, p_qty integer default 1)
returns void language plpgsql security definer set search_path = '' as $$
declare v public.products%rowtype;
begin
  if p_qty is null or p_qty < 1 or p_qty > 50 then return; end if;
  select * into v from public.products where id = p_product and active;
  if not found then return; end if;
  if (select count(*) from public.cart_events where created_at > now() - interval '1 minute') >= 300 then return; end if;
  insert into public.cart_events (product_id, product_name, qty) values (v.id::text, private.product_full_name(v), p_qty);
end; $$;

create or replace function public.create_order(p_code text, p_name text, p_city text, p_items jsonb)
returns void language plpgsql security definer set search_path = '' as $$
declare it jsonb; clean jsonb := '[]'::jsonb; q integer;
begin
  if p_code is null or p_code !~ '^R-[A-Z0-9]{4}$' then raise exception 'pedido_invalido'; end if;
  if char_length(coalesce(p_name, '')) > 120 or char_length(coalesce(p_city, '')) > 120 then raise exception 'pedido_invalido'; end if;
  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) not between 1 and 100 then raise exception 'pedido_invalido'; end if;
  if (select count(*) from public.orders where created_at > now() - interval '10 minutes') >= 30 then raise exception 'demasiados_pedidos'; end if;
  for it in select * from jsonb_array_elements(p_items) loop
    if jsonb_typeof(it) <> 'object' or jsonb_typeof(it->'name') <> 'string' or char_length(it->>'name') not between 1 and 160 then raise exception 'pedido_invalido'; end if;
    q := case when (it->>'qty') ~ '^\d{1,3}$' then (it->>'qty')::int else 0 end;
    if q < 1 then raise exception 'pedido_invalido'; end if;
    clean := clean || jsonb_build_array(jsonb_build_object(
      'name', it->>'name',
      'size', left(coalesce(it->>'size', ''), 40),
      'price', case when (it->>'price') ~ '^\d{1,6}(\.\d{1,2})?$' then it->>'price' else '' end,
      'qty', q));
  end loop;
  insert into public.orders (code, customer_name, customer_city, items)
  values (p_code, nullif(btrim(p_name), ''), nullif(btrim(p_city), ''), clean);
end; $$;

revoke all on function public.track_cart(uuid, integer) from public;
revoke all on function public.create_order(text, text, text, jsonb) from public;
grant execute on function public.track_cart(uuid, integer) to anon, authenticated;
grant execute on function public.create_order(text, text, text, jsonb) to anon, authenticated;
revoke all on function private.product_full_name(public.products) from public, anon, authenticated;

drop policy if exists cart_events_public_insert on public.cart_events;
drop policy if exists orders_public_insert on public.orders;
revoke insert on public.cart_events from anon, authenticated;
revoke insert on public.orders from anon, authenticated;

-- =========================================================
-- 11. Seguridad: los roles de la API no necesitan TRUNCATE, TRIGGER ni REFERENCES
-- =========================================================
revoke truncate, trigger, references on all tables in schema public from anon, authenticated;
alter default privileges in schema public revoke truncate, trigger, references on tables from anon, authenticated;
revoke all on public.admins, public.invoices, public.orders, public.cart_events from anon;

-- =========================================================
-- 12. Pedidos con unidades (kg, sacos, toneladas, tambores, doypacks, packs)
--     Reemplaza a create_order de la sección 10: acepta cantidades con decimales,
--     la unidad elegida y los kilos aproximados (para el dashboard).
-- =========================================================
create or replace function public.create_order(p_code text, p_name text, p_city text, p_items jsonb)
returns void language plpgsql security definer set search_path = '' as $$
declare it jsonb; clean jsonb := '[]'::jsonb; q numeric; k numeric;
begin
  if p_code is null or p_code !~ '^R-[A-Z0-9]{4}$' then raise exception 'pedido_invalido'; end if;
  if char_length(coalesce(p_name, '')) > 120 or char_length(coalesce(p_city, '')) > 120 then raise exception 'pedido_invalido'; end if;
  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) not between 1 and 100 then raise exception 'pedido_invalido'; end if;
  if (select count(*) from public.orders where created_at > now() - interval '10 minutes') >= 30 then raise exception 'demasiados_pedidos'; end if;
  for it in select * from jsonb_array_elements(p_items) loop
    if jsonb_typeof(it) <> 'object' or jsonb_typeof(it->'name') <> 'string' or char_length(it->>'name') not between 1 and 160 then raise exception 'pedido_invalido'; end if;
    q := case when (it->>'qty') ~ '^\d{1,5}(\.\d{1,2})?$' then (it->>'qty')::numeric else 0 end;
    if q <= 0 or q > 99999 then raise exception 'pedido_invalido'; end if;
    k := case when (it->>'kg') ~ '^\d{1,8}(\.\d{1,2})?$' then (it->>'kg')::numeric else null end;
    clean := clean || jsonb_build_array(jsonb_strip_nulls(jsonb_build_object(
      'name', it->>'name',
      'unit', nullif(left(coalesce(it->>'unit', ''), 30), ''),
      'size', nullif(left(coalesce(it->>'size', ''), 40), ''),
      'price', case when (it->>'price') ~ '^\d{1,6}(\.\d{1,2})?$' then it->>'price' else '' end,
      'qty', q,
      'kg', k)));
  end loop;
  insert into public.orders (code, customer_name, customer_city, items)
  values (p_code, nullif(btrim(p_name), ''), nullif(btrim(p_city), ''), clean);
end; $$;
revoke all on function public.create_order(text, text, text, jsonb) from public;
grant execute on function public.create_order(text, text, text, jsonb) to anon, authenticated;

-- =========================================================
-- 13. Clasificación de la clienta (noviembre 2026)
--     Categorías: Harinas naturales, Harinas gelatinizadas, Condimentos en polvo,
--     Extractos atomizados, Frutos secos y semillas, Frutas deshidratadas (+ Packs y combos).
--     Los productos que no están en su lista quedaron ocultos (active = false), no borrados.
-- =========================================================
create or replace function private.product_full_name(p public.products)
returns text language sql immutable set search_path = '' as $$
  select case
    when p.category in ('Harinas naturales','Harinas gelatinizadas') then 'Harina de ' || lower(left(p.name, 1)) || substr(p.name, 2)
    when p.category = 'Extractos atomizados' and p.name !~* 'atomizad' then 'Extracto en polvo de ' || lower(left(p.name, 1)) || substr(p.name, 2)
    else p.name end;
$$;
revoke all on function private.product_full_name(public.products) from public, anon, authenticated;

-- =========================================================
-- 14. Categoría "Otros" (proteínas, fibras y espesantes)
-- =========================================================
insert into public.products(name, category, sort, active, image_url) values
('Proteína concentrada de suero de leche 80%','Otros',601,true,'o_whey'),
('Proteína aislada de soya 90%','Otros',602,true,'o_soya'),
('Proteína de alverja 80%','Otros',603,true,'o_alverja'),
('Proteína de arroz','Otros',604,true,'o_arroz'),
('Albúmina de huevo','Otros',605,true,'o_albumina'),
('Inulina','Otros',606,true,'o_inulina'),
('Goma guar','Otros',607,true,'o_guar'),
('Colágeno hidrolizado','Otros',608,true,'o_colageno');

-- =========================================================
-- 15. Correlativos de boletas y facturas (agente Factus)
--     El agente pide la serie y el número ya asignados (p. ej. B001-00000001).
--     Solo la Edge Function (service_role) puede pedir el siguiente número.
-- =========================================================
create table if not exists private.invoice_counters (
  series text primary key check (series ~ '^[BF][A-Z0-9]{3}$'),
  last integer not null default 0 check (last >= 0)
);
create or replace function public.next_invoice_number(p_series text)
returns integer language plpgsql security definer set search_path = '' as $$
declare n integer;
begin
  if p_series is null or p_series !~ '^[BF][A-Z0-9]{3}$' then raise exception 'serie_invalida'; end if;
  insert into private.invoice_counters as c (series, last) values (p_series, 1)
  on conflict (series) do update set last = c.last + 1
  returning last into n;
  return n;
end; $$;
revoke all on function public.next_invoice_number(text) from public, anon, authenticated;
grant execute on function public.next_invoice_number(text) to service_role;

-- =========================================================
-- 16. Libro de Reclamaciones virtual (Código de Protección y Defensa del Consumidor, D.S. 011-2011-PCM)
--     Cada reclamo recibe un número correlativo (LR-2026-000001). Los visitantes solo pueden
--     registrar con public.submit_complaint (valida y limita); solo los administradores leen y responden.
-- =========================================================
create sequence if not exists private.complaint_seq;
create table if not exists public.complaints (
  id bigint generated always as identity primary key,
  code text not null unique,
  created_at timestamptz not null default now(),
  kind text not null check (kind in ('reclamo','queja')),
  name text not null check (char_length(name) between 3 and 120),
  doc_type text not null check (doc_type in ('dni','ce','pasaporte','ruc')),
  doc_number text not null check (doc_number ~ '^[A-Za-z0-9-]{6,15}$'),
  address text not null check (char_length(address) between 5 and 200),
  phone text check (phone is null or phone ~ '^[0-9+ -]{6,20}$'),
  email text check (email is null or (char_length(email) <= 120 and email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$')),
  guardian text check (guardian is null or char_length(guardian) <= 120),
  item_type text not null check (item_type in ('producto','servicio')),
  item text not null check (char_length(item) between 2 and 200),
  amount numeric(12,2) check (amount is null or amount between 0 and 9999999),
  order_code text check (order_code is null or char_length(order_code) <= 20),
  detail text not null check (char_length(detail) between 10 and 2000),
  request text not null check (char_length(request) between 5 and 1000),
  status text not null default 'pendiente' check (status in ('pendiente','respondido')),
  response text check (response is null or char_length(response) <= 3000),
  responded_at timestamptz
);
create index if not exists complaints_created_idx on public.complaints (created_at desc);
alter table public.complaints enable row level security;
grant select, update on public.complaints to authenticated;
create policy complaints_admin_read on public.complaints for select to authenticated using ((select private.is_admin()));
create policy complaints_admin_update on public.complaints for update to authenticated
  using ((select private.is_admin())) with check ((select private.is_admin()));

create or replace function public.submit_complaint(p jsonb)
returns table (code text, created_at timestamptz)
language plpgsql security definer set search_path = '' as $$
declare v_code text; v_at timestamptz; amt numeric;
begin
  if p is null or jsonb_typeof(p) <> 'object' then raise exception 'reclamo_invalido'; end if;
  if (select count(*) from public.complaints c where c.created_at > now() - interval '10 minutes') >= 20 then raise exception 'demasiados_reclamos'; end if;
  amt := nullif(regexp_replace(coalesce(p->>'amount',''), '[^0-9.]', '', 'g'), '')::numeric;
  v_code := 'LR-' || to_char(now() at time zone 'America/Lima', 'YYYY') || '-' || lpad(nextval('private.complaint_seq')::text, 6, '0');
  insert into public.complaints (code, kind, name, doc_type, doc_number, address, phone, email, guardian,
    item_type, item, amount, order_code, detail, request)
  values (v_code, p->>'kind', btrim(p->>'name'), p->>'doc_type', btrim(p->>'doc_number'), btrim(p->>'address'),
    nullif(btrim(p->>'phone'), ''), nullif(lower(btrim(p->>'email')), ''), nullif(btrim(p->>'guardian'), ''),
    p->>'item_type', btrim(p->>'item'), amt, nullif(upper(btrim(p->>'order_code')), ''), btrim(p->>'detail'), btrim(p->>'request'))
  returning complaints.created_at into v_at;
  return query select v_code, v_at;
end; $$;
revoke all on function public.submit_complaint(jsonb) from public;
grant execute on function public.submit_complaint(jsonb) to anon, authenticated;
-- =========================================================================
-- 17) GESTIÓN (tipo punto de venta): clientes, proveedores, inventario,
--     compras, cotizaciones, caja, empleados y guías de remisión.
--     Todo solo para administradores (RLS con private.is_admin()).
-- =========================================================================
alter table public.products add column if not exists stock numeric(12,2) not null default 0;
alter table public.products add column if not exists min_stock numeric(12,2);
alter table public.products add column if not exists cost numeric(12,2);

create table if not exists public.customers (
  id bigint generated always as identity primary key, created_at timestamptz not null default now(),
  doc_type text not null default 'dni' check (doc_type in ('dni','ruc','ce','ninguno')),
  doc_number text check (doc_number is null or doc_number ~ '^[A-Za-z0-9-]{6,15}$'),
  name text not null check (char_length(name) between 2 and 200),
  phone text check (phone is null or char_length(phone) <= 30), email text check (email is null or char_length(email) <= 120),
  address text check (address is null or char_length(address) <= 300), notes text check (notes is null or char_length(notes) <= 1000));

create table if not exists public.suppliers (
  id bigint generated always as identity primary key, created_at timestamptz not null default now(),
  ruc text check (ruc is null or ruc ~ '^[0-9]{8,11}$'), name text not null check (char_length(name) between 2 and 200),
  contact text check (contact is null or char_length(contact) <= 120), phone text check (phone is null or char_length(phone) <= 30),
  email text check (email is null or char_length(email) <= 120), address text check (address is null or char_length(address) <= 300),
  notes text check (notes is null or char_length(notes) <= 1000));

create table if not exists public.employees (
  id bigint generated always as identity primary key, created_at timestamptz not null default now(),
  name text not null check (char_length(name) between 2 and 120), doc_number text check (doc_number is null or char_length(doc_number) <= 15),
  phone text check (phone is null or char_length(phone) <= 30), role text not null default 'vendedor' check (char_length(role) <= 40),
  active boolean not null default true, notes text check (notes is null or char_length(notes) <= 1000));

-- movimientos de stock: el trigger actualiza products.stock
create table if not exists public.stock_moves (
  id bigint generated always as identity primary key, created_at timestamptz not null default now(),
  product_id uuid not null references public.products(id) on delete cascade,
  qty numeric(12,2) not null check (qty <> 0),
  kind text not null check (kind in ('entrada','salida','ajuste','venta','compra')),
  note text check (note is null or char_length(note) <= 300), ref text check (ref is null or char_length(ref) <= 60),
  created_by uuid default auth.uid());
create index if not exists stock_moves_product_idx on public.stock_moves (product_id, created_at desc);

create or replace function private.apply_stock_move() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  update public.products set stock = stock + new.qty where id = new.product_id;
  return new;
end; $$;
drop trigger if exists stock_moves_apply on public.stock_moves;
create trigger stock_moves_apply after insert on public.stock_moves for each row execute function private.apply_stock_move();

-- al emitirse (aceptado) una boleta/factura, sale del stock lo que tenga producto vinculado (pid)
create or replace function private.invoice_stock_out() returns trigger language plpgsql security definer set search_path = '' as $$
declare it jsonb;
begin
  if new.status = 'aceptado' and (old.status is distinct from 'aceptado') then
    for it in select * from jsonb_array_elements(coalesce(new.items, '[]'::jsonb)) loop
      if (it->>'pid') ~ '^[0-9a-f-]{36}$' and exists (select 1 from public.products p where p.id = (it->>'pid')::uuid)
         and coalesce((it->>'qty')::numeric, 0) > 0 then
        insert into public.stock_moves (product_id, qty, kind, note, ref, created_by)
        values ((it->>'pid')::uuid, -((it->>'qty')::numeric), 'venta', 'Venta', new.series || '-' || new.number, null);
      end if;
    end loop;
  end if;
  return new;
end; $$;
drop trigger if exists invoices_stock_out on public.invoices;
create trigger invoices_stock_out after update of status on public.invoices for each row execute function private.invoice_stock_out();

create table if not exists public.purchases (
  id bigint generated always as identity primary key, created_at timestamptz not null default now(),
  supplier_id bigint references public.suppliers(id) on delete set null, supplier_name text check (char_length(supplier_name) <= 200),
  doc_ref text check (doc_ref is null or char_length(doc_ref) <= 60), items jsonb not null default '[]',
  total numeric(12,2) not null default 0, notes text check (notes is null or char_length(notes) <= 1000));

create sequence if not exists private.quote_seq;
create table if not exists public.quotes (
  id bigint generated always as identity primary key, created_at timestamptz not null default now(),
  code text not null unique default ('COT-' || lpad(nextval('private.quote_seq')::text, 5, '0')),
  customer_id bigint references public.customers(id) on delete set null,
  customer_name text check (customer_name is null or char_length(customer_name) <= 200),
  customer_doc_type text check (customer_doc_type is null or customer_doc_type in ('dni','ruc','ce','ninguno')),
  customer_doc text check (customer_doc is null or char_length(customer_doc) <= 15),
  items jsonb not null default '[]', total numeric(12,2) not null default 0,
  status text not null default 'pendiente' check (status in ('pendiente','aceptada','facturada','anulada')),
  valid_until date, notes text check (notes is null or char_length(notes) <= 1000));

create table if not exists public.cash_sessions (
  id bigint generated always as identity primary key, opened_at timestamptz not null default now(),
  employee_id bigint references public.employees(id) on delete set null, employee_name text check (char_length(employee_name) <= 120),
  opening_amount numeric(12,2) not null default 0, closed_at timestamptz, closing_amount numeric(12,2),
  notes text check (notes is null or char_length(notes) <= 1000));
create table if not exists public.cash_moves (
  id bigint generated always as identity primary key, created_at timestamptz not null default now(),
  session_id bigint not null references public.cash_sessions(id) on delete cascade,
  kind text not null check (kind in ('venta','ingreso','egreso')), amount numeric(12,2) not null check (amount > 0),
  method text not null default 'efectivo' check (method in ('efectivo','yape','plin','transferencia','tarjeta','otro')),
  note text check (note is null or char_length(note) <= 300));

create sequence if not exists private.guide_seq;
create table if not exists public.dispatch_guides (
  id bigint generated always as identity primary key, created_at timestamptz not null default now(),
  code text not null unique default ('GR-' || lpad(nextval('private.guide_seq')::text, 5, '0')),
  date date not null default (now() at time zone 'America/Lima')::date,
  customer_name text check (customer_name is null or char_length(customer_name) <= 200),
  customer_doc text check (customer_doc is null or char_length(customer_doc) <= 15),
  origin text check (origin is null or char_length(origin) <= 300), destination text check (destination is null or char_length(destination) <= 300),
  carrier text check (carrier is null or char_length(carrier) <= 200), plate text check (plate is null or char_length(plate) <= 20),
  driver text check (driver is null or char_length(driver) <= 120), reason text check (reason is null or char_length(reason) <= 120),
  items jsonb not null default '[]', status text not null default 'borrador' check (status in ('borrador','emitida','anulada')),
  notes text check (notes is null or char_length(notes) <= 1000));

do $$ declare t text; begin
  foreach t in array array['customers','suppliers','employees','stock_moves','purchases','quotes','cash_sessions','cash_moves','dispatch_guides'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists %I on public.%I', t || '_admin', t);
    execute format('create policy %I on public.%I for all to authenticated using ((select private.is_admin())) with check ((select private.is_admin()))', t || '_admin', t);
    execute format('grant select, insert, update, delete on public.%I to authenticated', t);
  end loop;
end $$;
grant usage on sequence private.quote_seq, private.guide_seq to authenticated;

-- 18. Moneda: soles o dólares en comprobantes, cotizaciones y compras (aplicado 12/12/2026)
alter table public.invoices  add column if not exists currency text not null default 'PEN' check (currency in ('PEN','USD'));
alter table public.quotes    add column if not exists currency text not null default 'PEN' check (currency in ('PEN','USD'));
alter table public.purchases add column if not exists currency text not null default 'PEN' check (currency in ('PEN','USD'));

-- 19. Cotizaciones completas (aplicado 12/12/2026)
alter table public.quotes
  add column if not exists payment_type text not null default 'contado' check (payment_type in ('contado','credito')),
  add column if not exists valid_days int check (valid_days between 0 and 365),
  add column if not exists with_igv boolean not null default true,
  add column if not exists discount numeric(12,2) not null default 0 check (discount >= 0),
  add column if not exists subtotal numeric(12,2),
  add column if not exists igv numeric(12,2),
  add column if not exists contact jsonb not null default '{}'::jsonb;
-- Datos privados del PDF (cuentas bancarias, contacto, vendedor). Solo administradores; NO va en settings (que es público).
create table if not exists public.quote_settings (id int primary key default 1 check (id = 1), value jsonb not null default '{}'::jsonb, updated_at timestamptz not null default now());
alter table public.quote_settings enable row level security;
drop policy if exists quote_settings_admin on public.quote_settings;
create policy quote_settings_admin on public.quote_settings for all to authenticated using ((select private.is_admin())) with check ((select private.is_admin()));
grant select, insert, update on public.quote_settings to authenticated;
revoke all on public.quote_settings from anon;

-- 20. Gestión fase 2 (aplicado 12/12/2026): dirección de entrega, guía completa, gastos, sucursales,
--     empleados con documentos (bucket privado "empleados") y usuarios vendedores (tabla staff + Edge Function gestionar-usuarios).
--     El SQL completo se aplicó desde Supabase como migración "gestion_fase2". Resumen:
--     invoices.delivery_address · dispatch_guides(+customer_doc_type, related_doc, gross_weight, weight_unit, transport_mode,
--     carrier_ruc, carrier_mtc, driver_doc, driver_license, delivery_date, origin_ubigeo, destination_ubigeo)
--     employees(+address, email, documents) · tablas expenses, branches, staff (RLS solo admin)
--     private.is_staff(), private.staff_employee() · políticas *_staff para caja (solo la suya), cotizaciones, clientes (ver/crear),
--     su propio empleado y quote_settings (solo leer) · bucket "empleados" privado (solo admin, 10 MB, PDF/JPG/PNG/WebP).

-- 21. Factura como en SUNAT (aplicado 12/12/2026)
alter table public.invoices drop constraint if exists invoices_igv_type_check;
alter table public.invoices add constraint invoices_igv_type_check check (igv_type in ('gravado','exonerado','inafecto','mixto'));
alter table public.invoices add column if not exists extra jsonb not null default '{}'::jsonb; -- pago (contado/crédito, cuotas), detracción, observaciones, doc. relacionado

-- 22. Nota de crédito (aplicado 15/12/2026)
alter table public.invoices drop constraint if exists invoices_doc_type_check;
alter table public.invoices add constraint invoices_doc_type_check check (doc_type in ('boleta','factura','nota_credito'));
alter table public.stock_moves drop constraint if exists stock_moves_kind_check;
alter table public.stock_moves add constraint stock_moves_kind_check check (kind in ('entrada','salida','ajuste','venta','compra','devolucion'));
-- private.invoice_stock_out(): la venta baja el stock; la nota de crédito por anulación o devolución (motivos 01, 02, 06, 07) lo devuelve.
-- Índices de claves foráneas de Gestión (cash_moves, cash_sessions, purchases, quotes, staff).

-- =====================================================================
-- 23. Correcciones de Reyna (15/12): nombre "Harina de …", precio de venta,
--     productos solo de inventario y permisos del vendedor en Inventario
-- =====================================================================
alter table public.products add column if not exists doc_name text, add column if not exists sale_price numeric check (sale_price is null or sale_price >= 0);
alter table public.products add column if not exists doc_unit text check (doc_unit is null or doc_unit ~ '^[A-Z0-9]{2,3}$');
update public.products set doc_name = 'Harina de ' || lower(name) where doc_name is null and category in ('Harinas naturales','Harinas gelatinizadas') and name !~* '^harina';
update public.products set doc_name = 'Extracto en polvo de ' || lower(left(name,1)) || substr(name,2) where doc_name is null and category='Extractos atomizados' and name !~* 'atomizad';
update public.products set doc_unit = 'KGM' where doc_unit is null and category in ('Harinas naturales','Harinas gelatinizadas','Extractos atomizados');
create policy products_staff_read on public.products for select to authenticated using ((select private.is_staff()));
create policy products_staff_insert on public.products for insert to authenticated with check ((select private.is_staff()) and active = false);
create policy products_staff_update on public.products for update to authenticated using ((select private.is_staff())) with check ((select private.is_staff()));
create policy stock_moves_staff_read on public.stock_moves for select to authenticated using ((select private.is_staff()));
create policy stock_moves_staff_insert on public.stock_moves for insert to authenticated with check ((select private.is_staff()) and kind in ('entrada','salida','ajuste'));
-- (trigger private.guard_staff_product: el vendedor no cambia lo que se ve en la tienda web)

-- 24. Vendedor solo con Inventario y Cotizaciones (pedido de Reyna 15/12): ya no usa la Caja
drop policy if exists cash_moves_staff on public.cash_moves;
drop policy if exists cash_sessions_staff on public.cash_sessions;

-- 25. Guía de remisión electrónica (GRE remitente, tipo 09) con Factus
alter table public.dispatch_guides
  add column if not exists series text check (series is null or series ~ '^T[A-Z0-9]{3}$'),
  add column if not exists number text, add column if not exists message text, add column if not exists pse_response jsonb,
  add column if not exists issued_at timestamptz, add column if not exists pdf_url text,
  add column if not exists driver_lastname text check (driver_lastname is null or char_length(driver_lastname) <= 120),
  add column if not exists packages numeric check (packages is null or packages >= 0),
  add column if not exists m1l boolean not null default false,
  add column if not exists dest_establishment text check (dest_establishment is null or dest_establishment ~ '^[0-9]{4}$');
create unique index if not exists dispatch_guides_series_number on public.dispatch_guides (series, number) where number is not null;
alter table public.dispatch_guides drop constraint if exists dispatch_guides_status_check;
alter table public.dispatch_guides add constraint dispatch_guides_status_check check (status = any (array['borrador','pendiente','emitida','rechazada','anulada']));
alter table public.branches add column if not exists sunat_code text check (sunat_code is null or sunat_code ~ '^[0-9]{4}$');
-- next_invoice_number acepta series ^[BFT][A-Z0-9]{3}$

-- 26. Órdenes de compra a proveedores
create sequence if not exists private.po_seq;
grant usage on sequence private.po_seq to authenticated;
create table if not exists public.purchase_orders (
  id bigint generated always as identity primary key, created_at timestamptz not null default now(),
  code text not null unique default ('OC-' || lpad(nextval('private.po_seq')::text, 5, '0')),
  date date not null default ((now() at time zone 'America/Lima')::date),
  supplier_id bigint references public.suppliers(id) on delete set null, supplier_name text, supplier_ruc text, supplier_address text, supplier_contact text,
  items jsonb not null default '[]'::jsonb, with_igv boolean not null default true,
  subtotal numeric not null default 0, igv numeric not null default 0, total numeric not null default 0,
  currency text not null default 'PEN' check (currency in ('PEN','USD')),
  payment_type text not null default 'contado' check (payment_type in ('contado','credito')), credit_days integer,
  delivery_date date, delivery_place text, notes text,
  status text not null default 'pendiente' check (status in ('pendiente','enviada','recibida','anulada')),
  purchase_id bigint references public.purchases(id) on delete set null);
alter table public.purchase_orders enable row level security;
create policy purchase_orders_admin on public.purchase_orders for all to authenticated using ((select private.is_admin())) with check ((select private.is_admin()));

-- 27. Comprobantes y guías con número (aplicado 16/12/2026): no se borran ni cambian de número;
--     un comprobante aceptado por SUNAT no cambia sus importes ni vuelve atrás (solo puede pasar a anulado).
create or replace function private.guard_invoice() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'DELETE' then
    if old.number is not null then
      raise exception 'Este comprobante ya tiene número (%-%) y no se puede borrar. Si dio error, tócalo en “Emitir ahora” para reintentar con el mismo número.', old.series, old.number;
    end if;
    return old;
  end if;
  if old.number is not null and (new.number is distinct from old.number or new.series is distinct from old.series) then
    raise exception 'El número de un comprobante (%-%) no se puede cambiar.', old.series, old.number;
  end if;
  if old.status = 'aceptado' then
    if new.status not in ('aceptado', 'anulado') then
      raise exception 'Un comprobante aceptado por SUNAT solo puede pasar a anulado.';
    end if;
    if new.items is distinct from old.items or new.total is distinct from old.total or new.subtotal is distinct from old.subtotal
       or new.igv is distinct from old.igv or new.currency is distinct from old.currency or new.doc_type is distinct from old.doc_type
       or new.customer_doc is distinct from old.customer_doc or new.customer_doc_type is distinct from old.customer_doc_type
       or new.customer_name is distinct from old.customer_name then
      raise exception 'Un comprobante aceptado por SUNAT no se puede modificar. Para corregirlo usa una nota de crédito.';
    end if;
  end if;
  return new;
end $$;
drop trigger if exists invoices_guard on public.invoices;
create trigger invoices_guard before update or delete on public.invoices for each row execute function private.guard_invoice();

create or replace function private.guard_guide() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'DELETE' then
    if old.number is not null then
      raise exception 'Esta guía ya tiene número (%-%) y no se puede borrar.', old.series, old.number;
    end if;
    return old;
  end if;
  if old.number is not null and (new.number is distinct from old.number or new.series is distinct from old.series) then
    raise exception 'El número de una guía (%-%) no se puede cambiar.', old.series, old.number;
  end if;
  return new;
end $$;
drop trigger if exists dispatch_guides_guard on public.dispatch_guides;
create trigger dispatch_guides_guard before update or delete on public.dispatch_guides for each row execute function private.guard_guide();
revoke all on function private.guard_invoice() from public, anon, authenticated;
revoke all on function private.guard_guide() from public, anon, authenticated;

-- 28. Compras en un solo paso, stock solo con historial, clientes sin duplicados y vendedor sin borrar cotizaciones (aplicado 16/12/2026)
-- (a) Sube el stock y guarda el costo de las líneas con producto del inventario
create or replace function private.purchase_stock(p_items jsonb, p_currency text, p_note text, p_ref text, p_igv_included boolean)
returns void language plpgsql security invoker set search_path = '' as $$
declare it jsonb; q numeric; pr numeric;
begin
  for it in select * from jsonb_array_elements(coalesce(p_items, '[]'::jsonb)) loop
    continue when coalesce(it->>'pid', '') !~ '^[0-9a-f-]{36}$';
    continue when not exists (select 1 from public.products p where p.id = (it->>'pid')::uuid);
    q := nullif(it->>'qty', '')::numeric;
    continue when q is null or q <= 0;
    insert into public.stock_moves (product_id, qty, kind, note, ref)
    values ((it->>'pid')::uuid, q, 'compra', left(nullif(p_note, ''), 300), left(nullif(p_ref, ''), 60));
    pr := nullif(it->>'price', '')::numeric;
    if p_currency = 'PEN' and pr > 0 then
      update public.products set cost = case when p_igv_included then round(pr / 1.18, 2) else round(pr, 2) end where id = (it->>'pid')::uuid;
    end if;
  end loop;
end $$;

-- (b) "Registrar compra" (Compras y gastos): compra + stock + costo, todo o nada
create or replace function public.register_purchase(p jsonb)
returns bigint language plpgsql security invoker set search_path = '' as $$
declare pid bigint; cur text := coalesce(nullif(p->>'currency', ''), 'PEN');
begin
  if not private.is_admin() then raise exception 'Solo la administradora puede registrar compras.'; end if;
  if jsonb_typeof(p->'items') is distinct from 'array' or jsonb_array_length(p->'items') = 0 then raise exception 'Agrega al menos un producto.'; end if;
  insert into public.purchases (supplier_id, supplier_name, doc_ref, items, total, currency, notes)
  values (nullif(p->>'supplier_id', '')::bigint, nullif(p->>'supplier_name', ''), left(nullif(btrim(coalesce(p->>'doc_ref', '')), ''), 60),
          p->'items', coalesce(nullif(p->>'total', '')::numeric, 0), cur, nullif(p->>'notes', ''))
  returning id into pid;
  perform private.purchase_stock(p->'items', cur, coalesce(nullif(p->>'note', ''), 'Compra'), nullif(btrim(coalesce(p->>'doc_ref', '')), ''), false);
  return pid;
end $$;

-- (c) "Recibir mercadería": compra + stock + costo + OC recibida, todo junto; una segunda vez se rechaza
create or replace function public.receive_purchase_order(p_id bigint, p_ref text default null)
returns bigint language plpgsql security invoker set search_path = '' as $$
declare po public.purchase_orders%rowtype; pid bigint; ref text := left(nullif(btrim(coalesce(p_ref, '')), ''), 60);
begin
  if not private.is_admin() then raise exception 'Solo la administradora puede recibir mercadería.'; end if;
  select * into po from public.purchase_orders where id = p_id for update;
  if not found then raise exception 'No se encontró la orden de compra.'; end if;
  if po.status not in ('pendiente', 'enviada') then raise exception 'La orden % ya está %: no se puede recibir otra vez.', po.code, po.status; end if;
  insert into public.purchases (supplier_id, supplier_name, doc_ref, items, total, currency, notes)
  values (po.supplier_id, po.supplier_name, coalesce(ref, po.code), po.items, po.total, po.currency, 'Orden de compra ' || po.code)
  returning id into pid;
  perform private.purchase_stock(po.items, po.currency, btrim('Orden ' || po.code || ' · ' || coalesce(po.supplier_name, '')), coalesce(ref, po.code), not po.with_igv);
  update public.purchase_orders set status = 'recibida', purchase_id = pid where id = p_id;
  return pid;
end $$;
revoke all on function private.purchase_stock(jsonb, text, text, text, boolean) from public, anon;
revoke all on function public.register_purchase(jsonb) from public, anon;
revoke all on function public.receive_purchase_order(bigint, text) from public, anon;
grant execute on function private.purchase_stock(jsonb, text, text, text, boolean) to authenticated;
grant execute on function public.register_purchase(jsonb) to authenticated;
grant execute on function public.receive_purchase_order(bigint, text) to authenticated;

-- (d) El stock solo cambia con stock_moves (entradas, salidas, ajustes, compras, ventas) para que siempre haya historial
create or replace function private.guard_product_stock() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.stock is distinct from old.stock and pg_trigger_depth() < 2 and auth.uid() is not null then
    raise exception 'El stock solo cambia con una entrada, salida o ajuste en Inventario (así queda el historial).';
  end if;
  return new;
end $$;
drop trigger if exists products_guard_stock on public.products;
create trigger products_guard_stock before update on public.products for each row execute function private.guard_product_stock();
revoke all on function private.guard_product_stock() from public, anon, authenticated;

-- (e) El vendedor ve, crea y edita cotizaciones, pero no las borra (en el panel solo se anulan)
drop policy if exists quotes_staff on public.quotes;
create policy quotes_staff_read on public.quotes for select to authenticated using ((select private.is_staff()));
create policy quotes_staff_insert on public.quotes for insert to authenticated with check ((select private.is_staff()));
create policy quotes_staff_update on public.quotes for update to authenticated using ((select private.is_staff())) with check ((select private.is_staff()));

-- (f) Un cliente por documento: el panel lo guarda solo al facturar, cotizar o hacer una guía
alter table public.customers add constraint customers_doc_number_key unique (doc_number);

-- 29. Guía como en SUNAT (aplicado 16/12/2026): datos del proveedor (motivos 02 Compra y 07 Recojo de bienes transformados),
--     RUC del punto de partida y ubigeo guardado en Clientes. Con motivo 02, 04 o 07 el destinatario es el mismo remitente.
alter table public.dispatch_guides
  add column if not exists supplier_doc_type text check (supplier_doc_type is null or supplier_doc_type in ('ruc', 'dni', 'ce')),
  add column if not exists supplier_doc text check (supplier_doc is null or supplier_doc ~ '^[A-Za-z0-9-]{6,15}$'),
  add column if not exists supplier_name text check (supplier_name is null or char_length(supplier_name) <= 200),
  add column if not exists origin_ruc text check (origin_ruc is null or origin_ruc ~ '^[0-9]{11}$');
alter table public.customers
  add column if not exists ubigeo text check (ubigeo is null or ubigeo ~ '^[0-9]{6}$');

-- 30. Contadores de guías y notas de crédito (aplicado 17/12/2026): la serie de guías (T…) no cabía en la tabla (solo aceptaba B/F)
--     y la nota de crédito necesita su propio correlativo aunque use la misma serie que la factura o boleta
--     (como en el ejemplo de Factus: NC F001-00000024). Se guarda con la clave '07-' || serie.
alter table private.invoice_counters drop constraint if exists invoice_counters_series_check;
alter table private.invoice_counters add constraint invoice_counters_series_check check (series ~ '^(07-)?[BFT][A-Z0-9]{3}$');

create or replace function public.next_nc_number(p_series text) returns integer
language plpgsql security definer set search_path = '' as $$
declare n integer;
begin
  if p_series is null or p_series !~ '^[BF][A-Z0-9]{3}$' then raise exception 'serie_invalida'; end if;
  insert into private.invoice_counters as c (series, last) values ('07-' || p_series, 1)
  on conflict (series) do update set last = c.last + 1
  returning last into n;
  return n;
end $$;
revoke all on function public.next_nc_number(text) from public, anon, authenticated;
grant execute on function public.next_nc_number(text) to service_role;

-- 31. Fichas técnicas de producto terminado y certificados de calidad (COA) (aplicado 18/12/2026). Solo administradores.
--     El contenido (características, envase, almacenamiento, tablas del certificado) va en "data" para poder crecer sin migraciones.
create table public.tech_sheets (
  id bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  code text not null check (length(btrim(code)) between 3 and 40),
  product_name text not null check (length(btrim(product_name)) between 2 and 200),
  product_id uuid references public.products(id) on delete set null,
  version text not null default '01' check (length(version) <= 10),
  revision text not null default '00' check (length(revision) <= 10),
  approved_on date,
  data jsonb not null default '{}'::jsonb check (jsonb_typeof(data) = 'object' and pg_column_size(data) < 60000),
  active boolean not null default true
);
create unique index tech_sheets_code_key on public.tech_sheets (upper(btrim(code)));
create index tech_sheets_product_idx on public.tech_sheets (product_id);

create table public.quality_certs (
  id bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  code text not null check (length(btrim(code)) between 3 and 40),
  date date not null default ((now() at time zone 'America/Lima'))::date,
  sheet_id bigint references public.tech_sheets(id) on delete set null,
  product_name text not null check (length(btrim(product_name)) between 2 and 200),
  lot text check (length(lot) <= 60),
  data jsonb not null default '{}'::jsonb check (jsonb_typeof(data) = 'object' and pg_column_size(data) < 60000),
  status text not null default 'emitido' check (status in ('emitido', 'anulado'))
);
create unique index quality_certs_code_key on public.quality_certs (upper(btrim(code)));
create index quality_certs_sheet_idx on public.quality_certs (sheet_id);

alter table public.tech_sheets enable row level security;
alter table public.quality_certs enable row level security;
create policy tech_sheets_admin on public.tech_sheets for all to authenticated
  using ((select private.is_admin())) with check ((select private.is_admin()));
create policy quality_certs_admin on public.quality_certs for all to authenticated
  using ((select private.is_admin())) with check ((select private.is_admin()));
revoke all on public.tech_sheets, public.quality_certs from anon;
grant select, insert, update, delete on public.tech_sheets, public.quality_certs to authenticated;

-- 32. Estado en SUNAT de cada comprobante y guía (aplicado 18/12/2026), leído de las notificaciones del agente Factus
--     (GET /notificaciones, documento de integración 3.1.2). Cada aviso se guarda antes de dar el acuse (DELETE).
alter table public.invoices
  add column sunat_status text check (sunat_status in ('en_factus', 'observado', 'aceptado', 'rechazado', 'anulado')),
  add column sunat_message text check (length(sunat_message) <= 1000),
  add column sunat_cdr text check (length(sunat_cdr) <= 100),
  add column sunat_at timestamptz;
alter table public.dispatch_guides
  add column sunat_status text check (sunat_status in ('en_factus', 'observado', 'aceptado', 'rechazado', 'anulado')),
  add column sunat_message text check (length(sunat_message) <= 1000),
  add column sunat_cdr text check (length(sunat_cdr) <= 100),
  add column sunat_at timestamptz;

create table public.factus_notifications (
  id bigint generated always as identity primary key,
  received_at timestamptz not null default now(),
  batch text not null default '',
  nid text not null default '',
  tipo text,
  comprobante text,
  status text,
  codigo text,
  descripcion text,
  cdr text,
  event_time text,
  applied_to text,
  raw jsonb
);
create unique index factus_notifications_batch_nid on public.factus_notifications (batch, nid);
create index factus_notifications_comprobante on public.factus_notifications (comprobante);
alter table public.factus_notifications enable row level security;
create policy factus_notifications_admin_read on public.factus_notifications for select to authenticated using ((select private.is_admin()));
revoke all on public.factus_notifications from anon;
revoke insert, update, delete on public.factus_notifications from authenticated;
grant select on public.factus_notifications to authenticated;

-- 33. Firma virtual del certificado de calidad y permisos del vendedor (aplicado 18/12/2026, pedido de Reyna):
--     fichas técnicas, certificados, guías de remisión y órdenes de compra. El vendedor no borra; recibir mercadería
--     (compra y costo) sigue siendo solo de la administradora. La firma la cambia solo la administradora.
create table public.quality_settings (
  id int primary key default 1 check (id = 1),
  value jsonb not null default '{}'::jsonb check (jsonb_typeof(value) = 'object' and pg_column_size(value) < 400000),
  updated_at timestamptz not null default now()
);
alter table public.quality_settings enable row level security;
create policy quality_settings_admin on public.quality_settings for all to authenticated using ((select private.is_admin())) with check ((select private.is_admin()));
create policy quality_settings_staff_read on public.quality_settings for select to authenticated using ((select private.is_staff()));
revoke all on public.quality_settings from anon;
grant select, insert, update, delete on public.quality_settings to authenticated;

create policy tech_sheets_staff_read on public.tech_sheets for select to authenticated using ((select private.is_staff()));
create policy tech_sheets_staff_insert on public.tech_sheets for insert to authenticated with check ((select private.is_staff()));
create policy tech_sheets_staff_update on public.tech_sheets for update to authenticated using ((select private.is_staff())) with check ((select private.is_staff()));
create policy quality_certs_staff_read on public.quality_certs for select to authenticated using ((select private.is_staff()));
create policy quality_certs_staff_insert on public.quality_certs for insert to authenticated with check ((select private.is_staff()));
create policy quality_certs_staff_update on public.quality_certs for update to authenticated using ((select private.is_staff())) with check ((select private.is_staff()));
create policy dispatch_guides_staff_read on public.dispatch_guides for select to authenticated using ((select private.is_staff()));
create policy dispatch_guides_staff_insert on public.dispatch_guides for insert to authenticated with check ((select private.is_staff()));
create policy dispatch_guides_staff_update on public.dispatch_guides for update to authenticated using ((select private.is_staff())) with check ((select private.is_staff()));
create policy purchase_orders_staff_read on public.purchase_orders for select to authenticated using ((select private.is_staff()));
create policy purchase_orders_staff_insert on public.purchase_orders for insert to authenticated with check ((select private.is_staff()) and status in ('pendiente', 'enviada', 'anulada'));
create policy purchase_orders_staff_update on public.purchase_orders for update to authenticated using ((select private.is_staff()) and status in ('pendiente', 'enviada'))
  with check ((select private.is_staff()) and status in ('pendiente', 'enviada', 'anulada'));
create policy suppliers_staff_read on public.suppliers for select to authenticated using ((select private.is_staff()));
create policy suppliers_staff_insert on public.suppliers for insert to authenticated with check ((select private.is_staff()));
create policy branches_staff_read on public.branches for select to authenticated using ((select private.is_staff()));

-- 34. Cada cotización guarda quién la hizo (aplicado 18/12/2026). El vendedor ve y edita solo las suyas; la administradora ve todas.
--     Las que ya existían son de la administradora: quedan sin autor y el vendedor no las ve.
alter table public.quotes add column created_by uuid default auth.uid() references auth.users(id) on delete set null;
create index quotes_created_by_idx on public.quotes (created_by);
drop policy if exists quotes_staff_read on public.quotes;
drop policy if exists quotes_staff_insert on public.quotes;
drop policy if exists quotes_staff_update on public.quotes;
create policy quotes_staff_read on public.quotes for select to authenticated
  using ((select private.is_staff()) and created_by = (select auth.uid()));
create policy quotes_staff_insert on public.quotes for insert to authenticated
  with check ((select private.is_staff()) and created_by = (select auth.uid()));
create policy quotes_staff_update on public.quotes for update to authenticated
  using ((select private.is_staff()) and created_by = (select auth.uid()))
  with check ((select private.is_staff()) and created_by = (select auth.uid()));

-- 35. Cotización con "el precio ya incluye el IGV" (aplicado 18/12/2026, pedido de Reyna): el total queda como se cotizó
--     y el IGV se desglosa adentro (en el PDF los precios salen sin IGV).
alter table public.quotes add column igv_included boolean not null default false;

-- =====================================================================
-- 36) Permisos de la función emitir-comprobante (service_role) — 18/12/2026
--     Sin esto no podía guardar los avisos de SUNAT del agente ni emitir guías.
-- =====================================================================
grant select, update on public.dispatch_guides to service_role;
grant select, insert, update on public.factus_notifications to service_role;

-- =====================================================================
-- 37) Factura de exportación (18/12/2026, con los ejemplos de Factus F501-12420)
--     ítems con afectación 40 (igv_type 'exportacion') y cliente del extranjero (SUNAT tipo 0)
-- =====================================================================
alter table public.invoices drop constraint invoices_igv_type_check;
alter table public.invoices add constraint invoices_igv_type_check check (igv_type = any (array['gravado','exonerado','inafecto','mixto','exportacion']));
alter table public.invoices drop constraint invoices_customer_doc_type_check;
alter table public.invoices add constraint invoices_customer_doc_type_check check (customer_doc_type = any (array['dni','ruc','ce','ninguno','extranjero']));

-- =====================================================================
-- 38) Compras y ventas del mes (18/12/2026, pedido de Reyna: su "balance" de Excel).
--     Facturas recibidas y ventas hechas fuera del panel; las emitidas desde el panel se suman solas. Solo administradores.
-- =====================================================================
create table public.tax_ledger (
  id bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  created_by uuid default auth.uid(),
  kind text not null check (kind in ('compra', 'venta')),
  date date not null default ((now() at time zone 'America/Lima'))::date,
  doc text check (doc is null or length(doc) <= 40),
  party text check (party is null or length(party) <= 200),
  ruc text check (ruc is null or ruc ~ '^[A-Za-z0-9-]{1,15}$'),
  base numeric(14,2) not null default 0 check (abs(base) < 1e11),
  igv numeric(14,2) not null default 0 check (abs(igv) < 1e11),
  total numeric(14,2) not null default 0 check (abs(total) < 1e11),
  no_igv boolean not null default false,
  notes text check (notes is null or length(notes) <= 500)
);
create index tax_ledger_date_idx on public.tax_ledger (date);
alter table public.tax_ledger enable row level security;
create policy tax_ledger_admin on public.tax_ledger for all to authenticated
  using ((select private.is_admin())) with check ((select private.is_admin()));
grant select, insert, update, delete on public.tax_ledger to authenticated;
