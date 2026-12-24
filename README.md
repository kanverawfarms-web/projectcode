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

## Customer app
The Android app for customers is in its own repo: https://github.com/kanverawfarms-web/app-code
(same database). Its Play Store pages live here: `privacy.html` (/privacy) and
`delete-account.html` (/delete-account); keep those URLs working.
