-- ==========================================================
-- Kanveraw Farms – Admin dashboard database (Supabase / Postgres)
-- Run this once in: Supabase Dashboard → SQL Editor → New query
-- ==========================================================

-- 1) Customers: added with name, phone and location. The phone number (digits only)
--    is the unique customer ID. Email/address are optional legacy fields.
create table if not exists public.customers (
  id          uuid primary key default gen_random_uuid(),
  email       text check (email ~* '^[^\s@]+@[^\s@]+\.[^\s@]+$'),
  name        text not null,
  phone       text not null,
  address     text,
  location    text,
  created_at  timestamptz not null default now()
);
create unique index if not exists customers_email_unique on public.customers (lower(email));
create unique index if not exists customers_phone_unique on public.customers (phone);
create index if not exists customers_name_idx on public.customers (lower(name));

-- 2) Daily milk entries: number of ½ L and 1 L packets per customer per day
create table if not exists public.deliveries (
  id             bigint generated always as identity primary key,
  customer_id    uuid not null references public.customers(id) on delete cascade,
  delivery_date  date not null,
  half_qty       int  not null default 0 check (half_qty between 0 and 99),
  one_qty        int  not null default 0 check (one_qty  between 0 and 99),
  updated_at     timestamptz not null default now(),
  unique (customer_id, delivery_date)
);
create index if not exists deliveries_date_idx on public.deliveries (delivery_date);

-- 3) Universal milk price with history.
--    Each day is billed at the latest price whose effective_from <= that day,
--    so changing the price never changes bills for earlier days.
create table if not exists public.milk_prices (
  effective_from   date primary key,
  price_per_litre  numeric(10,2) not null check (price_per_litre > 0)
);
insert into public.milk_prices (effective_from, price_per_litre)
values (date_trunc('year', now())::date, 70)
on conflict do nothing;

-- 4) Admins: only users listed here can read or change data
create table if not exists public.admins (
  user_id uuid primary key references auth.users(id) on delete cascade
);

create or replace function public.is_admin()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from public.admins where user_id = (select auth.uid()));
$$;

-- Table privileges for signed-in users (newer Supabase projects grant none by default).
-- RLS below still limits every row to admins; anonymous visitors get no access at all.
grant usage on schema public to authenticated;
grant select, insert, update, delete on public.customers, public.deliveries, public.milk_prices to authenticated;
grant select on public.admins to authenticated;
grant usage, select on all sequences in schema public to authenticated;
grant execute on function public.is_admin() to authenticated;
revoke all on public.customers, public.deliveries, public.milk_prices, public.admins from anon;

-- 5) Row Level Security: no public access; signed-in admins only
alter table public.customers   enable row level security;
alter table public.deliveries  enable row level security;
alter table public.milk_prices enable row level security;
alter table public.admins      enable row level security;

drop policy if exists "admins manage customers" on public.customers;
create policy "admins manage customers" on public.customers
  for all to authenticated using ((select public.is_admin())) with check ((select public.is_admin()));

drop policy if exists "admins manage deliveries" on public.deliveries;
create policy "admins manage deliveries" on public.deliveries
  for all to authenticated using ((select public.is_admin())) with check ((select public.is_admin()));

drop policy if exists "admins manage prices" on public.milk_prices;
create policy "admins manage prices" on public.milk_prices
  for all to authenticated using ((select public.is_admin())) with check ((select public.is_admin()));

drop policy if exists "admins read admins" on public.admins;
create policy "admins read admins" on public.admins
  for select to authenticated using ((select public.is_admin()));

-- ==========================================================
-- AFTER RUNNING THIS FILE
-- a) Authentication → Users → "Add user": create the admin's email + password.
-- b) Authentication → Sign In / Providers: turn OFF "Allow new users to sign up".
-- c) Make that user an admin (replace the email):
--      insert into public.admins (user_id)
--      select id from auth.users where email = 'admin@kanverawfarms.com';
-- d) Project Settings → API: copy the Project URL and the publishable/anon key
--    into SUPABASE_URL and SUPABASE_ANON_KEY at the top of assets/js/admin.js.
-- ==========================================================
