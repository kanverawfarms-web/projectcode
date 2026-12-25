-- ==========================================================
-- Kanveraw Farms – Customer app (run after the other 2026-12 files)
-- Supabase Dashboard → SQL Editor → New query → paste this whole file → Run.
-- Safe to run again.
--
-- How it fits together
-- * A customer logs in to the app with their phone number + SMS code, sent by
--   Firebase Authentication. Supabase accepts the Firebase login (Authentication
--   → Third-party Auth → Firebase) and the database reads the user id and phone
--   number from the verified Firebase token. Their login is linked to their
--   customer record (customers.user_id = the Firebase user id).
-- * Firebase logins reach the database as the "anon" role with the token's
--   claims, so no Firebase Cloud Function is needed. Every customer rule below
--   checks the token through app_uid(); requests without a Firebase token get
--   nothing.
-- * deliveries stays the ONE record of milk given. The admin fills it as
--   today; the app only reads it. So admin and app always show the same.
-- * The app adds: a daily plan (daily_plans), pauses, one-time orders and
--   notifications. Customers change these only through the app_* functions
--   below, which check the cut-off time and that the record is theirs.
-- ==========================================================

-- 1) Link customers to app logins
alter table public.customers add column if not exists user_id text;
-- an earlier version linked Supabase logins (uuid); Firebase user ids are text
do $$
begin
  if (select data_type from information_schema.columns where table_schema = 'public' and table_name = 'customers' and column_name = 'user_id') = 'uuid' then
    alter table public.customers drop constraint if exists customers_user_id_fkey;
    alter table public.customers alter column user_id type text using null;
  end if;
end $$;
alter table public.customers add column if not exists approved boolean not null default true; -- false = signed up in the app, waiting for the admin
alter table public.customers add column if not exists joined_app_at timestamptz;
create index if not exists customers_user_idx on public.customers (user_id);

-- 2) App settings (one row)
create table if not exists public.app_settings (
  id           int primary key default 1 check (id = 1),
  cutoff_hour  int  not null default 21 check (cutoff_hour between 1 and 24), -- changes for tomorrow are accepted until this hour (India time)
  upi_id       text,                                                          -- shown in the app for paying bills, optional
  support_phone text not null default '9010304242'
);
insert into public.app_settings (id) values (1) on conflict (id) do nothing;

-- 3) Daily plan: the packets a customer takes every day, from a date on.
--    No row = no daily milk. 0 + 0 = plan stopped from that date.
create table if not exists public.daily_plans (
  customer_id     uuid not null references public.customers(id) on delete cascade,
  effective_from  date not null,
  half_qty        int  not null default 0 check (half_qty between 0 and 20),
  one_qty         int  not null default 0 check (one_qty between 0 and 20),
  changed_by      text not null default 'app' check (changed_by in ('app', 'admin')),
  created_at      timestamptz not null default now(),
  primary key (customer_id, effective_from)
);

-- 4) Pauses: no daily milk on these dates (one-time orders still come)
create table if not exists public.pauses (
  id           bigint generated always as identity primary key,
  customer_id  uuid not null references public.customers(id) on delete cascade,
  from_date    date not null,
  to_date      date not null,
  changed_by   text not null default 'app' check (changed_by in ('app', 'admin')),
  created_at   timestamptz not null default now(),
  check (to_date >= from_date)
);
create index if not exists pauses_customer_idx on public.pauses (customer_id, to_date);

-- 5) One-time orders: extra milk for one date
create table if not exists public.orders (
  id           bigint generated always as identity primary key,
  customer_id  uuid not null references public.customers(id) on delete cascade,
  deliver_on   date not null,
  half_qty     int  not null default 0 check (half_qty between 0 and 20),
  one_qty      int  not null default 0 check (one_qty between 0 and 20),
  note         text check (length(note) <= 200),
  status       text not null default 'placed' check (status in ('placed', 'accepted', 'delivered', 'cancelled', 'rejected')),
  reason       text check (length(reason) <= 200),
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  check (half_qty + one_qty > 0)
);
create index if not exists orders_date_idx on public.orders (deliver_on);
create index if not exists orders_customer_idx on public.orders (customer_id);
-- true once Kanveraw Farms changed the order: the customer can no longer cancel it in the app
alter table public.orders add column if not exists changed_by_admin boolean not null default false;

-- 5b) Payments the customer reports in the app ("I have paid").
--     Only the admin turns one into a real payment (Confirm); until then the bill does not change.
create table if not exists public.payment_reports (
  id           bigint generated always as identity primary key,
  customer_id  uuid not null references public.customers(id) on delete cascade,
  amount       numeric(10,2) not null check (amount > 0 and amount <= 100000),
  mode         text not null default 'upi' check (mode in ('cash', 'upi')),
  paid_on      date not null,
  reference    text check (length(reference) <= 100),
  status       text not null default 'waiting' check (status in ('waiting', 'confirmed', 'rejected', 'cancelled')),
  reason       text check (length(reason) <= 200),
  payment_id   bigint references public.payments(id) on delete set null,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);
create index if not exists payment_reports_customer_idx on public.payment_reports (customer_id, created_at desc);
create index if not exists payment_reports_status_idx on public.payment_reports (status);

-- 6) Messages to the customer, shown in the app
create table if not exists public.notifications (
  id           bigint generated always as identity primary key,
  customer_id  uuid not null references public.customers(id) on delete cascade,
  kind         text not null default 'info',
  title        text not null,
  body         text,
  created_at   timestamptz not null default now(),
  read_at      timestamptz
);
create index if not exists notifications_customer_idx on public.notifications (customer_id, created_at desc);

-- 7) What customers did in the app, shown to the admin
create table if not exists public.app_activity (
  id           bigint generated always as identity primary key,
  customer_id  uuid references public.customers(id) on delete cascade,
  kind         text not null,
  detail       text,
  created_at   timestamptz not null default now(),
  seen         boolean not null default false
);
create index if not exists app_activity_created_idx on public.app_activity (created_at desc);

-- ==========================================================
-- Helpers
-- ==========================================================
create or replace function public.ist_today() returns date
language sql stable set search_path = '' as $$
  select (now() at time zone 'Asia/Kolkata')::date;
$$;

-- first date a customer may still change: tomorrow before the cut-off hour, else the day after
create or replace function public.app_first_day() returns date
language sql stable set search_path = '' as $$
  select (now() at time zone 'Asia/Kolkata')::date
       + case when extract(hour from now() at time zone 'Asia/Kolkata') < coalesce((select cutoff_hour from public.app_settings where id = 1), 21)
              then 1 else 2 end;
$$;

-- an amount in Indian style for messages: 1,250 · 99.5
create or replace function public.amt_text(n numeric) returns text
language sql immutable set search_path = '' as $$
  select rtrim(rtrim(to_char(round(n, 2), 'FM99,99,99,990.00'), '0'), '.');
$$;

create or replace function public.qty_text(h int, o int) returns text
language sql immutable set search_path = '' as $$
  select concat_ws(' + ',
           case when h > 0 then h || ' × ½ L' end,
           case when o > 0 then o || ' × 1 L' end)
         || ' (' || rtrim(rtrim(to_char(h * 0.5 + o, 'FM990.0'), '0'), '.') || ' L)';
$$;

create or replace function public.day_text(d date) returns text
language sql immutable set search_path = '' as $$
  select to_char(d, 'FMDD Mon');
$$;

-- The signed-in app user: Firebase user id from the verified token, or null.
-- (Supabase only lets through Firebase tokens of the project added under Third-party Auth.)
create or replace function public.app_uid() returns text
language sql stable set search_path = '' as $$
  select case when (auth.jwt() ->> 'iss') like 'https://securetoken.google.com/%' then nullif(auth.jwt() ->> 'sub', '') end;
$$;
-- their phone number (last 10 digits) from the token
create or replace function public.app_phone() returns text
language sql stable set search_path = '' as $$
  select case when public.app_uid() is not null then right(regexp_replace(coalesce(auth.jwt() ->> 'phone_number', ''), '\D', '', 'g'), 10) end;
$$;

-- Admin check that also works when a Firebase user is calling: auth.uid() would fail on a
-- Firebase user id (not a uuid), so read the id from the token and only compare uuids.
create or replace function public.is_admin() returns boolean
language plpgsql stable security definer set search_path = '' as $$
declare s text := auth.jwt() ->> 'sub';
begin
  -- step by step on purpose: the uuid cast must only run on uuid-shaped ids
  if s is null or public.app_uid() is not null
     or s !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    return false;
  end if;
  return exists (select 1 from public.admins where user_id = s::uuid);
end $$;

-- customer records of the signed-in app user
create or replace function public.my_customer_ids() returns setof uuid
language sql stable security definer set search_path = '' as $$
  select id from public.customers where user_id = public.app_uid();
$$;

create or replace function public.app_check(cid uuid) returns public.customers
language plpgsql stable security definer set search_path = '' as $$
declare c public.customers;
begin
  select * into c from public.customers where id = cid and user_id = public.app_uid();
  if not found then raise exception 'Not your account' using errcode = '42501'; end if;
  return c;
end $$;

-- price per litre for a customer on a date (same rule as customer_balances)
create or replace function public.rate_on(cid uuid, d date) returns numeric
language sql stable security definer set search_path = '' as $$
  with pl as (
    select coalesce((select r.plan_id from public.customer_rates r
                      where r.customer_id = cid and r.effective_from <= d
                      order by r.effective_from desc limit 1), 1) as plan_id
  )
  select coalesce(
    (select p.price_per_litre from public.milk_prices p, pl where p.plan_id = pl.plan_id and p.effective_from <= d order by p.effective_from desc limit 1),
    (select p.price_per_litre from public.milk_prices p, pl where p.plan_id = pl.plan_id order by p.effective_from asc limit 1),
    (select p.price_per_litre from public.milk_prices p where p.plan_id = 1 and p.effective_from <= d order by p.effective_from desc limit 1),
    0);
$$;

-- what should be delivered to a customer on a date
create or replace function public.planned_on(cid uuid, d date,
  out plan_half int, out plan_one int, out paused boolean, out extra_half int, out extra_one int)
language sql stable security definer set search_path = '' as $$
  select coalesce(p.half_qty, 0), coalesce(p.one_qty, 0),
         exists (select 1 from public.pauses x where x.customer_id = cid and d between x.from_date and x.to_date),
         coalesce((select sum(o.half_qty) from public.orders o where o.customer_id = cid and o.deliver_on = d and o.status in ('placed', 'accepted', 'delivered')), 0)::int,
         coalesce((select sum(o.one_qty)  from public.orders o where o.customer_id = cid and o.deliver_on = d and o.status in ('placed', 'accepted', 'delivered')), 0)::int
  from (select 1) one
  left join lateral (select half_qty, one_qty from public.daily_plans
                      where customer_id = cid and effective_from <= d
                      order by effective_from desc limit 1) p on true;
$$;

create or replace function public.log_activity(cid uuid, k text, txt text) returns void
language sql security definer set search_path = '' as $$
  insert into public.app_activity (customer_id, kind, detail) values (cid, k, txt);
$$;

create or replace function public.notify_customer(cid uuid, k text, t text, b text) returns void
language sql security definer set search_path = '' as $$
  insert into public.notifications (customer_id, kind, title, body)
  select id, k, t, b from public.customers where id = cid and user_id is not null;
$$;

-- ==========================================================
-- Functions the customer app calls
-- ==========================================================
-- After the SMS login: link the customer record(s) with this phone number
create or replace function public.app_link_account() returns setof public.customers
language plpgsql security definer set search_path = '' as $$
declare
  uid text := public.app_uid();
  ph  text := public.app_phone();
  r   public.customers;
begin
  if uid is null then raise exception 'Please log in again' using errcode = '42501'; end if;
  if ph is null or length(ph) <> 10 or ph ~ '^0*$' then raise exception 'This login has no phone number'; end if;
  for r in
    update public.customers
       set user_id = uid, joined_app_at = coalesce(joined_app_at, now())
     where user_id is null and right(regexp_replace(phone, '\D', '', 'g'), 10) = ph
    returning *
  loop
    perform public.log_activity(r.id, 'joined', r.name || ' started using the app');
  end loop;
  return query select * from public.customers where user_id = uid order by created_at;
end $$;

-- New customer from the app (no record with this phone yet). Email is optional.
drop function if exists public.app_create_profile(text, text, text, text); -- older version without email
create or replace function public.app_create_profile(p_name text, p_branch text, p_location text, p_address text, p_email text default null) returns public.customers
language plpgsql security definer set search_path = '' as $$
declare
  uid text := public.app_uid();
  ph  text := public.app_phone();
  c   public.customers;
begin
  if uid is null then raise exception 'Please log in again' using errcode = '42501'; end if;
  if exists (select 1 from public.customers where user_id = uid) then raise exception 'Your profile already exists'; end if;
  p_name := trim(p_name); p_location := nullif(trim(p_location), ''); p_address := nullif(trim(p_address), '');
  p_email := nullif(lower(trim(p_email)), '');
  if length(p_name) < 2 or length(p_name) > 60 then raise exception 'Enter your name'; end if;
  if p_branch not in ('padmashali', 'asrao') then raise exception 'Choose your nearest outlet'; end if;
  if p_address is null or length(p_address) > 300 or length(coalesce(p_location, '')) > 80 then raise exception 'Enter your delivery address'; end if;
  if p_email is not null and (length(p_email) > 120 or p_email !~* '^[^\s@]+@[^\s@]+\.[^\s@]+$') then raise exception 'Enter a valid email, or leave it empty'; end if;
  if p_email is not null and exists (select 1 from public.customers where lower(email) = p_email) then
    raise exception 'This email is already used by another account. Use a different email or leave it empty.';
  end if;
  if ph is null or length(ph) <> 10 then raise exception 'This login has no phone number'; end if;
  insert into public.customers (name, phone, email, location, address, branch, user_id, approved, joined_app_at)
  values (p_name, ph, p_email, p_location, p_address, p_branch, uid, false, now())
  returning * into c;
  perform public.log_activity(c.id, 'signup', c.name || ' signed up in the app (' || coalesce(p_location, p_address) || ')');
  return c;
end $$;

-- p_email: null = keep the email as it is (older app versions), empty = remove it
drop function if exists public.app_update_profile(uuid, text, text, text);
create or replace function public.app_update_profile(cid uuid, p_name text, p_location text, p_address text, p_email text default null) returns public.customers
language plpgsql security definer set search_path = '' as $$
declare c public.customers := public.app_check(cid); em text := nullif(lower(trim(p_email)), '');
begin
  p_name := trim(p_name);
  if length(p_name) < 2 or length(p_name) > 60 then raise exception 'Enter your name'; end if;
  if length(coalesce(p_address, '')) > 300 or length(coalesce(p_location, '')) > 80 then raise exception 'The address is too long'; end if;
  if em is not null and (length(em) > 120 or em !~* '^[^\s@]+@[^\s@]+\.[^\s@]+$') then raise exception 'Enter a valid email, or leave it empty'; end if;
  if em is not null and exists (select 1 from public.customers where lower(email) = em and id <> cid) then
    raise exception 'This email is already used by another account. Use a different email or leave it empty.';
  end if;
  update public.customers set name = p_name, location = nullif(trim(p_location), ''), address = nullif(trim(p_address), ''),
         email = case when p_email is null then email else em end
   where id = cid returning * into c;
  perform public.log_activity(cid, 'profile', c.name || ' updated their profile');
  return c;
end $$;

-- Set the daily plan from a date (replaces any later planned change)
create or replace function public.app_set_plan(cid uuid, p_half int, p_one int, p_from date) returns void
language plpgsql security definer set search_path = '' as $$
declare c public.customers := public.app_check(cid);
begin
  if not c.approved then raise exception 'Your account is waiting for approval from Kanveraw Farms'; end if;
  if p_from < public.app_first_day() then raise exception 'The earliest date you can change is %', to_char(public.app_first_day(), 'FMDD Mon YYYY'); end if;
  if p_from > public.ist_today() + 60 then raise exception 'Choose a date within the next 2 months'; end if;
  if p_half not between 0 and 20 or p_one not between 0 and 20 then raise exception 'Choose up to 20 packets'; end if;
  -- a change Kanveraw Farms planned stays: the customer cannot overwrite it
  if exists (select 1 from public.daily_plans where customer_id = cid and effective_from >= p_from and changed_by = 'admin') then
    raise exception 'Kanveraw Farms has set your daily milk from %. Please call us to change it, or choose a date after that.',
      (select to_char(max(effective_from), 'FMDD Mon YYYY') from public.daily_plans where customer_id = cid and effective_from >= p_from and changed_by = 'admin');
  end if;
  delete from public.daily_plans where customer_id = cid and effective_from > p_from;
  insert into public.daily_plans (customer_id, effective_from, half_qty, one_qty, changed_by)
  values (cid, p_from, p_half, p_one, 'app')
  on conflict (customer_id, effective_from) do update set half_qty = excluded.half_qty, one_qty = excluded.one_qty, changed_by = 'app', created_at = now();
  perform public.log_activity(cid, 'plan', c.name || ': daily milk ' ||
    case when p_half + p_one = 0 then 'stopped' else public.qty_text(p_half, p_one) end || ' from ' || public.day_text(p_from));
end $$;

create or replace function public.app_add_pause(cid uuid, p_from date, p_to date) returns void
language plpgsql security definer set search_path = '' as $$
declare c public.customers := public.app_check(cid);
begin
  if p_from < public.app_first_day() then raise exception 'The earliest date you can pause is %', to_char(public.app_first_day(), 'FMDD Mon YYYY'); end if;
  if p_to < p_from then raise exception 'The last day must be on or after the first day'; end if;
  if p_to > p_from + 90 then raise exception 'Pause for at most 3 months at a time'; end if;
  insert into public.pauses (customer_id, from_date, to_date, changed_by) values (cid, p_from, p_to, 'app');
  perform public.log_activity(cid, 'pause', c.name || ' paused milk ' || public.day_text(p_from) ||
    case when p_to > p_from then ' – ' || public.day_text(p_to) else '' end);
end $$;

-- End a pause early (only days not yet past the cut-off change)
create or replace function public.app_end_pause(p_id bigint) returns void
language plpgsql security definer set search_path = '' as $$
declare p public.pauses; c public.customers; f date := public.app_first_day();
begin
  select * into p from public.pauses where id = p_id;
  if not found then raise exception 'Pause not found'; end if;
  c := public.app_check(p.customer_id);
  if p.changed_by = 'admin' then raise exception 'Kanveraw Farms set this pause. Please call us to change it.'; end if;
  if p.to_date < f then raise exception 'This pause can no longer be changed'; end if;
  if p.from_date >= f then delete from public.pauses where id = p_id;
  else update public.pauses set to_date = f - 1 where id = p_id; end if;
  perform public.log_activity(c.id, 'resume', c.name || ' resumed milk from ' || public.day_text(greatest(p.from_date, f)));
end $$;

create or replace function public.app_place_order(cid uuid, p_date date, p_half int, p_one int, p_note text) returns public.orders
language plpgsql security definer set search_path = '' as $$
declare c public.customers := public.app_check(cid); o public.orders;
begin
  if not c.approved then raise exception 'Your account is waiting for approval from Kanveraw Farms'; end if;
  if p_date < public.app_first_day() then raise exception 'The earliest delivery date is %', to_char(public.app_first_day(), 'FMDD Mon YYYY'); end if;
  if p_date > public.ist_today() + 60 then raise exception 'Choose a date within the next 2 months'; end if;
  if p_half not between 0 and 20 or p_one not between 0 and 20 or p_half + p_one = 0 then raise exception 'Choose how many packets'; end if;
  if (select count(*) from public.orders where customer_id = cid and status = 'placed') >= 10 then raise exception 'You have many orders waiting. Please wait for them to be confirmed'; end if;
  insert into public.orders (customer_id, deliver_on, half_qty, one_qty, note)
  values (cid, p_date, p_half, p_one, nullif(left(trim(p_note), 200), '')) returning * into o;
  perform public.log_activity(cid, 'order', c.name || ' ordered ' || public.qty_text(p_half, p_one) || ' for ' || public.day_text(p_date));
  return o;
end $$;

create or replace function public.app_cancel_order(p_id bigint) returns void
language plpgsql security definer set search_path = '' as $$
declare o public.orders; c public.customers;
begin
  select * into o from public.orders where id = p_id;
  if not found then raise exception 'Order not found'; end if;
  c := public.app_check(o.customer_id);
  if o.status not in ('placed', 'accepted') then raise exception 'This order can no longer be cancelled'; end if;
  if o.changed_by_admin then raise exception 'Kanveraw Farms changed this order. Please call us to cancel it.'; end if;
  if o.deliver_on < public.app_first_day() then raise exception 'It is too late to cancel this order. Please call us'; end if;
  update public.orders set status = 'cancelled', updated_at = now() where id = p_id;
  perform public.log_activity(c.id, 'cancel', c.name || ' cancelled the order for ' || public.day_text(o.deliver_on));
end $$;

-- "I have paid": the admin confirms it (then it is a payment on the bill) or rejects it
create or replace function public.app_report_payment(cid uuid, p_amount numeric, p_mode text, p_date date, p_ref text) returns public.payment_reports
language plpgsql security definer set search_path = '' as $$
declare c public.customers := public.app_check(cid); r public.payment_reports;
begin
  p_amount := round(p_amount, 2);
  if p_amount is null or p_amount <= 0 or p_amount > 100000 then raise exception 'Enter the amount you paid'; end if;
  if p_mode not in ('cash', 'upi') then raise exception 'Choose cash or UPI'; end if;
  if p_date is null or p_date > public.ist_today() then raise exception 'The payment date cannot be in the future'; end if;
  if p_date < public.ist_today() - 60 then raise exception 'For payments older than 2 months, please call us'; end if;
  if (select count(*) from public.payment_reports where customer_id = cid and status = 'waiting') >= 5 then
    raise exception 'You have payments waiting to be confirmed. Please wait for them first';
  end if;
  insert into public.payment_reports (customer_id, amount, mode, paid_on, reference)
  values (cid, p_amount, p_mode, p_date, nullif(left(trim(p_ref), 100), '')) returning * into r;
  perform public.log_activity(cid, 'payment', c.name || ' says they paid ₹' || public.amt_text(p_amount) ||
    ' by ' || case when p_mode = 'upi' then 'UPI' else 'cash' end || ' on ' || public.day_text(p_date) || coalesce(' (ref ' || r.reference || ')', ''));
  return r;
end $$;

create or replace function public.app_cancel_payment_report(p_id bigint) returns void
language plpgsql security definer set search_path = '' as $$
declare r public.payment_reports; c public.customers;
begin
  select * into r from public.payment_reports where id = p_id;
  if not found then raise exception 'Not found'; end if;
  c := public.app_check(r.customer_id);
  if r.status <> 'waiting' then raise exception 'Kanveraw Farms has already checked this payment'; end if;
  update public.payment_reports set status = 'cancelled', updated_at = now() where id = p_id;
  perform public.log_activity(c.id, 'cancel', c.name || ' withdrew the payment of ₹' || public.amt_text(r.amount) || ' they reported');
end $$;

-- Home screen: balance, rate and the next deliveries
create or replace function public.app_summary(cid uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  c public.customers := public.app_check(cid);
  t date := public.ist_today();
  credit numeric; paid numeric; plan_name text; s public.app_settings;
begin
  select coalesce(sum((d.half_qty * 0.5 + d.one_qty) * public.rate_on(cid, d.delivery_date)), 0) into credit from public.deliveries d where d.customer_id = cid;
  select coalesce(sum(amount), 0) into paid from public.payments where customer_id = cid;
  select rp.name into plan_name from public.rate_plans rp
   where rp.id = coalesce((select r.plan_id from public.customer_rates r where r.customer_id = cid and r.effective_from <= t order by r.effective_from desc limit 1), 1);
  select * into s from public.app_settings where id = 1;
  return jsonb_build_object(
    'customer', to_jsonb(c) - 'user_id',
    'today', t,
    'first_day', public.app_first_day(),
    'cutoff_hour', s.cutoff_hour,
    'upi_id', s.upi_id,
    'support_phone', s.support_phone,
    'credit', round(credit, 2), 'paid', round(paid, 2), 'due', round(credit - paid, 2),
    'rate', public.rate_on(cid, t), 'rate_group', coalesce(plan_name, 'Standard'),
    'unread', (select count(*) from public.notifications where customer_id = cid and read_at is null),
    'reported', (select coalesce(sum(amount), 0) from public.payment_reports where customer_id = cid and status = 'waiting')
  );
end $$;

-- Calendar: plan, pauses, orders and what was actually delivered, day by day
create or replace function public.app_days(cid uuid, p_from date, p_to date) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare c public.customers := public.app_check(cid);
begin
  if p_to < p_from or p_to > p_from + 120 then raise exception 'Choose up to 4 months'; end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'date', gd.d,
      'plan_half', p.plan_half, 'plan_one', p.plan_one, 'paused', p.paused,
      'extra_half', p.extra_half, 'extra_one', p.extra_one,
      'got', d.customer_id is not null, 'half', coalesce(d.half_qty, 0), 'one', coalesce(d.one_qty, 0),
      'rate', public.rate_on(cid, gd.d)) order by gd.d)
    from generate_series(p_from, p_to, interval '1 day') as g(ts)
    cross join lateral (select g.ts::date as d) gd
    cross join lateral public.planned_on(cid, gd.d) p
    left join public.deliveries d on d.customer_id = cid and d.delivery_date = gd.d
  ), '[]'::jsonb);
end $$;

-- Bill for a period: milk per day, payments, balance before and after
create or replace function public.app_statement(cid uuid, p_from date, p_to date) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare c public.customers := public.app_check(cid); before numeric;
begin
  if p_to < p_from or p_to > p_from + 400 then raise exception 'Choose up to one year'; end if;
  select coalesce((select sum((d.half_qty * 0.5 + d.one_qty) * public.rate_on(cid, d.delivery_date)) from public.deliveries d where d.customer_id = cid and d.delivery_date < p_from), 0)
       - coalesce((select sum(amount) from public.payments where customer_id = cid and pay_date < p_from), 0)
    into before;
  return jsonb_build_object(
    'before', round(before, 2),
    'days', coalesce((select jsonb_agg(jsonb_build_object('date', d.delivery_date, 'half', d.half_qty, 'one', d.one_qty, 'rate', public.rate_on(cid, d.delivery_date)) order by d.delivery_date)
                        from public.deliveries d where d.customer_id = cid and d.delivery_date between p_from and p_to), '[]'::jsonb),
    'payments', coalesce((select jsonb_agg(jsonb_build_object('date', pay_date, 'mode', mode, 'amount', amount) order by pay_date, id)
                            from public.payments where customer_id = cid and pay_date between p_from and p_to), '[]'::jsonb)
  );
end $$;

create or replace function public.app_mark_read(cid uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare c public.customers := public.app_check(cid);
begin
  update public.notifications set read_at = now() where customer_id = cid and read_at is null;
end $$;

-- Play Store rule: customers can delete their app account in the app.
-- Milk and payment records stay with Kanveraw Farms for billing; the login, its link and messages are removed.
create or replace function public.app_delete_account() returns void
language plpgsql security definer set search_path = '' as $$
declare uid text := public.app_uid(); r record;
begin
  if uid is null then raise exception 'Please log in again' using errcode = '42501'; end if;
  for r in select id, name from public.customers where user_id = uid loop
    delete from public.notifications where customer_id = r.id;
    update public.orders set status = 'cancelled', updated_at = now() where customer_id = r.id and status in ('placed', 'accepted') and deliver_on >= public.app_first_day();
    update public.payment_reports set status = 'cancelled', updated_at = now() where customer_id = r.id and status = 'waiting';
    perform public.log_activity(r.id, 'deleted', r.name || ' deleted their app account');
  end loop;
  update public.customers set user_id = null where user_id = uid;
  -- the app then deletes the Firebase login
end $$;

-- ==========================================================
-- Functions the admin panel calls
-- ==========================================================
-- Planned milk for every customer on a date (shown on Credit Milk Entry)
create or replace function public.admin_planned(p_date date)
returns table (customer_id uuid, plan_half int, plan_one int, paused boolean, extra_half int, extra_one int)
language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.is_admin() then raise exception 'Admins only' using errcode = '42501'; end if;
  return query
    select c.id, p.plan_half, p.plan_one, p.paused, p.extra_half, p.extra_one
    from public.customers c cross join lateral public.planned_on(c.id, p_date) p
    where p.plan_half + p.plan_one + p.extra_half + p.extra_one > 0 or p.paused;
end $$;

-- Mark a one-time order delivered: adds its packets to that day's milk entry
create or replace function public.admin_deliver_order(p_id bigint) returns void
language plpgsql security definer set search_path = '' as $$
declare o public.orders;
begin
  if not public.is_admin() then raise exception 'Admins only' using errcode = '42501'; end if;
  select * into o from public.orders where id = p_id for update;
  if not found then raise exception 'Order not found'; end if;
  if o.status not in ('placed', 'accepted') then raise exception 'This order is already %', o.status; end if;
  insert into public.deliveries (customer_id, delivery_date, half_qty, one_qty)
  values (o.customer_id, o.deliver_on, o.half_qty, o.one_qty)
  on conflict (customer_id, delivery_date) do update
    set half_qty = least(public.deliveries.half_qty + excluded.half_qty, 99),
        one_qty  = least(public.deliveries.one_qty + excluded.one_qty, 99),
        updated_at = now();
  update public.orders set status = 'delivered', updated_at = now() where id = p_id;
end $$;

-- Confirm a payment the customer reported: it becomes a payment on their bill (amount, date and mode as checked by the admin)
create or replace function public.admin_confirm_payment(p_id bigint, p_amount numeric, p_date date, p_mode text) returns bigint
language plpgsql security definer set search_path = '' as $$
declare r public.payment_reports; br text; pid bigint;
begin
  if not public.is_admin() then raise exception 'Admins only' using errcode = '42501'; end if;
  select * into r from public.payment_reports where id = p_id for update;
  if not found then raise exception 'Not found'; end if;
  if r.status <> 'waiting' then raise exception 'This payment is already %', r.status; end if;
  if p_amount is null or p_amount <= 0 then raise exception 'Enter the amount received'; end if;
  if p_mode not in ('cash', 'upi') then raise exception 'Choose cash or UPI'; end if;
  select branch into br from public.customers where id = r.customer_id;
  insert into public.payments (branch, customer_id, pay_date, amount, mode, note)
  values (br, r.customer_id, coalesce(p_date, r.paid_on), round(p_amount, 2), p_mode, 'Reported in the app' || coalesce(', ref ' || r.reference, ''))
  returning id into pid;
  update public.payment_reports set status = 'confirmed', payment_id = pid, updated_at = now() where id = p_id;
  return pid;
end $$;

-- ==========================================================
-- Automatic messages and order updates
-- ==========================================================
-- Milk entered by the admin: tell the customer, and close that day's orders
create or replace function public.on_delivery_change() returns trigger
language plpgsql security definer set search_path = '' as $$
declare t date := public.ist_today();
begin
  if tg_op = 'DELETE' then
    if old.delivery_date <= t then
      perform public.notify_customer(old.customer_id, 'delivery', 'Milk entry removed', 'The milk entry for ' || public.day_text(old.delivery_date) || ' was removed.');
    end if;
    return old;
  end if;
  if new.half_qty + new.one_qty > 0 then
    update public.orders set status = 'delivered', updated_at = now()
     where customer_id = new.customer_id and deliver_on = new.delivery_date and status in ('placed', 'accepted');
  end if;
  if new.delivery_date <= t and (tg_op = 'INSERT' or new.half_qty <> old.half_qty or new.one_qty <> old.one_qty) then
    perform public.notify_customer(new.customer_id, 'delivery',
      case when tg_op = 'INSERT' then 'Milk delivered' else 'Milk entry updated' end,
      public.day_text(new.delivery_date) || ': ' || public.qty_text(new.half_qty, new.one_qty));
  end if;
  return new;
end $$;
drop trigger if exists deliveries_app on public.deliveries;
create trigger deliveries_app after insert or update or delete on public.deliveries
  for each row execute function public.on_delivery_change();

create or replace function public.on_payment_change() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    perform public.notify_customer(new.customer_id, 'payment', 'Payment received',
      '₹' || public.amt_text(new.amount) || ' by ' || case when new.mode = 'upi' then 'UPI' else 'cash' end || ' on ' || public.day_text(new.pay_date) || '. Thank you!');
    return new;
  end if;
  if tg_op = 'UPDATE' then
    if (new.amount, new.pay_date, new.mode) is distinct from (old.amount, old.pay_date, old.mode) then
      perform public.notify_customer(new.customer_id, 'payment', 'Payment entry updated',
        '₹' || public.amt_text(new.amount) || ' by ' || case when new.mode = 'upi' then 'UPI' else 'cash' end || ' on ' || public.day_text(new.pay_date) || '.');
    end if;
    return new;
  end if;
  perform public.notify_customer(old.customer_id, 'payment', 'Payment entry removed',
    'The payment of ₹' || public.amt_text(old.amount) || ' on ' || public.day_text(old.pay_date) || ' was removed.');
  return old;
end $$;
drop trigger if exists payments_app on public.payments;
create trigger payments_app after insert or update or delete on public.payments
  for each row execute function public.on_payment_change();

-- the admin changed an order: mark it (the customer can no longer cancel it)
create or replace function public.on_order_admin_edit() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if public.is_admin() and (new.half_qty, new.one_qty, new.deliver_on, new.note) is distinct from (old.half_qty, old.one_qty, old.deliver_on, old.note) then
    new.changed_by_admin := true;
  end if;
  return new;
end $$;
drop trigger if exists orders_admin_edit on public.orders;
create trigger orders_admin_edit before update on public.orders
  for each row execute function public.on_order_admin_edit();

create or replace function public.on_order_change() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'DELETE' then
    if public.is_admin() and old.status in ('placed', 'accepted') then
      perform public.notify_customer(old.customer_id, 'order', 'Order removed',
        'Your order of ' || public.qty_text(old.half_qty, old.one_qty) || ' for ' || public.day_text(old.deliver_on) || ' was removed by Kanveraw Farms.');
    end if;
    return old;
  end if;
  if new.status = old.status then
    if public.is_admin() and (new.half_qty, new.one_qty, new.deliver_on) is distinct from (old.half_qty, old.one_qty, old.deliver_on) then
      perform public.notify_customer(new.customer_id, 'order', 'Order changed',
        'Kanveraw Farms changed your order to ' || public.qty_text(new.half_qty, new.one_qty) || ' on ' || public.day_text(new.deliver_on) ||
        case when new.deliver_on <> old.deliver_on then ' (was ' || public.day_text(old.deliver_on) || ').' else '.' end);
    end if;
    return new;
  end if;
  if new.status = 'accepted' then
    perform public.notify_customer(new.customer_id, 'order', 'Order confirmed', public.qty_text(new.half_qty, new.one_qty) || ' on ' || public.day_text(new.deliver_on) || '.');
  elsif new.status = 'rejected' then
    perform public.notify_customer(new.customer_id, 'order', 'Order not accepted',
      'Your order for ' || public.day_text(new.deliver_on) || ' could not be accepted' || coalesce(': ' || new.reason, '.'));
  elsif new.status = 'cancelled' and public.is_admin() then
    perform public.notify_customer(new.customer_id, 'order', 'Order cancelled', 'Your order for ' || public.day_text(new.deliver_on) || ' was cancelled by Kanveraw Farms.');
  end if;
  return new;
end $$;
drop trigger if exists orders_app on public.orders;
create trigger orders_app after update or delete on public.orders
  for each row execute function public.on_order_change();

-- payment the customer reported: rejected or removed by the admin (a confirmed one is told by "Payment received")
create or replace function public.on_payment_report_change() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_admin() then return coalesce(new, old); end if;
  if tg_op = 'DELETE' then
    if old.status = 'waiting' then
      perform public.notify_customer(old.customer_id, 'payment', 'Payment not found',
        'We could not find your payment of ₹' || public.amt_text(old.amount) || ' on ' || public.day_text(old.paid_on) || '. Please call us.');
    end if;
    return old;
  end if;
  if new.status = 'rejected' and old.status <> 'rejected' then
    perform public.notify_customer(new.customer_id, 'payment', 'Payment not confirmed',
      'Your payment of ₹' || public.amt_text(new.amount) || ' on ' || public.day_text(new.paid_on) || ' could not be confirmed' || coalesce(': ' || new.reason, '. Please call us.'));
  end if;
  return new;
end $$;
drop trigger if exists payment_reports_app on public.payment_reports;
create trigger payment_reports_app after update or delete on public.payment_reports
  for each row execute function public.on_payment_report_change();

create or replace function public.on_customer_approved() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.approved and not old.approved then
    perform public.notify_customer(new.id, 'account', 'Welcome to Kanveraw Farms!', 'Your account is approved. You can now set your daily milk and place orders.');
  end if;
  return new;
end $$;
drop trigger if exists customers_approved on public.customers;
create trigger customers_approved after update of approved on public.customers
  for each row execute function public.on_customer_approved();

-- daily plan or pause changed by the admin: tell the customer
create or replace function public.on_plan_by_admin() returns trigger
language plpgsql security definer set search_path = '' as $$
declare r record;
begin
  if not public.is_admin() then return coalesce(new, old); end if;
  r := coalesce(new, old);
  if tg_table_name = 'daily_plans' then
    perform public.notify_customer(r.customer_id, 'plan', 'Daily milk updated',
      case when tg_op = 'DELETE' then 'A planned change from ' || public.day_text(old.effective_from) || ' was removed by Kanveraw Farms.'
           when new.half_qty + new.one_qty = 0 then 'Daily milk stopped from ' || public.day_text(new.effective_from) || '.'
           else public.qty_text(new.half_qty, new.one_qty) || ' every day from ' || public.day_text(new.effective_from) || '.' end);
  else
    perform public.notify_customer(r.customer_id, 'pause', case when tg_op = 'DELETE' then 'Pause removed' when tg_op = 'UPDATE' then 'Pause changed' else 'Milk paused' end,
      public.day_text(r.from_date) || case when r.to_date > r.from_date then ' – ' || public.day_text(r.to_date) else '' end || ', by Kanveraw Farms.');
  end if;
  return coalesce(new, old);
end $$;
drop trigger if exists daily_plans_admin on public.daily_plans;
create trigger daily_plans_admin after insert or update or delete on public.daily_plans
  for each row execute function public.on_plan_by_admin();
drop trigger if exists pauses_admin on public.pauses;
create trigger pauses_admin after insert or update or delete on public.pauses
  for each row execute function public.on_plan_by_admin();

-- ==========================================================
-- Access
-- ==========================================================
revoke all on public.app_settings, public.daily_plans, public.pauses, public.orders, public.notifications, public.app_activity, public.payment_reports from anon;
revoke insert, update, delete, truncate on public.customers, public.deliveries, public.payments from anon;
grant select, insert, update, delete on public.app_settings, public.daily_plans, public.pauses, public.orders, public.notifications, public.app_activity, public.payment_reports to authenticated;
grant usage, select on all sequences in schema public to authenticated;
-- app users (Firebase token, role anon) may only SELECT, and only their own rows (policies below)
grant select on public.customers, public.deliveries, public.payments, public.app_settings,
  public.daily_plans, public.pauses, public.orders, public.notifications, public.payment_reports to anon;

alter table public.app_settings  enable row level security;
alter table public.daily_plans   enable row level security;
alter table public.pauses        enable row level security;
alter table public.orders        enable row level security;
alter table public.notifications enable row level security;
alter table public.app_activity  enable row level security;
alter table public.payment_reports enable row level security;

-- admins: everything
do $$
declare t text;
begin
  foreach t in array array['app_settings', 'daily_plans', 'pauses', 'orders', 'notifications', 'app_activity', 'payment_reports'] loop
    execute format('drop policy if exists "admins manage %1$s" on public.%1$I', t);
    execute format('create policy "admins manage %1$s" on public.%1$I for all to authenticated using ((select public.is_admin())) with check ((select public.is_admin()))', t);
  end loop;
end $$;

-- customers in the app: read their own rows only (all changes go through the app_* functions)
drop policy if exists "customers read own record" on public.customers;
create policy "customers read own record" on public.customers for select to anon, authenticated using (user_id = (select public.app_uid()));
drop policy if exists "customers read own settings" on public.app_settings;
create policy "customers read own settings" on public.app_settings for select to anon, authenticated using ((select public.app_uid()) is not null or (select public.is_admin()));
do $$
declare t text;
begin
  foreach t in array array['deliveries', 'payments', 'daily_plans', 'pauses', 'orders', 'notifications', 'payment_reports'] loop
    execute format('drop policy if exists "customers read own %1$s" on public.%1$I', t);
    execute format('create policy "customers read own %1$s" on public.%1$I for select to anon, authenticated using (customer_id in (select public.my_customer_ids()))', t);
  end loop;
end $$;

-- functions: app_* and admin_* for signed-in users (each checks who is calling); helpers stay private
do $$
declare f text;
begin
  for f in
    select p.oid::regprocedure::text from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public'
       and p.proname in ('app_uid', 'app_phone', 'amt_text', 'ist_today', 'app_first_day', 'qty_text', 'day_text', 'my_customer_ids', 'app_check', 'rate_on', 'planned_on',
                         'log_activity', 'notify_customer', 'on_delivery_change', 'on_payment_change', 'on_order_change', 'on_customer_approved', 'on_plan_by_admin',
                         'app_link_account', 'app_create_profile', 'app_update_profile', 'app_set_plan', 'app_add_pause', 'app_end_pause', 'app_place_order',
                         'app_cancel_order', 'app_report_payment', 'app_cancel_payment_report', 'admin_confirm_payment', 'on_payment_report_change', 'on_order_admin_edit', 'app_summary', 'app_days', 'app_statement', 'app_mark_read', 'app_delete_account', 'admin_planned', 'admin_deliver_order')
  loop
    execute 'revoke all on function ' || f || ' from public, anon';
  end loop;
  for f in
    select p.oid::regprocedure::text from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and (p.proname like 'app\_%' or p.proname like 'admin\_%' or p.proname in ('ist_today', 'my_customer_ids'))
       and p.proname not in ('app_check', 'app_phone')
  loop
    execute 'grant execute on function ' || f || ' to authenticated';
  end loop;
  -- Firebase app users arrive as anon: app_* only (each refuses calls without a Firebase token)
  for f in
    select p.oid::regprocedure::text from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and (p.proname like 'app\_%' or p.proname in ('ist_today', 'my_customer_ids'))
       and p.proname not in ('app_check', 'app_phone')
  loop
    execute 'grant execute on function ' || f || ' to anon';
  end loop;
  -- used inside the read policies
  execute 'grant execute on function public.app_uid() to anon, authenticated';
  execute 'grant execute on function public.is_admin() to anon, authenticated';
end $$;

-- live updates in the app and the admin panel
do $$
declare t text;
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    foreach t in array array['customers', 'deliveries', 'payments', 'daily_plans', 'pauses', 'orders', 'notifications', 'app_activity', 'payment_reports'] loop
      if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t) then
        execute format('alter publication supabase_realtime add table public.%I', t);
      end if;
    end loop;
  end if;
end $$;

-- ==========================================================
-- AFTER RUNNING THIS FILE
-- a) Supabase Dashboard → Authentication → Third-party Auth → Add provider → Firebase,
--    and enter your Firebase Project ID. Supabase then accepts the app's Firebase logins.
-- b) Firebase console → Authentication → Sign-in method → Phone: turn it ON.
--    Settings → SMS region policy: allow India. Add test numbers there to try the app
--    without real SMS (e.g. +91 90000 00001, code 123456).
-- Supabase's own Phone provider is NOT needed, and "Allow new users to sign up" can stay OFF
-- (that setting is for Supabase logins; the admin login is unchanged).
-- ==========================================================
