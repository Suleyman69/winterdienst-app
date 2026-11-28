/* Beschriftete JPEG-Kopien und Fotodokumentations-PDF. Originale werden nur gelesen. */
(function () {
  'use strict';
  const C = window.Core;

  function gpsText(p) {
    const g = p.gps;
    if (!g) return 'GPS: nicht verfügbar';
    const acc = g.acc ? `, ±${Math.round(g.acc)} m` : '';
    return `GPS: ${g.lat.toFixed(6)}, ${g.lon.toFixed(6)} (${g.source === 'Foto' ? 'laut Fotodatei' : 'Gerätestandort beim Speichern'}${acc})`;
  }

  /* Nur für den Text im PDF – auf den JPEG-Dateien steht nie eine Uhrzeit. */
  function timeText(p) {
    if (!p.takenAt) return 'Aufnahme: Zeit unbekannt';
    const note = /Dateizeitstempel/.test(p.takenSource || '') ? ' (Dateizeit, nicht gesichert)' : '';
    return `Aufnahme: ${C.deDateTime(p.takenAt)} Uhr${note}`;
  }

  /* Nur ein gesichertes Aufnahmedatum (Foto-Metadaten oder Kamera der App), nie die Dateizeit. */
  function dateText(p) {
    const unsure = !p.takenAt || /Dateizeitstempel|unbekannt/.test(p.takenSource || 'unbekannt');
    return unsure ? 'nicht gesichert' : C.deDate(C.isoDate(new Date(p.takenAt)));
  }

  function content(e, p) {
    const i = e.stops.findIndex(s => s.id === p.buId);
    const s = e.stops[i] || {};
    const nr = C.pad(i + 1);
    return {
      test: e.mode === 'test',
      kind: p.kind.toUpperCase(),
      head: `BÜ ${nr} · km ${s.km || '–'}`,
      body: [
        `Aufnahmedatum: ${dateText(p)}`,
        `Tour ${e.tourNr}${e.tourName ? ' – ' + e.tourName : ''}`,
        `Auftragsnummer: ${e.auftragsnummer || 'nicht angegeben'}`,
        `Strecke ${s.strecke || '–'} · BÜ ${nr} · km ${s.km || '–'}`,
        s.adresse ? `Adresse: ${s.adresse}` : s.koordText ? `Standortangabe: ${s.koordText}` : 'Adresse: nicht hinterlegt',
        gpsText(p),
        `Vorarbeiter: ${e.vorarbeiter || 'nicht angegeben'}`,
      ],
    };
  }

  /* Der vollständige Text, der in die Pixel geschrieben wird. */
  function lines(e, p) {
    const c = content(e, p);
    return [c.head, c.kind, ...(c.test ? ['TEST – KEIN OFFIZIELLER NACHWEIS'] : []), ...c.body];
  }

  function load(blob) {
    return new Promise(resolve => {
      const url = URL.createObjectURL(blob);
      const im = new Image();
      im.onload = () => { URL.revokeObjectURL(url); resolve(im); };
      im.onerror = () => { URL.revokeObjectURL(url); resolve(null); };
      im.src = url;
    });
  }

  const MAX_EDGE = 2048, QUALITY = 0.88;

  /* Neue JPEG-Datei: Kopfbalken ÜBER dem Bild, Angaben UNTER dem Bild (verdeckt nichts).
     strict: Fehler statt Platzhalter, wenn das Bild nicht lesbar ist. */
  async function label(e, p, opt = {}) {
    await Pdf.load();
    const im = await load(p.blob);
    if (!im && opt.strict) throw new Error('Das Bild kann auf diesem Gerät nicht gelesen werden (Format ' + p.type + ').');
    const k = im ? Math.min(1, MAX_EDGE / Math.max(im.naturalWidth, im.naturalHeight)) : 0;
    const iw = im ? Math.round(im.naturalWidth * k) : 1200;
    const ih = im ? Math.round(im.naturalHeight * k) : 300;
    const width = Math.max(1200, iw);
    const info = content(e, p);
    const c = document.createElement('canvas');
    const g = c.getContext('2d');
    const font = (px, bold) => `${bold ? 'bold ' : ''}${px}px WDForm, Arial, sans-serif`;
    const pad = Math.round(width * 0.018);
    const small = Math.round(width * 0.031);
    const step = Math.round(small * 1.32);
    const topH = Math.round(width * 0.115);

    const rows = [];
    const wrap = (text, bold, color) => {
      g.font = font(small, bold);
      let row = '';
      for (const word of text.split(' ')) {
        const t = row ? row + ' ' + word : word;
        if (!row || g.measureText(t).width <= width - 2 * pad) row = t;
        else { rows.push([row, bold, color]); row = word; }
      }
      rows.push([row, bold, color]);
    };
    c.width = width;
    if (info.test) wrap('TEST – KEIN OFFIZIELLER NACHWEIS', true, '#c00000');
    info.body.forEach(text => wrap(text, false, '#000'));
    c.height = topH + ih + rows.length * step + 2 * pad;
    g.fillStyle = '#fff';
    g.fillRect(0, 0, c.width, c.height);

    g.fillStyle = '#16334e';
    g.fillRect(0, 0, width, topH);
    g.textBaseline = 'middle';
    let kindSize = Math.round(topH * 0.58);
    g.font = font(kindSize, true);
    const boxW = Math.ceil(g.measureText(info.kind).width) + 2 * pad;
    g.fillStyle = info.kind === 'VORHER' ? '#ffc247' : '#8be0a8';
    g.fillRect(width - boxW - pad, pad, boxW, topH - 2 * pad);
    g.fillStyle = '#0b1a2b';
    g.fillText(info.kind, width - boxW, topH / 2);
    let headSize = kindSize;
    for (g.font = font(headSize, true); headSize > 20 && g.measureText(info.head).width > width - boxW - 4 * pad; g.font = font(--headSize, true));
    g.fillStyle = '#fff';
    g.fillText(info.head, pad, topH / 2);
    g.textBaseline = 'alphabetic';

    if (im) g.drawImage(im, Math.round((width - iw) / 2), topH, iw, ih);
    else {
      g.fillStyle = '#000'; g.font = font(small, true);
      g.fillText('Bild nicht darstellbar – Original im ZIP: ' + p.name, pad, topH + 150);
    }
    rows.forEach(([text, bold, color], n) => {
      g.font = font(small, bold);
      g.fillStyle = color;
      g.fillText(text, pad, topH + ih + pad + small + n * step);
    });
    const blob = await new Promise((res, rej) => c.toBlob(b => b ? res(b) : rej(new Error('Beschriftung fehlgeschlagen')), 'image/jpeg', QUALITY));
    const size = { w: c.width, h: c.height, top: topH, imageW: iw, imageH: ih };
    c.width = c.height = 0;
    return { blob, name: opt.name || p.name.replace(/\.[^.]+$/, '') + '_beschriftet.jpg', ...size };
  }

  /* Zwischenspeicher im Arbeitsspeicher: nacheinander erzeugen, bei geänderten Angaben neu. */
  const cache = new Map();
  let chain = Promise.resolve();
  function cached(e, p) {
    const key = JSON.stringify(content(e, p));
    let hit = cache.get(p.id);
    if (!hit || hit.key !== key) {
      const job = chain.then(() => label(e, p, { strict: true }));
      chain = job.catch(() => {});
      hit = { key, job };
      cache.delete(p.id);
      cache.set(p.id, hit);
      job.catch(() => { if (cache.get(p.id) === hit) cache.delete(p.id); });
      while (cache.size > 120) cache.delete(cache.keys().next().value);
    }
    return hit.job;
  }

  const dataUrl = blob => new Promise((res, rej) => {
    const r = new FileReader();
    r.onload = () => res(r.result);
    r.onerror = () => rej(r.error);
    r.readAsDataURL(blob);
  });

  /* labelled: Map Foto-ID -> Ergebnis von label(), optional (spart doppelte Arbeit). */
  async function pdf(e, photos, labelled) {
    const doc = Pdf.newDoc(await Pdf.load());
    const test = e.mode === 'test';
    const order = k => k === 'Vorher' ? 0 : 1;
    const groups = e.stops.map((s, i) => ({
      s, i, list: photos.filter(p => p.buId === s.id && !p.removedAt).sort((a, b) => order(a.kind) - order(b.kind) || a.seq - b.seq),
    }));
    const write = (text, x, y, size, bold, color) => {
      doc.setFont('WD', bold ? 'bold' : 'normal');
      doc.setFontSize(size);
      doc.setTextColor(color || '#000000');
      doc.text(text, x, y);
    };
    let first = true;
    const page = () => {
      if (!first) doc.addPage();
      first = false;
      write(`Fotodokumentation Winterdienst – Tour ${e.tourNr}`, 10, 13, 13, true);
      write(`Auftragsnummer: ${e.auftragsnummer || '–'} · Datum: ${C.deDate(e.datum)} · Vorarbeiter: ${e.vorarbeiter || '–'} · Schicht: ${e.schicht || '–'}`, 10, 19, 8.5);
      if (test) write('TEST – KEIN OFFIZIELLER NACHWEIS', 140, 13, 9, true, '#c00000');
    };
    for (const g of groups.filter(x => x.list.length)) {
      for (let n = 0; n < g.list.length; n++) {
        if (n % 4 === 0) {
          page();
          write(doc.splitTextToSize(`BÜ ${g.i + 1} von ${e.stops.length} · Strecke ${g.s.strecke || '–'} · km ${g.s.km || '–'} · ${g.s.adresse || g.s.koordText || ''}`, 190)[0], 10, 26, 10, true);
        }
        const p = g.list[n];
        const l = labelled?.get(p.id) || await label(e, p);
        const x = 10 + (n % 2) * 97, y = 31 + Math.floor((n % 4) / 2) * 128;
        const scale = Math.min(93 / l.w, 120 / l.h);
        doc.addImage(await dataUrl(l.blob), 'JPEG', x + (93 - l.w * scale) / 2, y, l.w * scale, l.h * scale, p.id, 'FAST');
        write(p.name, x, y + 124, 6.5);
        write(timeText(p), x, y + 127, 6.5);
      }
    }
    const gaps = groups.map(g => ({ g, m: ['Vorher', 'Nachher'].filter(k => !g.list.some(p => p.kind === k)) })).filter(x => x.m.length);
    if (gaps.length) {
      page();
      write('BÜ mit fehlenden Fotos', 10, 28, 11, true);
      gaps.forEach(({ g, m }, n) => write(doc.splitTextToSize(`BÜ ${g.i + 1} · Strecke ${g.s.strecke || '–'} · km ${g.s.km || '–'}: ${m.join(' und ')} fehlt`, 190)[0], 10, 35 + n * 5.4, 8.5));
    }
    const total = doc.getNumberOfPages();
    for (let i = 1; i <= total; i++) { doc.setPage(i); write(`Seite ${i} von ${total}`, 180, 292, 8); }
    return { blob: doc.output('blob'), name: `${test ? 'TEST_' : ''}${e.datum}_Tour${C.safeName(e.tourNr)}_Fotodokumentation.pdf` };
  }

  window.FotoDoc = { label, cached, pdf, lines };
})();
