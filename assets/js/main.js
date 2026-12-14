/* ==========================================================
   Kanveraw Farms – Website Scripts
   ========================================================== */
(function () {
  "use strict";

  // Business settings – update these in one place
  var CONFIG = {
    whatsapp: "919010304242",            // country code + number, no "+"
    email: "kanverawfarms@gmail.com",
    skipCutoff: "9:00 PM",
    demoPricePerDay: 90                  // Buffalo Milk 1 L, used in the app demo
  };

  var $ = function (s, c) { return (c || document).querySelector(s); };
  var $$ = function (s, c) { return Array.prototype.slice.call((c || document).querySelectorAll(s)); };
  var fmt = function (n) { return n.toLocaleString("en-IN"); };

  /* ---------- Year & date ---------- */
  var now = new Date();
  $("#year").textContent = now.getFullYear();
  var todayEl = $("#todayDate");
  if (todayEl) todayEl.textContent = now.toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });

  /* ---------- Mobile nav ---------- */
  var nav = $("#nav"), toggle = $("#navToggle");
  function setNav(open) {
    nav.classList.toggle("is-open", open);
    toggle.setAttribute("aria-expanded", String(open));
    toggle.setAttribute("aria-label", open ? "Close menu" : "Open menu");
  }
  toggle.addEventListener("click", function () { setNav(!nav.classList.contains("is-open")); });
  $$("a", nav).forEach(function (a) { a.addEventListener("click", function () { setNav(false); }); });
  document.addEventListener("keydown", function (e) { if (e.key === "Escape") setNav(false); });

  /* ---------- Header shadow + back-to-top ---------- */
  var header = $(".header"), toTop = $("#toTop");
  function onScroll() {
    var y = window.scrollY;
    header.classList.toggle("is-scrolled", y > 20);
    toTop.classList.toggle("is-visible", y > 700);
  }
  window.addEventListener("scroll", onScroll, { passive: true });
  onScroll();
  toTop.addEventListener("click", function () { window.scrollTo({ top: 0, behavior: "smooth" }); });

  /* ---------- Active nav link ---------- */
  if ("IntersectionObserver" in window) {
    var links = $$("a", nav);
    var spy = new IntersectionObserver(function (entries) {
      entries.forEach(function (en) {
        if (!en.isIntersecting) return;
        links.forEach(function (l) { l.classList.toggle("is-current", l.getAttribute("href") === "#" + en.target.id); });
      });
    }, { rootMargin: "-45% 0px -50% 0px" });
    links.forEach(function (l) { var s = $(l.getAttribute("href")); if (s) spy.observe(s); });
  }

  /* ---------- Product filter ---------- */
  var filterBtns = $$(".filter__btn");
  filterBtns.forEach(function (btn) {
    btn.addEventListener("click", function () {
      var f = btn.dataset.filter;
      filterBtns.forEach(function (b) {
        var on = b === btn;
        b.classList.toggle("is-active", on);
        b.setAttribute("aria-selected", String(on));
      });
      $$(".product").forEach(function (p) {
        p.classList.toggle("is-hidden", f !== "all" && p.dataset.cat !== f);
      });
    });
  });

  // "Order" on a product card pre-selects it in the quick-order form
  var orderProduct = $("#orderProduct");
  $$("[data-product]").forEach(function (a) {
    a.addEventListener("click", function () { orderProduct.value = a.dataset.product; });
  });

  /* ---------- Reveal on scroll ---------- */
  var revealSel = ".section__head, .product, .license, .way, .card, .process li, .trust-item, .feature, .about__visual, .about__copy, .quick-order, .faq details, .c-card, .form--card, .map, .bignum__row";
  if ("IntersectionObserver" in window && !window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
    var revealIO = new IntersectionObserver(function (entries) {
      entries.forEach(function (en) {
        if (en.isIntersecting) { en.target.classList.add("is-in"); revealIO.unobserve(en.target); }
      });
    }, { threshold: 0.12 });
    $$(revealSel).forEach(function (el, i) {
      el.classList.add("reveal");
      el.style.transitionDelay = (i % 4) * 70 + "ms";
      revealIO.observe(el);
    });
  } else {
    $$(".bar__fill").forEach(function (b) { b.classList.add("is-in"); });
  }

  /* ==========================================================
     App demo – shared state for ledger, today card & calendar
     ========================================================== */
  var DAY = 86400000;
  var startOfDay = function (d) { return new Date(d.getFullYear(), d.getMonth(), d.getDate()); };
  var key = function (d) { return d.getFullYear() + "-" + (d.getMonth() + 1) + "-" + d.getDate(); };
  var today = startOfDay(now);
  var tomorrow = new Date(today.getTime() + DAY);
  var dayNames = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

  // Some past days skipped + one outlet purchase, to make the ledger realistic
  var pastSkipped = {};
  var monthStart = new Date(today.getFullYear(), today.getMonth(), 1);
  [4, 11, 12].forEach(function (d) {
    var dt = new Date(today.getFullYear(), today.getMonth(), d);
    if (dt < today) pastSkipped[key(dt)] = true;
  });
  var posDay = new Date(today.getFullYear(), today.getMonth(), 7);

  var futureSkipped = {}; // user toggled in the demo

  function renderLedger() {
    var list = $("#ledgerList");
    var rows = [], total = 0, delivered = 0;
    for (var d = new Date(today); d >= monthStart; d = new Date(d.getTime() - DAY)) {
      var k = key(d);
      var dateHtml = '<span class="lg-date">' + d.getDate() + " " + d.toLocaleDateString("en-IN", { month: "short" }) + "<br>" + dayNames[d.getDay()] + "</span>";
      if (d.getTime() === posDay.getTime() && posDay <= today) {
        rows.push('<div class="lg-row">' + dateHtml + "<b>Paneer 500 g <span class=\"lg-tag lg-tag--pos\">Outlet</span></b><span class=\"lg-amt\">₹210</span></div>");
        total += 210;
      }
      if (pastSkipped[k]) {
        rows.push('<div class="lg-row lg-row--skip">' + dateHtml + '<b>Buffalo Milk 1 L <span class="lg-tag lg-tag--skip">Skipped</span></b><span class="lg-amt">₹0</span></div>');
      } else {
        rows.push('<div class="lg-row">' + dateHtml + '<b>Buffalo Milk 1 L <span class="lg-tag">Delivered</span></b><span class="lg-amt">₹' + CONFIG.demoPricePerDay + "</span></div>");
        total += CONFIG.demoPricePerDay;
        delivered++;
      }
    }
    list.innerHTML = rows.join("");
    $("#ledgerTotal").textContent = fmt(total);
    $("#balToday").textContent = fmt(total);
    $("#balDays").textContent = delivered + " deliveries";
    var daysInMonth = new Date(today.getFullYear(), today.getMonth() + 1, 0).getDate();
    $("#balBar").style.width = Math.round((today.getDate() / daysInMonth) * 100) + "%";
  }

  function renderTomorrow() {
    var skipped = !!futureSkipped[key(tomorrow)];
    var btn = $("#skipTmrw"), txt = $("#tmrwText"), hint = $("#tmrwHint");
    btn.textContent = skipped ? "Undo" : "Skip";
    btn.classList.toggle("is-skipped", skipped);
    txt.classList.toggle("ph-strike", skipped);
    hint.textContent = skipped ? "Skipped. You won't be charged for tomorrow." : "Skip before " + CONFIG.skipCutoff + " tonight";
  }

  function renderCalendar() {
    var cal = $("#phCal");
    cal.innerHTML = "";
    var count = 0;
    for (var i = 0; i < 14; i++) {
      var d = new Date(today.getTime() + i * DAY);
      var k = key(d);
      var b = document.createElement("button");
      b.type = "button";
      b.className = "ph-day";
      b.innerHTML = "<small>" + dayNames[d.getDay()].slice(0, 2) + "</small><b>" + d.getDate() + "</b>";
      if (i === 0) {
        b.classList.add("is-today", "is-past");
        b.disabled = true;
        b.title = "Today: already delivered";
      } else {
        if (futureSkipped[k]) { b.classList.add("is-off"); count++; }
        b.setAttribute("aria-pressed", String(!!futureSkipped[k]));
        b.dataset.key = k;
        b.addEventListener("click", onDayClick);
      }
      cal.appendChild(b);
    }
    $("#pauseNote").textContent = count
      ? count + " day" + (count > 1 ? "s" : "") + " skipped. You save ₹" + fmt(count * CONFIG.demoPricePerDay) + " and deliveries resume automatically."
      : "No days skipped in the next two weeks.";
  }

  function onDayClick(e) {
    var k = e.currentTarget.dataset.key;
    if (futureSkipped[k]) delete futureSkipped[k]; else futureSkipped[k] = true;
    renderCalendar();
    renderTomorrow();
  }

  $("#skipTmrw").addEventListener("click", function () {
    var k = key(tomorrow);
    if (futureSkipped[k]) delete futureSkipped[k]; else futureSkipped[k] = true;
    renderTomorrow();
    renderCalendar();
  });

  $$(".ph-tab").forEach(function (tab) {
    tab.addEventListener("click", function () {
      $$(".ph-tab").forEach(function (t) { t.classList.toggle("is-active", t === tab); });
      $$(".ph-panel").forEach(function (p) { p.classList.toggle("is-active", p.dataset.panel === tab.dataset.tab); });
    });
  });

  renderLedger();
  renderTomorrow();
  renderCalendar();

  /* ---------- Forms ---------- */
  function fieldError(form, name, msgEl, msg) {
    var f = form.elements[name];
    f.classList.add("is-invalid");
    f.focus();
    msgEl.textContent = msg;
  }
  function clearErrors(form, msgEl) {
    $$(".is-invalid", form).forEach(function (f) { f.classList.remove("is-invalid"); });
    msgEl.textContent = "";
  }

  // Quick order → WhatsApp
  var orderForm = $("#orderForm"), orderErr = $("#orderError");
  orderForm.addEventListener("submit", function (e) {
    e.preventDefault();
    clearErrors(orderForm, orderErr);
    var v = function (n) { return orderForm.elements[n].value.trim(); };
    if (!v("name")) return fieldError(orderForm, "name", orderErr, "Please enter your name.");
    var phone = v("phone").replace(/\D/g, "").slice(-10);
    if (phone.length !== 10) return fieldError(orderForm, "phone", orderErr, "Please enter a valid 10-digit mobile number.");
    if (!v("address")) return fieldError(orderForm, "address", orderErr, "Please enter your delivery address.");

    var msg = [
      "Hello Kanveraw Farms! I'd like to place an order.",
      "",
      "Name: " + v("name"),
      "Phone: " + phone,
      "Product: " + v("product"),
      "Quantity: " + (v("qty") || "1"),
      "Order type: " + v("type"),
      "Delivery slot: " + v("slot"),
      "Address: " + v("address")
    ].join("\n");
    window.open("https://wa.me/" + CONFIG.whatsapp + "?text=" + encodeURIComponent(msg), "_blank", "noopener");
  });

  // Contact form → email client (static site, no backend)
  var contactForm = $("#contactForm"), contactErr = $("#contactError"), contactOk = $("#contactSuccess");
  contactForm.addEventListener("submit", function (e) {
    e.preventDefault();
    clearErrors(contactForm, contactErr);
    contactOk.textContent = "";
    var v = function (n) { return contactForm.elements[n].value.trim(); };
    if (!v("name")) return fieldError(contactForm, "name", contactErr, "Please enter your name.");
    if (!v("contact")) return fieldError(contactForm, "contact", contactErr, "Please share a phone number or email.");
    if (!v("message")) return fieldError(contactForm, "message", contactErr, "Please write a short message.");

    var body = "Name: " + v("name") + "\nContact: " + v("contact") + "\n\n" + v("message");
    window.location.href = "mailto:" + CONFIG.email + "?subject=" + encodeURIComponent("[Website] " + v("subject")) + "&body=" + encodeURIComponent(body);
    contactOk.textContent = "Thank you! Your email app should open now. We usually reply within a few hours.";
    contactForm.reset();
  });
})();
