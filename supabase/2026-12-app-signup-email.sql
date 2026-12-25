-- Kanveraw Farms – app sign-up with an optional email
-- Run once in Supabase → SQL Editor (after 2026-12-customer-app.sql). Safe to run again.
-- The app's Sign up form sends name, mobile (from the SMS login), address, outlet and an optional email.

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

revoke all on function public.app_create_profile(text, text, text, text, text) from public;
grant execute on function public.app_create_profile(text, text, text, text, text) to anon, authenticated;
