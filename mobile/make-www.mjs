// Copies the customer app and the few shared files it uses into www/ for the Android build.
import fs from "node:fs";
import path from "node:path";
const ROOT = path.resolve(import.meta.dirname, ".."), OUT = path.join(import.meta.dirname, "www");
const FILES = [
  "app", "favicon.ico",
  "assets/vendor/supabase.min.js", "assets/vendor/jspdf.umd.min.js", "assets/vendor/jspdf.plugin.autotable.min.js", "assets/vendor/pdf-font.js",
  "assets/js/pdf.js", "assets/img/logo-farms.png", "assets/img/products"
];
fs.rmSync(OUT, { recursive: true, force: true });
for (const f of FILES) fs.cpSync(path.join(ROOT, f), path.join(OUT, f), { recursive: true });
fs.writeFileSync(path.join(OUT, "index.html"), '<!DOCTYPE html><meta charset="utf-8"><meta http-equiv="refresh" content="0;url=app/index.html"><script>location.replace("app/index.html")</script>\n');
console.log("www/ ready");
