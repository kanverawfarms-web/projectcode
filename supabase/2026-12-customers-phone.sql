-- ==========================================================
-- Kanveraw Farms – customer update (December 2026)
-- Customers are now added with Name, Phone number and Location only.
-- The phone number becomes the unique customer ID; email is optional.
--
-- Run once in: Supabase Dashboard → SQL Editor → New query → Run.
-- Safe to run more than once. Existing customers and their milk
-- entries are kept; old emails/addresses stay stored but are no
-- longer shown or required.
-- ==========================================================

-- 1) Email is no longer required for new customers
alter table public.customers alter column email drop not null;

-- 2) Store phone numbers as plain digits (e.g. "+91 98765-00011" -> "9876500011")
update public.customers
set phone = case
  when length(regexp_replace(phone, '\D', '', 'g')) = 12 and regexp_replace(phone, '\D', '', 'g') like '91%'
    then substr(regexp_replace(phone, '\D', '', 'g'), 3)
  when length(regexp_replace(phone, '\D', '', 'g')) = 11 and regexp_replace(phone, '\D', '', 'g') like '0%'
    then substr(regexp_replace(phone, '\D', '', 'g'), 2)
  else regexp_replace(phone, '\D', '', 'g')
end
where phone ~ '\D' or length(phone) > 10;

-- 3) One customer per phone number.
--    Placeholder numbers made of zeros (e.g. 0000000000) may repeat.
--    If this step fails with "could not create unique index", two customers
--    share a number. Find them with the query below, fix one, and run again:
--      select phone, string_agg(name, ', ') from public.customers group by phone having count(*) > 1;
create unique index if not exists customers_phone_unique on public.customers (phone) where phone !~ '^0*$';
