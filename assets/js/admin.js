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
        if (d && d.customers) return d;
      } catch (e) { /* ignore */ }
      return { customers: [], entries: {}, prices: [] };
    }
    var db = load();
    function persist() {
      try { localStorage.setItem(KEY, JSON.stringify(db)); }
      catch (e) { throw new Error("Could not save in this browser (storage blocked or full)."); }
    }
    var ek = function (cid, date) { return cid + "|" + date; };

    return {
      kind: "local",
      getCustomers: function () {
        return Promise.resolve(db.customers.slice().sort(function (a, b) { return a.name.localeCompare(b.name); }));
      },
      saveCustomer: function (c) {
        var email = c.email.toLowerCase();
        var dup = db.customers.some(function (x) { return x.email.toLowerCase() === email && x.id !== c.id; });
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
        return Promise.resolve(db.prices.slice().sort(function (a, b) { return a.effective_from < b.effective_from ? -1 : 1; }));
      },
      setPrice: function (p) {
        db.prices = db.prices.filter(function (x) { return x.effective_from !== p.effective_from; });
        db.prices.push({ effective_from: p.effective_from, price_per_litre: p.price_per_litre });
        persist();
        return Promise.resolve();
      },
      deletePrice: function (from) {
        db.prices = db.prices.filter(function (x) { return x.effective_from !== from; });
        persist();
        return Promise.resolve();
      },
      reset: function () { db = { customers: [], entries: {}, prices: [] }; persist(); return Promise.resolve(); }
    };
  }

  function SupabaseStore(url, key) {
    var sb = window.supabase.createClient(url, key);
    var check = function (res) { if (res.error) throw res.error; return res.data; };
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
        var row = { email: c.email, name: c.name, phone: c.phone, address: c.address, location: c.location };
        var q = c.id ? sb.from("customers").update(row).eq("id", c.id) : sb.from("customers").insert(row);
        return q.select().single().then(function (res) {
          if (res.error && res.error.code === "23505") throw { code: "duplicate" };
          return check(res);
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
        return sb.from("milk_prices").select("effective_from, price_per_litre").order("effective_from").then(function (res) {
          return check(res).map(function (p) { return { effective_from: p.effective_from, price_per_litre: Number(p.price_per_litre) }; });
        });
      },
      setPrice: function (p) {
        return sb.from("milk_prices").upsert(p, { onConflict: "effective_from" }).then(check);
      },
      deletePrice: function (from) {
        return sb.from("milk_prices").delete().eq("effective_from", from).then(check);
      },
      reset: function () { return Promise.reject(new Error("Clearing data is disabled when using the database.")); }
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
  var state = {
    customers: [],
    prices: [],
    date: todayISO(),
    dayEntries: {},   // cid -> {half, one} as saved
    edits: {},        // cid -> {half, one} unsaved
    report: { customer: null, from: null, to: null, entries: [] }
  };
  var byId = function (id) { return state.customers.find(function (c) { return c.id === id; }); };

  function rateFor(date) {
    var r = null;
    state.prices.forEach(function (p) { if (p.effective_from <= date) r = p.price_per_litre; });
    if (r === null && state.prices.length) r = state.prices[0].price_per_litre; // dates before first price
    return r === null ? CONFIG.DEFAULT_PRICE : r;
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
  function go(view) {
    $$(".tab").forEach(function (t) {
      var on = t.dataset.view === view;
      t.classList.toggle("is-active", on);
      t.setAttribute("aria-selected", String(on));
    });
    $$(".view").forEach(function (v) { v.classList.toggle("is-active", v.id === "view-" + view); });
    window.scrollTo({ top: 0, behavior: "smooth" });
  }
  $$(".tab").forEach(function (t) {
    t.addEventListener("click", function () {
      go(t.dataset.view);
      if (t.dataset.view === "report") loadReport(); // refresh with the latest entries
    });
  });
  document.addEventListener("click", function (e) {
    var g = e.target.closest("[data-goto]");
    if (g) go(g.dataset.goto);
  });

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
    var rate = rateFor(state.date), t = { half: 0, one: 0, litres: 0, amount: 0 };
    state.customers.forEach(function (c) {
      var q = current(c.id);
      t.half += q.half; t.one += q.one;
    });
    t.litres = litresOf(t.half, t.one);
    t.amount = t.litres * rate;
    return t;
  }

  function loadDay() {
    return store.getEntriesByDate(state.date).then(function (rows) {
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
    $("#dailyRate").textContent = "Rate for " + niceDate(state.date, true) + ": " + money(rate) + " per litre · ½ L packet " + money(rate / 2);
    var list = state.customers.filter(function (c) { return !term || c.name.toLowerCase().indexOf(term) !== -1; });

    $("#dailyEmpty").hidden = state.customers.length > 0;
    $("#dailyTable").hidden = state.customers.length === 0;

    var html = list.map(function (c) {
      var q = current(c.id);
      var saved = state.dayEntries[c.id];
      var changed = !!state.edits[c.id];
      var l = litresOf(q.half, q.one);
      var status = changed ? '<span class="pill pill--new">Unsaved</span>'
        : saved ? '<span class="pill pill--saved">Saved</span>'
        : '<span class="pill pill--none">No entry</span>';
      return '<tr data-cid="' + esc(c.id) + '" class="' + (changed ? "is-changed " : "") + (saved ? "has-entry" : "") + '">' +
        '<td><button class="link-btn cust-name" data-bill="' + esc(c.id) + '">' + esc(c.name) + '</button><span class="cust-sub">' + esc(c.phone) + "</span></td>" +
        "<td>" + esc(c.location || "—") + "</td>" +
        '<td class="c">' + stepperHTML(c.id, "half", q.half) + "</td>" +
        '<td class="c">' + stepperHTML(c.id, "one", q.one) + "</td>" +
        '<td class="r" data-out="litres">' + litres(l) + "</td>" +
        '<td class="r" data-out="amount">' + money(l * rate) + "</td>" +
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
      var rate = rateFor(state.date), l = litresOf(q.half, q.one);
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
      return !term || [c.name, c.phone, c.email].join(" ").toLowerCase().indexOf(term) !== -1;
    });
    $("#customerCount").textContent = state.customers.length;
    $("#customerEmpty").hidden = list.length > 0;
    $("#customerBody").innerHTML = list.map(function (c) {
      return '<tr><td><span class="cust-name">' + esc(c.name) + '</span><span class="cust-sub">' + esc(c.email) + "</span></td>" +
        "<td>" + esc(c.phone) + "</td>" +
        '<td class="addr">' + esc(c.address || "—") + (c.location ? '<span class="cust-sub">📍 ' + esc(c.location) + "</span>" : "") + "</td>" +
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

  function editCustomer(id) {
    var c = byId(id);
    if (!c) return;
    go("customers");
    ["id", "email", "name", "phone", "address", "location"].forEach(function (f) { cForm.elements[f].value = c[f] || ""; });
    $("#customerFormTitle").textContent = "Edit Customer";
    $("#customerSubmit").textContent = "Save changes";
    $("#customerCancel").hidden = false;
    cForm.elements.name.focus();
  }
  function resetCustomerForm() {
    cForm.reset();
    cForm.elements.id.value = "";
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
      if (!confirm("Delete " + c.name + " (" + c.email + ")?\nAll of their milk entries will also be deleted.")) return;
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

    var email = v("email").toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return fail("email", "Enter a valid email ID. It is the customer's unique ID.");
    if (!v("name")) return fail("name", "Enter the customer's name.");
    var phone = v("phone").replace(/[^\d+]/g, "");
    if (phone.replace(/\D/g, "").length < 10) return fail("phone", "Enter a valid phone number (at least 10 digits).");

    var c = { id: v("id") || undefined, email: email, name: v("name"), phone: phone, address: v("address"), location: v("location") };
    var isEdit = !!c.id;
    store.saveCustomer(c).then(function () {
      toast(isEdit ? "Customer updated" : c.name + " added");
      resetCustomerForm();
      return refreshCustomers();
    }).catch(function (e2) {
      if (e2 && e2.code === "duplicate") fail("email", "A customer with this email already exists.");
      else reportError(e2);
    });
  });

  function refreshCustomers() {
    return store.getCustomers().then(function (list) {
      state.customers = list;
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
  function customerLabel(c) { return c.name + " — " + c.email; }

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
    var exact = state.customers.find(function (c) { return customerLabel(c).toLowerCase() === text || c.email.toLowerCase() === text; });
    if (exact) return exact;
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
    $("#pMeta").textContent = c.email + " · " + c.phone;
    $("#pAddr").textContent = [c.address, c.location].filter(Boolean).join(" · ") || "No address saved";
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

    store.getEntriesForCustomer(c.id, from, to).then(function (rows) {
      if (state.report.customer !== c) return; // selection changed meanwhile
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
      var l = litresOf(e.half_qty, e.one_qty), rate = rateFor(e.delivery_date), amt = l * rate;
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
    var per = {}, t = { half: 0, one: 0, litres: 0, amount: 0 };
    var dayHtml = rows.map(function (e) {
      var c = byId(e.customer_id), l = litresOf(e.half_qty, e.one_qty), rate = rateFor(e.delivery_date), amt = l * rate;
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
      return "<tr" + open + "><td><b>" + (p.c ? esc(p.c.name) : "Deleted customer") + "</b>" + (p.c ? '<br><span class="muted small">' + esc(p.c.email) + "</span>" : "") +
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
    var n = daysBetween(from, to) + 1, amt = 0;
    for (var i = 0; i < n; i++) amt += litresOf(half, one) * rateFor(addDays(from, i));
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
     PRICE
     ========================================================== */
  var pForm = $("#priceForm");

  function renderPrices() {
    var now = rateFor(todayISO());
    $("#priceNow").textContent = money(now) + " / litre";
    $("#priceNowHalf").textContent = "½ L packet: " + money(now / 2);
    var today = todayISO();
    var activeFrom = null;
    state.prices.forEach(function (p) { if (p.effective_from <= today) activeFrom = p.effective_from; });
    $("#priceBody").innerHTML = state.prices.slice().reverse().map(function (p) {
      var tag = p.effective_from === activeFrom ? ' <span class="pill pill--saved">Current</span>' : p.effective_from > today ? ' <span class="pill pill--new">Upcoming</span>' : "";
      return "<tr><td>" + niceDate(p.effective_from) + tag + '</td><td class="r"><b>' + money(p.price_per_litre) + '</b></td><td class="r">' + money(p.price_per_litre / 2) +
        '</td><td class="r">' + (state.prices.length > 1 ? '<button class="link-btn link-btn--red" data-delprice="' + p.effective_from + '">Remove</button>' : "") + "</td></tr>";
    }).join("");
    renderStats();
  }

  pForm.addEventListener("submit", function (e) {
    e.preventDefault();
    var err = $("#priceError");
    err.textContent = "";
    var price = parseFloat(pForm.elements.price.value), from = pForm.elements.from.value;
    if (!(price > 0)) { err.textContent = "Enter a price greater than 0."; pForm.elements.price.focus(); return; }
    if (!from) { err.textContent = "Choose the date the price applies from."; return; }
    if (!confirm("Set milk price to " + money(price) + " per litre for ALL customers from " + niceDate(from) + "?")) return;
    store.setPrice({ effective_from: from, price_per_litre: price }).then(function () {
      toast("Price updated to " + money(price) + " / litre");
      pForm.elements.price.value = "";
      return refreshPrices();
    }).catch(reportError);
  });

  $("#priceBody").addEventListener("click", function (e) {
    var b = e.target.closest("[data-delprice]");
    if (!b) return;
    if (!confirm("Remove the price starting " + niceDate(b.dataset.delprice) + "? Days from that date will use the previous price.")) return;
    store.deletePrice(b.dataset.delprice).then(refreshPrices).catch(reportError);
  });

  function refreshPrices() {
    return store.getPrices().then(function (list) {
      state.prices = list;
      renderPrices();
      renderDaily();
      if (state.report.customer && !$("#reportOut").hidden) renderReport();
      updateBulkPreview();
    });
  }

  /* ==========================================================
     DEMO DATA (browser mode only)
     ========================================================== */
  function seed() {
    var people = [
      ["priya.sharma@example.com", "Priya Sharma", "9876500011", "H.No 12-3, Sai Nagar", "Sai Nagar"],
      ["ravi.kumar@example.com", "Ravi Kumar", "9876500022", "Flat 204, Green Residency", "Ashok Nagar"],
      ["lakshmi.reddy@example.com", "Lakshmi Reddy", "9876500033", "Plot 45, Temple Street", "Old Town"],
      ["arjun.rao@example.com", "Arjun Rao", "9876500044", "8-2-110, Lake View Colony", "Lake View"],
      ["fatima.begum@example.com", "Fatima Begum", "9876500055", "House 7, Market Road", "Market Area"],
      ["suresh.patel@example.com", "Suresh Patel", "9876500066", "Shop cum House, Main Road", "Gandhi Nagar"]
    ];
    var plans = [[0, 1], [2, 0], [0, 2], [1, 1], [1, 0], [0, 1]];
    var saved = [];
    return people.reduce(function (p, row) {
      return p.then(function () {
        return store.saveCustomer({ email: row[0], name: row[1], phone: row[2], address: row[3], location: row[4] }).then(function (c) { saved.push(c); });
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
      .then(function () { return Promise.all([store.getCustomers(), store.getPrices()]); })
      .then(function (res) {
        state.customers = res[0];
        state.prices = res[1];
        renderCustomers();
        renderPrices();
        loadReport();
        return loadDay();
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
