# Kanveraw Farms website

Live at **https://kanverawfarms.com** (admin dashboard: https://kanverawfarms.com/admin).

## How publishing works
Every push to the `main` branch is built and deployed automatically by
Cloudflare Workers Builds (Worker `kanverawfarms`).

- `build.mjs` copies only the public files (`index.html`, `admin.html`, `assets/`) into `dist/`.
- `wrangler.jsonc` serves `dist/` on kanverawfarms.com and www.kanverawfarms.com.
- Manual deploy from this folder, if ever needed: `npx wrangler deploy`

## Admin / database
- Data is stored in Supabase. Database setup: `supabase/schema.sql`.
- Admin users are created in Supabase → Authentication → Users and added to the `admins` table.
- Supabase settings are at the top of `assets/js/admin.js`.
