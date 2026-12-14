-- ==========================================================
-- Kanveraw Farms – locations, paid sales, payments & inventory (December 2026)
--
-- Adds:
--   • Two milk outlets: Padmashali Township and A.S. Rao Nagar
--     (each with its own customer list)
--   • Paid sales (cash / UPI, no customer details)
--   • Payments from credit customers + balance due per customer
--   • Inventory: curd (or other items) bought from vendors
--
-- Run once in: Supabase Dashboard → SQL Editor → New query → Run.
-- Safe to run more than once. Nothing is deleted: all existing
-- customers and milk entries are moved to Padmashali Township.
-- It also includes the earlier "customers-phone" update, so you do
-- not need to run that file separately.
-- ==========================================================

-- 1) Customers: email optional, phone stored as plain digits
alter table public.customers alter column email drop not null;

update public.customers
set phone = case
  when length(regexp_replace(phone, '\D', '', 'g')) = 12 and regexp_replace(phone, '\D', '', 'g') like '91%'
    then substr(regexp_replace(phone, '\D', '', 'g'), 3)
  when length(regexp_replace(phone, '\D', '', 'g')) = 11 and regexp_replace(phone, '\D', '', 'g') like '0%'
    then substr(regexp_replace(phone, '\D', '', 'g'), 2)
  else regexp_replace(phone, '\D', '', 'g')
end
where phone ~ '\D' or length(phone) > 10;

-- 2) Each customer belongs to one outlet. Existing customers -> Padmashali Township.
--    (To move one later: update public.customers set branch = 'asrao' where phone = '98xxxxxxxx';)
alter table public.customers add column if not exists branch text not null default 'padmashali';
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'customers_branch_check') then
    alter table public.customers add constraint customers_branch_check check (branch in ('padmashali', 'asrao'));
  end if;
end $$;

-- One customer per phone number within an outlet. Placeholder numbers made of
-- zeros (e.g. 0000000000, used when the real number is unknown) may repeat.
-- If this fails with "could not create unique index", two customers share a number:
--   select branch, phone, string_agg(name, ', ') from public.customers group by branch, phone having count(*) > 1;
drop index if exists public.customers_phone_unique;
drop index if exists public.customers_branch_phone_unique;
create unique index customers_branch_phone_unique on public.customers (branch, phone) where phone !~ '^0*$';
create index if not exists customers_branch_idx on public.customers (branch);

-- 3) Paid sales: milk sold for cash / UPI at an outlet (no customer details)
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

-- 4) Payments received from credit customers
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

-- 5) Inventory: curd (or other items) bought from outside vendors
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

-- 6) Balance per customer: credit milk (at each day's price) minus payments, all time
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

-- 7) Access: signed-in admins only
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

-- Ask the API to pick up the new tables straight away
notify pgrst, 'reload schema';
