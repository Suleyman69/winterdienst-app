/* Beschriftete Fotokopien und Fotodokumentations-PDF. Originale werden nur gelesen. */
(function () {
  'use strict';
  const C = window.Core;

  function gpsText(p) {
    const g = p.gps;
    if (!g) return 'GPS: nicht verfügbar';
    const acc = g.acc ? `, ±${Math.round(g.acc)} m` : '';
    return `GPS: ${g.lat.toFixed(6)}, ${g.lon.toFixed(6)} (${g.source === 'Foto' ? 'laut Fotodatei' : 'Gerätestandort beim Speichern'}${acc})`;
  }

  function timeText(p) {
    if (!p.takenAt) return 'Aufnahme: Zeit unbekannt';
    const note = /Dateizeitstempel/.test(p.takenSource || '') ? ' (Dateizeit, nicht gesichert)' : '';
    return `Aufnahme: ${C.deDateTime(p.takenAt)} Uhr${note}`;
  }

  function lines(e, p) {
    const i = e.stops.findIndex(s => s.id === p.buId);
    const s = e.stops[i] || {};
    return [
      `${p.kind.toUpperCase()} · Tour ${e.tourNr} · BÜ ${i + 1} von ${e.stops.length}${s.bez ? ' (' + s.bez + ')' : ''}${e.mode === 'test' ? ' · TEST' : ''}`,
      `Auftragsnummer: ${e.auftragsnummer || '–'} · Vorarbeiter: ${e.vorarbeiter || '–'}`,
      `Strecke ${s.strecke || '–'} · km ${s.km || '–'}`,
      s.adresse || s.koordText || 'Keine Adresse hinterlegt',
      timeText(p),
      gpsText(p),
    ];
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

  /* Neue JPEG-Datei: Bild oben, Beschriftung in einem Balken darunter (verdeckt nichts). */
  async function label(e, p) {
    await Pdf.load();
    const im = await load(p.blob);
    const k = im ? Math.min(1, 1600 / Math.max(im.naturalWidth, im.naturalHeight)) : 0;
    const iw = im ? Math.round(im.naturalWidth * k) : 1200;
    const ih = im ? Math.round(im.naturalHeight * k) : 300;
    const width = Math.max(1200, iw);
    const c = document.createElement('canvas');
    const g = c.getContext('2d');
    const font = bold => `${bold ? 'bold ' : ''}34px WDForm, Arial, sans-serif`;
    c.width = width;
    const rows = [];
    lines(e, p).forEach((text, n) => {
      g.font = font(n === 0);
      let row = '';
      for (const word of text.split(' ')) {
        const t = row ? row + ' ' + word : word;
        if (!row || g.measureText(t).width <= width - 40) row = t;
        else { rows.push([row, n === 0]); row = word; }
      }
      rows.push([row, n === 0]);
    });
    c.height = ih + rows.length * 44 + 28;
    g.fillStyle = '#fff';
    g.fillRect(0, 0, c.width, c.height);
    if (im) g.drawImage(im, (width - iw) / 2, 0, iw, ih);
    else {
      g.fillStyle = '#000'; g.font = font(true);
      g.fillText('Bild nicht darstellbar – Original im ZIP: ' + p.name, 20, 150);
    }
    rows.forEach(([text, bold], n) => {
      g.font = font(bold);
      g.fillStyle = bold && e.mode === 'test' ? '#c00000' : '#000';
      g.fillText(text, 20, ih + 46 + n * 44);
    });
    const blob = await new Promise((res, rej) => c.toBlob(b => b ? res(b) : rej(new Error('Beschriftung fehlgeschlagen')), 'image/jpeg', 0.8));
    const size = { w: c.width, h: c.height };
    c.width = c.height = 0;
    return { blob, name: p.name.replace(/\.[^.]+$/, '') + '_beschriftet.jpg', ...size };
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

  window.FotoDoc = { label, pdf, lines };
})();
