# Kanveraw Farms website

Live at **https://kanverawfarms.com** (admin dashboard: https://kanverawfarms.com/admin).

## How publishing works
Every push to the `main` branch is built and deployed automatically by
Cloudflare Workers Builds (Worker `kanverawfarms`).

- `build.mjs` copies only the public files (`index.html`, `admin.html`, `privacy.html`, `delete-account.html`, `assets/`) into `dist/`.
- `wrangler.jsonc` serves `dist/` on kanverawfarms.com and www.kanverawfarms.com.
- Manual deploy from this folder, if ever needed: `npx wrangler deploy`

## Admin / database
- Data is stored in Supabase. Database setup: `supabase/schema.sql`.
- Admin users are created in Supabase → Authentication → Users and added to the `admins` table.
- Supabase settings are at the top of `assets/js/admin.js`.
- Customer app tables and functions: `supabase/2026-12-customer-app.sql` (run after the other files).

## Emails (welcome mail and monthly bill)
Sent through Resend by the Supabase Edge Function `supabase/functions/send-emails/index.ts`.
- Welcome mail: sent once when a customer gets an email address (app sign-up, app profile, or the admin's customer form).
- Monthly bill: on the 2nd at 7 AM India time (again on the 3rd–5th for any not sent), last month's bill with the PDF,
  to every customer with an email who had milk or payments that month or owes money.
- Product photos in the emails: `assets/img/email/*.jpg` (JPG because some email apps cannot show WebP).

Setup, once:
1. Resend → Domains → add `kanverawfarms.com` and add its DNS records in Cloudflare. Until the domain is verified,
   Resend only delivers to the Resend account's own email address.
2. Supabase → SQL Editor: run `supabase/2026-12-emails.sql` (after `2026-12-customer-app.sql`).
3. Supabase → Edge Functions → Deploy a new function → Via editor: name `send-emails`, paste `index.ts`, deploy.
   In the function's settings turn OFF "Verify JWT" (the function checks its own secret from the database).
4. Supabase → Edge Functions → Secrets: `RESEND_API_KEY` = the Resend API key. Optional: `EMAIL_FROM`
   (default `Kanveraw Farms <hello@kanverawfarms.com>`), `EMAIL_REPLY_TO` (default kanverawfarms@gmail.com).
5. Try it in the SQL Editor: `select public.email_send_now('bill', '<customer id>');` and
   `select public.email_send_now('welcome', '<customer id>');` then check
   `select created_at, kind, status, email, error from public.email_log order by id desc limit 10;`

Live setup: the function is listed as send-emails but its address is
`https://vexfilwtjylluamjzpwo.supabase.co/functions/v1/smart-responder` (stored in `public.email_settings.function_url`;
re-running the SQL file keeps it). Verify JWT is off.

Never put the Resend key in this repo. Resend's free plan sends 100 emails a day and 3,000 a month.

## Customer app
The Android app for customers is in its own repo: https://github.com/kanverawfarms-web/app-code
(same database). Its Play Store pages live here: `privacy.html` (/privacy) and
`delete-account.html` (/delete-account); keep those URLs working.
