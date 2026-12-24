// Copies only the public website files into dist/ for Cloudflare.
// Notes, logo source files and supabase/schema.sql are never published.
// Run automatically by `npx wrangler deploy` (see "build" in wrangler.jsonc).
import { rmSync, mkdirSync, cpSync } from "node:fs";

const PUBLIC = ["index.html", "admin.html", "privacy.html", "delete-account.html", "favicon.ico", "assets", "app"];

rmSync("dist", { recursive: true, force: true });
mkdirSync("dist");
for (const p of PUBLIC) cpSync(p, `dist/${p}`, { recursive: true });
console.log("Built dist/ with:", PUBLIC.join(", "));
