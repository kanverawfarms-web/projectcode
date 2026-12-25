-- ==========================================================
-- Kanveraw Farms – emails to customers (welcome mail and the monthly bill)
-- Run in Supabase → SQL Editor AFTER 2026-12-customer-app.sql. Safe to run again.
--
-- How it works
-- * The emails are sent by the Edge Function "send-emails" (supabase/functions/send-emails)
--   through Resend. The Resend key lives only in the Edge Function's secrets.
-- * Welcome mail: when a customer gets an email address (sign-up in the app, or the admin
--   adds one), the database asks the function to send it. Sent once per customer.
-- * Monthly bill: on the 2nd of every month at 7 AM India time the database asks the
--   function to send last month's bill (details in the mail + the PDF) to every customer
--   with an email. It runs again on the 3rd, 4th and 5th to catch any that could not be
--   sent (each bill is sent only once).
-- * Only the database can start the function: it sends a secret the function checks.
-- ==========================================================

create extension if not exists pg_net;
create extension if not exists pg_cron;
create extension if not exists pgcrypto;

alter table public.customers add column if not exists welcome_sent_at timestamptz;

-- 1) Settings (private: no app user or admin login can read the secret)
create table if not exists public.email_settings (
  id            int primary key default 1 check (id = 1),
  function_url  text not null,
  hook_secret   text not null default encode(extensions.gen_random_bytes(24), 'hex'),
  enabled       boolean not null default true
);
insert into public.email_settings (id, function_url)
values (1, 'https://vexfilwtjylluamjzpwo.supabase.co/functions/v1/send-emails')
on conflict (id) do nothing;
-- Only needed if "Verify JWT" stays ON for the function: put the project's legacy anon key here
-- (Settings → API Keys → Legacy API keys → anon public). Leave empty when Verify JWT is OFF.
alter table public.email_settings add column if not exists auth_key text;
alter table public.email_settings enable row level security;
revoke all on public.email_settings from public, anon, authenticated;
grant select on public.email_settings to service_role;

-- 2) What was sent (the admin can read it; each bill once per customer and month)
create table if not exists public.email_log (
  id           bigint generated always as identity primary key,
  customer_id  uuid references public.customers(id) on delete cascade,
  kind         text not null check (kind in ('welcome', 'bill')),
  period       date not null default '2000-01-01',   -- the bill's month (1st day); 2000-01-01 for welcome
  status       text not null check (status in ('sent', 'failed')),
  email        text,
  resend_id    text,
  error        text,
  created_at   timestamptz not null default now()
);
create unique index if not exists email_log_once on public.email_log (customer_id, kind, period) where status = 'sent';
create index if not exists email_log_created_idx on public.email_log (created_at desc);
alter table public.email_log enable row level security;
revoke all on public.email_log from public, anon;
grant select on public.email_log to authenticated;
grant select, insert on public.email_log to service_role;
drop policy if exists "admins read email_log" on public.email_log;
create policy "admins read email_log" on public.email_log for select to authenticated using ((select public.is_admin()));

-- 3) Ask the Edge Function to send (runs in the background through pg_net)
create or replace function public.email_call(p_body jsonb) returns bigint
language plpgsql security definer set search_path = '' as $$
declare s public.email_settings; rid bigint;
begin
  select * into s from public.email_settings where id = 1;
  if not found or not s.enabled then return null; end if;
  select net.http_post(
    url := s.function_url,
    body := p_body,
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-hook-secret', s.hook_secret)
               || case when s.auth_key is not null then jsonb_build_object('Authorization', 'Bearer ' || s.auth_key, 'apikey', s.auth_key) else '{}'::jsonb end,
    timeout_milliseconds := 120000
  ) into rid;
  return rid;
end $$;

-- Send now, by hand (SQL Editor, or an admin):
--   select public.email_send_now('welcome', '<customer id>');
--   select public.email_send_now('bill', '<customer id>');           -- last month's bill to one customer
--   select public.email_send_now('bill');                            -- last month's bills to everyone (not sent yet)
--   select public.email_send_now('bill', '<customer id>', '2026-11-01'); -- a given month, sent again
create or replace function public.email_send_now(p_kind text, p_cid uuid default null, p_month date default null) returns bigint
language plpgsql security definer set search_path = '' as $$
begin
  if not (public.is_admin() or session_user in ('postgres', 'supabase_admin')) then
    raise exception 'Admins only' using errcode = '42501';
  end if;
  if p_kind = 'welcome' then
    if p_cid is null then raise exception 'Give the customer id'; end if;
    return public.email_call(jsonb_build_object('type', 'welcome', 'customer_id', p_cid, 'force', true));
  elsif p_kind = 'bill' then
    return public.email_call(jsonb_build_object('type', 'monthly', 'customer_id', p_cid, 'month', p_month, 'force', p_month is not null or p_cid is not null));
  end if;
  raise exception 'Kind must be welcome or bill';
end $$;

-- 4) Welcome mail when a customer first has an email address
create or replace function public.on_customer_email() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.email is not null and new.welcome_sent_at is null
     and (tg_op = 'INSERT' or old.email is null or lower(old.email) <> lower(new.email)) then
    perform public.email_call(jsonb_build_object('type', 'welcome', 'customer_id', new.id));
  end if;
  return new;
end $$;
drop trigger if exists customers_email on public.customers;
create trigger customers_email after insert or update of email on public.customers
  for each row execute function public.on_customer_email();

-- 5) Data for the mails (only the Edge Function, with the service key, can read these)
-- One customer's bill for a period: milk day by day, app orders, payments, balance before and after
create or replace function public.email_bill(cid uuid, p_from date, p_to date) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare c public.customers; before numeric; s public.app_settings;
begin
  select * into c from public.customers where id = cid;
  if not found then return null; end if;
  select * into s from public.app_settings where id = 1;
  select coalesce((select sum((d.half_qty * 0.5 + d.one_qty) * public.rate_on(cid, d.delivery_date)) from public.deliveries d where d.customer_id = cid and d.delivery_date < p_from), 0)
       - coalesce((select sum(amount) from public.payments where customer_id = cid and pay_date < p_from), 0)
    into before;
  return jsonb_build_object(
    'customer', jsonb_build_object('id', c.id, 'name', c.name, 'phone', c.phone, 'email', c.email, 'location', c.location, 'address', c.address, 'branch', c.branch),
    'from', p_from, 'to', p_to,
    'before', round(before, 2),
    'days', coalesce((select jsonb_agg(jsonb_build_object('date', d.delivery_date, 'half', d.half_qty, 'one', d.one_qty, 'rate', public.rate_on(cid, d.delivery_date)) order by d.delivery_date)
                        from public.deliveries d where d.customer_id = cid and d.delivery_date between p_from and p_to and d.half_qty + d.one_qty > 0), '[]'::jsonb),
    'orders', coalesce((select jsonb_agg(jsonb_build_object('date', o.deliver_on, 'half', o.half_qty, 'one', o.one_qty, 'status', o.status) order by o.deliver_on, o.id)
                          from public.orders o where o.customer_id = cid and o.deliver_on between p_from and p_to), '[]'::jsonb),
    'payments', coalesce((select jsonb_agg(jsonb_build_object('date', pay_date, 'mode', mode, 'amount', amount) order by pay_date, id)
                            from public.payments where customer_id = cid and pay_date between p_from and p_to), '[]'::jsonb),
    'upi_id', s.upi_id, 'support_phone', coalesce(s.support_phone, '9010304242')
  );
end $$;

-- Who gets last month's bill: customers with an email who had milk or payments then, or owe money
create or replace function public.email_bill_customers(p_from date, p_to date) returns setof uuid
language sql stable security definer set search_path = '' as $$
  select c.id from public.customers c
  where c.email is not null
    and (exists (select 1 from public.deliveries d where d.customer_id = c.id and d.delivery_date between p_from and p_to and d.half_qty + d.one_qty > 0)
      or exists (select 1 from public.payments p where p.customer_id = c.id and p.pay_date between p_from and p_to)
      or coalesce((select sum((d.half_qty * 0.5 + d.one_qty) * public.rate_on(c.id, d.delivery_date)) from public.deliveries d where d.customer_id = c.id and d.delivery_date <= p_to), 0)
       - coalesce((select sum(amount) from public.payments where customer_id = c.id and pay_date <= p_to), 0) > 0.009)
  order by c.name;
$$;

create or replace function public.email_welcome_data(cid uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('id', c.id, 'name', c.name, 'phone', c.phone, 'email', c.email, 'location', c.location, 'address', c.address,
           'branch', c.branch, 'approved', c.approved, 'welcome_sent_at', c.welcome_sent_at, 'in_app', c.user_id is not null,
           'rate', public.rate_on(c.id, public.ist_today()),
           'upi_id', s.upi_id, 'support_phone', coalesce(s.support_phone, '9010304242'))
  from public.customers c left join public.app_settings s on s.id = 1 where c.id = cid;
$$;

create or replace function public.email_mark(cid uuid, p_kind text, p_period date, p_status text, p_email text, p_resend_id text, p_error text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.email_log (customer_id, kind, period, status, email, resend_id, error)
  values (cid, p_kind, coalesce(p_period, '2000-01-01'), p_status, p_email, p_resend_id, left(p_error, 500))
  on conflict do nothing;
  if p_kind = 'welcome' and p_status = 'sent' then update public.customers set welcome_sent_at = now() where id = cid; end if;
end $$;

-- the bills already sent for a month (so a re-run sends only the missing ones)
create or replace function public.email_sent(p_kind text, p_period date) returns setof uuid
language sql stable security definer set search_path = '' as $$
  select customer_id from public.email_log where kind = p_kind and period = coalesce(p_period, '2000-01-01') and status = 'sent';
$$;

do $$
declare f text;
begin
  foreach f in array array['email_call(jsonb)', 'email_send_now(text,uuid,date)', 'on_customer_email()', 'email_bill(uuid,date,date)', 'email_bill_customers(date,date)',
                           'email_welcome_data(uuid)', 'email_mark(uuid,text,date,text,text,text,text)', 'email_sent(text,date)'] loop
    execute 'revoke all on function public.' || f || ' from public, anon, authenticated';
  end loop;
  foreach f in array array['email_bill(uuid,date,date)', 'email_bill_customers(date,date)', 'email_welcome_data(uuid)', 'email_mark(uuid,text,date,text,text,text,text)', 'email_sent(text,date)'] loop
    execute 'grant execute on function public.' || f || ' to service_role';
  end loop;
  execute 'grant execute on function public.email_send_now(text,uuid,date) to authenticated';
end $$;

-- 6) The monthly bills: 2nd–5th of each month, 01:30 UTC = 7:00 AM India time
do $$
begin
  if exists (select 1 from cron.job where jobname = 'kanveraw-monthly-bills') then
    perform cron.unschedule('kanveraw-monthly-bills');
  end if;
  perform cron.schedule('kanveraw-monthly-bills', '30 1 2-5 * *', 'select public.email_call(''{"type":"monthly"}''::jsonb)');
end $$;

-- ==========================================================
-- AFTER RUNNING THIS FILE (see README "Emails")
-- 1) Resend → Domains → add kanverawfarms.com and add the DNS records it shows in Cloudflare.
-- 2) Supabase → Edge Functions → Deploy a new function → name it send-emails, paste
--    supabase/functions/send-emails/index.ts, and turn OFF "Verify JWT" (the function checks its own secret).
-- 3) Supabase → Edge Functions → Secrets: add RESEND_API_KEY (your Resend key).
--    Optional: EMAIL_FROM, e.g. Kanveraw Farms <hello@kanverawfarms.com>
-- 4) Try it: select public.email_send_now('bill', '<a customer id with your own email>');
--    Then: select status, email, error from public.email_log order by id desc limit 5;
-- ==========================================================
