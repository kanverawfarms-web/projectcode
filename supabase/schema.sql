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
  branch      text not null default 'padmashali' check (branch in ('padmashali', 'asrao')), -- milk outlet
  created_at  timestamptz not null default now()
);
create unique index if not exists customers_email_unique on public.customers (lower(email));
create unique index if not exists customers_branch_phone_unique on public.customers (branch, phone) where phone !~ '^0*$'; -- zeros = placeholder, may repeat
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
-- 6) Outlet sales and inventory
-- ==========================================================
-- 6.1) Paid sales: milk sold for cash / UPI at an outlet (no customer details)
create table if not exists public.cash_sales (
  id          bigint generated always as identity primary key,
  branch      text not null check (branch in ('padmashali', 'asrao')),
  sale_date   date not null,
  half_qty    int  not null default 0 check (half_qty between 0 and 999),
  one_qty     int  not null default 0 check (one_qty  between 0 and 999),
  mode        text not null default 'cash' check (mode in ('cash', 'upi')),
  amount      numeric(10,2) not null check (amount >= 0),
  note        text,
  created_at  timestamptz not null default now(),
  check (half_qty + one_qty > 0)
);
create index if not exists cash_sales_branch_date_idx on public.cash_sales (branch, sale_date);

-- 6.2) Payments received from credit customers
create table if not exists public.payments (
  id           bigint generated always as identity primary key,
  branch       text not null check (branch in ('padmashali', 'asrao')),
  customer_id  uuid not null references public.customers(id) on delete cascade,
  pay_date     date not null,
  amount       numeric(10,2) not null check (amount > 0),
  mode         text not null default 'cash' check (mode in ('cash', 'upi')),
  note         text,
  created_at   timestamptz not null default now()
);
create index if not exists payments_branch_date_idx on public.payments (branch, pay_date);
create index if not exists payments_customer_idx on public.payments (customer_id);

-- 6.3) Inventory: curd (or other items) bought from outside vendors
create table if not exists public.inventory_purchases (
  id              bigint generated always as identity primary key,
  purchase_date   date not null,
  item            text not null default 'Curd',
  vendor          text,
  quantity        numeric(10,2) not null check (quantity > 0),
  unit            text not null default 'kg' check (unit in ('kg', 'litre', 'packet', 'box')),
  price_per_unit  numeric(10,2) not null check (price_per_unit >= 0),
  total           numeric(12,2) generated always as (round(quantity * price_per_unit, 2)) stored,
  note            text,
  created_at      timestamptz not null default now()
);
create index if not exists inventory_purchases_date_idx on public.inventory_purchases (purchase_date);

-- 6.4) Balance per customer: credit milk (at each day's price) minus payments, all time
create or replace view public.customer_balances
with (security_invoker = true) as
select
  c.id as customer_id,
  coalesce(cr.credit_total, 0)::numeric(12,2) as credit_total,
  coalesce(pa.paid_total, 0)::numeric(12,2)   as paid_total
from public.customers c
left join (
  select d.customer_id,
         sum((d.half_qty * 0.5 + d.one_qty) * coalesce(
           (select p.price_per_litre from public.milk_prices p where p.effective_from <= d.delivery_date order by p.effective_from desc limit 1),
           (select p.price_per_litre from public.milk_prices p order by p.effective_from asc limit 1),
           0)) as credit_total
  from public.deliveries d
  group by d.customer_id
) cr on cr.customer_id = c.id
left join (
  select customer_id, sum(amount) as paid_total from public.payments group by customer_id
) pa on pa.customer_id = c.id;

-- 6.5) Access: signed-in admins only
grant select, insert, update, delete on public.cash_sales, public.payments, public.inventory_purchases to authenticated;
grant select on public.customer_balances to authenticated;
grant usage, select on all sequences in schema public to authenticated;
revoke all on public.cash_sales, public.payments, public.inventory_purchases, public.customer_balances from anon;

alter table public.cash_sales          enable row level security;
alter table public.payments            enable row level security;
alter table public.inventory_purchases enable row level security;

drop policy if exists "admins manage cash sales" on public.cash_sales;
create policy "admins manage cash sales" on public.cash_sales
  for all to authenticated using ((select public.is_admin())) with check ((select public.is_admin()));

drop policy if exists "admins manage payments" on public.payments;
create policy "admins manage payments" on public.payments
  for all to authenticated using ((select public.is_admin())) with check ((select public.is_admin()));

drop policy if exists "admins manage inventory" on public.inventory_purchases;
create policy "admins manage inventory" on public.inventory_purchases
  for all to authenticated using ((select public.is_admin())) with check ((select public.is_admin()));

-- ==========================================================
-- 7) Customer rate groups (each customer's milk rate, with dated changes)
-- ==========================================================
-- 7.1) Rate groups. Group 1 = "Standard" (the default for everyone).
create table if not exists public.rate_plans (
  id          bigint generated by default as identity primary key,
  name        text not null check (length(trim(name)) > 0),
  created_at  timestamptz not null default now()
);
create unique index if not exists rate_plans_name_unique on public.rate_plans (lower(name));
insert into public.rate_plans (id, name) values (1, 'Standard') on conflict (id) do nothing;
select setval(pg_get_serial_sequence('public.rate_plans', 'id'), greatest((select max(id) from public.rate_plans), 1));

-- 7.2) Prices now belong to a group. Existing prices -> Standard.
alter table public.milk_prices add column if not exists plan_id bigint not null default 1
  references public.rate_plans(id) on delete cascade;
do $$
begin
  -- the key was (effective_from); it becomes (plan_id, effective_from)
  if exists (
    select 1 from pg_constraint
    where conname = 'milk_prices_pkey' and conrelid = 'public.milk_prices'::regclass
      and array_length(conkey, 1) = 1
  ) then
    alter table public.milk_prices drop constraint milk_prices_pkey;
    alter table public.milk_prices add constraint milk_prices_pkey primary key (plan_id, effective_from);
  end if;
end $$;

-- 7.3) Which group each customer is on, from which date.
--    No row = Standard. Milk before a customer's first row is Standard.
create table if not exists public.customer_rates (
  customer_id     uuid   not null references public.customers(id) on delete cascade,
  effective_from  date   not null,
  plan_id         bigint not null references public.rate_plans(id),
  primary key (customer_id, effective_from)
);
create index if not exists customer_rates_plan_idx on public.customer_rates (plan_id);

-- 7.4) Balances use each customer's own rate on each day
create or replace view public.customer_balances
with (security_invoker = true) as
select
  c.id as customer_id,
  coalesce(cr.credit_total, 0)::numeric(12,2) as credit_total,
  coalesce(pa.paid_total, 0)::numeric(12,2)   as paid_total
from public.customers c
left join (
  select d.customer_id,
         sum((d.half_qty * 0.5 + d.one_qty) * coalesce(
           (select p.price_per_litre from public.milk_prices p
             where p.plan_id = pl.plan_id and p.effective_from <= d.delivery_date
             order by p.effective_from desc limit 1),
           (select p.price_per_litre from public.milk_prices p
             where p.plan_id = pl.plan_id order by p.effective_from asc limit 1),
           (select p.price_per_litre from public.milk_prices p
             where p.plan_id = 1 and p.effective_from <= d.delivery_date
             order by p.effective_from desc limit 1),
           0)) as credit_total
  from public.deliveries d
  cross join lateral (
    select coalesce(
      (select r.plan_id from public.customer_rates r
        where r.customer_id = d.customer_id and r.effective_from <= d.delivery_date
        order by r.effective_from desc limit 1),
      1) as plan_id
  ) pl
  group by d.customer_id
) cr on cr.customer_id = c.id
left join (
  select customer_id, sum(amount) as paid_total from public.payments group by customer_id
) pa on pa.customer_id = c.id;

-- 7.5) Access: signed-in admins only
grant select, insert, update, delete on public.rate_plans, public.customer_rates to authenticated;
grant usage, select on all sequences in schema public to authenticated;
revoke all on public.rate_plans, public.customer_rates from anon;

alter table public.rate_plans     enable row level security;
alter table public.customer_rates enable row level security;

drop policy if exists "admins manage rate plans" on public.rate_plans;
create policy "admins manage rate plans" on public.rate_plans
  for all to authenticated using ((select public.is_admin())) with check ((select public.is_admin()));

drop policy if exists "admins manage customer rates" on public.customer_rates;
create policy "admins manage customer rates" on public.customer_rates
  for all to authenticated using ((select public.is_admin())) with check ((select public.is_admin()));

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
