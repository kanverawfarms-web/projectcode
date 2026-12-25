// Kanveraw Farms – customer emails through Resend (Supabase Edge Function "send-emails")
//
//   { type: "welcome", customer_id }                  welcome mail (sent once, unless force)
//   { type: "monthly", customer_id?, month?, force? }  last month's bill (or the given month) with the PDF
//
// Started only by the database (supabase/2026-12-emails.sql), which sends the secret in x-hook-secret.
// Secrets (Supabase → Edge Functions → Secrets): RESEND_API_KEY. Optional: EMAIL_FROM, EMAIL_REPLY_TO.
// Turn OFF "Verify JWT" for this function: it checks its own secret.
import { jsPDF } from "npm:jspdf@2.5.2";
import { applyPlugin } from "npm:jspdf-autotable@3.8.4";
applyPlugin(jsPDF);

const env = (k: string, d = "") => Deno.env.get(k) ?? d;
const SB_URL = env("SUPABASE_URL");
const SB_KEY = env("SUPABASE_SERVICE_ROLE_KEY");
const RESEND_KEY = env("RESEND_API_KEY");
const RESEND_URL = env("RESEND_API_URL", "https://api.resend.com/emails"); // changed only in tests
const FROM = env("EMAIL_FROM", "Kanveraw Farms <hello@kanverawfarms.com>");
const REPLY_TO = env("EMAIL_REPLY_TO", "kanverawfarms@gmail.com");
const SITE = env("SITE_URL", "https://kanverawfarms.com");
const FARM = {
  name: "Kanve'RAW Farms",
  email: "kanverawfarms@gmail.com",
  lines: ["Padmashali Township, Sai Priya Colony, Kapra,", "Secunderabad, Telangana 500103", "Phone 9010304242  •  kanverawfarms@gmail.com"],
};
const OUTLETS: Record<string, string> = { padmashali: "Padmashali Township, Sai Priya Colony, Kapra", asrao: "A.S. Rao Nagar, Secunderabad" };
const PRODUCTS = [
  { name: "Buffalo Milk", img: "buffalo-milk", price: "₹90 / litre", milk: true, desc: "Rich, creamy milk from our own buffaloes. Good for tea, sweets and thick curd." },
  { name: "Fresh Pot Curd", img: "pot-curd", price: "₹110 / kg", desc: "Thick curd set overnight in clay pots from whole buffalo milk with natural cultures." },
  { name: "Malai Paneer", img: "malai-paneer", price: "₹550 / kg", desc: "Soft paneer made every morning from full-cream milk. No starch, no fillers." },
  { name: "Bilona Ghee", img: "bilona-ghee", price: "₹1,200 / kg", desc: "Curd is hand-churned into butter, then slow-cooked into golden, grainy ghee." },
  { name: "Junnu", img: "junnu", price: "Ask for price", desc: "Traditional junnu, steamed with jaggery and a pinch of pepper and cardamom." },
  { name: "Millet Biscuits", img: "millet-biscuits", price: "Ask for price", desc: "Wholesome biscuits made with millets and our own ghee." },
  { name: "Badam Milk", img: "badam-milk", price: "Ask for price", desc: "Chilled milk with ground almonds, saffron and cardamom." },
];

/* ---------------- helpers ---------------- */
const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
const money = (n: number) => "₹" + (Math.round(n * 100) / 100).toLocaleString("en-IN", { maximumFractionDigits: 2 });
const litresOf = (h: number, o: number) => h * 0.5 + o;
const litres = (n: number) => (Math.round(n * 10) / 10).toLocaleString("en-IN") + " L";
const qtyText = (h: number, o: number) => [h ? h + " × ½ L" : "", o ? o + " × 1 L" : ""].filter(Boolean).join(" + ") || "—";
const pad = (n: number) => (n < 10 ? "0" : "") + n;
const iso = (d: Date) => d.getUTCFullYear() + "-" + pad(d.getUTCMonth() + 1) + "-" + pad(d.getUTCDate());
const parse = (s: string) => { const [y, m, d] = s.slice(0, 10).split("-").map(Number); return new Date(Date.UTC(y, m - 1, d)); };
const istToday = () => iso(new Date(Date.now() + 5.5 * 3600e3));
const monthName = (s: string) => parse(s).toLocaleDateString("en-IN", { month: "long", year: "numeric", timeZone: "UTC" });
const dayText = (s: string) => parse(s).toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
const niceDate = (s: string) => parse(s).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function rpc<T>(fn: string, args: Record<string, unknown>): Promise<T> {
  // new secret keys (sb_secret_…) go only in apikey; older service_role keys (JWT) in both headers
  const h: Record<string, string> = { apikey: SB_KEY, "content-type": "application/json" };
  if (!SB_KEY.startsWith("sb_")) h.authorization = "Bearer " + SB_KEY;
  const r = await fetch(SB_URL + "/rest/v1/rpc/" + fn, { method: "POST", headers: h, body: JSON.stringify(args) });
  const t = await r.text();
  if (!r.ok) throw new Error(fn + ": " + t);
  return t ? JSON.parse(t) : (null as T);
}
async function hookSecret(): Promise<string | null> {
  const h: Record<string, string> = { apikey: SB_KEY };
  if (!SB_KEY.startsWith("sb_")) h.authorization = "Bearer " + SB_KEY;
  const r = await fetch(SB_URL + "/rest/v1/email_settings?select=hook_secret&id=eq.1", { headers: h });
  if (!r.ok) return null;
  const rows = await r.json();
  return rows[0]?.hook_secret ?? null;
}

async function sendMail(to: string, subject: string, html: string, text: string, attachments?: { filename: string; content: string }[]) {
  const r = await fetch(RESEND_URL, {
    method: "POST",
    headers: { authorization: "Bearer " + RESEND_KEY, "content-type": "application/json" },
    body: JSON.stringify({ from: FROM, to: [to], reply_to: REPLY_TO, subject, html, text, attachments }),
  });
  const body = await r.json().catch(() => ({}));
  if (!r.ok) { const e = new Error(body?.message || "Resend error " + r.status) as Error & { status?: number }; e.status = r.status; throw e; }
  return body.id as string;
}

/* ---------------- email layout ---------------- */
const C = { green: "#2B6E4D", deep: "#163A28", lime: "#DFF76A", cream: "#F7F5EC", muted: "#5F7266", line: "#E1E6DB" };
function shell(title: string, preheader: string, body: string) {
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title>
<style>@media (max-width:480px){.pad{padding-left:14px!important;padding-right:14px!important}.cell{padding:7px 4px!important;font-size:12px!important}}</style></head>
<body style="margin:0;padding:0;background:${C.cream};font-family:Arial,Helvetica,sans-serif;color:${C.deep}">
<span style="display:none;max-height:0;overflow:hidden;opacity:0">${esc(preheader)}</span>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${C.cream}"><tr><td align="center" style="padding:20px 10px">
<table role="presentation" width="600" cellpadding="0" cellspacing="0" style="max-width:600px;width:100%;background:#ffffff;border-radius:18px;overflow:hidden;border:1px solid ${C.line}">
<tr><td style="background:${C.green};padding:22px 28px" align="left">
  <table role="presentation" cellpadding="0" cellspacing="0"><tr>
    <td style="background:#ffffff;border-radius:50%;padding:6px;line-height:0"><img src="${SITE}/assets/img/logo-farms.png" width="64" height="46" alt="Kanveraw Farms" style="display:block;border:0"></td>
    <td style="padding-left:14px"><div style="font-family:Georgia,serif;font-size:22px;font-weight:bold;color:#ffffff">Kanveraw Farms</div>
      <div style="font-size:11px;letter-spacing:3px;color:${C.lime};font-weight:bold;margin-top:3px">ESTD 2022 · FRESH BUFFALO MILK AT YOUR DOORSTEP</div></td>
  </tr></table>
</td></tr>
<tr><td class="pad" style="padding:26px 28px 8px">${body}</td></tr>
<tr><td style="padding:18px 28px 24px;border-top:1px solid ${C.line};font-size:12px;line-height:18px;color:${C.muted}">
  <b style="color:${C.deep}">Kanveraw Farms</b> · Padmashali Township, Sai Priya Colony, Kapra, Secunderabad 500103 · A.S. Rao Nagar<br>
  Call or WhatsApp <a href="tel:+919010304242" style="color:${C.green}">+91 90103 04242</a> · <a href="mailto:${FARM.email}" style="color:${C.green}">${FARM.email}</a> · <a href="${SITE}" style="color:${C.green}">kanverawfarms.com</a><br>
  You get this email because you are a Kanveraw Farms customer. Reply to this email if anything is wrong.
</td></tr></table></td></tr></table></body></html>`;
}
const h2 = (t: string) => `<h2 style="font-family:Georgia,serif;font-size:19px;color:${C.deep};margin:26px 0 10px">${esc(t)}</h2>`;
const p = (t: string) => `<p style="font-size:15px;line-height:23px;margin:0 0 12px">${t}</p>`;
const btn = (href: string, label: string) => `<a href="${href}" style="display:inline-block;background:${C.lime};color:${C.deep};font-weight:bold;text-decoration:none;padding:11px 20px;border-radius:999px;border:2px solid #1F5139;font-size:14px">${esc(label)}</a>`;
function table(head: string[], rows: string[][], align: string, foot?: string[]) {
  const al = (i: number) => (align[i] === "r" ? "right" : align[i] === "c" ? "center" : "left");
  const cell = (v: string, i: number, tag: string, style: string) => `<${tag} class="cell" align="${al(i)}" style="padding:8px 8px;font-size:13px;white-space:nowrap;${style}">${v}</${tag}>`;
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;border:1px solid ${C.line};border-radius:10px">
  <tr style="background:${C.green}">${head.map((h, i) => cell(esc(h), i, "th", "color:#fff;font-weight:bold")).join("")}</tr>
  ${rows.map((r, k) => `<tr style="background:${k % 2 ? "#FBFAF5" : "#fff"}">${r.length === 1 ? `<td colspan="${head.length}" align="center" style="padding:10px;font-size:13px;color:${C.muted};border-top:1px solid ${C.line}">${r[0]}</td>` : r.map((v, i) => cell(v, i, "td", `border-top:1px solid ${C.line}`)).join("")}</tr>`).join("")}
  ${foot ? `<tr style="background:${C.lime}">${foot.map((v, i) => cell(v, i, "td", "font-weight:bold")).join("")}</tr>` : ""}</table>`;
}
function kv(rows: [string, string, boolean?][]) {
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse">${rows.map(([k, v, strong]) =>
    `<tr><td style="padding:8px 0;border-bottom:1px solid ${C.line};font-size:14px;color:${strong ? C.deep : C.muted};${strong ? "font-weight:bold" : ""}">${k}</td><td align="right" style="padding:8px 0;border-bottom:1px solid ${C.line};font-size:14px;font-weight:bold">${v}</td></tr>`).join("")}</table>`;
}

/* ---------------- welcome ---------------- */
type Welcome = { id: string; name: string; phone: string; email: string; location?: string; address?: string; branch: string; approved: boolean; welcome_sent_at?: string; in_app: boolean; rate: number; upi_id?: string; support_phone: string };
function welcomeMail(c: Welcome) {
  const first = c.name.split(" ")[0];
  const products = PRODUCTS.map((x) => `<td width="50%" valign="top" style="padding:6px">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border:1px solid ${C.line};border-radius:14px;overflow:hidden">
      <tr><td style="line-height:0;background:${C.cream}"><img src="${SITE}/assets/img/email/${x.img}.jpg" width="262" alt="${esc(x.name)}" style="display:block;width:100%;height:auto;border:0"></td></tr>
      <tr><td style="padding:10px 12px 12px"><div style="font-family:Georgia,serif;font-size:16px;font-weight:bold">${esc(x.name)}</div>
        <div style="font-size:12px;line-height:17px;color:${C.muted};margin:4px 0 6px">${esc(x.desc)}</div>
        <div style="font-size:14px;font-weight:bold;color:${C.green}">${esc(x.milk ? money(c.rate) + " / litre (your rate)" : x.price)}</div></td></tr>
    </table></td>`);
  const grid: string[] = [];
  for (let i = 0; i < products.length; i += 2) grid.push(`<tr>${products[i]}${products[i + 1] ?? '<td width="50%"></td>'}</tr>`);
  const services: [string, string, string][] = [
    ["🥛", "Fresh milk at your door every morning", "Milked, chilled and packed the same day on our own farm. We deliver within 5 km of our outlets."],
    ["📱", "Everything in the app", "Set your daily milk, change the quantity, or order extra for a day. Changes for tomorrow are open until 9 PM."],
    ["⏸️", "Pause any time", "Going away? Pause for a day or a date range. No milk and no charge on those days."],
    ["🔔", "Know every delivery", "Each delivery and payment shows in the app, with a message when milk is delivered."],
    ["🧾", "One bill a month", "On the 2nd of every month we email you last month's bill with a PDF. It is also in the app any time."],
    ["💰", "Pay your way", "UPI or cash at the outlet or to our delivery staff. Tap \"I have paid\" in the app and we confirm it."],
  ];
  const body = `
  <h1 style="font-family:Georgia,serif;font-size:26px;line-height:32px;margin:0 0 12px;color:${C.deep}">Welcome to Kanveraw Farms, ${esc(first)}!</h1>
  ${p("Thank you for joining us. Kanveraw Farms began in 2022 with one simple promise: give families the same milk we give our own children. We care for 50 buffaloes on our own 12-acre farm, and we never buy milk from outside, so we know where every drop comes from.")}
  ${c.approved ? "" : `<p style="background:#FFF1C7;color:#7A5300;border-radius:12px;padding:12px 14px;font-size:14px;line-height:20px;margin:0 0 12px"><b>Your account is being checked.</b> We will confirm it soon, usually the same day. You can then set your daily milk and place orders in the app.</p>`}
  ${h2("Your account")}
  ${kv([["Name", esc(c.name)], ["Mobile", "+91 " + esc(c.phone)], ["Email", esc(c.email)], ["Delivery address", esc([c.address, c.location].filter(Boolean).join(", ") || "—")], ["Nearest outlet", esc(OUTLETS[c.branch] ?? c.branch)], ["Your milk rate", money(c.rate) + " / litre"]])}
  ${h2("What we do for you")}
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0">${services.map(([i, t, d]) => `<tr><td valign="top" width="36" style="font-size:22px;padding:6px 0">${i}</td><td style="padding:6px 0 10px"><b style="font-size:15px">${esc(t)}</b><div style="font-size:13px;line-height:19px;color:${C.muted}">${esc(d)}</div></td></tr>`).join("")}</table>
  ${h2("Our products")}
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 -6px">${grid.join("")}</table>
  <p style="font-size:12px;color:${C.muted};margin:8px 0 0">Prices may change with the season. Order milk in the app; for other products, WhatsApp us or visit the outlet.</p>
  ${h2("Pure milk. Nothing added.")}
  ${p("No water, no milk powder, no preservatives and no oxytocin injections. Every litre is tested before it leaves the farm. FSSAI licensed, with veterinary check-ups for every animal. Visitors are welcome: come and see the farm for yourself.")}
  ${h2("Visit or call us")}
  ${p(`<b>Padmashali Township outlet:</b> Sai Priya Colony, Kapra, Secunderabad 500103<br><b>A.S. Rao Nagar outlet</b>, Secunderabad<br>Open every day, 6 AM to 9 PM.`)}
  <p style="margin:16px 0 8px">${btn("https://wa.me/91" + c.support_phone + "?text=" + encodeURIComponent("Hi Kanveraw Farms"), "WhatsApp us")} &nbsp; ${btn("tel:+91" + c.support_phone, "Call +91 " + c.support_phone)}</p>`;
  const text = `Welcome to Kanveraw Farms, ${first}!\n\nYour account\nName: ${c.name}\nMobile: +91 ${c.phone}\nAddress: ${[c.address, c.location].filter(Boolean).join(", ")}\nOutlet: ${OUTLETS[c.branch] ?? c.branch}\nMilk rate: ${money(c.rate)} / litre\n` +
    (c.approved ? "" : "\nYour account is being checked. We will confirm it soon, usually the same day.\n") +
    `\nWhat we do: fresh buffalo milk at your door every morning; set, change or pause your milk in the app; one bill a month on the 2nd; pay by UPI or cash.\n\nProducts: ${PRODUCTS.map((x) => x.name + " (" + (x.milk ? money(c.rate) + "/L" : x.price) + ")").join(", ")}\n\nCall or WhatsApp +91 ${c.support_phone} · ${SITE}`;
  return { subject: `Welcome to Kanveraw Farms, ${first}!`, html: shell("Welcome to Kanveraw Farms", "Your account, our products and how it all works.", body), text };
}

/* ---------------- monthly bill ---------------- */
type Day = { date: string; half: number; one: number; rate: number };
type Bill = {
  customer: { id: string; name: string; phone: string; email: string; location?: string; address?: string; branch: string };
  from: string; to: string; before: number; days: Day[];
  orders: { date: string; half: number; one: number; status: string }[];
  payments: { date: string; mode: string; amount: number }[];
  upi_id?: string; support_phone: string;
};
const ORDER_STATUS: Record<string, string> = { placed: "Waiting", accepted: "Confirmed", delivered: "Delivered", cancelled: "Cancelled", rejected: "Not accepted" };
function figures(b: Bill) {
  const milkL = b.days.reduce((a, d) => a + litresOf(d.half, d.one), 0);
  const milk = b.days.reduce((a, d) => a + litresOf(d.half, d.one) * Number(d.rate), 0);
  const paid = b.payments.reduce((a, x) => a + Number(x.amount), 0);
  const close = Number(b.before) + milk - paid;
  return { milkL, milk, paid, close, before: Number(b.before) };
}
function billMail(b: Bill) {
  const f = figures(b), c = b.customer, month = monthName(b.from), prevMonth = monthName(iso(new Date(parse(b.from).getTime() - 86400e3)));
  const first = c.name.split(" ")[0], due = f.close > 0.009, adv = f.close < -0.009;
  const big = due ? money(f.close) : adv ? money(-f.close) : money(0);
  const dayRows = b.days.map((d) => { const l = litresOf(d.half, d.one); return [esc(dayText(d.date)), String(d.half || "—"), String(d.one || "—"), litres(l), money(Number(d.rate)), money(l * Number(d.rate))]; });
  const halfT = b.days.reduce((a, d) => a + d.half, 0), oneT = b.days.reduce((a, d) => a + d.one, 0);
  const body = `
  <h1 style="font-family:Georgia,serif;font-size:24px;line-height:30px;margin:0 0 6px">Your milk bill for ${esc(month)}</h1>
  ${p(`Hi ${esc(first)}, here is your bill for ${esc(month)}. The PDF copy is attached, and the same bill is in the app under Bills.`)}
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${C.green};border-radius:16px"><tr><td style="padding:18px 20px">
    <div style="font-size:13px;color:#CDE5D5;font-weight:bold">${due ? "Total to pay" : adv ? "Advance with us" : "Nothing to pay"}</div>
    <div style="font-family:Georgia,serif;font-size:34px;font-weight:bold;color:${C.lime};margin:4px 0">${big}</div>
    <div style="font-size:13px;color:#ffffff">${litres(f.milkL)} of milk on ${b.days.length} day${b.days.length === 1 ? "" : "s"} in ${esc(month)}</div>
  </td></tr></table>
  ${h2("Summary")}
  ${kv([
    [f.before < -0.009 ? `Advance from ${esc(prevMonth)}` : `Balance due from ${esc(prevMonth)}`, (f.before < -0.009 ? "– " + money(-f.before) : money(f.before))],
    [`Milk in ${esc(month)} (${litres(f.milkL)})`, money(f.milk)],
    [`Payments received in ${esc(month)}`, (f.paid ? "– " : "") + money(f.paid)],
    [due ? "Total to pay" : adv ? "Advance with us" : "Total to pay", big, true],
  ])}
  ${h2("Milk delivered, day by day")}
  ${table(["Date", "½ L", "1 L", "Litres", "Rate / L", "Amount"], dayRows.length ? dayRows : [["No milk was delivered this month."]], "lccrrr", dayRows.length ? ["Total", String(halfT), String(oneT), litres(f.milkL), "", money(f.milk)] : undefined)}
  ${b.orders.length ? h2("Orders from the app") + table(["Date", "Milk", "Status"], b.orders.map((o) => [esc(dayText(o.date)), esc(qtyText(o.half, o.one)), esc(ORDER_STATUS[o.status] ?? o.status)]), "llr") +
    `<p style="font-size:12px;color:${C.muted};margin:6px 0 0">Delivered orders are already in the day-by-day milk above.</p>` : ""}
  ${h2("Payments received")}
  ${table(["Date", "Mode", "Amount"], b.payments.length ? b.payments.map((x) => [esc(dayText(x.date)), x.mode === "upi" ? "UPI" : "Cash", money(Number(x.amount))]) : [["No payments this month."]], "llr", b.payments.length ? ["Total", "", money(f.paid)] : undefined)}
  ${h2("How to pay")}
  ${due ? "" : p(adv ? `You have ${money(-f.close)} in advance with us, so there is nothing to pay. It will be used for next month's milk.` : "Your bill is fully paid. Thank you!")}
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
    ${b.upi_id ? `<tr><td valign="top" width="34" style="font-size:20px;padding:6px 0">📲</td><td style="padding:6px 0 10px;font-size:14px;line-height:20px"><b>UPI</b> to <b>${esc(b.upi_id)}</b> (Kanveraw Farms) from any UPI app: Google Pay, PhonePe, Paytm or BHIM.</td></tr>` :
      `<tr><td valign="top" width="34" style="font-size:20px;padding:6px 0">📲</td><td style="padding:6px 0 10px;font-size:14px;line-height:20px"><b>UPI</b> at the outlet or to our delivery staff: scan our QR code.</td></tr>`}
    <tr><td valign="top" width="34" style="font-size:20px;padding:6px 0">💵</td><td style="padding:6px 0 10px;font-size:14px;line-height:20px"><b>Cash</b> at our outlet (${esc(OUTLETS[c.branch] ?? "Padmashali Township, Kapra")}, 6 AM to 9 PM) or to our delivery staff.</td></tr>
    <tr><td valign="top" width="34" style="font-size:20px;padding:6px 0">✅</td><td style="padding:6px 0 10px;font-size:14px;line-height:20px">After paying, tap <b>"I have paid"</b> in the app (Bills), or WhatsApp us. We confirm it and it shows on your bill.</td></tr>
  </table>
  <p style="margin:14px 0 8px">${btn("https://wa.me/91" + b.support_phone + "?text=" + encodeURIComponent("Hi Kanveraw Farms, about my " + month + " bill"), "Questions? WhatsApp us")}</p>`;
  const text = `Kanveraw Farms – milk bill for ${month}\n\nHi ${first},\n` +
    `${f.before < -0.009 ? "Advance from " + prevMonth + ": " + money(-f.before) : "Balance due from " + prevMonth + ": " + money(f.before)}\n` +
    `Milk in ${month} (${litres(f.milkL)}): ${money(f.milk)}\nPayments received in ${month}: ${money(f.paid)}\n${due ? "Total to pay" : adv ? "Advance with us" : "Total to pay"}: ${big}\n\n` +
    `Milk delivered:\n${b.days.map((d) => dayText(d.date) + ": " + qtyText(d.half, d.one) + " = " + money(litresOf(d.half, d.one) * Number(d.rate))).join("\n") || "None"}\n\n` +
    `Payments:\n${b.payments.map((x) => dayText(x.date) + ": " + money(Number(x.amount)) + " (" + (x.mode === "upi" ? "UPI" : "cash") + ")").join("\n") || "None"}\n\n` +
    `Pay by ${b.upi_id ? "UPI to " + b.upi_id + ", " : "UPI, "}or cash at the outlet or to our delivery staff, then tap "I have paid" in the app.\nCall or WhatsApp +91 ${b.support_phone}`;
  return { subject: `Your Kanveraw Farms milk bill for ${month}: ${due ? money(f.close) + " to pay" : adv ? "advance " + money(-f.close) : "fully paid"}`, html: shell("Milk bill " + month, `${month}: ${litres(f.milkL)} of milk. ${due ? "Total to pay " + money(f.close) : "Nothing to pay"}.`, body), text };
}

/* ---------------- the bill PDF (same layout as the admin panel and the app) ---------------- */
let assets: Promise<{ font: { normal: string; bold: string }; logo: { data: string; ratio: number } | null }> | null = null;
function loadAssets() {
  return assets ?? (assets = (async () => {
    const js = await (await fetch(SITE + "/assets/vendor/pdf-font.js")).text();
    const font = { normal: /normal:\s*"([^"]+)"/.exec(js)![1], bold: /bold:\s*"([^"]+)"/.exec(js)![1] };
    let logo = null;
    try {
      const buf = new Uint8Array(await (await fetch(SITE + "/assets/img/logo-farms.png")).arrayBuffer());
      const dv = new DataView(buf.buffer), w = dv.getUint32(16), h = dv.getUint32(20); // PNG size from the IHDR chunk
      let bin = ""; for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
      logo = { data: "data:image/png;base64," + btoa(bin), ratio: h / w };
    } catch { logo = null; } // a bill without the logo is better than no bill
    return { font, logo };
  })().catch((e) => { assets = null; throw e; }));
}
const GREEN = [43, 110, 77], DEEP = [22, 58, 40], LIME = [225, 247, 120], CREAM = [248, 245, 236], GREY = [95, 114, 102], LINE = [225, 230, 219];
// the PDF font has Latin letters and ₹ only: other letters (e.g. a name in Telugu) are left out
const pdfText = (s: unknown) => { const t = String(s ?? "").replace(/[^\x20-\x7e\u00a1-\u00ac\u00ae-\u017f\u20b9\u2013\u2014\u2018\u2019\u201c\u201d\u2022\u2026\s]/g, "").replace(/\s+/g, " ").trim(); return t || "-"; };
const cellText = (v: unknown) => (v === "" || v == null ? "" : pdfText(v));
async function billPdf(b: Bill): Promise<string> {
  const { font, logo } = await loadAssets();
  const f = figures(b), c = b.customer, M = 14, FONT = "NotoSans";
  // deno-lint-ignore no-explicit-any
  const doc: any = new jsPDF({ unit: "mm", format: "a4", compress: true });
  for (const st of ["normal", "bold"] as const) { doc.addFileToVFS(FONT + "-" + st + ".ttf", font[st]); doc.addFont(FONT + "-" + st + ".ttf", FONT, st); }
  const W = doc.internal.pageSize.getWidth(), H = doc.internal.pageSize.getHeight();
  const put = (text: string, x: number, y: number, pt: number, bold: boolean, rgb: number[], align = "left", maxW?: number) => {
    doc.setFont(FONT, bold ? "bold" : "normal"); doc.setFontSize(pt); doc.setTextColor(rgb[0], rgb[1], rgb[2]);
    const rows = maxW ? doc.splitTextToSize(pdfText(text), maxW) : [pdfText(text)];
    doc.text(rows, x, y, { align }); return rows.length;
  };
  let y = M, tx = M;
  if (logo) { const lw = 30; doc.addImage(logo.data, "PNG", M, y, lw, lw * logo.ratio); tx = M + lw + 5; }
  put(FARM.name, tx, y + 5.5, 15, true, DEEP);
  FARM.lines.forEach((l, i) => put(l, tx, y + 10.5 + i * 4.2, 8.5, false, GREY));
  y += Math.max(logo ? 30 * logo.ratio : 0, 20) + 4;
  doc.setDrawColor(GREEN[0], GREEN[1], GREEN[2]); doc.setLineWidth(0.7); doc.line(M, y, W - M, y);
  y += 8;
  put("Milk Bill", M, y, 14, true, GREEN);
  put(monthName(b.from) + " (" + niceDate(b.from) + " – " + niceDate(b.to) + ")", W - M, y - 1.5, 9.5, true, DEEP, "right");
  put("Outlet: " + (c.branch === "asrao" ? "A.S. Rao Nagar" : "Padmashali Township"), W - M, y + 3, 8.5, false, GREY, "right");
  y += 7;
  y += (put(c.name, M, y, 12, true, DEEP, "left", 120) - 1) * 5 + 4.8;
  ["Phone: " + c.phone, c.location ? "Location: " + c.location : "", c.address ? "Address: " + c.address : ""].filter(Boolean).forEach((l) => { y += put(l, M, y, 9, false, GREY, "left", 170) * 4.4; });
  const endLabel = f.close < -0.009 ? "Advance with us" : "Total to pay", endText = money(Math.abs(f.close) < 0.009 ? 0 : Math.abs(f.close));
  const stats: [string, string, boolean?][] = [[f.before < -0.009 ? "Advance from before" : "Due from before", money(Math.abs(f.before))], ["Milk (" + litres(f.milkL) + ")", money(f.milk)], ["Paid this month", money(f.paid)], [endLabel, endText, true]];
  const gap = 3, bw = (W - 2 * M - gap * 3) / 4, bh = 14;
  stats.forEach((s, i) => {
    const bx = M + i * (bw + gap), col = s[2] ? GREEN : CREAM;
    doc.setFillColor(col[0], col[1], col[2]); doc.roundedRect(bx, y, bw, bh, 2, 2, "F");
    put(s[0], bx + 3, y + 5, 7.5, false, s[2] ? [205, 229, 213] : GREY);
    put(s[1], bx + 3, y + 11, 12, true, s[2] ? LIME : DEEP);
  });
  y += bh + 6;
  const tables: { title: string; head: string[]; align: string; rows: (string | number)[][]; foot?: (string | number)[]; empty: string }[] = [
    { title: "Day-wise milk", head: ["Date", "½ L packets", "1 L packets", "Litres", "Rate / L", "Amount"], align: "lccrrr",
      rows: b.days.map((d) => { const l = litresOf(d.half, d.one); return [dayText(d.date) + ", " + d.date.slice(0, 4), d.half, d.one, litres(l), money(Number(d.rate)), money(l * Number(d.rate))]; }),
      foot: ["Total", b.days.reduce((a, d) => a + d.half, 0), b.days.reduce((a, d) => a + d.one, 0), litres(f.milkL), "", money(f.milk)], empty: "No milk delivered this month." },
  ];
  if (b.orders.length) tables.push({ title: "Orders from the app", head: ["Date", "Milk", "Status"], align: "llr", rows: b.orders.map((o) => [dayText(o.date), qtyText(o.half, o.one), ORDER_STATUS[o.status] ?? o.status]), empty: "" });
  tables.push({ title: "Payments received", head: ["Date", "Mode", "Amount"], align: "llr", rows: b.payments.map((x) => [dayText(x.date), x.mode === "upi" ? "UPI" : "Cash", money(Number(x.amount))]), foot: ["Total paid", "", money(f.paid)], empty: "No payments this month." });
  tables.push({ title: "Balance", head: ["Details", "Amount"], align: "lr", rows: [f.before < -0.009 ? ["Advance from before", "– " + money(-f.before)] : ["Balance due from before", money(f.before)], ["Milk this month", money(f.milk)], ["Paid this month", (f.paid ? "– " : "") + money(f.paid)]], foot: [endLabel, endText], empty: "" });
  for (const t of tables) {
    if (y > H - 45) { doc.addPage(); y = M + 4; }
    put(t.title, M, y + 3, 11, true, DEEP); y += 6;
    const none = !t.rows.length, styles: Record<number, { halign: string }> = {};
    t.head.forEach((_, i) => { styles[i] = { halign: ({ r: "right", c: "center" } as Record<string, string>)[t.align[i]] || "left" }; });
    doc.autoTable({
      startY: y, margin: { left: M, right: M, top: M, bottom: 16 },
      head: [t.head], body: none ? [[{ content: t.empty, colSpan: t.head.length, styles: { halign: "center", textColor: GREY } }]] : t.rows.map((r) => r.map(cellText)),
      foot: !none && t.foot ? [t.foot.map(cellText)] : [], showFoot: "lastPage", rowPageBreak: "avoid", theme: "plain",
      styles: { font: FONT, fontSize: 8.8, cellPadding: { top: 1.7, bottom: 1.7, left: 2, right: 2 }, textColor: DEEP, lineColor: LINE, lineWidth: { bottom: 0.2 }, overflow: "linebreak", valign: "middle" },
      headStyles: { fillColor: GREEN, textColor: [255, 255, 255], fontStyle: "bold" }, footStyles: { fillColor: LIME, textColor: DEEP, fontStyle: "bold" },
      alternateRowStyles: { fillColor: [251, 250, 245] }, columnStyles: none ? {} : styles,
      // deno-lint-ignore no-explicit-any
      didParseCell: (d: any) => { if (d.section !== "body" && !none && styles[d.column.index]) d.cell.styles.halign = styles[d.column.index].halign; },
    });
    y = doc.lastAutoTable.finalY + 8;
  }
  const notes = ["How to pay: " + (b.upi_id ? "UPI to " + b.upi_id + ", or " : "UPI or ") + "cash at the outlet or to our delivery staff. After paying, tap \"I have paid\" in the app.", "Questions about this bill? Call or WhatsApp +91 " + b.support_phone + "."];
  for (const n of notes) { if (y > H - 24) { doc.addPage(); y = M + 4; } y += put(n, M, y, 8.8, false, GREY, "left", W - 2 * M) * 4.4 + 1; }
  const pages = doc.internal.getNumberOfPages(), made = new Date().toLocaleString("en-IN", { day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit", timeZone: "Asia/Kolkata" });
  for (let i = 1; i <= pages; i++) { doc.setPage(i); put("Made on " + made, M, H - 8, 7.5, false, GREY); put("Page " + i + " of " + pages, W - M, H - 8, 7.5, false, GREY, "right"); }
  doc.setProperties({ title: "Milk Bill " + monthName(b.from), author: FARM.name });
  return doc.output("datauristring").split(",")[1];
}

/* ---------------- jobs ---------------- */
async function sendWelcome(cid: string, force: boolean) {
  const c = await rpc<Welcome | null>("email_welcome_data", { cid });
  if (!c || !c.email) return { skipped: "no email" };
  if (c.welcome_sent_at && !force) return { skipped: "already sent" };
  const m = welcomeMail(c);
  try {
    const id = await sendMail(c.email, m.subject, m.html, m.text);
    await rpc("email_mark", { cid, p_kind: "welcome", p_period: null, p_status: "sent", p_email: c.email, p_resend_id: id, p_error: null });
    return { sent: 1 };
  } catch (e) {
    await rpc("email_mark", { cid, p_kind: "welcome", p_period: null, p_status: "failed", p_email: c.email, p_resend_id: null, p_error: String((e as Error).message) });
    throw e;
  }
}

async function sendBills(body: { customer_id?: string; month?: string; force?: boolean }) {
  const start = Date.now();
  let from: string;
  if (body.month) from = body.month.slice(0, 8) + "01";
  else { const t = parse(istToday()); from = iso(new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() - 1, 1))); }
  const f = parse(from), to = iso(new Date(Date.UTC(f.getUTCFullYear(), f.getUTCMonth() + 1, 0)));
  const ids = body.customer_id ? [body.customer_id] : await rpc<string[]>("email_bill_customers", { p_from: from, p_to: to });
  const done = new Set(body.force ? [] : await rpc<string[]>("email_sent", { p_kind: "bill", p_period: from }));
  const out = { month: from, sent: 0, failed: 0, skipped: 0, left: 0 };
  for (const cid of ids) {
    if (done.has(cid)) { out.skipped++; continue; }
    if (Date.now() - start > 110e3) { out.left++; continue; } // the next run (3rd–5th) sends the rest
    const b = await rpc<Bill | null>("email_bill", { cid, p_from: from, p_to: to });
    if (!b || !b.customer.email) { out.skipped++; continue; }
    try {
      const m = billMail(b), pdf = await billPdf(b);
      const file = ("KanveRAW-Bill-" + pdfText(b.customer.name) + "-" + from.slice(0, 7)).replace(/[\s.,'’&\\/:*?"<>|]+/g, "-").replace(/-+/g, "-") + ".pdf";
      const id = await sendMail(b.customer.email, m.subject, m.html, m.text, [{ filename: file, content: pdf }]);
      await rpc("email_mark", { cid, p_kind: "bill", p_period: from, p_status: "sent", p_email: b.customer.email, p_resend_id: id, p_error: null });
      out.sent++;
    } catch (e) {
      out.failed++;
      await rpc("email_mark", { cid, p_kind: "bill", p_period: from, p_status: "failed", p_email: b.customer.email, p_resend_id: null, p_error: String((e as Error).message) });
      if ((e as { status?: number }).status === 429) { out.left += ids.length - ids.indexOf(cid) - 1; break; } // daily limit reached: try again tomorrow
    }
    await sleep(600); // Resend allows about 2 emails a second
  }
  return out;
}

async function handler(req: Request): Promise<Response> {
  const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json" } });
  if (req.method !== "POST") return json({ error: "POST only" }, 405);
  const secret = req.headers.get("x-hook-secret");
  if (!secret || secret !== (await hookSecret())) return json({ error: "Not allowed" }, 401);
  if (!RESEND_KEY) return json({ error: "Add the RESEND_API_KEY secret to this function" }, 500);
  const body = await req.json().catch(() => ({}));
  try {
    if (body.type === "welcome" && body.customer_id) return json(await sendWelcome(body.customer_id, !!body.force));
    if (body.type === "monthly") return json(await sendBills(body));
    return json({ error: "Unknown type" }, 400);
  } catch (e) {
    console.error(e);
    return json({ error: String((e as Error).message) }, 500);
  }
}

const LOCAL_PORT = Deno.env.get("LOCAL_PORT"); // tests only
if (LOCAL_PORT) Deno.serve({ port: Number(LOCAL_PORT) }, handler);
else Deno.serve(handler);
