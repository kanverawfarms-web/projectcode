/* ==========================================================
   Kanveraw Farms – Admin Dashboard
   ----------------------------------------------------------
   SETTINGS: edit the values in CONFIG below.
   - REQUIRE_LOGIN: false = clicking "Admin" opens the dashboard
     directly (demo mode). Set true to show the login screen.
   - SUPABASE_URL / SUPABASE_ANON_KEY: leave empty to save data in
     this browser only. Fill both (after running supabase/schema.sql)
     to save everything in the Supabase database.
   ========================================================== */
(function () {
  "use strict";

  var CONFIG = {
    REQUIRE_LOGIN: false,
    DEMO_ADMIN: { email: "admin@kanverawfarms.com", password: "admin123" }, // dummy credentials
    SUPABASE_URL: "https://vexfilwtjylluamjzpwo.supabase.co", // KanveRAW Milk project
    SUPABASE_ANON_KEY: "sb_publishable_Y0saML5saRLTX0PdSphygA_r9XYm_TU",
    DEFAULT_PRICE: 70,   // ₹ per litre, used only if no price is set yet
    MAX_QTY: 99
  };

  /* ---------- helpers ---------- */
  var $ = function (s, c) { return (c || document).querySelector(s); };
  var $$ = function (s, c) { return Array.prototype.slice.call((c || document).querySelectorAll(s)); };
  var pad = function (n) { return (n < 10 ? "0" : "") + n; };
  var toISO = function (d) { return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()); };
  var parseISO = function (s) { var p = s.split("-"); return new Date(+p[0], +p[1] - 1, +p[2]); };
  var addDays = function (s, n) { var d = parseISO(s); d.setDate(d.getDate() + n); return toISO(d); };
  var todayISO = function () { return toISO(new Date()); };
  var daysBetween = function (a, b) { return Math.round((parseISO(b) - parseISO(a)) / 86400000); };
  var niceDate = function (s, withDay) {
    return parseISO(s).toLocaleDateString("en-IN", withDay ? { weekday: "short", day: "numeric", month: "short", year: "numeric" } : { day: "numeric", month: "short", year: "numeric" });
  };
  var money = function (n) { return "₹" + (Math.round(n * 100) / 100).toLocaleString("en-IN", { maximumFractionDigits: 2 }); };
  var litres = function (n) { return (Math.round(n * 10) / 10).toLocaleString("en-IN") + " L"; };
  var esc = function (s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  };
  var qty = function (v) { var n = parseInt(v, 10); return isNaN(n) || n < 0 ? 0 : Math.min(n, CONFIG.MAX_QTY); };
  var litresOf = function (half, one) { return half * 0.5 + one; };
  // Phone numbers are the customer ID: keep digits only, drop a leading 91 / 0 on Indian numbers
  var normPhone = function (p) {
    var d = String(p || "").replace(/\D/g, "");
    if (d.length === 12 && d.indexOf("91") === 0) d = d.slice(2);
    if (d.length === 11 && d.charAt(0) === "0") d = d.slice(1);
    return d;
  };
  // The two milk outlets. "inventory" is the third section (curd purchases).
  var BRANCHES = { padmashali: "Padmashali Township", asrao: "A.S. Rao Nagar" };
  var ALL_FROM = "2000-01-01"; // start of "All time"
  var branchOf = function (c) { return c.branch || "padmashali"; }; // rows saved before locations existed
  var SETUP_MSG = "The database needs an update. In the Supabase SQL Editor run supabase/2026-12-locations-sales-inventory.sql, then supabase/2026-12-customer-rates.sql.";
  var uid = function () { return "c_" + Date.now().toString(36) + Math.random().toString(36).slice(2, 8); };

  var toastTimer;
  function toast(msg, isError) {
    var t = $("#toast");
    t.textContent = msg;
    t.classList.toggle("is-error", !!isError);
    t.classList.add("is-show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.classList.remove("is-show"); }, 2600);
  }

  /* ==========================================================
     STORAGE LAYER – same interface for browser and Supabase
     ========================================================== */
  function LocalStore() {
    var KEY = "kf_admin_db_v1";
    function load() {
      try {
        var d = JSON.parse(localStorage.getItem(KEY));
        if (d && d.customers) return Object.assign({ cash: [], payments: [], purchases: [], plans: [], custRates: [], nextId: 1 }, d);
      } catch (e) { /* ignore */ }
      return { customers: [], entries: {}, prices: [], cash: [], payments: [], purchases: [], plans: [], custRates: [], nextId: 1 };
    }
    var db = load();
    // every price belongs to a rate group; group 1 = Standard
    if (!db.plans.some(function (p) { return String(p.id) === "1"; })) db.plans.unshift({ id: 1, name: "Standard" });
    db.prices.forEach(function (p) { if (p.plan_id == null) p.plan_id = 1; });
    if (db.nextId < 2) db.nextId = 2;
    var same = function (a, b) { return String(a) === String(b); };
    function persist() {
      try { localStorage.setItem(KEY, JSON.stringify(db)); }
      catch (e) { throw new Error("Could not save in this browser (storage blocked or full)."); }
    }
    var ek = function (cid, date) { return cid + "|" + date; };
    var inRange = function (d, from, to) { return d >= from && d <= to; };
    var byDate = function (f) { return function (a, b) { return a[f] < b[f] ? -1 : a[f] > b[f] ? 1 : a.id - b.id; }; };
    var add = function (list, row) { row = Object.assign({ id: db.nextId++, created_at: new Date().toISOString() }, row); db[list].push(row); persist(); return Promise.resolve(row); };
    var del = function (list, id) { db[list] = db[list].filter(function (x) { return String(x.id) !== String(id); }); persist(); return Promise.resolve(); };

    return {
      kind: "local",
      getCustomers: function () {
        return Promise.resolve(db.customers.slice().sort(function (a, b) { return a.name.localeCompare(b.name); }));
      },
      saveCustomer: function (c) {
        var phone = normPhone(c.phone);
        var dup = !/^0*$/.test(phone) && db.customers.some(function (x) { return normPhone(x.phone) === phone && branchOf(x) === branchOf(c) && x.id !== c.id; });
        if (dup) return Promise.reject({ code: "duplicate" });
        if (c.id) {
          db.customers = db.customers.map(function (x) { return x.id === c.id ? Object.assign({}, x, c) : x; });
        } else {
          c = Object.assign({}, c, { id: uid(), created_at: new Date().toISOString() });
          db.customers.push(c);
        }
        persist();
        return Promise.resolve(c);
      },
      deleteCustomer: function (id) {
        db.customers = db.customers.filter(function (x) { return x.id !== id; });
        Object.keys(db.entries).forEach(function (k) { if (k.indexOf(id + "|") === 0) delete db.entries[k]; });
        db.payments = db.payments.filter(function (x) { return x.customer_id !== id; });
        db.custRates = db.custRates.filter(function (x) { return x.customer_id !== id; });
        persist();
        return Promise.resolve();
      },
      getEntriesByDate: function (date) {
        var out = [];
        Object.keys(db.entries).forEach(function (k) { if (db.entries[k].delivery_date === date) out.push(db.entries[k]); });
        return Promise.resolve(out);
      },
      getEntriesForCustomer: function (cid, from, to) {
        var out = [];
        Object.keys(db.entries).forEach(function (k) {
          var e = db.entries[k];
          if (e.customer_id === cid && e.delivery_date >= from && e.delivery_date <= to) out.push(e);
        });
        out.sort(function (a, b) { return a.delivery_date < b.delivery_date ? -1 : 1; });
        return Promise.resolve(out);
      },
      // every customer's entries between two dates (inclusive)
      getEntriesInRange: function (from, to) {
        var out = [];
        Object.keys(db.entries).forEach(function (k) {
          var e = db.entries[k];
          if (e.delivery_date >= from && e.delivery_date <= to) out.push(e);
        });
        out.sort(function (a, b) { return a.delivery_date < b.delivery_date ? -1 : a.delivery_date > b.delivery_date ? 1 : 0; });
        return Promise.resolve(out);
      },
      upsertEntries: function (list) {
        list.forEach(function (e) {
          var k = ek(e.customer_id, e.delivery_date);
          if (!e.half_qty && !e.one_qty) delete db.entries[k];
          else db.entries[k] = { customer_id: e.customer_id, delivery_date: e.delivery_date, half_qty: e.half_qty, one_qty: e.one_qty };
        });
        persist();
        return Promise.resolve();
      },
      getPrices: function () {
        return Promise.resolve(db.prices.slice().sort(function (a, b) { return a.effective_from < b.effective_from ? -1 : a.effective_from > b.effective_from ? 1 : 0; }));
      },
      setPrice: function (p) {
        var plan = p.plan_id == null ? 1 : p.plan_id;
        db.prices = db.prices.filter(function (x) { return !(same(x.plan_id, plan) && x.effective_from === p.effective_from); });
        db.prices.push({ plan_id: plan, effective_from: p.effective_from, price_per_litre: p.price_per_litre });
        persist();
        return Promise.resolve();
      },
      deletePrice: function (plan, from) {
        db.prices = db.prices.filter(function (x) { return !(same(x.plan_id, plan) && x.effective_from === from); });
        persist();
        return Promise.resolve();
      },
      // ---- rate groups and each customer's group (from a date) ----
      getPlans: function () { return Promise.resolve(db.plans.slice()); },
      savePlan: function (p) {
        var name = p.name.trim();
        if (db.plans.some(function (x) { return x.name.toLowerCase() === name.toLowerCase() && !same(x.id, p.id); })) return Promise.reject({ code: "dupname" });
        if (p.id != null) { db.plans.forEach(function (x) { if (same(x.id, p.id)) x.name = name; }); persist(); return Promise.resolve(p); }
        var row = { id: db.nextId++, name: name };
        db.plans.push(row); persist();
        return Promise.resolve(row);
      },
      deletePlan: function (id) {
        if (db.custRates.some(function (r) { return same(r.plan_id, id); })) return Promise.reject({ code: "inuse" });
        db.plans = db.plans.filter(function (x) { return !same(x.id, id); });
        db.prices = db.prices.filter(function (x) { return !same(x.plan_id, id); });
        persist();
        return Promise.resolve();
      },
      getCustomerRates: function () { return Promise.resolve(db.custRates.slice()); },
      setCustomerRate: function (r) {
        db.custRates = db.custRates.filter(function (x) { return !(same(x.customer_id, r.customer_id) && x.effective_from === r.effective_from); });
        db.custRates.push({ customer_id: r.customer_id, effective_from: r.effective_from, plan_id: r.plan_id });
        persist();
        return Promise.resolve();
      },
      deleteCustomerRate: function (cid, from) {
        db.custRates = db.custRates.filter(function (x) { return !(same(x.customer_id, cid) && x.effective_from === from); });
        persist();
        return Promise.resolve();
      },
      // ---- paid (cash / UPI) sales ----
      getCashSales: function (branch, from, to) {
        return Promise.resolve(db.cash.filter(function (x) { return x.branch === branch && inRange(x.sale_date, from, to); }).sort(byDate("sale_date")));
      },
      addCashSale: function (row) { return add("cash", row); },
      deleteCashSale: function (id) { return del("cash", id); },
      // ---- payments from credit customers ----
      getPayments: function (branch, from, to) {
        return Promise.resolve(db.payments.filter(function (x) { return x.branch === branch && inRange(x.pay_date, from, to); }).sort(byDate("pay_date")));
      },
      addPayment: function (row) { return add("payments", row); },
      deletePayment: function (id) { return del("payments", id); },
      // credit milk (at the price of each day) and payments per customer, all time
      getBalances: function () {
        var m = {};
        var get = function (cid) { return m[cid] || (m[cid] = { customer_id: cid, credit_total: 0, paid_total: 0 }); };
        Object.keys(db.entries).forEach(function (k) {
          var e = db.entries[k];
          get(e.customer_id).credit_total += litresOf(e.half_qty, e.one_qty) * rateFor(e.delivery_date, e.customer_id);
        });
        db.payments.forEach(function (p) { get(p.customer_id).paid_total += Number(p.amount); });
        return Promise.resolve(Object.keys(m).map(function (k) { return m[k]; }));
      },
      // ---- inventory purchases ----
      getPurchases: function (from, to) {
        return Promise.resolve(db.purchases.filter(function (x) { return inRange(x.purchase_date, from, to); }).sort(byDate("purchase_date")));
      },
      addPurchase: function (row) { return add("purchases", Object.assign({}, row, { total: Math.round(row.quantity * row.price_per_unit * 100) / 100 })); },
      deletePurchase: function (id) { return del("purchases", id); },
      reset: function () { db = { customers: [], entries: {}, prices: [], cash: [], payments: [], purchases: [], plans: [{ id: 1, name: "Standard" }], custRates: [], nextId: 2 }; persist(); return Promise.resolve(); }
    };
  }

  function SupabaseStore(url, key) {
    var sb = window.supabase.createClient(url, key);
    var check = function (res) { if (res.error) throw res.error; return res.data; };
    // the new tables/columns exist only after the 2026-12 SQL update has been run
    var checkNew = function (res) {
      var e = res.error;
      if (e && (e.code === "42P01" || e.code === "42703" || e.code === "PGRST204" || e.code === "PGRST205" || /does not exist|Could not find/i.test(e.message || ""))) throw new Error(SETUP_MSG);
      return check(res);
    };
    // Supabase returns at most 1000 rows per request: fetch page by page
    var paged = function (build) {
      var PAGE = 1000, all = [];
      function page(start) {
        return build().range(start, start + PAGE - 1).then(checkNew).then(function (rows) {
          all = all.concat(rows);
          return rows.length === PAGE ? page(start + PAGE) : all;
        });
      }
      return page(0);
    };
    var num = function (fields) { return function (rows) { rows.forEach(function (r) { fields.forEach(function (f) { r[f] = Number(r[f]); }); }); return rows; }; };
    return {
      kind: "supabase",
      signIn: function (email, password) {
        return sb.auth.signInWithPassword({ email: email, password: password }).then(function (res) {
          if (res.error) throw { code: "badlogin", detail: res.error };
          return sb.rpc("is_admin");
        }).then(function (res) {
          if (res.error || res.data !== true) {
            return sb.auth.signOut().then(function () {
              throw { code: res.error ? "setup" : "notadmin", detail: res.error };
            });
          }
        });
      },
      signOut: function () { return sb.auth.signOut(); },
      // Email a password-reset link that brings the user back to this page
      sendReset: function (email) {
        var back = window.location.origin + window.location.pathname;
        return sb.auth.resetPasswordForEmail(email, { redirectTo: back }).then(function (res) {
          if (res.error) throw res.error;
        });
      },
      updatePassword: function (password) {
        return sb.auth.updateUser({ password: password }).then(function (res) {
          if (res.error) throw res.error;
        });
      },
      onRecovery: function (cb) {
        sb.auth.onAuthStateChange(function (event) { if (event === "PASSWORD_RECOVERY") cb(); });
      },
      hasSession: function () {
        return sb.auth.getSession().then(function (res) { return !!(res.data && res.data.session); });
      },
      getCustomers: function () {
        return sb.from("customers").select("*").order("name").then(check);
      },
      saveCustomer: function (c) {
        var row = { name: c.name, phone: c.phone, email: c.email || null, location: c.location, address: c.address || null };
        if (!c.id) row.branch = c.branch; // a customer stays in the location they were added to
        var q = c.id ? sb.from("customers").update(row).eq("id", c.id) : sb.from("customers").insert(row);
        return q.select().single().then(function (res) {
          if (res.error && res.error.code === "23505") throw { code: /email/i.test(res.error.message + (res.error.details || "")) ? "dupemail" : "duplicate" };
          if (res.error && res.error.code === "23502") throw new Error(SETUP_MSG);
          return checkNew(res);
        });
      },
      deleteCustomer: function (id) {
        return sb.from("customers").delete().eq("id", id).then(check);
      },
      getEntriesByDate: function (date) {
        return sb.from("deliveries").select("customer_id, delivery_date, half_qty, one_qty").eq("delivery_date", date).then(check);
      },
      getEntriesForCustomer: function (cid, from, to) {
        return sb.from("deliveries").select("customer_id, delivery_date, half_qty, one_qty")
          .eq("customer_id", cid).gte("delivery_date", from).lte("delivery_date", to).order("delivery_date").then(check);
      },
      // every customer's entries between two dates; fetched in pages because
      // Supabase returns at most 1000 rows per request
      getEntriesInRange: function (from, to) {
        var PAGE = 1000, all = [];
        function page(start) {
          return sb.from("deliveries").select("customer_id, delivery_date, half_qty, one_qty")
            .gte("delivery_date", from).lte("delivery_date", to)
            .order("delivery_date").order("id")
            .range(start, start + PAGE - 1)
            .then(check)
            .then(function (rows) {
              all = all.concat(rows);
              return rows.length === PAGE ? page(start + PAGE) : all;
            });
        }
        return page(0);
      },
      upsertEntries: function (list) {
        var keep = list.filter(function (e) { return e.half_qty || e.one_qty; });
        var drop = list.filter(function (e) { return !e.half_qty && !e.one_qty; });
        var jobs = [];
        if (keep.length) jobs.push(sb.from("deliveries").upsert(keep, { onConflict: "customer_id,delivery_date" }).then(check));
        drop.forEach(function (e) {
          jobs.push(sb.from("deliveries").delete().eq("customer_id", e.customer_id).eq("delivery_date", e.delivery_date).then(check));
        });
        return Promise.all(jobs);
      },
      getPrices: function () {
        return sb.from("milk_prices").select("*").order("effective_from").then(function (res) {
          return check(res).map(function (p) { return { plan_id: p.plan_id == null ? 1 : p.plan_id, effective_from: p.effective_from, price_per_litre: Number(p.price_per_litre) }; });
        });
      },
      // without plan_id (database not yet updated for rate groups): the single Standard price list
      setPrice: function (p) {
        if (p.plan_id == null) return sb.from("milk_prices").upsert(p, { onConflict: "effective_from" }).then(check);
        return sb.from("milk_prices").upsert(p, { onConflict: "plan_id,effective_from" }).then(checkNew);
      },
      deletePrice: function (plan, from) {
        var q = sb.from("milk_prices").delete().eq("effective_from", from);
        if (plan != null && String(plan) !== "1") q = q.eq("plan_id", plan);
        else q = q.or("plan_id.eq.1,plan_id.is.null");
        return q.then(function (res) {
          // older database without plan_id column
          if (res.error && /plan_id/.test(res.error.message || "")) return sb.from("milk_prices").delete().eq("effective_from", from).then(check);
          return check(res);
        });
      },
      // ---- rate groups and each customer's group (from a date) ----
      getPlans: function () {
        return sb.from("rate_plans").select("id, name").order("id").then(checkNew);
      },
      savePlan: function (p) {
        var q = p.id != null ? sb.from("rate_plans").update({ name: p.name.trim() }).eq("id", p.id) : sb.from("rate_plans").insert({ name: p.name.trim() });
        return q.select().single().then(function (res) {
          if (res.error && res.error.code === "23505") throw { code: "dupname" };
          return checkNew(res);
        });
      },
      deletePlan: function (id) {
        return sb.from("rate_plans").delete().eq("id", id).then(function (res) {
          if (res.error && res.error.code === "23503") throw { code: "inuse" };
          return checkNew(res);
        });
      },
      getCustomerRates: function () {
        return paged(function () { return sb.from("customer_rates").select("customer_id, effective_from, plan_id").order("customer_id").order("effective_from"); });
      },
      setCustomerRate: function (r) {
        return sb.from("customer_rates").upsert(r, { onConflict: "customer_id,effective_from" }).then(checkNew);
      },
      deleteCustomerRate: function (cid, from) {
        return sb.from("customer_rates").delete().eq("customer_id", cid).eq("effective_from", from).then(checkNew);
      },
      // ---- paid (cash / UPI) sales ----
      getCashSales: function (branch, from, to) {
        return paged(function () {
          return sb.from("cash_sales").select("*").eq("branch", branch).gte("sale_date", from).lte("sale_date", to).order("sale_date").order("id");
        }).then(num(["amount"]));
      },
      addCashSale: function (row) { return sb.from("cash_sales").insert(row).select().single().then(checkNew); },
      deleteCashSale: function (id) { return sb.from("cash_sales").delete().eq("id", id).then(checkNew); },
      // ---- payments from credit customers ----
      getPayments: function (branch, from, to) {
        return paged(function () {
          return sb.from("payments").select("*").eq("branch", branch).gte("pay_date", from).lte("pay_date", to).order("pay_date").order("id");
        }).then(num(["amount"]));
      },
      addPayment: function (row) { return sb.from("payments").insert(row).select().single().then(checkNew); },
      deletePayment: function (id) { return sb.from("payments").delete().eq("id", id).then(checkNew); },
      // credit milk and payments per customer, all time (database view)
      getBalances: function () {
        return paged(function () { return sb.from("customer_balances").select("customer_id, credit_total, paid_total").order("customer_id"); })
          .then(num(["credit_total", "paid_total"]));
      },
      // ---- inventory purchases ----
      getPurchases: function (from, to) {
        return paged(function () {
          return sb.from("inventory_purchases").select("*").gte("purchase_date", from).lte("purchase_date", to).order("purchase_date").order("id");
        }).then(num(["quantity", "price_per_unit", "total"]));
      },
      addPurchase: function (row) { return sb.from("inventory_purchases").insert(row).select().single().then(checkNew); },
      deletePurchase: function (id) { return sb.from("inventory_purchases").delete().eq("id", id).then(checkNew); },
      reset: function () { return Promise.reject(new Error("Clearing data is disabled when using the database.")); },
      // ---- customer app ----
      app: {
        planned: function (date) { return sb.rpc("admin_planned", { p_date: date }).then(checkNew); },
        orders: function (from) { return paged(function () { return sb.from("orders").select("*").gte("deliver_on", from).order("deliver_on").order("id"); }); },
        waitingCount: function () { return sb.from("orders").select("id", { count: "exact", head: true }).eq("status", "placed").then(function (r) { checkNew(r); return r.count || 0; }); },
        setOrder: function (id, patch) { return sb.from("orders").update(Object.assign({ updated_at: new Date().toISOString() }, patch)).eq("id", id).then(checkNew); },
        deliverOrder: function (id) { return sb.rpc("admin_deliver_order", { p_id: id }).then(checkNew); },
        activity: function () { return sb.from("app_activity").select("*").order("created_at", { ascending: false }).limit(60).then(checkNew); },
        seenAll: function () { return sb.from("app_activity").update({ seen: true }).eq("seen", false).then(checkNew); },
        approve: function (id) { return sb.from("customers").update({ approved: true }).eq("id", id).then(checkNew); },
        getPlans: function (cid) { return sb.from("daily_plans").select("*").eq("customer_id", cid).order("effective_from").then(checkNew); },
        setPlan: function (row) { return sb.from("daily_plans").upsert(row, { onConflict: "customer_id,effective_from" }).then(checkNew); },
        deleteOrder: function (id) { return sb.from("orders").delete().eq("id", id).then(checkNew); },
        reports: function (from) { return sb.from("payment_reports").select("*").or("status.eq.waiting,created_at.gte." + from).order("created_at", { ascending: false }).limit(300).then(checkNew); },
        waitingReports: function () { return sb.from("payment_reports").select("id", { count: "exact", head: true }).eq("status", "waiting").then(function (r) { checkNew(r); return r.count || 0; }); },
        confirmPayment: function (id, amount, date, mode) { return sb.rpc("admin_confirm_payment", { p_id: id, p_amount: amount, p_date: date, p_mode: mode }).then(checkNew); },
        setReport: function (id, patch) { return sb.from("payment_reports").update(Object.assign({ updated_at: new Date().toISOString() }, patch)).eq("id", id).then(checkNew); },
        pauses: function (from) { return sb.from("pauses").select("*").gte("to_date", from).order("from_date").limit(500).then(checkNew); },
        addPause: function (row) { return sb.from("pauses").insert(row).then(checkNew); },
        setPause: function (id, patch) { return sb.from("pauses").update(patch).eq("id", id).then(checkNew); },
        deletePause: function (id) { return sb.from("pauses").delete().eq("id", id).then(checkNew); },
        live: function (cb) {
          return sb.channel("admin-app").on("postgres_changes", { event: "INSERT", schema: "public", table: "app_activity" }, function (p) { cb(p.new); }).subscribe();
        }
      }
    };
  }

  // Read the URL hash before Supabase clears it: a reset-password link adds
  // "type=recovery" (or an error such as an expired link).
  var urlHash = new URLSearchParams((window.location.hash || "").replace(/^#/, ""));
  var isRecoveryLink = urlHash.get("type") === "recovery";
  var recoveryLinkError = urlHash.get("error_description");

  var useSupabase = CONFIG.SUPABASE_URL && CONFIG.SUPABASE_ANON_KEY && window.supabase;
  var store = useSupabase ? SupabaseStore(CONFIG.SUPABASE_URL, CONFIG.SUPABASE_ANON_KEY) : LocalStore();

  /* ==========================================================
     STATE
     ========================================================== */
  var savedBranch = null;
  try { savedBranch = localStorage.getItem("kf_branch"); } catch (e) { /* ignore */ }
  var state = {
    branch: BRANCHES[savedBranch] || savedBranch === "inventory" ? savedBranch : "padmashali", // padmashali | asrao | inventory
    salesBranch: BRANCHES[savedBranch] ? savedBranch : "padmashali",                          // last milk outlet chosen
    allCustomers: [],
    balances: {},     // customer id -> { credit, paid }
    ranges: {},       // dashboard date ranges: dash / inv
    cashDate: todayISO(),
    invDate: todayISO(),
    customers: [],    // customers of the selected outlet only
    prices: [],       // [{ plan_id, effective_from, price_per_litre }]
    plans: [{ id: 1, name: "Standard" }], // rate groups
    custRates: {},    // customer id -> [{ plan_id, effective_from }] (no rows = Standard)
    ratesReady: true, // false until the rate-groups SQL has been run
    date: todayISO(),
    dayEntries: {},   // cid -> {half, one} as saved
    edits: {},        // cid -> {half, one} unsaved
    report: { customer: null, from: null, to: null, entries: [] }
  };
  var byId = function (id) { return state.customers.find(function (c) { return c.id === id; }); };

  /* ---- rates: every customer is on a rate group; each group has dated prices ---- */
  var DEFAULT_PLAN = 1;
  var samePlan = function (a, b) { return String(a) === String(b); };
  function planById(id) { return state.plans.find(function (p) { return samePlan(p.id, id); }); }
  function planName(id) { var p = planById(id); return p ? p.name : "Standard"; }
  function planPrices(id) { return state.prices.filter(function (p) { return samePlan(p.plan_id, id); }); }
  // price per litre of a rate group on a date
  function priceOn(planId, date) {
    var list = planPrices(planId);
    if (!list.length && !samePlan(planId, DEFAULT_PLAN)) list = planPrices(DEFAULT_PLAN);
    var r = null;
    list.forEach(function (p) { if (p.effective_from <= date) r = p.price_per_litre; });
    if (r === null && list.length) r = list[0].price_per_litre; // dates before the first price
    return r === null ? CONFIG.DEFAULT_PRICE : r;
  }
  // the rate group a customer is on, on a date (Standard before their first change)
  function planOf(cid, date) {
    var p = DEFAULT_PLAN;
    (state.custRates[cid] || []).forEach(function (r) { if (r.effective_from <= date) p = r.plan_id; });
    return p;
  }
  // price per litre on a date: the customer's own rate, or the Standard rate
  function rateFor(date, cid) { return priceOn(cid ? planOf(cid, date) : DEFAULT_PLAN, date); }
  function setCustRates(rows) {
    var m = {};
    rows.slice().sort(function (a, b) { return a.effective_from < b.effective_from ? -1 : 1; })
      .forEach(function (r) { (m[r.customer_id] = m[r.customer_id] || []).push(r); });
    state.custRates = m;
  }

  function reportError(e) {
    console.error(e);
    toast((e && e.message) || "Something went wrong. Please try again.", true);
  }

  /* ==========================================================
     LOGIN (dummy for now)
     ========================================================== */
  function showApp() {
    $("#loginView").hidden = true;
    $("#appView").hidden = false;
    init();
  }
  // With a real database, a real Supabase Auth login is always required.
  var requireLogin = CONFIG.REQUIRE_LOGIN || store.kind === "supabase";

  // Show one of the three cards on the login screen: login / forgot / newpass
  function showCard(which) {
    $("#appView").hidden = true;
    $("#loginView").hidden = false;
    $("#loginForm").hidden = which !== "login";
    $("#forgotForm").hidden = which !== "forgot";
    $("#newPassForm").hidden = which !== "newpass";
  }

  function loginErrorText(d) {
    var code = d && (d.code || d.error_code), msg = (d && d.message) || "";
    if (code === "email_not_confirmed" || /not confirmed/i.test(msg))
      return "This email isn't confirmed yet. In Supabase → Authentication → Users, confirm the user (or re-create it with \"Auto Confirm User\").";
    if (code === "invalid_credentials" || /invalid login/i.test(msg))
      return "Incorrect email or password. Use \"Forgot password?\" to set a new one.";
    if (d && d.status === 429) return "Too many attempts. Please wait a minute and try again.";
    if (/fetch|network/i.test(msg)) return "Can't reach the server. Check your internet connection.";
    return msg || "Incorrect email or password.";
  }

  function showLogin() {
    showCard("login");
    $("#forgotBtn").hidden = store.kind !== "supabase"; // reset only exists with a real database
    if (store.kind === "local") {
      var f = $("#loginForm");
      f.elements.email.value = CONFIG.DEMO_ADMIN.email;
      f.elements.password.value = CONFIG.DEMO_ADMIN.password;
    }
  }
  $("#loginForm").addEventListener("submit", function (e) {
    e.preventDefault();
    var f = e.target, err = $("#loginError");
    err.textContent = "";
    if (store.kind === "supabase") {
      store.signIn(f.elements.email.value.trim(), f.elements.password.value)
        .then(showApp)
        .catch(function (e2) {
          if (e2 && e2.code === "notadmin") err.textContent = "This account is not an admin. Add it to the admins table in Supabase.";
          else if (e2 && e2.code === "setup") { console.error(e2.detail); err.textContent = "Logged in, but the database isn't fully set up (permissions). Run the GRANT section of supabase/schema.sql."; }
          else err.textContent = loginErrorText(e2 && e2.detail);
        });
      return;
    }
    if (f.elements.email.value.trim().toLowerCase() === CONFIG.DEMO_ADMIN.email && f.elements.password.value === CONFIG.DEMO_ADMIN.password) {
      try { sessionStorage.setItem("kf_admin", "1"); } catch (err) { /* ignore */ }
      showApp();
    } else {
      $("#loginError").textContent = "Incorrect email or password.";
    }
  });
  /* ---------- forgot / reset password (Supabase only) ---------- */
  $("#forgotBtn").addEventListener("click", function () {
    $("#forgotForm").elements.email.value = $("#loginForm").elements.email.value.trim();
    $("#forgotError").textContent = "";
    $("#forgotOk").textContent = "";
    showCard("forgot");
  });
  $("#backToLoginBtn").addEventListener("click", showLogin);

  $("#forgotForm").addEventListener("submit", function (e) {
    e.preventDefault();
    var f = e.target, err = $("#forgotError"), ok = $("#forgotOk"), btn = f.querySelector("button[type=submit]");
    var email = f.elements.email.value.trim();
    err.textContent = ""; ok.textContent = "";
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { err.textContent = "Enter a valid email address."; return; }
    btn.disabled = true;
    store.sendReset(email)
      .then(function () {
        ok.textContent = "If this email belongs to an admin, a reset link has been sent. Check your inbox (and spam folder).";
      })
      .catch(function (e2) {
        console.error(e2);
        err.textContent = e2 && e2.status === 429
          ? "Too many reset emails. Please wait a while and try again."
          : (e2 && e2.message) || "Could not send the reset email.";
      })
      .then(function () { btn.disabled = false; });
  });

  $("#newPassForm").addEventListener("submit", function (e) {
    e.preventDefault();
    var f = e.target, err = $("#newPassError"), btn = f.querySelector("button[type=submit]");
    var p1 = f.elements.password.value, p2 = f.elements.confirm.value;
    err.textContent = "";
    if (p1.length < 6) { err.textContent = "Password must be at least 6 characters."; return; }
    if (p1 !== p2) { err.textContent = "The two passwords don't match."; return; }
    btn.disabled = true;
    store.updatePassword(p1)
      .then(function () { return store.signOut(); })
      .then(function () {
        f.reset();
        showLogin();
        toast("Password updated. Please log in with your new password.");
      })
      .catch(function (e2) {
        console.error(e2);
        err.textContent = (e2 && e2.message) || "Could not update the password. Open the reset link again.";
      })
      .then(function () { btn.disabled = false; });
  });

  $("#logoutBtn").addEventListener("click", function () {
    if (hasUnsaved() && !confirm("You have unsaved entries. Leave anyway?")) return;
    state.edits = {}; // already confirmed; don't trigger the browser's "leave site?" prompt too
    try { sessionStorage.removeItem("kf_admin"); } catch (err) { /* ignore */ }
    var done = store.signOut ? store.signOut() : Promise.resolve();
    // Always return to the website home page after logging out
    done.catch(function () { /* still leave even if sign-out request fails */ })
      .then(function () { window.location.href = "index.html"; });
  });

  /* ==========================================================
     TABS
     ========================================================== */
  var currentView = "dash";
  // Show a screen. Each screen reloads its data when opened (skipLoad: caller loads it).
  function go(view, skipLoad) {
    currentView = view;
    var title = "";
    $$(".tab").forEach(function (t) {
      var on = t.dataset.view === view;
      t.classList.toggle("is-active", on);
      t.setAttribute("aria-current", on ? "page" : "false");
      if (on) title = Array.prototype.filter.call(t.childNodes, function (n) { return n.nodeType === 3; }).map(function (n) { return n.textContent; }).join("").trim();
    });
    $$(".view").forEach(function (v) { v.classList.toggle("is-active", v.id === "view-" + view); });
    $("#pageTitle").textContent = title || "Dashboard";
    closeSide();
    window.scrollTo({ top: 0, behavior: "smooth" });
    if (!skipLoad) loadView(view);
  }
  function loadView(view) {
    if (!started) return;
    if (view === "dash") loadDash();
    if (view === "cash") loadCash();
    if (view === "payments") loadPayments();
    if (view === "customers") refreshBalances();
    if (view === "report") loadReport();
    if (view === "inv-dash") loadInvDash();
    if (view === "inv-add") loadInvDay();
    if (view === "groups") renderGroups();
    if (view === "app") loadAppView();
  }
  $$(".tab").forEach(function (t) {
    t.addEventListener("click", function () { go(t.dataset.view); });
  });
  document.addEventListener("click", function (e) {
    var g = e.target.closest("[data-goto]");
    if (g) go(g.dataset.goto);
  });

  // Mobile: sidebar slides in
  function closeSide() {
    $("#side").classList.remove("is-open");
    $("#sideScrim").hidden = true;
    $("#menuBtn").setAttribute("aria-expanded", "false");
  }
  $("#menuBtn").addEventListener("click", function () {
    var open = !$("#side").classList.contains("is-open");
    $("#side").classList.toggle("is-open", open);
    $("#sideScrim").hidden = !open;
    this.setAttribute("aria-expanded", String(open));
  });
  $("#sideScrim").addEventListener("click", closeSide);

  /* ==========================================================
     STATS
     ========================================================== */
  function renderStats() {
    $("#statCustomers").textContent = state.customers.length;
    var lbl = state.date === todayISO() ? "today" : niceDate(state.date);
    $("#statDateLbl").textContent = lbl;
    $("#statDateLbl2").textContent = lbl;
    var t = dayTotals();
    $("#statLitres").textContent = litres(t.litres);
    $("#statAmount").textContent = money(t.amount);
    $("#statPrice").textContent = money(rateFor(todayISO()));
  }

  /* ==========================================================
     DAILY ENTRY
     ========================================================== */
  function current(cid) { return state.edits[cid] || state.dayEntries[cid] || { half: 0, one: 0 }; }
  function hasUnsaved() { return Object.keys(state.edits).length > 0; }

  function dayTotals() {
    var t = { half: 0, one: 0, litres: 0, amount: 0 };
    state.customers.forEach(function (c) {
      var q = current(c.id);
      t.half += q.half; t.one += q.one;
      t.amount += litresOf(q.half, q.one) * rateFor(state.date, c.id);
    });
    t.litres = litresOf(t.half, t.one);
    return t;
  }

  function loadDay() {
    var d = state.date;
    return Promise.all([store.getEntriesByDate(d), loadPlanned(d)]).then(function (res) {
      var rows = res[0];
      if (d !== state.date) return;
      state.dayEntries = {};
      state.edits = {};
      rows.forEach(function (r) { state.dayEntries[r.customer_id] = { half: r.half_qty || 0, one: r.one_qty || 0 }; });
      renderDaily();
    }).catch(reportError);
  }

  function stepperHTML(cid, field, val) {
    return '<div class="stepper" data-cid="' + esc(cid) + '" data-field="' + field + '">' +
      '<button type="button" data-step="-1" aria-label="Decrease">−</button>' +
      '<input type="number" min="0" max="' + CONFIG.MAX_QTY + '" value="' + val + '" inputmode="numeric" aria-label="' + (field === "half" ? "½ litre packets" : "1 litre packets") + '" />' +
      '<button type="button" data-step="1" aria-label="Increase">+</button></div>';
  }

  function renderDaily() {
    var term = $("#dailySearch").value.trim().toLowerCase();
    var rate = rateFor(state.date);
    var others = state.customers.some(function (c) { return !samePlan(planOf(c.id, state.date), DEFAULT_PLAN); });
    $("#dailyRate").textContent = "Standard rate for " + niceDate(state.date, true) + ": " + money(rate) + " per litre · ½ L packet " + money(rate / 2) +
      (others ? " · customers on other rate groups are charged their own rate" : "");
    var list = state.customers.filter(function (c) { return !term || c.name.toLowerCase().indexOf(term) !== -1; });

    $("#dailyEmpty").hidden = state.customers.length > 0;
    $("#dailyTable").hidden = state.customers.length === 0;

    var html = list.map(function (c) {
      var q = current(c.id);
      var saved = state.dayEntries[c.id];
      var changed = !!state.edits[c.id];
      var l = litresOf(q.half, q.one), cr = rateFor(state.date, c.id);
      var status = changed ? '<span class="pill pill--new">Unsaved</span>'
        : saved ? '<span class="pill pill--saved">Saved</span>'
        : '<span class="pill pill--none">No entry</span>';
      return '<tr data-cid="' + esc(c.id) + '" class="' + (changed ? "is-changed " : "") + (saved ? "has-entry" : "") + '">' +
        '<td><button class="link-btn cust-name" data-bill="' + esc(c.id) + '">' + esc(c.name) + '</button><span class="cust-sub">' + esc(c.phone) + "</span>" + plannedTag(c.id) + "</td>" +
        "<td>" + esc(c.location || "—") + "</td>" +
        '<td class="c">' + stepperHTML(c.id, "half", q.half) + "</td>" +
        '<td class="c">' + stepperHTML(c.id, "one", q.one) + "</td>" +
        '<td class="r" data-out="litres">' + litres(l) + "</td>" +
        '<td class="r"><span data-out="amount">' + money(l * cr) + "</span>" + (cr !== rate ? '<span class="cust-sub">@ ' + money(cr) + "/L</span>" : "") + "</td>" +
        '<td class="c" data-out="status">' + status + "</td></tr>";
    }).join("");
    if (state.customers.length && !list.length) html = '<tr><td colspan="7" class="empty">No customer named “' + esc(term) + '”.</td></tr>';
    $("#dailyBody").innerHTML = html;
    renderDailyTotals();
  }

  function renderDailyTotals() {
    var t = dayTotals();
    $("#totHalf").textContent = t.half;
    $("#totOne").textContent = t.one;
    $("#totLitres").textContent = litres(t.litres);
    $("#totAmount").textContent = money(t.amount);
    var n = Object.keys(state.edits).length;
    $("#dailyDirty").textContent = n ? n + " customer" + (n > 1 ? "s" : "") + " changed, not saved yet" : "All entries saved";
    $("#saveDaily").disabled = !n;
    $("#fillPlanned").hidden = !Object.keys(state.planned || {}).length;
    renderStats();
  }

  function setQty(cid, field, value) {
    var q = Object.assign({}, current(cid));
    q[field] = qty(value);
    var saved = state.dayEntries[cid] || { half: 0, one: 0 };
    if (q.half === saved.half && q.one === saved.one) delete state.edits[cid];
    else state.edits[cid] = q;

    var row = $('#dailyBody tr[data-cid="' + cid + '"]');
    if (row) {
      var rate = rateFor(state.date, cid), l = litresOf(q.half, q.one);
      $('[data-field="' + field + '"] input', row).value = q[field];
      $('[data-out="litres"]', row).textContent = litres(l);
      $('[data-out="amount"]', row).textContent = money(l * rate);
      row.classList.toggle("is-changed", !!state.edits[cid]);
      $('[data-out="status"]', row).innerHTML = state.edits[cid] ? '<span class="pill pill--new">Unsaved</span>'
        : state.dayEntries[cid] ? '<span class="pill pill--saved">Saved</span>' : '<span class="pill pill--none">No entry</span>';
    }
    renderDailyTotals();
  }

  $("#dailyBody").addEventListener("click", function (e) {
    var b = e.target.closest("[data-step]");
    if (b) {
      var st = b.closest(".stepper");
      setQty(st.dataset.cid, st.dataset.field, current(st.dataset.cid)[st.dataset.field] + Number(b.dataset.step));
      return;
    }
    var bill = e.target.closest("[data-bill]");
    if (bill) openBill(bill.dataset.bill);
  });
  $("#dailyBody").addEventListener("change", function (e) {
    var st = e.target.closest(".stepper");
    if (st) setQty(st.dataset.cid, st.dataset.field, e.target.value);
  });
  $("#dailyBody").addEventListener("focusin", function (e) { if (e.target.matches(".stepper input")) e.target.select(); });

  $("#saveDaily").addEventListener("click", function () {
    var ids = Object.keys(state.edits);
    if (!ids.length) return;
    var list = ids.map(function (cid) {
      return { customer_id: cid, delivery_date: state.date, half_qty: state.edits[cid].half, one_qty: state.edits[cid].one };
    });
    var btn = this;
    btn.disabled = true;
    store.upsertEntries(list).then(function () {
      toast("Saved " + list.length + " entr" + (list.length > 1 ? "ies" : "y") + " for " + niceDate(state.date));
      refreshBalances();
      return loadDay();
    }).catch(function (e) { btn.disabled = false; reportError(e); });
  });

  function changeDate(newDate) {
    if (!newDate || newDate === state.date) { $("#dailyDate").value = state.date; return; }
    if (hasUnsaved() && !confirm("You have unsaved entries for " + niceDate(state.date) + ". Discard them?")) {
      $("#dailyDate").value = state.date;
      return;
    }
    state.date = newDate;
    $("#dailyDate").value = newDate;
    loadDay();
  }
  $("#dailyDate").addEventListener("change", function () { changeDate(this.value); });
  $("#prevDay").addEventListener("click", function () { changeDate(addDays(state.date, -1)); });
  $("#nextDay").addEventListener("click", function () { changeDate(addDays(state.date, 1)); });
  $("#dailySearch").addEventListener("input", renderDaily);

  window.addEventListener("beforeunload", function (e) {
    if (hasUnsaved()) { e.preventDefault(); e.returnValue = ""; }
  });

  /* ==========================================================
     CUSTOMERS
     ========================================================== */
  var cForm = $("#customerForm");

  function renderCustomers() {
    var term = $("#customerSearch").value.trim().toLowerCase();
    var list = state.customers.filter(function (c) {
      return !term || [c.name, c.phone, c.location].join(" ").toLowerCase().indexOf(term) !== -1;
    });
    $("#customerCount").textContent = state.customers.length;
    $("#customerEmpty").hidden = list.length > 0;
    $("#customerBody").innerHTML = list.map(function (c) {
      return '<tr><td><span class="cust-name">' + esc(c.name) + (c.user_id ? ' <span class="app-tag" title="Uses the app">📱 App</span>' : "") + (c.approved === false ? ' <span class="pill pill--new">Waiting approval</span>' : "") + "</span></td>" +
        "<td>" + esc(c.phone) + "</td>" +
        '<td class="addr">' + (c.location ? "📍 " + esc(c.location) : "—") + "</td>" +
        "<td>" + rateCell(c.id) + "</td>" +
        '<td class="r">' + dueHTML(dueOf(c.id)) + "</td>" +
        '<td class="r"><div class="actions">' +
        '<button class="link-btn" data-bill="' + esc(c.id) + '">Bill</button>' +
        '<button class="link-btn" data-edit="' + esc(c.id) + '">Edit</button>' +
        '<button class="link-btn link-btn--red" data-del="' + esc(c.id) + '">Delete</button>' +
        "</div></td></tr>";
    }).join("");

    $("#customerList").innerHTML = state.customers.map(function (c) {
      return '<option value="' + esc(customerLabel(c)) + '"></option>';
    }).join("");
  }
  $("#customerSearch").addEventListener("input", renderCustomers);

  function rateCell(cid) {
    var t = todayISO(), pid = planOf(cid, t);
    var next = (state.custRates[cid] || []).filter(function (r) { return r.effective_from > t; })[0];
    return '<span class="rate-tag' + (samePlan(pid, DEFAULT_PLAN) ? "" : " rate-tag--custom") + '">' + esc(planName(pid)) + " · " + money(priceOn(pid, t)) + "/L</span>" +
      (next ? '<span class="cust-sub">→ ' + esc(planName(next.plan_id)) + " from " + niceDate(next.effective_from) + "</span>" : "");
  }

  // rate group: a change for an existing customer needs the date it applies from
  function updateRateFrom() {
    var editing = !!cForm.elements.id.value;
    var changed = editing && !samePlan(cForm.elements.plan.value, cForm.dataset.origPlan);
    $("#cRateFrom").hidden = !changed;
    if (changed && !cForm.elements.rateFrom.value) cForm.elements.rateFrom.value = todayISO();
  }
  cForm.elements.plan.addEventListener("change", updateRateFrom);
  $("#cRateFrom").addEventListener("click", function (e) {
    var b = e.target.closest("[data-rf]");
    if (b) cForm.elements.rateFrom.value = quickDate(b.dataset.rf);
  });
  function renderRateHistory(cid) {
    var rows = state.custRates[cid] || [], box = $("#cRateHist");
    box.hidden = !rows.length;
    if (!rows.length) { box.innerHTML = ""; return; }
    var items = [];
    if (rows[0].effective_from > ALL_FROM) items.push("<li><span>" + esc(planName(DEFAULT_PLAN)) + "</span><small>from the start</small></li>");
    rows.forEach(function (r) {
      items.push("<li><span>" + esc(planName(r.plan_id)) + "</span><small>from " + fromText(r.effective_from) + "</small>" +
        '<button type="button" class="link-btn link-btn--red" data-delrate="' + esc(r.effective_from) + '">Remove</button></li>');
    });
    box.innerHTML = '<p class="rate-hist__title">Rate history</p><ul>' + items.join("") + "</ul>";
  }
  $("#cRateHist").addEventListener("click", function (e) {
    var b = e.target.closest("[data-delrate]"), cid = cForm.elements.id.value;
    if (!b || !cid) return;
    if (!confirm("Remove this rate change (from " + fromText(b.dataset.delrate) + ")? Those days go back to the earlier rate.")) return;
    store.deleteCustomerRate(cid, b.dataset.delrate).then(function () {
      toast("Rate change removed");
      return refreshPrices();
    }).then(function () {
      var c = byId(cid);
      if (c) { cForm.dataset.origPlan = planOf(cid, todayISO()); planOptions(cForm.elements.plan, cForm.dataset.origPlan); updateRateFrom(); }
    }).catch(reportError);
  });

  function editCustomer(id) {
    var c = byId(id);
    if (!c) return;
    go("customers");
    ["id", "name", "phone", "email", "location", "address"].forEach(function (f) { cForm.elements[f].value = c[f] || ""; });
    cForm.dataset.origPlan = planOf(c.id, todayISO());
    planOptions(cForm.elements.plan, cForm.dataset.origPlan);
    cForm.elements.rateFrom.value = "";
    updateRateFrom();
    renderRateHistory(c.id);
    renderCustomerPlan(c.id);
    $("#customerFormTitle").textContent = "Edit Customer";
    $("#customerSubmit").textContent = "Save changes";
    $("#customerCancel").hidden = false;
    cForm.elements.name.focus();
  }
  function resetCustomerForm() {
    cForm.reset();
    cForm.elements.id.value = "";
    cForm.dataset.origPlan = DEFAULT_PLAN;
    planOptions(cForm.elements.plan, DEFAULT_PLAN);
    $("#cRateFrom").hidden = true;
    renderRateHistory(null);
    renderCustomerPlan(null);
    $("#customerFormTitle").textContent = "Add Customer";
    $("#customerSubmit").textContent = "Add Customer";
    $("#customerCancel").hidden = true;
    $("#customerError").textContent = "";
    $$(".is-invalid", cForm).forEach(function (f) { f.classList.remove("is-invalid"); });
  }
  $("#customerCancel").addEventListener("click", resetCustomerForm);

  $("#customerBody").addEventListener("click", function (e) {
    var t = e.target.closest("button");
    if (!t) return;
    if (t.dataset.edit) editCustomer(t.dataset.edit);
    if (t.dataset.bill) openBill(t.dataset.bill);
    if (t.dataset.del) {
      var c = byId(t.dataset.del);
      if (!confirm("Delete " + c.name + " (" + c.phone + ")?\nAll of their milk entries and payments will also be deleted.")) return;
      store.deleteCustomer(c.id).then(function () {
        toast(c.name + " deleted");
        if (state.report.customer && state.report.customer.id === c.id) clearReport();
        return refreshCustomers();
      }).catch(reportError);
    }
  });

  cForm.addEventListener("submit", function (e) {
    e.preventDefault();
    var err = $("#customerError");
    err.textContent = "";
    $$(".is-invalid", cForm).forEach(function (f) { f.classList.remove("is-invalid"); });
    var v = function (n) { return cForm.elements[n].value.trim(); };
    var fail = function (n, msg) { cForm.elements[n].classList.add("is-invalid"); cForm.elements[n].focus(); err.textContent = msg; };

    if (!v("name")) return fail("name", "Enter the customer's name.");
    var phone = normPhone(v("phone"));
    if (phone.length < 10 || phone.length > 13) return fail("phone", "Enter a valid phone number (10-digit mobile).");

    var email = v("email").toLowerCase();
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return fail("email", "Enter a valid email, or leave it empty.");
    var c = { id: v("id") || undefined, name: v("name"), phone: phone, email: email || null, location: v("location"), address: v("address"), branch: state.salesBranch };
    var isEdit = !!c.id;
    var plan = cForm.elements.plan.value || DEFAULT_PLAN;
    var planChanged = isEdit ? !samePlan(plan, cForm.dataset.origPlan) : !samePlan(plan, DEFAULT_PLAN);
    var rateFrom = isEdit ? cForm.elements.rateFrom.value : ALL_FROM;
    if (planChanged && !rateFrom) return fail("rateFrom", "Choose the date the new rate applies from.");
    if (planChanged && !state.ratesReady) { err.textContent = SETUP_MSG; return; }
    store.saveCustomer(c).then(function (saved) {
      var id = c.id || (saved && saved.id);
      if (!planChanged || !id) return;
      return store.setCustomerRate({ customer_id: id, effective_from: rateFrom, plan_id: Number(plan) || plan });
    }).then(function () {
      toast(isEdit ? "Customer updated" + (planChanged ? " · " + planName(plan) + " rate from " + fromText(rateFrom) : "") : c.name + " added · " + planName(plan) + " rate");
      resetCustomerForm();
      return Promise.all([refreshCustomers(), planChanged ? refreshPrices() : null]);
    }).catch(function (e2) {
      if (e2 && e2.code === "dupemail") fail("email", "This email is already saved for another customer.");
      else if (e2 && e2.code === "duplicate") {
        var other = state.customers.find(function (x) { return normPhone(x.phone) === phone && x.id !== c.id; });
        fail("phone", "This phone number is already saved" + (other ? " for " + other.name : "") + ".");
      }
      else reportError(e2);
    });
  });

  // Keep only the customers of the selected outlet
  function applyCustomers() {
    state.customers = state.allCustomers.filter(function (c) { return branchOf(c) === state.salesBranch; });
  }
  function refreshCustomers() {
    return store.getCustomers().then(function (list) {
      state.allCustomers = list;
      applyCustomers();
      refreshBalances();
      renderCustomers();
      renderDaily();
      if (state.report.customer) {
        state.report.customer = byId(state.report.customer.id) || null;
        if (state.report.customer) renderProfile(); else clearReport();
      }
    });
  }

  /* ==========================================================
     CUSTOMER BILL / REPORT
     ========================================================== */
  // placeholder numbers (0000000000) are shared, so show the location instead
  var noPhone = function (p) { return /^0*$/.test(normPhone(p)); };
  function customerLabel(c) { return c.name + " — " + (noPhone(c.phone) ? (c.location || "no phone") : c.phone); }

  function monthRange(offset) {
    var d = new Date(), first = new Date(d.getFullYear(), d.getMonth() + offset, 1), last = new Date(d.getFullYear(), d.getMonth() + offset + 1, 0);
    return [toISO(first), toISO(last)];
  }
  function setRange(from, to) {
    $("#reportFrom").value = from;
    $("#reportTo").value = to;
    loadReport();
  }

  function resolveCustomer(text) {
    text = text.trim().toLowerCase();
    if (!text) return null;
    // 1) the exact entry picked from the list
    var exact = state.customers.filter(function (c) { return customerLabel(c).toLowerCase() === text; });
    if (exact.length === 1) return exact[0];
    if (exact.length > 1) return null; // same name and location twice: ask to type more
    // 2) a real phone number typed on its own
    var digits = normPhone(text);
    if (/^[\d\s+()-]+$/.test(text) && digits.length >= 10 && !noPhone(digits)) {
      var byPhone = state.customers.filter(function (c) { return normPhone(c.phone) === digits; });
      if (byPhone.length === 1) return byPhone[0];
    }
    // 3) part of a name that fits only one customer
    var matches = state.customers.filter(function (c) { return c.name.toLowerCase().indexOf(text) !== -1; });
    return matches.length === 1 ? matches[0] : null;
  }

  function openBill(id) {
    var c = byId(id);
    if (!c) return;
    go("report");
    $("#reportCustomer").value = customerLabel(c);
    state.report.customer = c;
    loadReport();
  }

  // No customer selected = show the bill for ALL customers
  function clearReport() {
    state.report.customer = null;
    $("#reportCustomer").value = "";
    $("#reportOut").hidden = true;
    loadReport();
  }

  $("#reportCustomer").addEventListener("change", function () {
    var text = this.value.trim();
    if (!text) { clearReport(); return; }
    var c = resolveCustomer(text);
    if (!c) {
      toast("No single customer matches “" + text + "”. Pick one from the list, or clear the box for all customers.", true);
      return;
    }
    this.value = customerLabel(c);
    state.report.customer = c;
    loadReport();
  });
  // clearing the box (e.g. the × in the search field) switches back to all customers
  $("#reportCustomer").addEventListener("input", function () {
    if (!this.value.trim() && state.report.customer) clearReport();
  });
  $("#reportFrom").addEventListener("change", loadReport);
  $("#reportTo").addEventListener("change", loadReport);
  $$(".quick-range .chip").forEach(function (b) {
    b.addEventListener("click", function () {
      var r = b.dataset.range;
      if (r === "all") { clearReport(); return; }
      if (r === "today") setRange(todayISO(), todayISO());
      if (r === "yesterday") setRange(addDays(todayISO(), -1), addDays(todayISO(), -1));
      if (r === "month") setRange.apply(null, monthRange(0));
      if (r === "last") setRange.apply(null, monthRange(-1));
      if (r === "next5") setRange(todayISO(), addDays(todayISO(), 4));
    });
  });

  function renderProfile() {
    var c = state.report.customer;
    $("#pAvatar").textContent = c.name.charAt(0).toUpperCase();
    $("#pName").textContent = c.name;
    var pid = planOf(c.id, todayISO());
    $("#pMeta").textContent = "📞 " + c.phone + "  ·  🏷 " + planName(pid) + " rate " + money(priceOn(pid, todayISO())) + "/L";
    $("#pAddr").textContent = c.location ? "📍 " + c.location : "No location saved";
  }
  $("#pEdit").addEventListener("click", function () { if (state.report.customer) editCustomer(state.report.customer.id); });

  function loadReport() {
    var c = state.report.customer;
    var from = $("#reportFrom").value, to = $("#reportTo").value;
    // one date filled in = a single day
    if (from && !to) { to = from; $("#reportTo").value = to; }
    if (to && !from) { from = to; $("#reportFrom").value = from; }
    if (!from || !to) { $("#reportOut").hidden = true; $("#reportAll").hidden = true; $("#reportEmpty").hidden = false; return; }
    if (from > to) { var tmp = from; from = to; to = tmp; $("#reportFrom").value = from; $("#reportTo").value = to; }
    if (daysBetween(from, to) > 366) { toast("Please choose a range of one year or less.", true); return; }
    state.report.from = from; state.report.to = to;
    $("#allCustomersBtn").hidden = !c;
    if (!c) return loadAllReport(from, to);

    Promise.all([store.getEntriesForCustomer(c.id, from, to), store.getPayments(state.salesBranch, from, to).catch(function () { return []; }), refreshBalances()]).then(function (res) {
      if (state.report.customer !== c) return; // selection changed meanwhile
      var rows = res[0];
      var paid = res[1].filter(function (p) { return p.customer_id === c.id; }).reduce(function (s, p) { return s + Number(p.amount); }, 0);
      $("#bPaid").textContent = money(paid);
      $("#bDue").textContent = money(Math.max(0, dueOf(c.id)));
      state.report.entries = rows;
      $("#reportEmpty").hidden = true;
      $("#reportAll").hidden = true;
      $("#reportOut").hidden = false;
      renderProfile();
      renderReport();
      updateBulkPreview();
    }).catch(reportError);
  }

  function renderReport() {
    var rows = state.report.entries, t = { days: 0, half: 0, one: 0, litres: 0, amount: 0 };
    var html = rows.map(function (e) {
      var l = litresOf(e.half_qty, e.one_qty), rate = rateFor(e.delivery_date, e.customer_id), amt = l * rate;
      t.days++; t.half += e.half_qty; t.one += e.one_qty; t.litres += l; t.amount += amt;
      return "<tr><td>" + niceDate(e.delivery_date, true) + '</td><td class="c">' + e.half_qty + '</td><td class="c">' + e.one_qty +
        '</td><td class="r">' + litres(l) + '</td><td class="r">' + money(rate) + '</td><td class="r"><b>' + money(amt) + "</b></td></tr>";
    }).join("");
    if (!rows.length) html = '<tr><td colspan="6" class="empty">No milk recorded between ' + niceDate(state.report.from) + " and " + niceDate(state.report.to) + ".</td></tr>";
    $("#reportBody").innerHTML = html;
    $("#bDays").textContent = t.days;
    $("#bHalf").textContent = t.half;
    $("#bOne").textContent = t.one;
    $("#bLitres").textContent = litres(t.litres);
    $("#bAmount").textContent = money(t.amount);
    $("#rfHalf").textContent = t.half;
    $("#rfOne").textContent = t.one;
    $("#rfLitres").textContent = litres(t.litres);
    $("#rfAmount").textContent = money(t.amount);
  }

  $("#printBill").addEventListener("click", function () { window.print(); });
  $("#printAll").addEventListener("click", function () { window.print(); });

  function rangeText(from, to) {
    return from === to ? niceDate(from, true) : niceDate(from) + " – " + niceDate(to) + " (" + (daysBetween(from, to) + 1) + " days)";
  }

  // ---- All customers for the chosen date(s) ----
  var allReq = 0;
  function loadAllReport(from, to) {
    var req = ++allReq;
    store.getEntriesInRange(from, to).then(function (rows) {
      if (req !== allReq || state.report.customer) return; // a newer request or a customer was picked
      renderAllReport(rows, from, to);
    }).catch(reportError);
  }

  function renderAllReport(rows, from, to) {
    rows = rows.filter(function (e) { return byId(e.customer_id); }); // this outlet's customers only
    var per = {}, t = { half: 0, one: 0, litres: 0, amount: 0 };
    var dayHtml = rows.map(function (e) {
      var c = byId(e.customer_id), l = litresOf(e.half_qty, e.one_qty), rate = rateFor(e.delivery_date, e.customer_id), amt = l * rate;
      var p = per[e.customer_id] || (per[e.customer_id] = { c: c, days: 0, half: 0, one: 0, litres: 0, amount: 0 });
      p.days++; p.half += e.half_qty; p.one += e.one_qty; p.litres += l; p.amount += amt;
      t.half += e.half_qty; t.one += e.one_qty; t.litres += l; t.amount += amt;
      var name = c ? esc(c.name) : '<span class="muted">Deleted customer</span>';
      return "<tr><td>" + niceDate(e.delivery_date, true) + "</td><td>" + name + '</td><td class="c">' + e.half_qty + '</td><td class="c">' + e.one_qty +
        '</td><td class="r">' + litres(l) + '</td><td class="r">' + money(rate) + '</td><td class="r"><b>' + money(amt) + "</b></td></tr>";
    }).join("");

    var list = Object.keys(per).map(function (k) { return per[k]; })
      .sort(function (a, b) { return (a.c ? a.c.name : "~").localeCompare(b.c ? b.c.name : "~"); });
    var custHtml = list.map(function (p) {
      var open = p.c ? ' class="is-link" data-bill="' + esc(p.c.id) + '" title="Open ' + esc(p.c.name) + "'s bill\"" : "";
      return "<tr" + open + "><td><b>" + (p.c ? esc(p.c.name) : "Deleted customer") + "</b>" + (p.c && p.c.location ? '<br><span class="muted small">📍 ' + esc(p.c.location) + "</span>" : "") +
        "</td><td>" + (p.c ? esc(p.c.phone) : "") + '</td><td class="c">' + p.days + '</td><td class="c">' + p.half + '</td><td class="c">' + p.one +
        '</td><td class="r">' + litres(p.litres) + '</td><td class="r"><b>' + money(p.amount) + "</b></td></tr>";
    }).join("");

    var none = "No milk recorded " + (from === to ? "on " + niceDate(from, true) : "between " + niceDate(from) + " and " + niceDate(to)) + ".";
    $("#allCustBody").innerHTML = custHtml || '<tr><td colspan="7" class="empty">' + none + "</td></tr>";
    $("#allDayBody").innerHTML = dayHtml || '<tr><td colspan="7" class="empty">' + none + "</td></tr>";
    $("#aTitle").textContent = "All customers";
    $("#aRange").textContent = rangeText(from, to);
    $("#aCustomers").textContent = list.length;
    $("#aDeliveries").textContent = rows.length;
    $("#aHalf").textContent = t.half; $("#afHalf").textContent = t.half;
    $("#aOne").textContent = t.one; $("#afOne").textContent = t.one;
    $("#aLitres").textContent = litres(t.litres); $("#afLitres").textContent = litres(t.litres);
    $("#aAmount").textContent = money(t.amount); $("#afAmount").textContent = money(t.amount);
    $("#afDays").textContent = rows.length;
    $("#reportEmpty").hidden = true;
    $("#reportOut").hidden = true;
    $("#reportAll").hidden = false;
  }

  $("#allCustBody").addEventListener("click", function (e) {
    var tr = e.target.closest("[data-bill]");
    if (tr) openBill(tr.dataset.bill);
  });

  // Bulk fill
  var bForm = $("#bulkForm");
  bForm.addEventListener("click", function (e) {
    var b = e.target.closest("[data-step]");
    if (!b) return;
    var input = $("input", b.closest(".stepper"));
    input.value = qty(Number(input.value) + Number(b.dataset.step));
    updateBulkPreview();
  });
  bForm.addEventListener("input", updateBulkPreview);

  function updateBulkPreview() {
    var f = bForm.elements, from = f.from.value, to = f.to.value, half = qty(f.half.value), one = qty(f.one.value);
    var out = $("#bulkPreview");
    if (!from || !to || from > to) { out.textContent = ""; return; }
    var n = daysBetween(from, to) + 1, amt = 0, cid = state.report.customer ? state.report.customer.id : null;
    for (var i = 0; i < n; i++) amt += litresOf(half, one) * rateFor(addDays(from, i), cid);
    out.innerHTML = "<b>" + n + " day" + (n > 1 ? "s" : "") + "</b> × " + litres(litresOf(half, one)) + " = <b>" + litres(n * litresOf(half, one)) + "</b> · Total <b>" + money(amt) + "</b>";
  }

  bForm.addEventListener("submit", function (e) {
    e.preventDefault();
    var c = state.report.customer, err = $("#bulkError");
    err.textContent = "";
    if (!c) return;
    var f = bForm.elements, from = f.from.value, to = f.to.value, half = qty(f.half.value), one = qty(f.one.value);
    if (!from || !to) { err.textContent = "Choose both dates."; return; }
    if (from > to) { err.textContent = "The ‘From’ date must be on or before the ‘To’ date."; return; }
    var n = daysBetween(from, to) + 1;
    if (n > 92) { err.textContent = "Please fill at most 3 months at a time."; return; }
    if (!half && !one && !confirm("Both quantities are 0. This will remove " + c.name + "'s entries for these " + n + " days. Continue?")) return;

    var list = [];
    for (var i = 0; i < n; i++) list.push({ customer_id: c.id, delivery_date: addDays(from, i), half_qty: half, one_qty: one });
    store.upsertEntries(list).then(function () {
      toast("Saved " + n + " day" + (n > 1 ? "s" : "") + " for " + c.name);
      // widen the report so the new days are visible
      if (from < $("#reportFrom").value) $("#reportFrom").value = from;
      if (to > $("#reportTo").value) $("#reportTo").value = to;
      loadReport();
      if (state.date >= from && state.date <= to) loadDay();
    }).catch(reportError);
  });

  /* ==========================================================
     SECTIONS: Padmashali Township / A.S. Rao Nagar / Inventory
     ========================================================== */
  function applyBranch() {
    var inv = state.branch === "inventory";
    $$('input[name="branch"]').forEach(function (r) { r.checked = r.value === state.branch; });
    $$(".side__group").forEach(function (g) { g.hidden = g.dataset.mode !== (inv ? "inventory" : "sales"); });
    applyCustomers();
    var invView = /^inv-/.test(currentView);
    if (inv && !invView) go("inv-dash", true);
    else if (!inv && invView) go("dash", true);
    document.title = (inv ? "Inventory" : BRANCHES[state.salesBranch]) + " | Kanveraw Farms Admin";
  }

  $$('input[name="branch"]').forEach(function (radio) {
    radio.addEventListener("change", function () {
      if (!radio.checked || radio.value === state.branch) return;
      if (hasUnsaved() && !confirm("You have unsaved credit entries for " + niceDate(state.date) + ". Discard them?")) {
        $('input[name="branch"][value="' + state.branch + '"]').checked = true;
        return;
      }
      state.edits = {};
      state.branch = radio.value;
      if (BRANCHES[radio.value]) state.salesBranch = radio.value;
      try { localStorage.setItem("kf_branch", radio.value); } catch (e) { /* ignore */ }
      // forget selections that belong to the other outlet
      state.report.customer = null;
      $("#reportCustomer").value = "";
      $("#reportOut").hidden = true;
      payCustomer = null;
      payForm.elements.customer.value = "";
      $("#payDue").hidden = true;
      resetCustomerForm();
      applyBranch();
      renderCustomers();
      renderDaily();
      loadView(currentView);
      toast(radio.value === "inventory" ? "Inventory" : "Now showing " + BRANCHES[radio.value]);
    });
  });

  $("#refreshBtn").addEventListener("click", function () {
    var btn = this;
    btn.disabled = true;
    Promise.all([refreshCustomers(), refreshPrices()])
      .then(function () { loadDay(); loadView(currentView); toast("Data refreshed"); })
      .catch(reportError)
      .then(function () { btn.disabled = false; });
  });

  /* ---------- clock (India time) ---------- */
  function startClock() {
    function tick() {
      var now = new Date();
      $("#nowLine").textContent =
        now.toLocaleDateString("en-IN", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "Asia/Kolkata" }) + " · " +
        now.toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit", timeZone: "Asia/Kolkata" }) + " IST";
    }
    tick();
    setInterval(tick, 30000);
  }
  function greeting() {
    var h = Number(new Date().toLocaleString("en-US", { hour: "numeric", hour12: false, timeZone: "Asia/Kolkata" })) % 24;
    return h < 12 ? "Good morning" : h < 17 ? "Good afternoon" : "Good evening";
  }

  /* ---------- balances (credit milk minus payments, all time) ---------- */
  function refreshBalances() {
    return store.getBalances().then(function (rows) {
      var m = {};
      rows.forEach(function (b) { m[b.customer_id] = { credit: Number(b.credit_total) || 0, paid: Number(b.paid_total) || 0 }; });
      state.balances = m;
      if (currentView === "customers") renderCustomers();
      return m;
    }).catch(function (e) { console.warn(e); return state.balances; });
  }
  function dueOf(cid) {
    var b = state.balances[cid];
    return b ? Math.round((b.credit - b.paid) * 100) / 100 : 0;
  }
  function dueHTML(d) {
    if (d > 0.009) return '<span class="amt-due">' + money(d) + "</span>";
    if (d < -0.009) return '<span class="amt-clear">' + money(-d) + " advance</span>";
    return '<span class="muted">—</span>';
  }

  /* ---------- date range control (dashboards) ---------- */
  var RANGE_LOAD = { dash: function () { loadDash(); }, inv: function () { loadInvDash(); } };
  function presetRange(p) {
    var t = todayISO();
    if (p === "today") return [t, t];
    if (p === "yesterday") return [addDays(t, -1), addDays(t, -1)];
    if (p === "7") return [addDays(t, -6), t];
    if (p === "month") return [monthRange(0)[0], t];
    return [ALL_FROM, t];
  }
  function setDashRange(key, preset, from, to) {
    if (preset) { var pr = presetRange(preset); from = pr[0]; to = pr[1]; }
    if (from > to) { var tmp = from; from = to; to = tmp; }
    state.ranges[key] = { preset: preset || null, from: from, to: to };
    var box = $('.range[data-for="' + key + '"]');
    $$("[data-dr]", box).forEach(function (b) { b.classList.toggle("is-on", b.dataset.dr === preset); });
    $('[data-rd="from"]', box).value = preset === "all" ? "" : from;
    $('[data-rd="to"]', box).value = preset === "all" ? "" : to;
  }
  function initRange(key, preset) {
    var box = $('.range[data-for="' + key + '"]');
    setDashRange(key, preset);
    $$("[data-dr]", box).forEach(function (b) {
      b.addEventListener("click", function () { setDashRange(key, b.dataset.dr); RANGE_LOAD[key](); });
    });
    $$("[data-rd]", box).forEach(function (input) {
      input.addEventListener("change", function () {
        var f = $('[data-rd="from"]', box).value, t = $('[data-rd="to"]', box).value;
        if (!f && !t) return;
        setDashRange(key, null, f || t, t || f);
        RANGE_LOAD[key]();
      });
    });
  }
  function rangeLabel(r) {
    if (r.preset === "all") return "All time · everything recorded so far";
    if (r.preset === "today") return "Today · " + niceDate(r.from, true);
    if (r.preset === "yesterday") return "Yesterday · " + niceDate(r.from, true);
    return rangeText(r.from, r.to);
  }

  /* ---------- bar chart (SVG, stacked) ---------- */
  function niceStep(x) {
    if (!(x > 0)) return 1;
    var p = Math.pow(10, Math.floor(Math.log10(x))), n = x / p;
    return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10) * p;
  }
  function shortMoney(n) { return n >= 100000 ? "₹" + (n / 100000).toFixed(1).replace(/\.0$/, "") + "L" : n >= 1000 ? "₹" + (n / 1000).toFixed(1).replace(/\.0$/, "") + "k" : "₹" + Math.round(n); }

  // items: [{ date, vals: [..] }] -> one bucket per day (or per month for long ranges)
  function buildBuckets(from, to, items, n) {
    if (from === ALL_FROM) from = items.reduce(function (m, it) { return it.date < m ? it.date : m; }, to);
    var days = daysBetween(from, to) + 1, byMonth = days > 62, keys = [], map = {};
    if (!byMonth) { for (var i = 0; i < days; i++) keys.push(addDays(from, i)); }
    else {
      var cur = new Date(parseISO(from).getFullYear(), parseISO(from).getMonth(), 1), end = parseISO(to);
      while (cur <= end) { keys.push(toISO(cur).slice(0, 7)); cur.setMonth(cur.getMonth() + 1); }
    }
    keys.forEach(function (k) { var z = []; for (var j = 0; j < n; j++) z.push(0); map[k] = z; });
    items.forEach(function (it) {
      var k = byMonth ? it.date.slice(0, 7) : it.date;
      if (map[k]) it.vals.forEach(function (v, j) { map[k][j] += v; });
    });
    return keys.map(function (k) {
      var d = parseISO(byMonth ? k + "-01" : k);
      return {
        label: d.toLocaleDateString("en-IN", byMonth ? { month: "short", year: "2-digit" } : { day: "numeric", month: "short" }),
        title: d.toLocaleDateString("en-IN", byMonth ? { month: "long", year: "numeric" } : { weekday: "short", day: "numeric", month: "short" }),
        vals: map[k]
      };
    });
  }

  function renderBars(el, buckets, colours, names, emptyText) {
    var any = buckets.some(function (b) { return b.vals.some(function (v) { return v > 0; }); });
    if (!any) { el.innerHTML = '<div class="chart-empty">' + esc(emptyText) + "</div>"; return; }
    var W = Math.max(280, el.clientWidth || 600), H = el.clientHeight || 220, L = 48, R = 4, T = 8, B = 22;
    var max = Math.max.apply(null, buckets.map(function (b) { return b.vals.reduce(function (s, v) { return s + v; }, 0); }));
    var step = niceStep(max / 4), top = Math.ceil(max / step) * step || 1;
    var bw = (W - L - R) / buckets.length, gap = Math.min(8, bw * 0.3);
    var svg = '<svg viewBox="0 0 ' + W + " " + H + '" role="img" aria-label="Bar chart">';
    for (var g = 0; g <= top + 0.001; g += step) {
      var gy = T + (H - T - B) * (1 - g / top);
      svg += '<line class="grid-l" x1="' + L + '" x2="' + (W - R) + '" y1="' + gy + '" y2="' + gy + '"/>' +
        '<text class="ax" x="' + (L - 6) + '" y="' + (gy + 3) + '" text-anchor="end">' + shortMoney(g) + "</text>";
    }
    var every = Math.ceil(buckets.length / Math.max(1, Math.floor((W - L) / 56)));
    buckets.forEach(function (b, i) {
      var x = L + i * bw + gap / 2, w = Math.max(1, bw - gap), y = H - B;
      var tip = b.title + "\n" + b.vals.map(function (v, k) { return names[k] + ": " + money(v); }).join("\n");
      b.vals.forEach(function (v, k) {
        if (!v) return;
        var h = (H - T - B) * v / top;
        y -= h;
        svg += '<rect x="' + x + '" y="' + y + '" width="' + w + '" height="' + h + '" rx="' + Math.min(4, w / 3) + '" fill="' + colours[k] + '"><title>' + esc(tip) + "</title></rect>";
      });
      if (i % every === 0) svg += '<text class="ax" x="' + (x + w / 2) + '" y="' + (H - 6) + '" text-anchor="middle">' + esc(b.label) + "</text>";
    });
    el.innerHTML = svg + "</svg>";
  }

  function renderRank(el, list, emptyText) {
    if (!list.length) { el.innerHTML = '<li class="rank__empty">' + esc(emptyText) + "</li>"; return; }
    var max = list[0].value || 1;
    el.innerHTML = list.map(function (x) {
      return "<li><span>" + esc(x.name) + "</span><b>" + money(x.value) + "</b>" + (x.sub ? "<small>" + esc(x.sub) + "</small>" : "") +
        '<span class="bar"><i style="width:' + Math.max(3, x.value / max * 100) + '%"></i></span></li>';
    }).join("");
  }

  /* ==========================================================
     SALES DASHBOARD
     ========================================================== */
  var dashReq = 0;
  function loadDash() {
    if (state.branch === "inventory") return;
    var r = state.ranges.dash, req = ++dashReq, br = state.salesBranch;
    $("#dGreet").textContent = greeting();
    $("#dTitle").textContent = BRANCHES[br] + " at a glance";
    $("#dSub").textContent = rangeLabel(r);
    Promise.all([store.getEntriesInRange(r.from, r.to), store.getCashSales(br, r.from, r.to), store.getPayments(br, r.from, r.to), refreshBalances()])
      .then(function (res) {
        if (req !== dashReq) return;
        var credit = res[0].filter(function (e) { return byId(e.customer_id); }), cash = res[1], pays = res[2];
        var t = { paid: 0, credit: 0, half: 0, one: 0, paidL: 0, creditL: 0, cashAmt: 0, upiAmt: 0, collected: 0 };
        var items = [], active = {};
        credit.forEach(function (e) {
          var l = litresOf(e.half_qty, e.one_qty), a = l * rateFor(e.delivery_date, e.customer_id);
          t.credit += a; t.creditL += l; t.half += e.half_qty; t.one += e.one_qty; active[e.customer_id] = 1;
          items.push({ date: e.delivery_date, vals: [0, a] });
        });
        cash.forEach(function (s) {
          var l = litresOf(s.half_qty, s.one_qty);
          t.paid += s.amount; t.paidL += l; t.half += s.half_qty; t.one += s.one_qty;
          if (s.mode === "upi") t.upiAmt += s.amount; else t.cashAmt += s.amount;
          items.push({ date: s.sale_date, vals: [s.amount, 0] });
        });
        pays.forEach(function (p) { t.collected += p.amount; });
        var total = t.paid + t.credit;

        $("#kSales").textContent = money(total);
        $("#kSalesPaid").textContent = money(t.paid);
        $("#kSalesCredit").textContent = money(t.credit);
        $("#kSalesBarPaid").style.width = total ? (t.paid / total * 100) + "%" : "0%";
        $("#kLitres").textContent = litres(t.paidL + t.creditL);
        $("#kHalf").textContent = t.half;
        $("#kOne").textContent = t.one;
        $("#kLitresNote").textContent = "Counter " + litres(t.paidL) + " · Credit " + litres(t.creditL);
        $("#kCollected").textContent = money(t.collected);
        $("#kCollectedNote").textContent = pays.length ? pays.length + " payment" + (pays.length > 1 ? "s" : "") + " from credit customers" : "No payments in this period";

        var dues = state.customers.map(function (c) { return { c: c, d: dueOf(c.id) }; })
          .filter(function (x) { return x.d > 0.009; }).sort(function (a, b) { return b.d - a.d; });
        var totalDue = dues.reduce(function (s, x) { return s + x.d; }, 0);
        $("#kDue").textContent = money(totalDue);
        $("#kDueNote").textContent = dues.length ? dues.length + " customer" + (dues.length > 1 ? "s owe" : " owes") + " money · all time" : "No dues. Everyone has paid.";
        renderRank($("#topDues"), dues.slice(0, 5).map(function (x) { return { name: x.c.name, sub: x.c.phone, value: x.d }; }), "No pending dues 🎉");

        $("#modeSplit").innerHTML = '<div><span>💵 Cash</span><b>' + money(t.cashAmt) + '</b></div><div><span>📱 UPI</span><b>' + money(t.upiAmt) + "</b></div>";
        $("#kCustomers").textContent = state.customers.length;
        $("#kActive").textContent = Object.keys(active).length;

        var buckets = buildBuckets(r.from, r.to, items, 2);
        $("#chartSub").textContent = (buckets.length && buckets[0].label.length > 6 ? "Monthly · " : "Daily · ") + rangeLabel(r).replace(/^.*· /, "");
        renderBars($("#salesChart"), buckets, ["#2B6E4D", "#F2C14E"], ["Counter", "Credit"], "No sales in this period");
      })
      .catch(reportError);
  }

  /* ==========================================================
     COUNTER SALES (cash / UPI, no customer details)
     ========================================================== */
  var cashForm = $("#cashForm"), cashAmountTouched = false;
  // default counter prices per packet; each sale can override them
  var COUNTER_HALF = 43, COUNTER_ONE = 85;
  var cqty = function (v) { var n = parseInt(v, 10); return isNaN(n) || n < 0 ? 0 : Math.min(n, 999); };
  function cashCalc() {
    var f = cashForm.elements, half = cqty(f.half.value), one = cqty(f.one.value);
    var hp = parseFloat(f.halfPrice.value), op = parseFloat(f.onePrice.value);
    var bad = (half && !(hp >= 0)) || (one && !(op >= 0));
    return { half: half, one: one, l: litresOf(half, one), halfPrice: hp, onePrice: op, badPrice: !!bad,
      amt: bad ? null : Math.round(((half ? half * hp : 0) + (one ? one * op : 0)) * 100) / 100 };
  }
  function updateCashPreview() {
    var c = cashCalc();
    if (!cashAmountTouched) cashForm.elements.amount.value = c.l && !c.badPrice ? c.amt : "";
    var parts = [];
    if (c.half) parts.push(c.half + " × ½ L at " + money(c.halfPrice));
    if (c.one) parts.push(c.one + " × 1 L at " + money(c.onePrice));
    $("#cashPreview").innerHTML = c.l && !c.badPrice ? parts.join(" + ") + " = <b>" + money(c.amt) + "</b> (" + litres(c.l) + ")" : "";
  }
  cashForm.addEventListener("click", function (e) {
    var b = e.target.closest("[data-step]");
    if (!b) return;
    var input = $("input", b.closest(".stepper"));
    input.value = cqty(Number(input.value) + Number(b.dataset.step));
    updateCashPreview();
  });
  cashForm.addEventListener("input", function (e) {
    if (e.target.name === "amount") cashAmountTouched = e.target.value !== "";
    // a new packet price recalculates the amount, even if it was typed by hand
    if (e.target.name === "halfPrice" || e.target.name === "onePrice") cashAmountTouched = false;
    if (e.target.name !== "note") updateCashPreview();
  });
  cashForm.addEventListener("submit", function (e) {
    e.preventDefault();
    var err = $("#cashError"), f = cashForm.elements, c = cashCalc(), btn = cashForm.querySelector("button[type=submit]");
    err.textContent = "";
    if (!f.date.value) { err.textContent = "Choose the date."; return; }
    if (!c.half && !c.one) { err.textContent = "Enter at least one packet."; return; }
    if (c.badPrice) { err.textContent = "Enter the packet price."; return; }
    var amount = parseFloat(f.amount.value);
    if (isNaN(amount) || amount < 0) { err.textContent = "Enter the amount received."; f.amount.focus(); return; }
    var date = f.date.value;
    btn.disabled = true;
    store.addCashSale({ branch: state.salesBranch, sale_date: date, half_qty: c.half, one_qty: c.one, mode: f.mode.value, amount: amount, note: f.note.value.trim() || null })
      .then(function () {
        toast("Counter sale added · " + money(amount));
        f.half.value = 0; f.one.value = 0; f.note.value = "";
        f.halfPrice.value = COUNTER_HALF; f.onePrice.value = COUNTER_ONE;
        cashAmountTouched = false;
        updateCashPreview();
        state.cashDate = date;
        $("#cashDate").value = date;
        return loadCash();
      })
      .catch(reportError)
      .then(function () { btn.disabled = false; });
  });

  function timeOf(iso) {
    return iso ? new Date(iso).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit", timeZone: "Asia/Kolkata" }) : "—";
  }
  function modePill(m) { return '<span class="mode-pill mode-pill--' + esc(m) + '">' + esc(m === "upi" ? "UPI" : "Cash") + "</span>"; }

  function loadCash() {
    var d = state.cashDate;
    $("#cashDayLbl").textContent = niceDate(d, true) + " · " + BRANCHES[state.salesBranch];
    return store.getCashSales(state.salesBranch, d, d).then(function (rows) {
      var t = { cash: 0, upi: 0, l: 0 };
      rows.forEach(function (s) { t[s.mode === "upi" ? "upi" : "cash"] += s.amount; t.l += litresOf(s.half_qty, s.one_qty); });
      $("#cashTotCash").textContent = money(t.cash);
      $("#cashTotUpi").textContent = money(t.upi);
      $("#cashTotLitres").textContent = litres(t.l);
      $("#cashTotAll").textContent = money(t.cash + t.upi);
      $("#cashBody").innerHTML = rows.slice().reverse().map(function (s) {
        return "<tr><td>" + timeOf(s.created_at) + '</td><td class="c">' + s.half_qty + '</td><td class="c">' + s.one_qty + '</td><td class="r">' + litres(litresOf(s.half_qty, s.one_qty)) +
          "</td><td>" + modePill(s.mode) + '</td><td class="r"><b>' + money(s.amount) + "</b></td><td>" + esc(s.note || "") +
          '</td><td class="r"><button class="link-btn link-btn--red" data-delcash="' + esc(s.id) + '">Delete</button></td></tr>';
      }).join("") || '<tr><td colspan="8" class="empty">No counter sales on this day yet.</td></tr>';
    }).catch(reportError);
  }
  function setCashDate(d) {
    if (!d) return;
    state.cashDate = d;
    $("#cashDate").value = d;
    cashForm.elements.date.value = d;
    updateCashPreview();
    loadCash();
  }
  $("#cashDate").addEventListener("change", function () { setCashDate(this.value); });
  $("#cashPrev").addEventListener("click", function () { setCashDate(addDays(state.cashDate, -1)); });
  $("#cashNext").addEventListener("click", function () { setCashDate(addDays(state.cashDate, 1)); });
  $("#cashBody").addEventListener("click", function (e) {
    var b = e.target.closest("[data-delcash]");
    if (!b || !confirm("Delete this counter sale?")) return;
    store.deleteCashSale(b.dataset.delcash).then(function () { toast("Sale deleted"); return loadCash(); }).catch(reportError);
  });

  /* ==========================================================
     PAYMENTS & DUES
     ========================================================== */
  var payForm = $("#payForm"), payCustomer = null;
  function setPayCustomer(c) {
    payCustomer = c;
    var line = $("#payDue");
    if (!c) { line.hidden = true; return; }
    var d = dueOf(c.id);
    line.hidden = false;
    line.classList.toggle("is-clear", d <= 0.009);
    line.textContent = d > 0.009 ? c.name + " owes " + money(d) : c.name + " has no dues" + (d < -0.009 ? " (" + money(-d) + " paid in advance)." : ".");
  }
  payForm.elements.customer.addEventListener("change", function () {
    var text = this.value.trim();
    if (!text) { setPayCustomer(null); return; }
    var c = resolveCustomer(text);
    if (c) this.value = customerLabel(c);
    setPayCustomer(c);
    if (!c) toast("No single customer matches “" + text + "”. Pick one from the list.", true);
  });
  payForm.elements.customer.addEventListener("input", function () { if (!this.value.trim()) setPayCustomer(null); });

  payForm.addEventListener("submit", function (e) {
    e.preventDefault();
    var err = $("#payError"), f = payForm.elements, btn = payForm.querySelector("button[type=submit]");
    err.textContent = "";
    var c = payCustomer || resolveCustomer(f.customer.value);
    if (!c) { err.textContent = "Choose the customer who paid."; f.customer.focus(); return; }
    var amount = parseFloat(f.amount.value);
    if (!(amount > 0)) { err.textContent = "Enter the amount received."; f.amount.focus(); return; }
    if (!f.date.value) { err.textContent = "Choose the date."; return; }
    btn.disabled = true;
    store.addPayment({ branch: state.salesBranch, customer_id: c.id, pay_date: f.date.value, amount: amount, mode: f.mode.value, note: f.note.value.trim() || null })
      .then(function () {
        toast("Payment of " + money(amount) + " saved for " + c.name);
        f.amount.value = ""; f.note.value = "";
        return loadPayments();
      })
      .then(function () { setPayCustomer(c); })
      .catch(reportError)
      .then(function () { btn.disabled = false; });
  });

  function loadPayments() {
    var today = todayISO();
    $("#payCustList").innerHTML = state.customers.map(function (c) { return '<option value="' + esc(customerLabel(c)) + '"></option>'; }).join("");
    return Promise.all([refreshBalances(), store.getPayments(state.salesBranch, addDays(today, -59), today)]).then(function (res) {
      var rows = state.customers.map(function (c) { var b = state.balances[c.id] || { credit: 0, paid: 0 }; return { c: c, credit: b.credit, paid: b.paid, due: dueOf(c.id) }; })
        .filter(function (x) { return x.credit > 0 || x.paid > 0; })
        .sort(function (a, b) { return b.due - a.due; });
      $("#duesTotal").textContent = money(rows.reduce(function (s, x) { return s + Math.max(0, x.due); }, 0));
      $("#duesBody").innerHTML = rows.map(function (x) {
        return '<tr><td><span class="cust-name">' + esc(x.c.name) + '</span><span class="cust-sub">' + esc(x.c.phone) + "</span></td>" +
          '<td class="r">' + money(x.credit) + '</td><td class="r">' + money(x.paid) + '</td><td class="r">' + dueHTML(x.due) + "</td>" +
          '<td class="r"><button class="link-btn" data-paycid="' + esc(x.c.id) + '">Record payment</button> <button class="link-btn" data-pdf="bill" data-pdfcid="' + esc(x.c.id) + '">Bill PDF</button></td></tr>';
      }).join("") || '<tr><td colspan="5" class="empty">No credit sales yet for this location.</td></tr>';

      var pays = res[1].filter(function (p) { return byId(p.customer_id); }).reverse();
      $("#payBody").innerHTML = pays.map(function (p) {
        var c = byId(p.customer_id);
        return "<tr><td>" + niceDate(p.pay_date) + "</td><td>" + esc(c.name) + "</td><td>" + modePill(p.mode) + '</td><td class="r"><b>' + money(p.amount) + "</b></td><td>" + esc(p.note || "") +
          '</td><td class="r"><button class="link-btn link-btn--red" data-delpay="' + esc(p.id) + '">Delete</button></td></tr>';
      }).join("") || '<tr><td colspan="6" class="empty">No payments in the last 60 days.</td></tr>';
      if (payCustomer) setPayCustomer(byId(payCustomer.id) || null);
    }).catch(reportError);
  }
  $("#duesBody").addEventListener("click", function (e) {
    var b = e.target.closest("[data-paycid]");
    if (!b) return;
    var c = byId(b.dataset.paycid);
    payForm.elements.customer.value = customerLabel(c);
    setPayCustomer(c);
    if (dueOf(c.id) > 0) payForm.elements.amount.value = dueOf(c.id);
    payForm.scrollIntoView({ behavior: "smooth", block: "start" });
    payForm.elements.amount.focus();
  });
  $("#payBody").addEventListener("click", function (e) {
    var b = e.target.closest("[data-delpay]");
    if (!b || !confirm("Delete this payment? The customer's balance due will go back up.")) return;
    store.deletePayment(b.dataset.delpay).then(function () { toast("Payment deleted"); return loadPayments(); }).catch(reportError);
  });

  /* ==========================================================
     INVENTORY (curd bought from outside vendors)
     ========================================================== */
  var invForm = $("#invForm"), vendorsLoaded = false;
  var UNIT_PLURAL = { kg: "kg", litre: "litres", packet: "packets", box: "boxes" };
  function qtyText(q, unit) { return (Math.round(q * 100) / 100).toLocaleString("en-IN") + " " + (q === 1 ? unit : UNIT_PLURAL[unit] || unit); }
  function invCalc() {
    var f = invForm.elements, q = parseFloat(f.quantity.value), p = parseFloat(f.price.value);
    return { q: q, p: p, total: q > 0 && p >= 0 ? Math.round(q * p * 100) / 100 : 0 };
  }
  function updateInvPreview() {
    var c = invCalc(), unit = invForm.elements.unit.value;
    $("#invPreview").innerHTML = c.q > 0 && c.p >= 0 ? qtyText(c.q, unit) + " × " + money(c.p) + " = <b>" + money(c.total) + "</b>" : "";
  }
  invForm.addEventListener("input", updateInvPreview);
  invForm.addEventListener("change", updateInvPreview);
  invForm.addEventListener("submit", function (e) {
    e.preventDefault();
    var err = $("#invError"), f = invForm.elements, c = invCalc(), btn = invForm.querySelector("button[type=submit]");
    err.textContent = "";
    $$(".is-invalid", invForm).forEach(function (x) { x.classList.remove("is-invalid"); });
    var fail = function (n, msg) { f[n].classList.add("is-invalid"); f[n].focus(); err.textContent = msg; };
    if (!f.date.value) return fail("date", "Choose the date.");
    if (!f.vendor.value.trim()) return fail("vendor", "Enter the vendor's name.");
    if (!(c.q > 0)) return fail("quantity", "Enter the quantity bought.");
    if (!(c.p >= 0) || isNaN(c.p)) return fail("price", "Enter the price per unit.");
    var date = f.date.value;
    btn.disabled = true;
    store.addPurchase({ purchase_date: date, item: f.item_name.value.trim() || "Curd", vendor: f.vendor.value.trim(), quantity: c.q, unit: f.unit.value, price_per_unit: c.p, note: f.note.value.trim() || null })
      .then(function () {
        toast("Inventory saved · " + money(c.total));
        f.quantity.value = ""; f.price.value = ""; f.note.value = "";
        updateInvPreview();
        vendorsLoaded = false;
        state.invDate = date;
        $("#invDate").value = date;
        return loadInvDay();
      })
      .catch(reportError)
      .then(function () { btn.disabled = false; });
  });

  function loadVendors() {
    if (vendorsLoaded) return;
    vendorsLoaded = true;
    store.getPurchases(ALL_FROM, addDays(todayISO(), 366)).then(function (rows) {
      var seen = {};
      rows.forEach(function (p) { if (p.vendor) seen[p.vendor] = 1; });
      $("#invVendorList").innerHTML = Object.keys(seen).sort().map(function (v) { return '<option value="' + esc(v) + '"></option>'; }).join("");
    }).catch(function () { vendorsLoaded = false; });
  }

  function loadInvDay() {
    var d = state.invDate;
    $("#invDayLbl").textContent = niceDate(d, true);
    loadVendors();
    return store.getPurchases(d, d).then(function (rows) {
      var total = 0;
      $("#invDayBody").innerHTML = rows.map(function (p) {
        total += p.total;
        return "<tr><td>" + esc(p.item) + "</td><td>" + esc(p.vendor || "—") + '</td><td class="r">' + qtyText(p.quantity, p.unit) + '</td><td class="r">' + money(p.price_per_unit) +
          '</td><td class="r"><b>' + money(p.total) + "</b></td><td>" + esc(p.note || "") +
          '</td><td class="r"><button class="link-btn link-btn--red" data-delinv="' + esc(p.id) + '">Delete</button></td></tr>';
      }).join("") || '<tr><td colspan="7" class="empty">No inventory added on this day.</td></tr>';
      $("#invDayTotal").textContent = money(total);
    }).catch(reportError);
  }
  function setInvDate(d) {
    if (!d) return;
    state.invDate = d;
    $("#invDate").value = d;
    invForm.elements.date.value = d;
    loadInvDay();
  }
  $("#invDate").addEventListener("change", function () { setInvDate(this.value); });
  $("#invPrev").addEventListener("click", function () { setInvDate(addDays(state.invDate, -1)); });
  $("#invNext").addEventListener("click", function () { setInvDate(addDays(state.invDate, 1)); });
  $("#invDayBody").addEventListener("click", function (e) {
    var b = e.target.closest("[data-delinv]");
    if (!b || !confirm("Delete this inventory entry?")) return;
    store.deletePurchase(b.dataset.delinv).then(function () { toast("Inventory entry deleted"); return loadInvDay(); }).catch(reportError);
  });

  var invReq = 0;
  function loadInvDash() {
    var r = state.ranges.inv, req = ++invReq;
    $("#iGreet").textContent = greeting();
    $("#iSub").textContent = rangeLabel(r);
    store.getPurchases(r.from, r.to).then(function (rows) {
      if (req !== invReq) return;
      var spent = 0, units = {}, vendors = {}, days = {}, items = [];
      rows.forEach(function (p) {
        spent += p.total;
        units[p.unit] = (units[p.unit] || 0) + p.quantity;
        var v = p.vendor || "Unknown";
        vendors[v] = vendors[v] || { value: 0, n: 0 };
        vendors[v].value += p.total; vendors[v].n++;
        days[p.purchase_date] = 1;
        items.push({ date: p.purchase_date, vals: [p.total] });
      });
      var nDays = Object.keys(days).length;
      $("#iSpent").textContent = money(spent);
      $("#iSpentNote").textContent = nDays ? "Average " + money(spent / nDays) + " per buying day" : "Nothing bought in this period";
      $("#iQty").textContent = Object.keys(units).map(function (u) { return qtyText(units[u], u); }).join(" · ") || "0";
      $("#iCount").textContent = rows.length;
      $("#iCountNote").textContent = nDays ? "On " + nDays + " day" + (nDays > 1 ? "s" : "") : "";
      $("#iVendors").textContent = Object.keys(vendors).length;
      renderRank($("#invVendors"), Object.keys(vendors).map(function (v) { return { name: v, sub: vendors[v].n + " purchase" + (vendors[v].n > 1 ? "s" : ""), value: vendors[v].value }; })
        .sort(function (a, b) { return b.value - a.value; }).slice(0, 6), "No inventory added in this period");
      var buckets = buildBuckets(r.from, r.to, items, 1);
      $("#iChartSub").textContent = rangeLabel(r).replace(/^.*· /, "");
      renderBars($("#invChart"), buckets, ["#2B6E4D"], ["Spent"], "No inventory added in this period");
      $("#invListBody").innerHTML = rows.slice().reverse().map(function (p) {
        return "<tr><td>" + niceDate(p.purchase_date) + "</td><td>" + esc(p.item) + "</td><td>" + esc(p.vendor || "—") + '</td><td class="r">' + qtyText(p.quantity, p.unit) +
          '</td><td class="r">' + money(p.price_per_unit) + '</td><td class="r"><b>' + money(p.total) + "</b></td></tr>";
      }).join("") || '<tr><td colspan="6" class="empty">No inventory added in this period. Use “Add inventory” to record it.</td></tr>';
    }).catch(reportError);
  }

  /* ==========================================================
     MILK RATES – rate groups, each with dated prices
     ========================================================== */
  var pForm = $("#priceForm"), planForm = $("#planForm");
  function quickDate(k) { return k === "today" ? todayISO() : k === "month" ? monthRange(0)[0] : monthRange(1)[0]; }
  function fromText(d) { return d <= ALL_FROM ? "the start" : niceDate(d); }
  function customersOn(planId) {
    var t = todayISO();
    return state.allCustomers.filter(function (c) { return samePlan(planOf(c.id, t), planId); });
  }
  function planOptions(sel, selected) {
    var today = todayISO();
    if (!planById(selected)) selected = DEFAULT_PLAN;
    sel.innerHTML = state.plans.map(function (p) {
      return '<option value="' + esc(p.id) + '"' + (samePlan(p.id, selected) ? " selected" : "") + ">" + esc(p.name) + " — " + money(priceOn(p.id, today)) + " / litre</option>";
    }).join("");
  }

  function renderPrices() {
    planOptions(pForm.elements.plan, pForm.elements.plan.value || DEFAULT_PLAN);
    updatePriceNow();
    planOptions(cForm.elements.plan, cForm.elements.plan.value || DEFAULT_PLAN);
    renderPlanList();
    renderStats();
  }
  function updatePriceNow() {
    var pid = pForm.elements.plan.value || DEFAULT_PLAN, now = priceOn(pid, todayISO());
    var next = planPrices(pid).filter(function (x) { return x.effective_from > todayISO(); })[0];
    $("#priceNow").textContent = money(now) + " / litre";
    $("#priceNowHalf").textContent = "½ L packet: " + money(now / 2) + (next ? " · changes to " + money(next.price_per_litre) + " from " + niceDate(next.effective_from) : "");
  }
  pForm.elements.plan.addEventListener("change", updatePriceNow);
  pForm.addEventListener("click", function (e) {
    var b = e.target.closest("[data-pf]");
    if (b) pForm.elements.from.value = quickDate(b.dataset.pf);
  });

  function renderPlanList() {
    var today = todayISO();
    $("#ratesNote").textContent = state.ratesReady
      ? "Customers are charged the rate of their group (both locations). Open a group to see its price history."
      : "Only the Standard rate is available until the database update is run: " + SETUP_MSG;
    $("#ratesNote").classList.toggle("form-error", !state.ratesReady);
    $("#planList").innerHTML = state.plans.map(function (p) {
      var list = planPrices(p.id), isDef = samePlan(p.id, DEFAULT_PLAN), n = customersOn(p.id).length;
      var activeFrom = null;
      list.forEach(function (x) { if (x.effective_from <= today) activeFrom = x.effective_from; });
      if (!activeFrom && list.length) activeFrom = list[0].effective_from;
      var next = list.filter(function (x) { return x.effective_from > today; })[0];
      var rows = list.slice().reverse().map(function (x) {
        var tag = x.effective_from === activeFrom ? ' <span class="pill pill--saved">Current</span>' : x.effective_from > today ? ' <span class="pill pill--new">Upcoming</span>' : "";
        return "<tr><td>" + (x.effective_from <= ALL_FROM ? "From the start" : niceDate(x.effective_from)) + tag + '</td><td class="r"><b>' + money(x.price_per_litre) +
          '</b></td><td class="r">' + money(x.price_per_litre / 2) + '</td><td class="r">' +
          (list.length > 1 ? '<button class="link-btn link-btn--red" data-delprice="' + esc(x.effective_from) + '" data-plan="' + esc(p.id) + '">Remove</button>' : "") + "</td></tr>";
      }).join("");
      return '<details class="plan"' + (isDef || state.plans.length < 4 ? " open" : "") + "><summary>" +
        '<span class="plan__name">' + esc(p.name) + (isDef ? ' <span class="pill pill--saved">Default</span>' : "") + "</span>" +
        '<span class="plan__meta">' + n + " customer" + (n === 1 ? "" : "s") + (next ? " · " + money(next.price_per_litre) + " from " + niceDate(next.effective_from) : "") + "</span>" +
        '<b class="plan__price">' + money(priceOn(p.id, today)) + "<small> / L</small></b></summary>" +
        '<div class="table-wrap"><table class="grid"><thead><tr><th>Applies from</th><th class="r">Price / litre</th><th class="r">½ L packet</th><th></th></tr></thead><tbody>' + rows + "</tbody></table></div>" +
        '<div class="plan__actions"><button class="link-btn" data-setrate="' + esc(p.id) + '">Change rate</button><button class="link-btn" data-members="' + esc(p.id) + '">Members ›</button>' +
        (isDef ? "" : '<button class="link-btn" data-rename="' + esc(p.id) + '">Rename</button><button class="link-btn link-btn--red" data-delplan="' + esc(p.id) + '">Delete group</button>') +
        "</div></details>";
    }).join("");
  }

  $("#planList").addEventListener("click", function (e) {
    var b = e.target.closest("button");
    if (!b) return;
    if (b.dataset.delprice) {
      if (!confirm("Remove the " + planName(b.dataset.plan) + " rate starting " + fromText(b.dataset.delprice) + "? Days from that date will use the previous rate.")) return;
      store.deletePrice(b.dataset.plan, b.dataset.delprice).then(refreshPrices).catch(reportError);
    }
    if (b.dataset.members) { state.groupSel = b.dataset.members; state.groupPick = {}; go("groups"); return; }
    if (b.dataset.setrate) {
      planOptions(pForm.elements.plan, b.dataset.setrate);
      updatePriceNow();
      pForm.scrollIntoView({ behavior: "smooth", block: "start" });
      pForm.elements.price.focus();
    }
    if (b.dataset.rename) {
      var name = prompt("New name for the “" + planName(b.dataset.rename) + "” rate group:", planName(b.dataset.rename));
      if (!name || !name.trim()) return;
      store.savePlan({ id: b.dataset.rename, name: name }).then(function () { toast("Group renamed"); return refreshPrices(); })
        .catch(function (err) { if (err && err.code === "dupname") toast("A group with that name already exists.", true); else reportError(err); });
    }
    if (b.dataset.delplan) {
      var used = Object.keys(state.custRates).some(function (cid) { return state.custRates[cid].some(function (r) { return samePlan(r.plan_id, b.dataset.delplan); }); });
      if (used) { toast("Customers are (or were) on this group. Move them to another group first, and remove those entries from their rate history.", true); return; }
      if (!confirm("Delete the “" + planName(b.dataset.delplan) + "” rate group?")) return;
      store.deletePlan(b.dataset.delplan).then(function () { toast("Group deleted"); return refreshPrices(); })
        .catch(function (err) { if (err && err.code === "inuse") toast("Customers are still on this group.", true); else reportError(err); });
    }
  });

  pForm.addEventListener("submit", function (e) {
    e.preventDefault();
    var err = $("#priceError");
    err.textContent = "";
    var pid = pForm.elements.plan.value || DEFAULT_PLAN;
    var price = parseFloat(pForm.elements.price.value), from = pForm.elements.from.value;
    if (!(price > 0)) { err.textContent = "Enter a price greater than 0."; pForm.elements.price.focus(); return; }
    if (!from) { err.textContent = "Choose the date the rate applies from."; return; }
    var n = customersOn(pid).length;
    if (!confirm("Set the " + planName(pid) + " rate to " + money(price) + " per litre from " + niceDate(from) + "?\nThis applies to " + n + " customer" + (n === 1 ? "" : "s") + " on this group.")) return;
    var row = { effective_from: from, price_per_litre: price };
    if (state.ratesReady) row.plan_id = Number(pid) || pid;
    store.setPrice(row).then(function () {
      toast(planName(pid) + " rate: " + money(price) + " / litre from " + niceDate(from));
      pForm.elements.price.value = "";
      return refreshPrices();
    }).catch(reportError);
  });

  planForm.addEventListener("submit", function (e) {
    e.preventDefault();
    var err = $("#planError"), f = planForm.elements;
    err.textContent = "";
    var name = f.name.value.trim(), price = parseFloat(f.price.value);
    if (!state.ratesReady) { err.textContent = SETUP_MSG; return; }
    if (!name) { err.textContent = "Enter a name for the group."; f.name.focus(); return; }
    if (!(price > 0)) { err.textContent = "Enter the price per litre."; f.price.focus(); return; }
    store.savePlan({ name: name }).then(function (plan) {
      return store.setPrice({ plan_id: plan.id, effective_from: ALL_FROM, price_per_litre: price });
    }).then(function () {
      toast("Rate group “" + name + "” created");
      planForm.reset();
      return refreshPrices();
    }).catch(function (e2) {
      if (e2 && e2.code === "dupname") { err.textContent = "A group named “" + name + "” already exists."; return; }
      reportError(e2);
    });
  });

  // load rate groups, prices and each customer's group
  function loadRates() {
    return Promise.all([
      store.getPrices(),
      store.getPlans().then(function (r) { state.ratesReady = true; return r; }).catch(function (e) { console.warn(e); state.ratesReady = false; return null; }),
      store.getCustomerRates().catch(function () { return []; })
    ]).then(function (res) {
      state.prices = res[0];
      state.plans = res[1] && res[1].length ? res[1] : [{ id: DEFAULT_PLAN, name: "Standard" }];
      setCustRates(res[2]);
    });
  }
  function refreshPrices() {
    return loadRates().then(function () {
      renderPrices();
      renderDaily();
      renderCustomers();
      if (cForm.elements.id.value) renderRateHistory(cForm.elements.id.value);
      if (currentView === "groups") renderGroups();
      if (state.report.customer && !$("#reportOut").hidden) { renderProfile(); renderReport(); }
      updateBulkPreview();
      refreshBalances();
    });
  }

  /* ==========================================================
     RATE GROUPS – members, price and name of each group
     ========================================================== */
  var gPriceForm = $("#gPriceForm"), gNewForm = $("#gNewForm");
  state.groupSel = DEFAULT_PLAN;
  state.groupPick = {};
  $("#gFrom").value = todayISO();
  gPriceForm.elements.from.value = todayISO();

  function outletName(c) { return BRANCHES[branchOf(c)] || ""; }
  // members of a group: on it today, or joining it on a later date
  function groupMembers(pid) {
    var t = todayISO();
    return state.allCustomers.map(function (c) {
      var rows = state.custRates[c.id] || [], now = samePlan(planOf(c.id, t), pid), since = null, upcoming = null;
      if (now) {
        rows.forEach(function (r) { if (r.effective_from <= t && samePlan(r.plan_id, pid)) since = r.effective_from; });
        // since = start of the current stretch in this group
        var cur = null;
        rows.forEach(function (r) { if (r.effective_from <= t) cur = r; });
        since = cur && samePlan(cur.plan_id, pid) ? cur.effective_from : ALL_FROM;
      } else {
        rows.forEach(function (r) { if (!upcoming && r.effective_from > t && samePlan(r.plan_id, pid)) upcoming = r.effective_from; });
      }
      var leaving = null;
      if (now) rows.forEach(function (r) { if (!leaving && r.effective_from > t && !samePlan(r.plan_id, pid)) leaving = r.effective_from; });
      return (now || upcoming) ? { c: c, since: now ? since : upcoming, upcoming: !!upcoming, leaving: leaving } : null;
    }).filter(Boolean).sort(function (a, b) { return a.c.name.localeCompare(b.c.name); });
  }

  function renderGroups() {
    if (!planById(state.groupSel)) state.groupSel = DEFAULT_PLAN;
    var pid = state.groupSel, today = todayISO(), isDef = samePlan(pid, DEFAULT_PLAN);
    $("#gSetup").hidden = state.ratesReady;
    $("#gSetup").textContent = state.ratesReady ? "" : "Rate groups need a database update: " + SETUP_MSG;

    // group list
    $("#gList").innerHTML = state.plans.map(function (p) {
      var n = groupMembers(p.id).length;
      return '<button type="button" class="gitem' + (samePlan(p.id, pid) ? " is-on" : "") + '" data-gsel="' + esc(p.id) + '">' +
        '<span class="gitem__name">' + esc(p.name) + (samePlan(p.id, DEFAULT_PLAN) ? ' <span class="pill pill--saved">Default</span>' : "") + "</span>" +
        '<span class="gitem__meta">' + n + " member" + (n === 1 ? "" : "s") + "</span>" +
        '<b class="gitem__price">' + money(priceOn(p.id, today)) + "<small>/L</small></b></button>";
    }).join("");

    // header + price
    var list = planPrices(pid), next = list.filter(function (x) { return x.effective_from > today; })[0];
    $("#gName").textContent = planName(pid);
    $("#gDelete").hidden = isDef;
    $("#gNow").textContent = money(priceOn(pid, today)) + " / litre";
    $("#gNowHalf").textContent = "½ L packet: " + money(priceOn(pid, today) / 2) + (next ? " · changes to " + money(next.price_per_litre) + " from " + niceDate(next.effective_from) : "");
    var activeFrom = null;
    list.forEach(function (x) { if (x.effective_from <= today) activeFrom = x.effective_from; });
    if (!activeFrom && list.length) activeFrom = list[0].effective_from;
    $("#gHistBody").innerHTML = list.slice().reverse().map(function (x) {
      var tag = x.effective_from === activeFrom ? ' <span class="pill pill--saved">Current</span>' : x.effective_from > today ? ' <span class="pill pill--new">Upcoming</span>' : "";
      return "<tr><td>" + (x.effective_from <= ALL_FROM ? "From the start" : niceDate(x.effective_from)) + tag + '</td><td class="r"><b>' + money(x.price_per_litre) + '</b></td><td class="r">' + money(x.price_per_litre / 2) +
        '</td><td class="r">' + (list.length > 1 ? '<button type="button" class="link-btn link-btn--red" data-gdelprice="' + esc(x.effective_from) + '">Remove</button>' : "") + "</td></tr>";
    }).join("") || '<tr><td colspan="4" class="empty">No price set.</td></tr>';

    // members
    var members = groupMembers(pid), term = $("#gMemberSearch").value.trim().toLowerCase();
    $("#gCount").textContent = members.length;
    $("#gMeta").textContent = members.length + " member" + (members.length === 1 ? "" : "s") + " across both outlets" + (isDef ? " · default group for every customer" : "");
    $("#gStdNote").hidden = !isDef;
    var shown = members.filter(function (m) { return !term || [m.c.name, m.c.phone, m.c.location].join(" ").toLowerCase().indexOf(term) !== -1; });
    $("#gMembers").innerHTML = shown.map(function (m) {
      var sinceTxt = m.upcoming ? '<span class="pill pill--new">Joins ' + niceDate(m.since) + "</span>" : (m.since <= ALL_FROM ? "From the start" : niceDate(m.since));
      if (m.leaving) sinceTxt += '<span class="cust-sub">leaves ' + niceDate(m.leaving) + "</span>";
      return '<tr><td><span class="cust-name">' + esc(m.c.name) + '</span><span class="cust-sub">' + esc(noPhone(m.c.phone) ? "no phone" : m.c.phone) + "</span></td>" +
        "<td>" + esc(m.c.location || "—") + "</td><td>" + esc(outletName(m.c)) + "</td><td>" + sinceTxt + "</td>" +
        '<td class="r">' + (isDef ? "" : '<button type="button" class="link-btn link-btn--red" data-gremove="' + esc(m.c.id) + '">Remove</button>') + "</td></tr>";
    }).join("") || '<tr><td colspan="5" class="empty">' + (members.length ? "No member matches “" + esc(term) + "”." : "No members yet. Add customers below.") + "</td></tr>";

    // add members: everyone not in this group
    var inGroup = {};
    members.forEach(function (m) { inGroup[m.c.id] = 1; });
    var aterm = $("#gAddSearch").value.trim().toLowerCase();
    var cands = state.allCustomers.filter(function (c) { return !inGroup[c.id]; })
      .filter(function (c) { return !aterm || [c.name, c.phone, c.location, outletName(c)].join(" ").toLowerCase().indexOf(aterm) !== -1; })
      .sort(function (a, b) { return a.name.localeCompare(b.name); });
    Object.keys(state.groupPick).forEach(function (id) { if (inGroup[id]) delete state.groupPick[id]; });
    $("#gPick").innerHTML = cands.map(function (c) {
      var cp = planOf(c.id, today);
      return '<label class="gpick__row"><input type="checkbox" data-gpick="' + esc(c.id) + '"' + (state.groupPick[c.id] ? " checked" : "") + " />" +
        '<span class="gpick__who"><b>' + esc(c.name) + "</b><small>" + esc([noPhone(c.phone) ? "" : c.phone, c.location, outletName(c)].filter(Boolean).join(" · ")) + "</small></span>" +
        '<span class="rate-tag' + (samePlan(cp, DEFAULT_PLAN) ? "" : " rate-tag--custom") + '">' + esc(planName(cp)) + " · " + money(priceOn(cp, today)) + "/L</span></label>";
    }).join("") || '<p class="muted small gpick__empty">' + (state.allCustomers.length ? "Every customer is already in this group." : "No customers yet.") + "</p>";
    updatePickCount();
  }
  function updatePickCount() {
    var n = Object.keys(state.groupPick).length;
    $("#gPickCount").textContent = n + " selected";
    $("#gAddBtn").disabled = !n;
    $("#gAddBtn").textContent = n ? "Add " + n + " to " + planName(state.groupSel) : "Add to group";
  }

  $("#gList").addEventListener("click", function (e) {
    var b = e.target.closest("[data-gsel]");
    if (!b) return;
    state.groupSel = b.dataset.gsel;
    state.groupPick = {};
    $("#gMemberSearch").value = ""; $("#gAddSearch").value = "";
    renderGroups();
    // on phones the details sit below the list: bring them into view
    if (window.innerWidth <= 1100) $(".gdetail").scrollIntoView({ behavior: "smooth", block: "start" });
  });
  $("#gMemberSearch").addEventListener("input", renderGroups);
  $("#gAddSearch").addEventListener("input", renderGroups);
  $("#gPick").addEventListener("change", function (e) {
    var cb = e.target.closest("[data-gpick]");
    if (!cb) return;
    if (cb.checked) state.groupPick[cb.dataset.gpick] = 1; else delete state.groupPick[cb.dataset.gpick];
    updatePickCount();
  });
  $("#view-groups").addEventListener("click", function (e) {
    var b = e.target.closest("[data-gmf]");
    if (b) $("#gFrom").value = quickDate(b.dataset.gmf);
    var p = e.target.closest("[data-gpf]");
    if (p) gPriceForm.elements.from.value = quickDate(p.dataset.gpf);
  });
  function needRates() { if (!state.ratesReady) { toast(SETUP_MSG, true); return true; } return false; }
  function gFromDate() {
    var d = $("#gFrom").value;
    if (!d) { toast("Choose the date the change applies from.", true); $("#gFrom").focus(); }
    return d;
  }
  function runAll(list, fn) { return list.reduce(function (p, x) { return p.then(function () { return fn(x); }); }, Promise.resolve()); }

  // add members
  $("#gAddBtn").addEventListener("click", function () {
    if (needRates()) return;
    var ids = Object.keys(state.groupPick), pid = state.groupSel, from = gFromDate();
    if (!ids.length || !from) return;
    if (!confirm("Move " + ids.length + " customer" + (ids.length === 1 ? "" : "s") + " to " + planName(pid) + " (" + money(priceOn(pid, from)) + "/L) from " + niceDate(from) + "?\nMilk before that date keeps the old rate.")) return;
    var btn = this; btn.disabled = true;
    runAll(ids, function (id) { return store.setCustomerRate({ customer_id: id, effective_from: from, plan_id: Number(pid) || pid }); })
      .then(function () { toast(ids.length + " added to " + planName(pid)); state.groupPick = {}; return refreshPrices(); })
      .catch(reportError).then(function () { updatePickCount(); });
  });

  // remove a member (back to Standard from the chosen date; a future join is simply cancelled)
  $("#gMembers").addEventListener("click", function (e) {
    var b = e.target.closest("[data-gremove]");
    if (!b || needRates()) return;
    var pid = state.groupSel, m = groupMembers(pid).filter(function (x) { return x.c.id === b.dataset.gremove; })[0];
    if (!m) return;
    var job;
    if (m.upcoming) {
      if (!confirm("Cancel " + m.c.name + "'s move to " + planName(pid) + " on " + niceDate(m.since) + "?")) return;
      job = store.deleteCustomerRate(m.c.id, m.since);
    } else {
      var from = gFromDate();
      if (!from) return;
      if (from <= m.since && m.since > ALL_FROM) {
        if (!confirm("Take " + m.c.name + " out of " + planName(pid) + " completely? They joined on " + niceDate(m.since) + ", so that change is removed.")) return;
        job = store.deleteCustomerRate(m.c.id, m.since);
      } else {
        if (!confirm("Remove " + m.c.name + " from " + planName(pid) + " from " + niceDate(from) + "?\nThey go back to the Standard rate (" + money(priceOn(DEFAULT_PLAN, from)) + "/L) from that date.")) return;
        job = store.setCustomerRate({ customer_id: m.c.id, effective_from: from, plan_id: DEFAULT_PLAN });
      }
    }
    job.then(function () { toast(m.c.name + " removed from " + planName(pid)); return refreshPrices(); }).catch(reportError);
  });

  // change the group's price
  gPriceForm.addEventListener("submit", function (e) {
    e.preventDefault();
    var err = $("#gPriceError"), pid = state.groupSel;
    err.textContent = "";
    var price = parseFloat(gPriceForm.elements.price.value), from = gPriceForm.elements.from.value;
    if (!(price > 0)) { err.textContent = "Enter a price greater than 0."; gPriceForm.elements.price.focus(); return; }
    if (!from) { err.textContent = "Choose the date the price applies from."; return; }
    var n = groupMembers(pid).length;
    if (!confirm("Set the " + planName(pid) + " rate to " + money(price) + " per litre from " + niceDate(from) + "?\nThis applies to " + n + " member" + (n === 1 ? "" : "s") + ".")) return;
    var row = { effective_from: from, price_per_litre: price };
    if (state.ratesReady) row.plan_id = Number(pid) || pid;
    store.setPrice(row).then(function () {
      toast(planName(pid) + " rate: " + money(price) + " / litre from " + niceDate(from));
      gPriceForm.elements.price.value = "";
      return refreshPrices();
    }).catch(reportError);
  });
  $("#gHistBody").addEventListener("click", function (e) {
    var b = e.target.closest("[data-gdelprice]");
    if (!b) return;
    var pid = state.groupSel;
    if (!confirm("Remove the " + planName(pid) + " price starting " + fromText(b.dataset.gdelprice) + "? Days from that date will use the previous price.")) return;
    store.deletePrice(pid, b.dataset.gdelprice).then(refreshPrices).catch(reportError);
  });

  // edit name / delete group
  $("#gRename").addEventListener("click", function () {
    if (needRates()) return;
    var pid = state.groupSel, name = prompt("Group name:", planName(pid));
    if (!name || !name.trim() || name.trim() === planName(pid)) return;
    store.savePlan({ id: pid, name: name }).then(function () { toast("Group renamed to " + name.trim()); return refreshPrices(); })
      .catch(function (err) { if (err && err.code === "dupname") toast("A group with that name already exists.", true); else reportError(err); });
  });
  $("#gDelete").addEventListener("click", function () {
    if (needRates()) return;
    var pid = state.groupSel;
    var used = Object.keys(state.custRates).some(function (cid) { return state.custRates[cid].some(function (r) { return samePlan(r.plan_id, pid); }); });
    if (used) { toast("This group has (or had) members. Remove them first: each customer's past milk was billed at this group's rate.", true); return; }
    if (!confirm("Delete the “" + planName(pid) + "” rate group?")) return;
    store.deletePlan(pid).then(function () { toast("Group deleted"); state.groupSel = DEFAULT_PLAN; return refreshPrices(); })
      .catch(function (err) { if (err && err.code === "inuse") toast("Customers are still linked to this group.", true); else reportError(err); });
  });

  // create a group
  gNewForm.addEventListener("submit", function (e) {
    e.preventDefault();
    var err = $("#gNewError"), f = gNewForm.elements;
    err.textContent = "";
    var name = f.name.value.trim(), price = parseFloat(f.price.value);
    if (!state.ratesReady) { err.textContent = SETUP_MSG; return; }
    if (!name) { err.textContent = "Enter a name for the group."; f.name.focus(); return; }
    if (!(price > 0)) { err.textContent = "Enter the price per litre."; f.price.focus(); return; }
    var created;
    store.savePlan({ name: name }).then(function (plan) {
      created = plan;
      return store.setPrice({ plan_id: plan.id, effective_from: ALL_FROM, price_per_litre: price });
    }).then(function () {
      toast("Group “" + name + "” created. Now add its members.");
      gNewForm.reset();
      state.groupSel = created.id;
      state.groupPick = {};
      return refreshPrices();
    }).catch(function (e2) {
      if (e2 && e2.code === "dupname") { err.textContent = "A group named “" + name + "” already exists."; return; }
      reportError(e2);
    });
  });

  /* ==========================================================
     CUSTOMER APP: orders, new customers and activity from the app
     ========================================================== */
  var APP_SETUP = "The customer app is not switched on yet. In the Supabase SQL Editor run supabase/2026-12-customer-app.sql.";
  var ORDER_STATUS = { placed: ["Waiting", "pill--new"], accepted: ["Confirmed", "pill--saved"], delivered: ["Delivered", "pill--saved"], cancelled: ["Cancelled", "pill--none"], rejected: ["Not accepted", "pill--none"] };
  state.appReady = !!store.app;
  if (!store.app) $('[data-view="app"]').hidden = true;
  state.planned = {};
  state.orderFilter = "waiting";
  state.payFilter = "waiting";

  var qtyShort = function (h, o) { return [h ? h + " × ½ L" : "", o ? o + " × 1 L" : ""].filter(Boolean).join(" + ") || "—"; };
  function appMissing(e) {
    if (e && /customer app is not switched on|does not exist|Could not find|admin_planned|app_activity/i.test(e.message || "")) { state.appReady = false; return true; }
    return false;
  }

  // planned milk for the Credit Milk Entry date (daily plan − pauses + orders)
  function loadPlanned(date) {
    state.planned = {};
    if (!state.appReady) return Promise.resolve();
    return store.app.planned(date).then(function (list) {
      var m = {};
      list.forEach(function (p) { m[p.customer_id] = p; });
      if (date === state.date) state.planned = m;
    }).catch(function (e) { if (!appMissing(e)) console.warn(e); });
  }
  function plannedQty(cid) {
    var p = state.planned[cid];
    if (!p) return null;
    return { half: (p.paused ? 0 : p.plan_half) + p.extra_half, one: (p.paused ? 0 : p.plan_one) + p.extra_one, p: p };
  }
  function plannedTag(cid) {
    var q = plannedQty(cid);
    if (!q) return "";
    var p = q.p, bits = [];
    if (p.plan_half + p.plan_one) bits.push((p.paused ? "Paused · plan " : "Plan ") + qtyShort(p.plan_half, p.plan_one));
    else if (p.paused) bits.push("Paused");
    if (p.extra_half + p.extra_one) bits.push("+ order " + qtyShort(p.extra_half, p.extra_one));
    return '<span class="plan-tag' + (p.paused && !(p.extra_half + p.extra_one) ? " plan-tag--off" : "") + '">' + esc(bits.join(" · ")) + "</span>";
  }
  $("#fillPlanned").addEventListener("click", function () {
    var n = 0;
    state.customers.forEach(function (c) {
      var q = plannedQty(c.id);
      if (!q || state.dayEntries[c.id] || state.edits[c.id]) return;
      if (!q.half && !q.one) return;
      state.edits[c.id] = { half: Math.min(q.half, CONFIG.MAX_QTY), one: Math.min(q.one, CONFIG.MAX_QTY) };
      n++;
    });
    renderDaily();
    toast(n ? "Filled planned milk for " + n + " customer" + (n > 1 ? "s" : "") + ". Check, then Save." : "Nothing to fill: everyone with a plan already has an entry for this date.");
  });

  /* ---------- App Orders screen ---------- */
  function loadAppView() {
    $("#appSetup").hidden = state.appReady;
    $("#appSetup").textContent = state.appReady ? "" : APP_SETUP;
    $("#appBody").hidden = !state.appReady;
    if (!state.appReady) return Promise.resolve();
    var from = addDays(todayISO(), -30);
    renderPendingCustomers();
    return Promise.all([store.app.orders(from), store.app.activity(), store.app.reports(addDays(todayISO(), -60)).catch(function (e) { console.warn("Payments reported in the app: run supabase/2026-12-customer-app.sql again", e); return []; }), store.app.pauses(todayISO())]).then(function (r) {
      state.appOrders = r[0];
      state.appReports = r[2]; state.appPauses = r[3];
      renderOrders();
      renderReports(); renderPauses();
      renderFeed(r[1]);
      updateAppBadge();
    }).catch(function (e) { if (appMissing(e)) loadAppView(); else reportError(e); });
  }
  function renderPendingCustomers() {
    var list = state.allCustomers.filter(function (c) { return c.approved === false; });
    $("#appNew").hidden = !list.length;
    $("#appNewBody").innerHTML = list.map(function (c) {
      return '<tr><td><span class="cust-name">' + esc(c.name) + '</span><span class="cust-sub">' + esc(c.phone) + "</span></td><td>" + esc([c.location, c.address].filter(Boolean).join(", ")) +
        "</td><td>" + esc(BRANCHES[branchOf(c)]) + "</td><td>" + (c.joined_app_at ? niceDate(c.joined_app_at.slice(0, 10)) : "") +
        '</td><td class="r"><div class="actions"><button class="link-btn" data-approve="' + esc(c.id) + '">Approve</button><button class="link-btn link-btn--red" data-reject="' + esc(c.id) + '">Delete</button></div></td></tr>';
    }).join("");
  }
  var anyCust = function (id) { return state.allCustomers.filter(function (c) { return c.id === id; })[0]; };
  function renderOrders() {
    var t = todayISO(), f = state.orderFilter;
    var list = (state.appOrders || []).filter(function (o) { return anyCust(o.customer_id); }).filter(function (o) {
      if (f === "waiting") return o.status === "placed";
      if (f === "upcoming") return o.deliver_on >= t && (o.status === "placed" || o.status === "accepted");
      return true;
    });
    if (f !== "recent") list.sort(function (a, b) { return a.deliver_on < b.deliver_on ? -1 : a.deliver_on > b.deliver_on ? 1 : a.id - b.id; });
    else list.sort(function (a, b) { return b.id - a.id; });
    $$("[data-ofilter]").forEach(function (b) { b.classList.toggle("is-on", b.dataset.ofilter === f); });
    $("#appOrdersBody").innerHTML = list.map(function (o) {
      var c = anyCust(o.customer_id), st = ORDER_STATUS[o.status] || [o.status, ""], open = o.status === "placed" || o.status === "accepted";
      var btns = (o.status === "placed" ? '<button class="link-btn" data-oaccept="' + o.id + '">Accept</button><button class="link-btn link-btn--red" data-oreject="' + o.id + '">Reject</button>' : "") +
        (open ? '<button class="link-btn" data-odeliver="' + o.id + '">Mark delivered</button>' : "") +
        (o.status === "accepted" ? '<button class="link-btn link-btn--red" data-ocancel="' + o.id + '">Cancel</button>' : "") +
        (open ? '<button class="link-btn" data-oedit="' + o.id + '">Edit</button>' : "") + '<button class="link-btn link-btn--red" data-odel="' + o.id + '">Delete</button>';
      return "<tr><td><b>" + niceDate(o.deliver_on, true) + "</b>" + (o.deliver_on === addDays(t, 1) ? '<span class="cust-sub">Tomorrow</span>' : o.deliver_on === t ? '<span class="cust-sub">Today</span>' : "") +
        '</td><td><span class="cust-name">' + esc(c.name) + '</span><span class="cust-sub">' + esc(customerLabel(c).split(" — ")[1]) + (c.location ? " · " + esc(c.location) : "") + " · " + esc(BRANCHES[branchOf(c)]) + "</span></td>" +
        '<td class="nowrap">' + esc(qtyShort(o.half_qty, o.one_qty)) + '<span class="cust-sub">' + litres(litresOf(o.half_qty, o.one_qty)) + "</span></td><td>" + esc(o.note || "") + (o.reason ? '<span class="cust-sub">Reason: ' + esc(o.reason) + "</span>" : "") +
        '</td><td><span class="pill ' + st[1] + '">' + esc(st[0]) + '</span>' + (o.changed_by_admin ? '<span class="cust-sub">Edited by you</span>' : "") + '</td><td class="r"><div class="actions">' + btns + "</div></td></tr>";
    }).join("") || '<tr><td colspan="6" class="empty">' + (f === "waiting" ? "No orders waiting. New orders from the app appear here." : "No orders.") + "</td></tr>";
  }
  var FEED_ICON = { payment: "💰", order: "🛒", cancel: "✖️", plan: "🥛", pause: "⏸️", resume: "▶️", signup: "🆕", joined: "📱", profile: "✏️", deleted: "🗑️" };
  function renderFeed(list) {
    $("#appFeed").innerHTML = list.map(function (a) {
      return '<li class="' + (a.seen ? "" : "is-new") + '"><span>' + (FEED_ICON[a.kind] || "•") + "</span><div>" + esc(a.detail || a.kind) + "<small>" +
        esc(new Date(a.created_at).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit", timeZone: "Asia/Kolkata" })) + "</small></div></li>";
    }).join("") || '<li class="feed-empty">Nothing yet. Orders, daily milk changes and pauses from the app show here.</li>';
    $("#appSeen").hidden = !list.some(function (a) { return !a.seen; });
  }
  function updateAppBadge() {
    if (!state.appReady) { $("#appBadge").hidden = true; return; }
    Promise.all([store.app.waitingCount(), store.app.waitingReports().catch(function () { return 0; })]).then(function (r) {
      var n = r[0] + r[1];
      n += state.allCustomers.filter(function (c) { return c.approved === false; }).length;
      $("#appBadge").textContent = n;
      $("#appBadge").hidden = !n;
    }).catch(function (e) { appMissing(e); });
  }
  $("#view-app").addEventListener("click", function (e) {
    var b = e.target.closest("button");
    if (!b) return;
    var id = b.dataset, job = null, msg = "";
    if (id.ofilter) { state.orderFilter = id.ofilter; renderOrders(); return; }
    if (b.id === "appSeen") { store.app.seenAll().then(loadAppView).catch(reportError); return; }
    var order = function (k) { return (state.appOrders || []).filter(function (o) { return String(o.id) === String(k); })[0]; };
    if (id.oaccept) { job = store.app.setOrder(id.oaccept, { status: "accepted" }); msg = "Order accepted. The customer is told."; }
    if (id.oreject) {
      var reason = prompt("Reason for not accepting (the customer sees this):", "Not available on this date");
      if (reason === null) return;
      job = store.app.setOrder(id.oreject, { status: "rejected", reason: reason.trim().slice(0, 200) || null }); msg = "Order rejected";
    }
    if (id.ocancel) {
      if (!confirm("Cancel this confirmed order? The customer is told.")) return;
      job = store.app.setOrder(id.ocancel, { status: "cancelled" }); msg = "Order cancelled";
    }
    if (id.odeliver) {
      var o = order(id.odeliver), c = o && anyCust(o.customer_id);
      if (!o || !confirm("Mark delivered: " + qtyShort(o.half_qty, o.one_qty) + " to " + c.name + " on " + niceDate(o.deliver_on) + "?\nThis adds it to their milk entry for that day.")) return;
      job = store.app.deliverOrder(o.id); msg = "Delivered and added to " + c.name + "'s milk entry";
    }
    if (id.approve) {
      var ac = anyCust(id.approve);
      job = store.app.approve(id.approve).then(refreshCustomers); msg = (ac ? ac.name : "Customer") + " approved. They can now order.";
    }
    if (id.reject) {
      var rc = state.allCustomers.filter(function (x) { return x.id === id.reject; })[0];
      if (!rc || !confirm("Delete " + rc.name + "'s sign-up? Use this if you cannot deliver to them. They can sign up again.")) return;
      job = store.deleteCustomer(rc.id).then(refreshCustomers); msg = "Sign-up deleted";
    }
    if (!job) return;
    b.disabled = true;
    job.then(function () { toast(msg); return loadAppView(); }).then(function () { if (currentView === "daily" || id.odeliver) loadDay(); })
      .catch(reportError).then(function () { b.disabled = false; });
  });


  /* ---------- admin is in charge: edit / delete app orders, pauses, reported payments ---------- */
  var PAY_STATUS = { waiting: ["Waiting", "pill--new"], confirmed: ["Confirmed", "pill--saved"], rejected: ["Not confirmed", "pill--none"], cancelled: ["Withdrawn by customer", "pill--none"] };
  function renderReports() {
    var f = state.payFilter;
    var list = (state.appReports || []).filter(function (r) { return anyCust(r.customer_id) && (f !== "waiting" || r.status === "waiting"); });
    $$("[data-pfilter]").forEach(function (b) { b.classList.toggle("is-on", b.dataset.pfilter === f); });
    $("#appPayBody").innerHTML = list.map(function (r) {
      var c = anyCust(r.customer_id), st = PAY_STATUS[r.status] || [r.status, ""];
      return "<tr><td><b>" + niceDate(r.paid_on, true) + '</b></td><td><span class="cust-name">' + esc(c.name) + '</span><span class="cust-sub">' + esc(customerLabel(c).split(" — ")[1]) + " · " + esc(BRANCHES[branchOf(c)]) + "</span></td>" +
        '<td class="r"><b>' + money(r.amount) + "</b></td><td>" + (r.mode === "upi" ? "UPI" : "Cash") + (r.reference ? '<span class="cust-sub">Ref: ' + esc(r.reference) + "</span>" : "") + (r.reason ? '<span class="cust-sub">Reason: ' + esc(r.reason) + "</span>" : "") +
        '</td><td><span class="pill ' + st[1] + '">' + esc(st[0]) + '</span></td><td class="r"><div class="actions">' +
        (r.status === "waiting" ? '<button class="link-btn" data-pconfirm="' + r.id + '">Confirm</button><button class="link-btn link-btn--red" data-preject="' + r.id + '">Reject</button>' : "") +
        "</div></td></tr>";
    }).join("") || '<tr><td colspan="6" class="empty">' + (f === "waiting" ? "No payments waiting. When a customer taps \"I have paid\" in the app, it shows here." : "No payments reported.") + "</td></tr>";
  }
  function renderPauses() {
    var t = todayISO();
    var list = (state.appPauses || []).filter(function (p) { return anyCust(p.customer_id); })
      .sort(function (a, b) { return a.from_date < b.from_date ? -1 : a.from_date > b.from_date ? 1 : a.id - b.id; });
    $("#appPauseBody").innerHTML = list.map(function (p) {
      var c = anyCust(p.customer_id);
      return '<tr><td><span class="cust-name">' + esc(c.name) + '</span><span class="cust-sub">' + esc(customerLabel(c).split(" — ")[1]) + " · " + esc(BRANCHES[branchOf(c)]) + "</span></td>" +
        "<td>" + niceDate(p.from_date, true) + (p.from_date <= t && p.to_date >= t ? '<span class="cust-sub">Paused now</span>' : "") + "</td><td>" + niceDate(p.to_date, true) + "</td>" +
        '<td><span class="pill ' + (p.changed_by === "admin" ? "pill--saved\">You" : "pill--new\">Customer (app)") + '</span></td><td class="r"><div class="actions"><button class="link-btn" data-pedit="' + p.id + '">Edit</button><button class="link-btn link-btn--red" data-pdel="' + p.id + '">Remove</button></div></td></tr>';
    }).join("") || '<tr><td colspan="5" class="empty">No pauses now or coming up.</td></tr>';
  }

  // one small window for editing an order, a pause, or confirming a payment
  var appEdit = { box: $("#appEditBox"), form: $("#appEditForm"), onSave: null };
  function openAppEdit(title, sub, fields, saveLabel, onSave) {
    $("#appEditTitle").textContent = title; $("#appEditSub").textContent = sub || "";
    $("#appEditFields").innerHTML = fields; $("#appEditError").textContent = "";
    $("#appEditSave").textContent = saveLabel || "Save"; $("#appEditSave").disabled = false;
    appEdit.onSave = onSave; appEdit.box.hidden = false;
    var first = $("input, select", appEdit.form); if (first) first.focus();
  }
  function closeAppEdit() { appEdit.box.hidden = true; appEdit.onSave = null; }
  appEdit.box.addEventListener("click", function (e) { if (e.target === appEdit.box || e.target.closest("#appEditClose") || e.target.closest("#appEditCancel")) closeAppEdit(); });
  document.addEventListener("keydown", function (e) { if (e.key === "Escape" && !appEdit.box.hidden) closeAppEdit(); });
  appEdit.form.addEventListener("submit", function (e) {
    e.preventDefault();
    if (!appEdit.onSave) return;
    var f = appEdit.form.elements, err = $("#appEditError"), btn = $("#appEditSave");
    err.textContent = "";
    var job;
    try { job = appEdit.onSave(f); } catch (x) { err.textContent = x.message; return; }
    if (!job) return;
    btn.disabled = true;
    job.then(function (msg) { closeAppEdit(); toast(msg); return loadAppView(); })
      .then(function () { if (currentView === "daily") loadPlanned(state.date).then(renderDaily); })
      .catch(function (x) { err.textContent = (x && x.message) || "Could not save."; btn.disabled = false; });
  });
  var int20 = function (v) { var n = parseInt(v, 10); return isNaN(n) ? 0 : Math.max(0, Math.min(20, n)); };
  function custOptions(sel) {
    return state.allCustomers.filter(function (c) { return c.approved !== false; }).slice().sort(function (a, b) { return a.name.localeCompare(b.name); })
      .map(function (c) { return '<option value="' + esc(c.id) + '"' + (c.id === sel ? " selected" : "") + ">" + esc(customerLabel(c)) + " · " + esc(BRANCHES[branchOf(c)]) + "</option>"; }).join("");
  }
  function editOrder(o) {
    var c = anyCust(o.customer_id);
    openAppEdit("Edit order", c.name + " · ordered in the app",
      '<label>Deliver on<input type="date" name="date" value="' + o.deliver_on + '" /></label>' +
      '<div class="two"><label>½ L packets<input type="number" name="half" min="0" max="20" value="' + o.half_qty + '" /></label><label>1 L packets<input type="number" name="one" min="0" max="20" value="' + o.one_qty + '" /></label></div>' +
      '<label>Note<input type="text" name="note" maxlength="200" value="' + esc(o.note || "") + '" /></label>' +
      '<p class="muted small">The customer gets a message, and can no longer cancel this order in the app.</p>', "Save order",
      function (f) {
        var h = int20(f.half.value), n = int20(f.one.value);
        if (!f.date.value) throw new Error("Choose the delivery date.");
        if (!h && !n) throw new Error("Enter at least one packet, or delete the order.");
        return store.app.setOrder(o.id, { deliver_on: f.date.value, half_qty: h, one_qty: n, note: f.note.value.trim() || null })
          .then(function () { return "Order saved. " + c.name + " is told."; });
      });
  }
  function editPause(p) {
    var c = p ? anyCust(p.customer_id) : null, t = todayISO();
    openAppEdit(p ? "Edit pause" : "Add pause", p ? c.name + (p.changed_by === "admin" ? " · set by you" : " · set by the customer in the app") : "No daily milk on these days",
      (p ? "" : '<label>Customer<select name="cust"><option value="">Choose a customer</option>' + custOptions("") + "</select></label>") +
      '<div class="two"><label>First day<input type="date" name="from" value="' + (p ? p.from_date : addDays(t, 1)) + '" /></label><label>Last day<input type="date" name="to" value="' + (p ? p.to_date : addDays(t, 1)) + '" /></label></div>' +
      '<p class="muted small">The customer gets a message. They cannot change a pause you set; they can call you.</p>', p ? "Save pause" : "Add pause",
      function (f) {
        var from = f.from.value, to = f.to.value, cid = p ? p.customer_id : f.cust.value;
        if (!cid) throw new Error("Choose the customer.");
        if (!from || !to) throw new Error("Choose the first and last day.");
        if (to < from) throw new Error("The last day must be on or after the first day.");
        var name = anyCust(cid).name;
        var job = p ? store.app.setPause(p.id, { from_date: from, to_date: to, changed_by: "admin" }) : store.app.addPause({ customer_id: cid, from_date: from, to_date: to, changed_by: "admin" });
        return job.then(function () { return (p ? "Pause saved for " : "Milk paused for ") + name + ": " + niceDate(from) + (to > from ? " – " + niceDate(to) : "") + "."; });
      });
  }
  function confirmReport(r) {
    var c = anyCust(r.customer_id);
    openAppEdit("Confirm payment", c.name + " says they paid" + (r.reference ? " · ref " + r.reference : ""),
      '<label>Amount received (₹)<input type="number" name="amount" min="1" step="0.01" value="' + Number(r.amount) + '" /></label>' +
      '<div class="two"><label>Date<input type="date" name="date" value="' + r.paid_on + '" max="' + todayISO() + '" /></label>' +
      '<label>Mode<select name="mode"><option value="upi"' + (r.mode === "upi" ? " selected" : "") + '>UPI</option><option value="cash"' + (r.mode === "cash" ? " selected" : "") + ">Cash</option></select></label></div>" +
      '<p class="muted small">This adds the payment to ' + esc(c.name) + '\'s bill and Payments, and tells them "Payment received". Change the amount if you received a different amount.</p>', "Confirm payment",
      function (f) {
        var amt = Math.round(parseFloat(f.amount.value) * 100) / 100;
        if (!(amt > 0)) throw new Error("Enter the amount received.");
        if (!f.date.value) throw new Error("Choose the date.");
        return store.app.confirmPayment(r.id, amt, f.date.value, f.mode.value).then(function () { return money(amt) + " from " + c.name + " added to Payments."; });
      });
  }
  $("#pauseAdd").addEventListener("click", function () { editPause(null); });
  $("#view-app").addEventListener("click", function (e) {
    var b = e.target.closest("button");
    if (!b) return;
    var d = b.dataset, find = function (list, k) { return (list || []).filter(function (x) { return String(x.id) === String(k); })[0]; };
    if (d.pfilter) { state.payFilter = d.pfilter; renderReports(); return; }
    if (d.oedit) { var oe = find(state.appOrders, d.oedit); if (oe) editOrder(oe); return; }
    if (d.pedit) { var pe = find(state.appPauses, d.pedit); if (pe) editPause(pe); return; }
    if (d.pconfirm) { var rc = find(state.appReports, d.pconfirm); if (rc) confirmReport(rc); return; }
    var job = null, msg = "";
    if (d.odel) {
      var od = find(state.appOrders, d.odel), oc = od && anyCust(od.customer_id);
      if (!od || !confirm("Delete this order?\n" + oc.name + ": " + qtyShort(od.half_qty, od.one_qty) + " on " + niceDate(od.deliver_on) + (od.status === "placed" || od.status === "accepted" ? "\nThe customer is told." : ""))) return;
      job = store.app.deleteOrder(od.id); msg = "Order deleted";
    }
    if (d.pdel) {
      var pd = find(state.appPauses, d.pdel), pc = pd && anyCust(pd.customer_id);
      if (!pd || !confirm("Remove the pause for " + pc.name + " (" + niceDate(pd.from_date) + " – " + niceDate(pd.to_date) + ")?\nTheir daily milk comes on these days again. The customer is told.")) return;
      job = store.app.deletePause(pd.id); msg = "Pause removed. " + pc.name + " is told.";
    }
    if (d.preject) {
      var rr = find(state.appReports, d.preject), reason = prompt("Why can't you confirm this payment? (the customer sees this)", "Payment not received");
      if (!rr || reason === null) return;
      job = store.app.setReport(rr.id, { status: "rejected", reason: reason.trim().slice(0, 200) || null }); msg = "Payment marked not confirmed. The customer is told.";
    }
    if (!job) return;
    b.disabled = true;
    job.then(function () { toast(msg); return loadAppView(); }).then(function () { if (currentView === "daily") loadPlanned(state.date).then(renderDaily); })
      .catch(reportError).then(function () { b.disabled = false; });
  });

  // something happened in the app: tell the admin straight away
  function startAppLive() {
    if (!state.appReady || !store.app.live) return;
    store.app.live(function (row) {
      if (row && row.detail) toast("📱 " + row.detail);
      if (row && (row.kind === "signup" || row.kind === "joined" || row.kind === "profile")) refreshCustomers();
      updateAppBadge();
      if (currentView === "app") loadAppView();
      if (currentView === "daily" && row && /^(order|cancel|plan|pause|resume)$/.test(row.kind)) loadPlanned(state.date).then(renderDaily);
    });
  }

  /* ---------- daily milk plan in the customer form ---------- */
  function renderCustomerPlan(cid) {
    var box = $("#cPlanBox");
    box.hidden = !cid || !state.appReady;
    if (box.hidden) return;
    $("#cPlanNow").textContent = "Loading…";
    cForm.elements.planFrom.value = addDays(todayISO(), 1);
    store.app.getPlans(cid).then(function (list) {
      var t = todayISO(), cur = null, later = [];
      list.forEach(function (p) { if (p.effective_from <= t) cur = p; else later.push(p); });
      var base = later.length ? later[later.length - 1] : cur;
      cForm.elements.planHalf.value = base ? base.half_qty : 0;
      cForm.elements.planOne.value = base ? base.one_qty : 0;
      $("#cPlanNow").textContent = (cur && cur.half_qty + cur.one_qty ? "Now: " + qtyShort(cur.half_qty, cur.one_qty) + " every day" : "No daily milk plan") +
        later.map(function (p) { return " · from " + niceDate(p.effective_from) + ": " + (p.half_qty + p.one_qty ? qtyShort(p.half_qty, p.one_qty) : "stopped"); }).join("");
    }).catch(function (e) { if (appMissing(e)) box.hidden = true; else $("#cPlanNow").textContent = "Could not load the plan."; });
  }
  $("#cPlanSave").addEventListener("click", function () {
    var cid = cForm.elements.id.value, f = cForm.elements;
    var h = Math.max(0, Math.min(20, parseInt(f.planHalf.value, 10) || 0)), o = Math.max(0, Math.min(20, parseInt(f.planOne.value, 10) || 0)), from = f.planFrom.value;
    if (!cid || !from) { toast("Choose the date the daily milk starts.", true); return; }
    var c = byId(cid), btn = this;
    btn.disabled = true;
    store.app.setPlan({ customer_id: cid, effective_from: from, half_qty: h, one_qty: o, changed_by: "admin" }).then(function () {
      toast(c.name + ": " + (h + o ? qtyShort(h, o) + " every day" : "daily milk stopped") + " from " + niceDate(from));
      renderCustomerPlan(cid);
      if (state.date >= from) loadPlanned(state.date).then(renderDaily);
    }).catch(reportError).then(function () { btn.disabled = false; });
  });

  /* ==========================================================
     SAVE AS PDF – one window for every screen
     ========================================================== */
  var FAR = "2999-12-31";
  var MODE_OPTS = [["all", "Cash and UPI"], ["cash", "Cash only"], ["upi", "UPI only"]];
  // date: needs From / To · cust: "all" = all or one customer, "search" = only the searched ones · opts: extra filter
  var PDF_TYPES = {
    credit: { title: "Credit Milk Entries", date: 1, cust: "all" },
    bill: { title: "Milk Bill", date: 1, cust: "all" },
    counter: { title: "Counter Sales", date: 1, opts: MODE_OPTS },
    payments: { title: "Payments Received", date: 1, cust: "all", opts: MODE_OPTS },
    dues: { title: "Customer Dues", opts: [["all", "All credit customers"], ["due", "Only customers with a balance due"]] },
    customers: { title: "Customer List", cust: "search" },
    summary: { title: "Sales Summary", date: 1 },
    inventory: { title: "Inventory Purchases", date: 1 }
  };
  var pdfBox = $("#pdfBox"), pdfForm = $("#pdfForm"), pdfType = null, pdfTerm = "", pdfReady = null, pdfBack = null, pdfRun = 0;

  var sum = function (rows, fn) { return rows.reduce(function (s, r) { return s + fn(r); }, 0); };
  var halves = function (r) { return r.half_qty; }, ones = function (r) { return r.one_qty; }, amountOf = function (r) { return Number(r.amount); };
  var entryL = function (e) { return litresOf(e.half_qty, e.one_qty); };
  var entryAmt = function (e) { return entryL(e) * rateFor(e.delivery_date, e.customer_id); };
  var phoneText = function (c) { return noPhone(c.phone) ? "—" : c.phone; };
  var modeText = function (m) { return m === "upi" ? "UPI" : "Cash"; };
  var isMode = function (opt) { return function (r) { return opt === "all" || (r.mode === "upi") === (opt === "upi"); }; };
  var modeTotal = function (rows, m) { return money(sum(rows.filter(isMode(m)), amountOf)); };
  // same match as the search box of the screen: names only on Credit Milk Entry
  var hits = function (c, term) { return (pdfType === "credit" ? [c.name] : [c.name, c.phone, c.location]).join(" ").toLowerCase().indexOf(term) !== -1; };
  var signed = function (d) { return d < -0.009 ? money(-d) + " advance" : money(d < 0.009 ? 0 : d); };
  var partyOf = function (c) { return { name: c.name, lines: [noPhone(c.phone) ? "" : "Phone: " + c.phone, c.location ? "Location: " + c.location : ""] }; };
  var byName = function (a, b) { return a.name.localeCompare(b.name); };

  // the window starts with the filter of the screen it was opened from
  function pdfDefaults(type) {
    var t = todayISO(), c = state.report.customer;
    if (type === "credit") return { from: state.date, to: state.date, term: $("#dailySearch").value };
    if (type === "counter") return { from: state.cashDate, to: state.cashDate };
    if (type === "payments") return { from: addDays(t, -59), to: t };
    if (type === "customers") return { term: $("#customerSearch").value };
    if (type === "bill") return { from: $("#reportFrom").value || t, to: $("#reportTo").value || t, cust: c && c.id };
    if (type === "inventory" && currentView === "inv-add") return { from: state.invDate, to: state.invDate };
    var r = state.ranges[type === "inventory" ? "inv" : "dash"];
    return r ? { from: r.preset === "all" ? "" : r.from, to: r.to } : { from: t, to: t };
  }

  function openPdf(type, preset) {
    var T = PDF_TYPES[type], d = Object.assign(pdfDefaults(type), preset || {}), f = pdfForm.elements, share = canShareFiles();
    pdfType = type;
    pdfTerm = (d.term || "").trim().toLowerCase();
    var found = pdfTerm ? state.customers.filter(function (c) { return hits(c, pdfTerm); }) : [];
    if (!found.length) pdfTerm = "";
    $("#pdfTitle").textContent = T.title;
    $("#pdfOutlet").textContent = type === "inventory" ? "Inventory" : BRANCHES[state.salesBranch];
    $("#pdfDates").hidden = !T.date;
    f.from.value = d.from || ""; f.to.value = d.to || "";
    $("#pdfCustBox").hidden = !T.cust || (T.cust === "search" && !pdfTerm);
    f.customer.innerHTML = '<option value="">All customers</option>' +
      (pdfTerm ? '<option value="~">Matching “' + esc(pdfTerm) + "” (" + found.length + ")</option>" : "") +
      (T.cust === "all" ? state.customers.slice().sort(byName).map(function (c) { return '<option value="' + esc(c.id) + '">' + esc(customerLabel(c)) + "</option>"; }).join("") : "");
    f.customer.value = d.cust || (pdfTerm ? "~" : "");
    $("#pdfOptBox").hidden = !T.opts;
    f.opt.innerHTML = (T.opts || []).map(function (o) { return '<option value="' + o[0] + '">' + o[1] + "</option>"; }).join("");
    $("#pdfWarn").hidden = !(hasUnsaved() && /^(credit|bill|dues|customers|summary)$/.test(type));
    $("#pdfShare").hidden = !share;
    $("#pdfHint").textContent = share ? "Share opens WhatsApp, email and other apps on this device." : "To send it on WhatsApp or email, download it first, then attach the file.";
    pdfChanged();
    pdfBack = document.activeElement;
    pdfBox.hidden = false;
    $("#pdfSave").focus();
    loadPdfTools().catch(function () { /* shown when a button is pressed */ });
  }
  function closePdf() {
    pdfChanged();
    pdfBox.hidden = true;
    if (pdfBack && pdfBack.focus) pdfBack.focus();
  }
  // a different choice: forget the PDF already made and ignore one still being made
  function pdfChanged() { pdfRun++; pdfReady = null; $("#pdfError").textContent = ""; pdfBusy(false); }
  function pdfBusy(on) {
    $("#pdfSave").disabled = $("#pdfShare").disabled = on;
    $("#pdfSave").textContent = on ? "Making the PDF…" : "⬇ Download PDF";
  }
  function canShareFiles() {
    try { return !!(navigator.share && navigator.canShare && navigator.canShare({ files: [new File(["x"], "a.pdf", { type: "application/pdf" })] })); }
    catch (e) { return false; }
  }

  // the PDF library is loaded the first time it is needed
  var pdfTools = null;
  function loadPdfTools() {
    if (!pdfTools) {
      pdfTools = ["assets/vendor/jspdf.umd.min.js", "assets/vendor/jspdf.plugin.autotable.min.js", "assets/vendor/pdf-font.js", "assets/js/pdf.js"].reduce(function (p, src) {
        return p.then(function () {
          return new Promise(function (ok, bad) {
            var s = document.createElement("script");
            s.src = src; s.onload = ok;
            s.onerror = function () { s.remove(); bad({ say: "The PDF tool did not load. Check the internet connection and try again." }); };
            document.head.appendChild(s);
          });
        });
      }, Promise.resolve());
      pdfTools.catch(function () { pdfTools = null; });
    }
    return pdfTools;
  }

  /* ---------- contents of each PDF ---------- */
  // day-wise milk of one customer
  function pdfDays(rows) {
    return {
      title: "Day-wise milk", align: "lccrrr", head: ["Date", "½ L packets", "1 L packets", "Litres", "Rate / L", "Amount"],
      rows: rows.map(function (e) { return [niceDate(e.delivery_date, true), e.half_qty, e.one_qty, litres(entryL(e)), money(rateFor(e.delivery_date, e.customer_id)), money(entryAmt(e))]; }),
      foot: ["Total", sum(rows, halves), sum(rows, ones), litres(sum(rows, entryL)), "", money(sum(rows, entryAmt))],
      empty: "No milk recorded for these dates."
    };
  }

  // all entries of a customer from a date on, in steps of 700 days (one request returns at most 1000 rows)
  function customerEntriesFrom(cid, from) {
    var jobs = [], a = from < "2015-01-01" ? "2015-01-01" : from, end = addDays(todayISO(), 400);
    for (;;) {
      var z = addDays(a, 699);
      if (z >= end) { jobs.push(store.getEntriesForCustomer(cid, a, FAR)); break; }
      jobs.push(store.getEntriesForCustomer(cid, a, z));
      a = addDays(z, 1);
    }
    return Promise.all(jobs).then(function (r) { return Array.prototype.concat.apply([], r); });
  }

  // one customer's bill: milk, payments and the balance brought forward from before the period
  function pdfCustomerBill(o, c) {
    return Promise.all([customerEntriesFrom(c.id, o.from), store.getPayments(state.salesBranch, o.from, FAR), store.getBalances()]).then(function (res) {
      var milkAll = res[0], payAll = res[1].filter(function (p) { return p.customer_id === c.id; });
      var b = res[2].filter(function (x) { return x.customer_id === c.id; })[0] || { credit_total: 0, paid_total: 0 };
      var now = Number(b.credit_total) - Number(b.paid_total);
      var rows = milkAll.filter(function (e) { return e.delivery_date <= o.to; }), pays = payAll.filter(function (p) { return p.pay_date <= o.to; });
      var milk = sum(rows, entryAmt), paid = sum(pays, amountOf);
      var before = now - sum(milkAll, entryAmt) + sum(payAll, amountOf), close = before + milk - paid;
      var later = milkAll.length > rows.length || payAll.length > pays.length;
      var endLabel = close < -0.009 ? "Advance with us" : "Balance to pay", endText = money(Math.abs(close) < 0.009 ? 0 : Math.abs(close));
      var tables = [pdfDays(rows)];
      if (pays.length) tables.push({
        title: "Payments received", align: "llr", head: ["Date", "Mode", "Amount"],
        rows: pays.map(function (p) { return [niceDate(p.pay_date, true), modeText(p.mode), money(p.amount)]; }), foot: ["Total paid", "", money(paid)]
      });
      tables.push({
        title: "Balance", align: "lr", head: ["Details", "Amount"],
        rows: [
          before < -0.009 ? ["Advance from before", "– " + money(-before)] : ["Balance from before", money(before < 0.009 ? 0 : before)],
          ["Milk in this period", money(milk)],
          ["Paid in this period", (paid ? "– " : "") + money(paid)]
        ],
        foot: [endLabel, endText]
      });
      return {
        title: "Milk Bill", party: partyOf(c),
        stats: [["Total milk", litres(sum(rows, entryL))], ["Milk amount", money(milk)], ["Paid in this period", money(paid)], [endLabel, endText, 1]],
        tables: tables,
        notes: [later ? "Entries after " + niceDate(o.to) + " are not part of this bill. With them, the balance is " + signed(now) + "." : ""],
        file: ["Bill", c.name]
      };
    });
  }

  // milk of several customers: total per customer, then every entry
  function pdfMilk(o, title) {
    return store.getEntriesInRange(o.from, o.to).then(function (rows) {
      rows = rows.filter(function (e) { return o.has(e.customer_id); });
      var per = {}, one = o.from === o.to, tables = [];
      rows.forEach(function (e) { (per[e.customer_id] = per[e.customer_id] || []).push(e); });
      var list = Object.keys(per).map(byId).sort(byName);
      var H = sum(rows, halves), N = sum(rows, ones), L = litres(sum(rows, entryL)), A = money(sum(rows, entryAmt));
      if (!one || !rows.length) tables.push({
        title: "Customer-wise total", align: "llcccrr", head: ["Customer", "Phone", "Days", "½ L", "1 L", "Litres", "Amount"],
        rows: list.map(function (c) { var p = per[c.id]; return [c.name, phoneText(c), p.length, sum(p, halves), sum(p, ones), litres(sum(p, entryL)), money(sum(p, entryAmt))]; }),
        foot: ["Total", "", rows.length, H, N, L, A], empty: "No milk recorded for these dates."
      });
      if (rows.length) tables.push({
        title: one ? "Entries" : "Day-wise entries", align: "llccrrr", head: (one ? ["Customer", "Location"] : ["Date", "Customer"]).concat(["½ L", "1 L", "Litres", "Rate / L", "Amount"]),
        rows: rows.slice().sort(function (a, b) { return a.delivery_date === b.delivery_date ? byName(byId(a.customer_id), byId(b.customer_id)) : a.delivery_date < b.delivery_date ? -1 : 1; })
          .map(function (e) { var c = byId(e.customer_id); return (one ? [c.name, c.location || "—"] : [niceDate(e.delivery_date), c.name]).concat([e.half_qty, e.one_qty, litres(entryL(e)), money(rateFor(e.delivery_date, e.customer_id)), money(entryAmt(e))]); }),
        foot: ["Total", "", H, N, L, "", A]
      });
      return {
        title: title, stats: [["Customers", String(list.length)], ["Packets", H + " × ½ L, " + N + " × 1 L"], ["Total milk", L], ["Total amount", A, 1]],
        tables: tables, notes: [o.term ? "Only customers matching “" + o.term + "”." : ""], file: [title]
      };
    });
  }

  var PDF_MAKE = {
    bill: function (o) { return o.cust ? pdfCustomerBill(o, o.cust) : pdfMilk(o, "Milk Bills"); },
    credit: function (o) {
      if (!o.cust) return pdfMilk(o, "Credit Milk Entries");
      return customerEntriesFrom(o.cust.id, o.from).then(function (rows) {
        rows = rows.filter(function (e) { return e.delivery_date <= o.to; });
        return {
          title: "Credit Milk Entries", party: partyOf(o.cust),
          stats: [["Days delivered", String(rows.length)], ["Total milk", litres(sum(rows, entryL))], ["Total amount", money(sum(rows, entryAmt)), 1]],
          tables: [pdfDays(rows)], file: ["Credit-Milk", o.cust.name]
        };
      });
    },
    counter: function (o) {
      return store.getCashSales(state.salesBranch, o.from, o.to).then(function (rows) {
        rows = rows.filter(isMode(o.opt));
        var one = o.from === o.to, total = money(sum(rows, amountOf)), L = litres(sum(rows, entryL));
        return {
          title: "Counter Sales", stats: [["Cash", modeTotal(rows, "cash")], ["UPI", modeTotal(rows, "upi")], ["Milk", L], ["Total", total, 1]],
          tables: [{
            align: "lccrlrl", head: [one ? "Time" : "Date", "½ L", "1 L", "Litres", "Mode", "Amount", "Note"],
            rows: rows.map(function (s) { return [one ? timeOf(s.created_at) : niceDate(s.sale_date), s.half_qty, s.one_qty, litres(entryL(s)), modeText(s.mode), money(s.amount), s.note || ""]; }),
            foot: ["Total", sum(rows, halves), sum(rows, ones), L, "", total, ""], empty: "No counter sales for these dates."
          }],
          notes: [o.opt === "all" ? "" : modeText(o.opt) + " sales only."], file: ["Counter-Sales"]
        };
      });
    },
    payments: function (o) {
      return store.getPayments(state.salesBranch, o.from, o.to).then(function (rows) {
        rows = rows.filter(isMode(o.opt)).filter(function (p) { return o.cust ? p.customer_id === o.cust.id : byId(p.customer_id); });
        var total = money(sum(rows, amountOf)), none = "No payments for these dates.";
        return {
          title: "Payments Received", party: o.cust ? partyOf(o.cust) : null,
          stats: [["Payments", String(rows.length)], ["Cash", modeTotal(rows, "cash")], ["UPI", modeTotal(rows, "upi")], ["Total received", total, 1]],
          tables: [o.cust ? {
            align: "llr", head: ["Date", "Mode", "Amount"], foot: ["Total", "", total], empty: none,
            rows: rows.map(function (p) { return [niceDate(p.pay_date, true), modeText(p.mode), money(p.amount)]; })
          } : {
            align: "llllrl", head: ["Date", "Customer", "Phone", "Mode", "Amount", "Note"], foot: ["Total", "", "", "", total, ""], empty: none,
            rows: rows.map(function (p) { var c = byId(p.customer_id); return [niceDate(p.pay_date), c.name, phoneText(c), modeText(p.mode), money(p.amount), p.note || ""]; })
          }],
          notes: [o.opt === "all" ? "" : modeText(o.opt) + " payments only."], file: ["Payments"].concat(o.cust ? o.cust.name : [])
        };
      });
    },
    dues: function (o) {
      return store.getBalances().then(function (bal) {
        var m = {};
        bal.forEach(function (b) { m[b.customer_id] = b; });
        var rows = state.customers.map(function (c) {
          var b = m[c.id] || {}, cr = Number(b.credit_total) || 0, pd = Number(b.paid_total) || 0;
          return { c: c, cr: cr, pd: pd, due: Math.round((cr - pd) * 100) / 100 };
        }).filter(function (x) { return o.opt === "due" ? x.due > 0.009 : x.cr > 0 || x.pd > 0; }).sort(function (a, b) { return b.due - a.due; });
        var due = money(sum(rows, function (x) { return Math.max(0, x.due); }));
        return {
          title: "Customer Dues", stats: [["Customers who owe", String(rows.filter(function (x) { return x.due > 0.009; }).length)], ["Total due", due, 1]],
          tables: [{
            align: "lllrrr", head: ["Customer", "Phone", "Location", "Credit milk", "Paid", "Balance due"],
            rows: rows.map(function (x) { return [x.c.name, phoneText(x.c), x.c.location || "—", money(x.cr), money(x.pd), signed(x.due)]; }),
            foot: ["Total", "", "", money(sum(rows, function (x) { return x.cr; })), money(sum(rows, function (x) { return x.pd; })), due], empty: "No dues. Everyone has paid."
          }],
          notes: ["Credit milk minus payments, all time." + (rows.some(function (x) { return x.due < -0.009; }) ? " Advances are not subtracted from the total due." : "")], file: ["Dues"]
        };
      });
    },
    customers: function (o) {
      return store.getBalances().then(function (bal) {
        var m = {}, t = todayISO();
        bal.forEach(function (b) { m[b.customer_id] = Number(b.credit_total) - Number(b.paid_total); });
        var list = state.customers.filter(function (c) { return o.has(c.id); }).sort(byName);
        return {
          title: "Customer List", stats: [["Customers", String(list.length)]],
          tables: [{
            align: "lllrr", head: ["Customer", "Phone", "Location", "Rate / L", "Balance due"], empty: "No customers yet.",
            rows: list.map(function (c) { var p = planOf(c.id, t); return [c.name, phoneText(c), c.location || "—", planName(p) + " " + money(priceOn(p, t)), signed(m[c.id] || 0)]; })
          }],
          notes: [o.term ? "Only customers matching “" + o.term + "”." : ""], file: ["Customers"]
        };
      });
    },
    summary: function (o) {
      var br = state.salesBranch;
      return Promise.all([store.getEntriesInRange(o.from, o.to), store.getCashSales(br, o.from, o.to), store.getPayments(br, o.from, o.to)]).then(function (r) {
        var days = {}, day = function (d) { return (days[d] = days[d] || { l: 0, s: 0, c: 0, p: 0 }); };
        r[0].filter(function (e) { return byId(e.customer_id); }).forEach(function (e) { var x = day(e.delivery_date); x.l += entryL(e); x.c += entryAmt(e); });
        r[1].forEach(function (s) { var x = day(s.sale_date); x.l += entryL(s); x.s += s.amount; });
        r[2].forEach(function (p) { day(p.pay_date).p += p.amount; });
        var keys = Object.keys(days).sort(), tot = function (f) { return sum(keys, function (k) { return days[k][f]; }); };
        return {
          title: "Sales Summary", stats: [["Milk sold", litres(tot("l"))], ["Counter sales", money(tot("s"))], ["Credit sales", money(tot("c"))], ["Total sales", money(tot("s") + tot("c")), 1]],
          tables: [{
            align: "lrrrrr", head: ["Date", "Milk", "Counter", "Credit", "Total sales", "Dues collected"],
            rows: keys.map(function (k) { var x = days[k]; return [niceDate(k, true), litres(x.l), money(x.s), money(x.c), money(x.s + x.c), money(x.p)]; }),
            foot: ["Total", litres(tot("l")), money(tot("s")), money(tot("c")), money(tot("s") + tot("c")), money(tot("p"))], empty: "No sales for these dates."
          }],
          notes: ["Dues collected are payments from credit customers. They are not added to Total sales."], file: ["Sales-Summary"]
        };
      });
    },
    inventory: function (o) {
      return store.getPurchases(o.from, o.to).then(function (rows) {
        var total = money(sum(rows, function (p) { return p.total; })), units = {};
        rows.forEach(function (p) { units[p.unit] = (units[p.unit] || 0) + p.quantity; });
        return {
          title: "Inventory Purchases",
          stats: [["Purchases", String(rows.length)], ["Quantity", Object.keys(units).map(function (u) { return qtyText(units[u], u); }).join(" • ") || "0"], ["Total spent", total, 1]],
          tables: [{
            align: "lllrrrl", head: ["Date", "Item", "Vendor", "Quantity", "Price / unit", "Total", "Note"],
            rows: rows.map(function (p) { return [niceDate(p.purchase_date), p.item, p.vendor || "—", qtyText(p.quantity, p.unit), money(p.price_per_unit), money(p.total), p.note || ""]; }),
            foot: ["Total", "", "", "", "", total, ""], empty: "No inventory added for these dates."
          }],
          file: ["Inventory"]
        };
      });
    }
  };

  // make (or reuse) the PDF for what is chosen in the window
  function makePdf() {
    if (pdfReady) return Promise.resolve(pdfReady);
    var type = pdfType, T = PDF_TYPES[type], f = pdfForm.elements, pick = f.customer.value, today = todayISO();
    var o = { opt: f.opt.value || "all", cust: pick && pick !== "~" ? byId(pick) : null, term: pick === "~" ? pdfTerm : "" };
    var outlet = type === "inventory" ? "Inventory" : "Outlet: " + BRANCHES[state.salesBranch];
    o.has = function (cid) { var c = byId(cid); return !!c && (!o.term || hits(c, o.term)); };
    if (T.date) {
      o.to = f.to.value || f.from.value; o.from = f.from.value || ALL_FROM;
      if (!o.to) return Promise.reject({ say: "Choose the dates." });
      if (o.from > o.to) { var x = o.from; o.from = o.to; o.to = x; f.from.value = o.from; f.to.value = o.to; }
    }
    return Promise.all([PDF_MAKE[type](o), loadPdfTools()]).then(function (r) {
      var spec = r[0], all = o.from === ALL_FROM;
      spec.period = !T.date ? "As on " + niceDate(today) : all ? "Up to " + niceDate(o.to) : rangeText(o.from, o.to);
      spec.outlet = outlet;
      spec.madeOn = niceDate(today) + ", " + timeOf(new Date().toISOString());
      var when = !T.date ? [today] : all ? ["up-to", o.to] : o.from === o.to ? [o.from] : [o.from, "to", o.to];
      var name = ["KanveRAW"].concat(spec.file, when).join("-").replace(/[\s.,'’&\\/:*?"<>|]+/g, "-").replace(/-{2,}/g, "-") + ".pdf";
      return window.KFPdf.build(spec).then(function (blob) { return { blob: blob, name: name, title: spec.title }; });
    });
  }
  function withPdf(use) {
    var run = ++pdfRun;
    $("#pdfError").textContent = "";
    pdfBusy(true);
    makePdf().then(function (p) {
      if (run !== pdfRun) return; // window closed or something else chosen meanwhile
      pdfReady = p;
      return use(p);
    }).catch(function (e) {
      if (run !== pdfRun) return;
      console.error(e);
      $("#pdfError").textContent = (e && e.say) || "The PDF could not be made. " + ((e && e.message) || "Please try again.");
    }).then(function () { if (run === pdfRun) pdfBusy(false); });
  }
  function savePdf(p) {
    var a = document.createElement("a"), url = URL.createObjectURL(p.blob);
    a.href = url; a.download = p.name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 60000);
    toast("PDF downloaded");
  }
  pdfForm.addEventListener("submit", function (e) { e.preventDefault(); withPdf(savePdf); });
  $("#pdfShare").addEventListener("click", function () {
    withPdf(function (p) {
      return navigator.share({ files: [new File([p.blob], p.name, { type: "application/pdf" })], title: p.title }).catch(function (e) {
        if (e && e.name === "AbortError") return; // share sheet closed
        // the browser wants a fresh tap when making the PDF took long
        if (e && e.name === "NotAllowedError") { $("#pdfError").textContent = "The PDF is ready. Tap Share again."; return; }
        throw e;
      });
    });
  });
  pdfForm.addEventListener("change", pdfChanged);
  pdfForm.addEventListener("click", function (e) {
    var b = e.target.closest("[data-pdfr]");
    if (!b) return;
    var k = b.dataset.pdfr, t = todayISO(), r = k === "today" ? [t, t] : k === "month" ? [monthRange(0)[0], t] : k === "last" ? monthRange(-1) : ["", t];
    pdfForm.elements.from.value = r[0]; pdfForm.elements.to.value = r[1];
    pdfChanged();
  });
  pdfBox.addEventListener("click", function (e) { if (e.target === pdfBox || e.target.closest("#pdfClose")) closePdf(); });
  document.addEventListener("keydown", function (e) { if (e.key === "Escape" && !pdfBox.hidden) closePdf(); });
  document.addEventListener("click", function (e) {
    var b = e.target.closest("[data-pdf]");
    if (!b) return;
    var cid = b.dataset.pdfcid;
    openPdf(b.dataset.pdf, cid ? { cust: cid, from: monthRange(0)[0], to: todayISO() } : null);
  });

  /* ==========================================================
     DEMO DATA (browser mode only)
     ========================================================== */
  function seed() {
    var people = [
      ["Priya Sharma", "9876500011", "Sai Nagar"],
      ["Ravi Kumar", "9876500022", "Ashok Nagar"],
      ["Lakshmi Reddy", "9876500033", "Old Town"],
      ["Arjun Rao", "9876500044", "Lake View"],
      ["Fatima Begum", "9876500055", "Market Area"],
      ["Suresh Patel", "9876500066", "Gandhi Nagar"]
    ];
    var plans = [[0, 1], [2, 0], [0, 2], [1, 1], [1, 0], [0, 1]];
    var saved = [];
    return people.reduce(function (p, row) {
      return p.then(function () {
        return store.saveCustomer({ name: row[0], phone: row[1], location: row[2] }).then(function (c) { saved.push(c); });
      });
    }, Promise.resolve()).then(function () {
      var prev = monthRange(-1)[0];
      return store.setPrice({ effective_from: prev, price_per_litre: 66 }).then(function () {
        return store.setPrice({ effective_from: monthRange(0)[0], price_per_litre: CONFIG.DEFAULT_PRICE });
      }).then(function () {
        var list = [];
        for (var d = 1; d <= 40; d++) {
          var date = addDays(todayISO(), -d);
          saved.forEach(function (c, i) {
            if ((d + i) % 9 === 0) return; // occasional skipped day
            list.push({ customer_id: c.id, delivery_date: date, half_qty: plans[i][0], one_qty: plans[i][1] });
          });
        }
        return store.upsertEntries(list);
      });
    });
  }

  $("#seedBtn").addEventListener("click", function () {
    if (state.customers.length && !confirm("Add 6 sample customers and 40 days of entries to the existing data?")) return;
    seed().then(function () { toast("Sample data loaded"); return Promise.all([refreshCustomers(), refreshPrices()]); })
      .then(loadDay).catch(function (e) {
        if (e && e.code === "duplicate") { toast("Sample customers already exist."); return; }
        reportError(e);
      });
  });
  $("#resetBtn").addEventListener("click", function () {
    if (!confirm("Delete ALL customers, entries and prices saved in this browser? This cannot be undone.")) return;
    store.reset().then(function () {
      state.edits = {};
      clearReport();
      return ensurePrice();
    }).then(function () { return Promise.all([refreshCustomers(), refreshPrices()]); })
      .then(loadDay).then(function () { toast("All data cleared"); }).catch(reportError);
  });

  /* ==========================================================
     INIT
     ========================================================== */
  function ensurePrice() {
    return store.getPrices().then(function (list) {
      if (list.length) return;
      var d = new Date();
      return store.setPrice({ effective_from: toISO(new Date(d.getFullYear(), 0, 1)), price_per_litre: CONFIG.DEFAULT_PRICE });
    });
  }

  var started = false;
  function init() {
    if (started) return;
    started = true;
    startClock();
    initRange("dash", "today");
    initRange("inv", "month");
    $("#cashDate").value = state.cashDate;
    $("#invDate").value = state.invDate;
    cashForm.elements.date.value = state.cashDate;
    payForm.elements.date.value = todayISO();
    invForm.elements.date.value = state.invDate;

    var badge = $("#storeBadge");
    badge.textContent = store.kind === "supabase" ? "● Database connected" : "● Saved in this browser";
    badge.classList.toggle("store-badge--local", store.kind === "local");
    $("#demoTools").hidden = store.kind !== "local";

    $("#dailyDate").value = state.date;
    var mr = monthRange(0);
    $("#reportFrom").value = mr[0];
    $("#reportTo").value = mr[1];
    bForm.elements.from.value = addDays(todayISO(), 1);
    bForm.elements.to.value = addDays(todayISO(), 5);
    pForm.elements.from.value = todayISO();

    ensurePrice()
      .then(function () { return Promise.all([store.getCustomers(), loadRates()]); })
      .then(function (res) {
        state.allCustomers = res[0];
        applyBranch(true);
        renderCustomers();
        renderPrices();
        loadDay();
        updateAppBadge();
        startAppLive();
        return refreshBalances().then(function () { renderCustomers(); loadView(currentView); });
      })
      .catch(reportError);
  }

  if (store.kind === "supabase") {
    var recovering = isRecoveryLink;
    store.onRecovery(function () { recovering = true; showCard("newpass"); });
    if (recoveryLinkError) {
      showLogin();
      $("#loginError").textContent = "That reset link is invalid or has expired. Use \"Forgot password?\" to get a new one.";
      history.replaceState(null, "", window.location.pathname);
    } else if (recovering) {
      showCard("newpass");
    } else {
      store.hasSession().then(function (ok) {
        if (recovering) return; // reset link opened: stay on "Set new password"
        if (ok) showApp(); else showLogin();
      }).catch(showLogin);
    }
  } else {
    var loggedIn = false;
    try { loggedIn = sessionStorage.getItem("kf_admin") === "1"; } catch (e) { /* ignore */ }
    if (!requireLogin || loggedIn) showApp(); else showLogin();
  }
})();
