/* A4-Formular aus V8. Ein Layout, zwei Ausgaben: PDF und Bildschirmvorschau. */
(function () {
  'use strict';
  const C = window.Core;
  let assets = null;

  function b64(buffer) {
    const a = new Uint8Array(buffer);
    let s = '';
    for (let i = 0; i < a.length; i += 0x8000) s += String.fromCharCode.apply(null, a.subarray(i, i + 0x8000));
    return btoa(s);
  }

  function loadImage(src) {
    return new Promise(resolve => {
      const im = new Image();
      im.onload = () => resolve(im);
      im.onerror = () => resolve(null);
      im.src = src;
    });
  }

  async function load() {
    if (assets) return assets;
    const font = async f => {
      const r = await fetch(f);
      if (!r.ok) throw new Error('Schriftart fehlt: ' + f);
      return r.arrayBuffer();
    };
    const [reg, bold] = await Promise.all([font('fonts/LiberationSans-Regular.ttf'), font('fonts/LiberationSans-Bold.ttf')]);
    const faces = [new FontFace('WDForm', reg), new FontFace('WDForm', bold, { weight: 'bold' })];
    for (const f of faces) { await f.load(); document.fonts.add(f); }
    assets = { reg: b64(reg), bold: b64(bold) };
    return assets;
  }

  function newDoc(a) {
    const doc = new jspdf.jsPDF({ unit: 'mm', format: 'a4', compress: true });
    doc.addFileToVFS('r.ttf', a.reg);
    doc.addFont('r.ttf', 'WD', 'normal');
    doc.addFileToVFS('b.ttf', a.bold);
    doc.addFont('b.ttf', 'WD', 'bold');
    doc.setFont('WD', 'normal');
    return doc;
  }

  function layout(e, doc, a, signature) {
    const PT = 0.3528;
    const pages = [];
    let ops;
    const width = (s, size, bold) => {
      doc.setFont('WD', bold ? 'bold' : 'normal');
      doc.setFontSize(size);
      return doc.getTextWidth(s);
    };
    const wrap = (s, size, bold, max) => {
      const lines = [];
      let line = '';
      for (const word of String(s).split(' ')) {
        const t = line ? line + ' ' + word : word;
        if (width(t, size, bold) <= max || !line) line = t;
        else { lines.push(line); line = word; }
      }
      lines.push(line);
      return lines;
    };
    const text = (x, y, s, o = {}) => ops.push({ t: 'text', x, y, s: String(s), size: 9, align: 'left', bold: false, ...o });
    const rect = (x, y, w, h, fill) => ops.push({ t: 'rect', x, y, w, h, fill });
    const line = (x1, y1, x2, y2) => ops.push({ t: 'line', x1, y1, x2, y2 });
    /* Text in Kästchen: mehrzeilig, bei Bedarf verkleinert. */
    const cell = (x, y, w, h, s, o = {}) => {
      let size = o.size || 8;
      let lines;
      for (;;) {
        lines = String(s).split('\n').flatMap(p => wrap(p, size, o.bold, w - 1.6));
        const fits = lines.length * size * PT * 1.15 <= h - 0.6 && lines.every(l => width(l, size, o.bold) <= w - 1);
        if (fits || size <= 4.5) break;
        size -= 0.5;
      }
      const lh = size * PT * 1.15;
      let ty = y + h / 2 - (lines.length - 1) * lh / 2 + size * PT * 0.35;
      for (const l of lines) { text(x + w / 2, ty, l, { size, bold: o.bold, align: 'center' }); ty += lh; }
    };

    const M = 7, W = 196;
    const widths = [0.24, 0.12, 0.32, 0.08, 0.08, 0.09, 0.07].map(f => f * W);
    const heads = ['Sammelstelle / BÜ-Tour\n(Beauftragung)', 'Strecke', 'BÜ (Streckenkilometer)', 'geräumt', 'gestreut', 'Datum', 'Uhrzeit'];
    const test = e.mode === 'test';
    const TOP = 52, BOTTOM = 258;
    const n = e.stops.length;
    const rowH = Math.max(6.6, Math.min(8.1, (BOTTOM - TOP - 12) / Math.max(n, 1)));
    const perPage = Math.floor((BOTTOM - TOP - 12) / rowH + 0.001);
    const pageCount = Math.max(1, Math.ceil(n / perPage));
    let controlledOnly = false;

    for (let p = 0; p < pageCount; p++) {
      ops = [];
      pages.push(ops);
      if (a.logo) {
        const w = 32, h = Math.min(18, w * a.logo.ratio);
        ops.push({ t: 'img', x: M, y: M, w: h / a.logo.ratio, h, url: a.logo.url, img: a.logo.img, key: 'logo' });
      }
      if (test) text(M + W, M + 5, 'TEST – KEIN OFFIZIELLER NACHWEIS', { size: 11, bold: true, align: 'right', color: '#c00000' });
      if (pageCount > 1) text(M + W, M + 11, `Seite ${p + 1} von ${pageCount}`, { size: 8, align: 'right' });
      text(105, 30, 'Checkliste Reinigung BÜ-Tour Winterdienst', { size: 14, bold: true, align: 'center' });

      const field = (x, y, label, value) => {
        text(x, y, label, { size: 9 });
        const lx = x + width(label, 9) + 2;
        const w = x + 96 - lx;
        let size = 9;
        while (size > 6 && width(value, size) > w - 2) size -= 0.5;
        text(lx + w / 2, y, value, { size, align: 'center' });
        line(lx, y + 1.2, lx + w, y + 1.2);
      };
      field(M, 38, 'Name Räumfirma:', e.raeumfirma || '');
      field(M + 100, 38, 'Name Vorarbeiter:', e.vorarbeiter || '');
      field(M, 43.5, 'Auftragsnummer:', e.auftragsnummer || '');
      field(M + 100, 43.5, 'Schicht:', e.schicht || '');
      field(M, 49, 'Datum:', C.deDate(e.datum));

      let x = M;
      heads.forEach((h, i) => {
        rect(x, TOP, widths[i], 12, i >= 3 ? '#e8d96a' : '#d2d2d2');
        cell(x, TOP, widths[i], 12, h, { size: 8, bold: true });
        x += widths[i];
      });
      let y = TOP + 12;
      for (const s of e.stops.slice(p * perPage, (p + 1) * perPage)) {
        const r = e.records[s.id] || {};
        const done = !!r.done;
        if (done && r.kontrolliert) controlledOnly = true;
        const values = [
          e.sammelstelle || `Tour ${e.tourNr}`,
          s.strecke || '',
          C.buLine(s),
          done ? (r.geraeumt ? 'X' : '–') : '',
          done ? (r.gestreut ? 'X' : '–') : '',
          done ? C.deDate(r.datum || e.datum) : '',
          done ? r.uhrzeit || '' : '',
        ];
        x = M;
        values.forEach((v, i) => {
          rect(x, y, widths[i], rowH);
          cell(x, y, widths[i], rowH, v, { size: i === 5 ? 7.5 : 8 });
          x += widths[i];
        });
        y += rowH;
      }

      if (p === pageCount - 1) {
        const fy = Math.max(y + 12, 262);
        text(M + 12, fy, 'Datum:', { size: 9 });
        text(M + 45, fy, C.deDate(e.datum), { size: 9, align: 'center' });
        line(M + 26, fy + 1.2, M + 64, fy + 1.2);
        text(M + 92, fy, 'Unterschrift:', { size: 9 });
        line(M + 114, fy + 1.2, M + 180, fy + 1.2);
        if (signature) {
          const w = Math.min(60, 14 / signature.ratio);
          ops.push({ t: 'img', x: M + 147 - w / 2, y: fy - 12.5, w, h: w * signature.ratio, url: signature.url, img: signature.img, key: 'sig' });
        }
        if (controlledOnly) text(M, fy + 8, '– / – mit Uhrzeit: nur kontrolliert, keine Maßnahme erforderlich.', { size: 7 });
        text(M, fy + 13, 'Die Liste ist bei Verfügbarkeit der AEP-W2 über diese zu erfassen/übermitteln.', { size: 8 });
      }
      if (test) text(105, 175, 'TEST', { size: 130, bold: true, align: 'center', color: '#f3b6b6', angle: 35, under: true });
    }
    /* Wasserzeichen zuerst zeichnen, damit nichts verdeckt wird. */
    return pages.map(list => [...list.filter(o => o.under), ...list.filter(o => !o.under)]);
  }

  function drawPdf(doc, pages) {
    pages.forEach((ops, i) => {
      if (i) doc.addPage();
      doc.setLineWidth(0.2);
      doc.setDrawColor('#333333');
      for (const o of ops) {
        if (o.t === 'rect') {
          if (o.fill) { doc.setFillColor(o.fill); doc.rect(o.x, o.y, o.w, o.h, 'FD'); }
          else doc.rect(o.x, o.y, o.w, o.h, 'S');
        } else if (o.t === 'line') doc.line(o.x1, o.y1, o.x2, o.y2);
        else if (o.t === 'img') doc.addImage(o.url, 'PNG', o.x, o.y, o.w, o.h, o.key, 'FAST');
        else {
          doc.setFont('WD', o.bold ? 'bold' : 'normal');
          doc.setFontSize(o.size);
          doc.setTextColor(o.color || '#000000');
          if (o.angle) {
            const w = doc.getTextWidth(o.s) / 2, rad = o.angle * Math.PI / 180;
            doc.text(o.s, o.x - w * Math.cos(rad), o.y + w * Math.sin(rad), { angle: o.angle });
          } else doc.text(o.s, o.x, o.y, { align: o.align });
        }
      }
    });
  }

  function drawCanvas(ops) {
    const k = 6;
    const c = document.createElement('canvas');
    c.width = 210 * k;
    c.height = 297 * k;
    const g = c.getContext('2d');
    g.fillStyle = '#fff';
    g.fillRect(0, 0, c.width, c.height);
    g.scale(k, k);
    g.lineWidth = 0.2;
    g.strokeStyle = '#333';
    for (const o of ops) {
      if (o.t === 'rect') {
        if (o.fill) { g.fillStyle = o.fill; g.fillRect(o.x, o.y, o.w, o.h); }
        g.strokeRect(o.x, o.y, o.w, o.h);
      } else if (o.t === 'line') {
        g.beginPath(); g.moveTo(o.x1, o.y1); g.lineTo(o.x2, o.y2); g.stroke();
      } else if (o.t === 'img') g.drawImage(o.img, o.x, o.y, o.w, o.h);
      else {
        g.save();
        g.translate(o.x, o.y);
        if (o.angle) g.rotate(-o.angle * Math.PI / 180);
        g.font = `${o.bold ? 'bold ' : ''}${o.size * 0.3528}px WDForm, Arial, sans-serif`;
        g.fillStyle = o.color || '#000';
        g.textAlign = o.align;
        g.fillText(o.s, 0, 0);
        g.restore();
      }
    }
    return c;
  }

  function fileName(e) {
    return `${e.mode === 'test' ? 'TEST_' : ''}${e.datum}_Tour${C.safeName(e.tourNr)}_Checkliste.pdf`;
  }

  /* logoUrl stammt aus den importierten Stammdaten, nicht aus dem App-Code. */
  async function build(e, logoUrl) {
    const base = await load();
    let logo = null;
    if (logoUrl) {
      const img = await loadImage(logoUrl);
      if (img) logo = { url: logoUrl, img, ratio: img.height / img.width };
    }
    const a = { ...base, logo };
    let signature = null;
    if (e.signature) {
      const img = await loadImage(e.signature);
      if (img) signature = { url: e.signature, img, ratio: img.height / img.width };
    }
    const doc = newDoc(a);
    const pages = layout(e, doc, a, signature);
    drawPdf(doc, pages);
    doc.setProperties({ title: `Winterdienst Tour ${e.tourNr} ${C.deDate(e.datum)}${e.mode === 'test' ? ' TEST' : ''}` });
    return { blob: doc.output('blob'), name: fileName(e), preview: () => pages.map(drawCanvas) };
  }

  window.Pdf = { build, load };
})();
