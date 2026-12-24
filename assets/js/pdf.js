/* Builds the PDF files of the admin panel (bills, entries, payments, dues, inventory).
   Loaded only when a PDF is made. Use: KFPdf.build(spec) -> Promise<Blob>
   spec: { title, period, outlet, party: { name, lines }, stats: [[label, value, strong]],
           tables: [{ title, head, align, widths, rows, foot, empty }], notes: [text] } */
(function () {
  "use strict";
  var GREEN = [43, 110, 77], DEEP = [22, 58, 40], LIME = [225, 247, 120], CREAM = [248, 245, 236], GREY = [95, 114, 102], LINE = [225, 230, 219];
  var FARM = {
    name: "Kanve'RAW Farms",
    lines: ["Padmashali Township, Sai Priya Colony, Kapra,", "Secunderabad, Telangana 500103", "Phone 9010304242  •  kanverawfarms@gmail.com"]
  };
  var FONT = "NotoSans", M = 14; // page margin in mm

  // Letters the PDF font does not have (Telugu, Hindi, emoji) are drawn as a small picture instead
  var plain = function (s) { return /^[\x20-\x7e\u00a1-\u00ac\u00ae-\u017f\u20b9\u2013\u2014\u2018\u2019\u201c\u201d\u2022\u2026\s]*$/.test(s); };
  function textPicture(text, pt, bold, rgb) {
    var S = 6, cv = document.createElement("canvas"), cx = cv.getContext("2d");
    var font = (bold ? "700 " : "400 ") + pt * S + "px 'Noto Sans', 'Noto Sans Telugu', 'Nirmala UI', 'Kohinoor Telugu', sans-serif";
    cx.font = font;
    cv.width = Math.ceil(cx.measureText(text).width) + 4; cv.height = Math.ceil(pt * S * 1.7);
    cx.font = font; cx.textBaseline = "middle"; cx.fillStyle = "rgb(" + rgb.join(",") + ")";
    cx.fillText(text, 2, cv.height / 2);
    var mm = 0.352778 / S;
    return { url: cv.toDataURL("image/png"), w: cv.width * mm, h: cv.height * mm };
  }

  var logoJob = null;
  function loadLogo() {
    return logoJob || (logoJob = new Promise(function (done) {
      var img = new Image();
      img.onload = function () {
        try {
          var w = Math.min(420, img.naturalWidth), h = Math.round(w * img.naturalHeight / img.naturalWidth);
          var cv = document.createElement("canvas"); cv.width = w; cv.height = h;
          cv.getContext("2d").drawImage(img, 0, 0, w, h);
          done({ url: cv.toDataURL("image/png"), ratio: h / w });
        } catch (e) { done(null); }
      };
      img.onerror = function () { logoJob = null; done(null); }; // a bill without the logo is better than no bill
      img.src = window.KF_PDF_LOGO || "assets/img/logo-farms.png";
    }));
  }

  function build(spec) {
    return loadLogo().then(function (logo) {
      var doc = new window.jspdf.jsPDF({ unit: "mm", format: "a4", compress: true });
      ["normal", "bold"].forEach(function (st) {
        doc.addFileToVFS(FONT + "-" + st + ".ttf", window.KF_PDF_FONT[st]);
        doc.addFont(FONT + "-" + st + ".ttf", FONT, st);
      });
      var W = doc.internal.pageSize.getWidth(), H = doc.internal.pageSize.getHeight();
      function put(text, x, y, pt, bold, rgb, align, maxW) {
        text = String(text);
        if (!plain(text)) {
          var p = textPicture(text, pt, bold, rgb), k = maxW && p.w > maxW ? maxW / p.w : 1;
          doc.addImage(p.url, "PNG", align === "right" ? x - p.w * k : x, y - p.h * k * 0.66, p.w * k, p.h * k);
          return 1;
        }
        doc.setFont(FONT, bold ? "bold" : "normal"); doc.setFontSize(pt); doc.setTextColor(rgb[0], rgb[1], rgb[2]);
        var rows = maxW ? doc.splitTextToSize(text, maxW) : [text];
        doc.text(rows, x, y, { align: align || "left" });
        return rows.length;
      }

      // letterhead
      var y = M, tx = M;
      if (logo) { var lw = 30, lh = lw * logo.ratio; doc.addImage(logo.url, "PNG", M, y, lw, lh); tx = M + lw + 5; }
      put(FARM.name, tx, y + 5.5, 15, true, DEEP);
      FARM.lines.forEach(function (l, i) { put(l, tx, y + 10.5 + i * 4.2, 8.5, false, GREY); });
      y += Math.max(logo ? 30 * logo.ratio : 0, 20) + 4;
      doc.setDrawColor(GREEN[0], GREEN[1], GREEN[2]); doc.setLineWidth(0.7); doc.line(M, y, W - M, y);
      y += 8;

      // title on the left, customer below it, outlet and dates on the right
      put(spec.title, M, y, 14, true, GREEN);
      put(spec.period, W - M, y - 1.5, 9.5, true, DEEP, "right");
      if (spec.outlet) put(spec.outlet, W - M, y + 3, 8.5, false, GREY, "right");
      y += 7;
      if (spec.party) {
        y += (put(spec.party.name, M, y, 12, true, DEEP, "left", 120) - 1) * 5 + 4.8;
        spec.party.lines.filter(Boolean).forEach(function (l) { y += put(l, M, y, 9, false, GREY, "left", 170) * 4.4; });
      }

      // boxes with the main figures
      var st = spec.stats || [];
      if (st.length) {
        var per = Math.min(st.length, 4), gap = 3, bw = (W - 2 * M - gap * (per - 1)) / per, bh = 14;
        st.forEach(function (s, i) {
          var bx = M + (i % per) * (bw + gap), by = y + Math.floor(i / per) * (bh + gap), c = s[2] ? GREEN : CREAM;
          doc.setFillColor(c[0], c[1], c[2]); doc.roundedRect(bx, by, bw, bh, 2, 2, "F");
          put(s[0], bx + 3, by + 5, 7.5, false, s[2] ? [205, 229, 213] : GREY);
          var pt = 12; doc.setFont(FONT, "bold");
          do { doc.setFontSize(pt); } while (doc.getTextWidth(s[1]) > bw - 6 && (pt -= 0.5) > 6);
          put(s[1], bx + 3, by + 11, pt, true, s[2] ? LIME : DEEP);
        });
        y += Math.ceil(st.length / per) * (bh + gap) + 3;
      }

      (spec.tables || []).forEach(function (t) {
        if (y > H - 45) { doc.addPage(); y = M + 4; }
        if (t.title) { put(t.title, M, y + 3, 11, true, DEEP); y += 6; }
        var styles = {};
        t.head.forEach(function (h, i) {
          styles[i] = { halign: { r: "right", c: "center" }[(t.align || "")[i]] || "left" };
          if (t.widths && t.widths[i]) styles[i].cellWidth = t.widths[i];
        });
        var none = !t.rows.length;
        doc.autoTable({
          startY: y,
          margin: { left: M, right: M, top: M, bottom: 16 },
          head: [t.head],
          body: none ? [[{ content: t.empty || "Nothing recorded.", colSpan: t.head.length, styles: { halign: "center", textColor: GREY } }]] : t.rows,
          foot: !none && t.foot ? [t.foot] : [],
          showFoot: "lastPage",
          rowPageBreak: "avoid",
          theme: "plain",
          styles: { font: FONT, fontSize: 8.8, cellPadding: { top: 1.7, bottom: 1.7, left: 2, right: 2 }, textColor: DEEP, lineColor: LINE, lineWidth: { bottom: 0.2 }, overflow: "linebreak", valign: "middle" },
          headStyles: { fillColor: GREEN, textColor: [255, 255, 255], fontStyle: "bold" },
          footStyles: { fillColor: LIME, textColor: DEEP, fontStyle: "bold" },
          alternateRowStyles: { fillColor: [251, 250, 245] },
          columnStyles: none ? {} : styles,
          didParseCell: function (d) {
            if (d.section !== "body" && !none && styles[d.column.index]) d.cell.styles.halign = styles[d.column.index].halign;
            var s = d.cell.text.join(" ");
            if (!plain(s)) { // reserve room, then draw the picture in didDrawCell
              d.cell.pic = textPicture(s, d.cell.styles.fontSize, false, DEEP);
              d.cell.text = [""];
              d.cell.styles.minCellWidth = Math.min(48, d.cell.pic.w + 4);
            }
          },
          didDrawCell: function (d) {
            var p = d.cell.pic; if (!p) return;
            var k = Math.min(1, (d.cell.width - 3) / p.w, (d.cell.height - 0.6) / p.h);
            doc.addImage(p.url, "PNG", d.cell.x + 1.6, d.cell.y + (d.cell.height - p.h * k) / 2, p.w * k, p.h * k);
          }
        });
        y = doc.lastAutoTable.finalY + 8;
      });

      (spec.notes || []).filter(Boolean).forEach(function (n) {
        if (y > H - 24) { doc.addPage(); y = M + 4; }
        y += put(n, M, y, 8.8, false, GREY, "left", W - 2 * M) * 4.4 + 1;
      });

      var pages = doc.internal.getNumberOfPages();
      for (var i = 1; i <= pages; i++) {
        doc.setPage(i);
        put("Made on " + spec.madeOn, M, H - 8, 7.5, false, GREY);
        put("Page " + i + " of " + pages, W - M, H - 8, 7.5, false, GREY, "right");
      }
      doc.setProperties({ title: spec.title, author: FARM.name });
      return doc.output("blob");
    });
  }
  window.KFPdf = { build: build };
})();
