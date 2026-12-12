
-- 18. Moneda: soles o dólares en comprobantes, cotizaciones y compras (aplicado 12/12/2026)
alter table public.invoices  add column if not exists currency text not null default 'PEN' check (currency in ('PEN','USD'));
alter table public.quotes    add column if not exists currency text not null default 'PEN' check (currency in ('PEN','USD'));
alter table public.purchases add column if not exists currency text not null default 'PEN' check (currency in ('PEN','USD'));
