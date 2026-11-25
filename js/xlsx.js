/* Lokaler Excel-Import (.xlsx) – nichts verlässt das Gerät. */
(function () {
  'use strict';
  const C = window.Core;

  const xml = bytes => new DOMParser().parseFromString(new TextDecoder().decode(bytes), 'application/xml');
  const tags = (node, name) => Array.from(node.getElementsByTagNameNS('*', name));

  function readWorkbook(buffer) {
    let files;
    try { files = fflate.unzipSync(new Uint8Array(buffer)); }
    catch (e) { throw new Error('Datei ist keine gültige .xlsx-Datei.'); }
    if (!files['xl/workbook.xml']) throw new Error('Datei ist keine Excel-Arbeitsmappe (.xlsx).');

    const shared = files['xl/sharedStrings.xml']
      ? tags(xml(files['xl/sharedStrings.xml']), 'si').map(si =>
        tags(si, 't').filter(t => t.parentNode.localName !== 'rPh').map(t => t.textContent).join(''))
      : [];
    const rels = {};
    tags(xml(files['xl/_rels/workbook.xml.rels']), 'Relationship').forEach(r => {
      const target = r.getAttribute('Target');
      rels[r.getAttribute('Id')] = target.startsWith('/') ? target.slice(1) : 'xl/' + target;
    });

    return tags(xml(files['xl/workbook.xml']), 'sheet').map(s => {
      const rid = s.getAttribute('r:id') ||
        s.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'id');
      const doc = files[rels[rid]] ? xml(files[rels[rid]]) : null;
      const rows = [];
      if (doc) {
        tags(doc, 'row').forEach(row => {
          const cells = {};
          tags(row, 'c').forEach(c => {
            const col = (c.getAttribute('r') || '').replace(/\d+/g, '');
            const type = c.getAttribute('t');
            const v = tags(c, 'v')[0]?.textContent;
            let value = '';
            if (type === 's') value = shared[+v] ?? '';
            else if (type === 'inlineStr') value = tags(c, 't').map(t => t.textContent).join('');
            else value = v ?? '';
            if (value !== '') cells[col] = value;
          });
          rows.push({ nr: +row.getAttribute('r'), cells });
        });
      }
      return { name: s.getAttribute('name'), rows };
    });
  }

  function parseTours(buffer) {
    const tours = new Map();
    const warnings = [];
    for (const sheet of readWorkbook(buffer)) {
      let cols = null;
      let raeumfirma = '';
      let count = 0;
      for (const row of sheet.rows) {
        const entries = Object.entries(row.cells);
        const firma = entries.find(([, v]) => /^Name Räumfirma/i.test(v));
        if (firma) {
          const next = String.fromCharCode(firma[0].charCodeAt(0) + 1);
          raeumfirma = C.clean(row.cells[next] || '');
        }
        const bu = entries.find(([, v]) => /BÜ\s*\(Streckenkilometer\)/i.test(v));
        if (bu) {
          const strecke = entries.find(([, v]) => C.clean(v) === 'Strecke');
          const sammel = entries.find(([, v]) => /Sammelstelle|BÜ-Tour/i.test(v) && v !== bu[1]);
          cols = { bu: bu[0], strecke: strecke?.[0], sammel: sammel?.[0] };
          continue;
        }
        if (!cols) continue;
        const text = row.cells[cols.bu];
        const sammel = C.clean(row.cells[cols.sammel] || '');
        const strecke = C.clean(row.cells[cols.strecke] || '');
        if (!text || !(strecke || /Tour\s*\d+/i.test(sammel))) continue;
        const nr = (sammel.match(/Tour\s*(\d+)/i) || sheet.name.match(/(\d+)/) || [])[1];
        if (!nr) { warnings.push(`${sheet.name}, Zeile ${row.nr}: keine Tournummer – übersprungen.`); continue; }
        const p = C.parseBuText(text);
        if (!p.ok) warnings.push(`${sheet.name}, Zeile ${row.nr}: kein Streckenkilometer erkannt („${p.original}“).`);
        if (!p.adresse && p.lat == null) warnings.push(`${sheet.name}, Zeile ${row.nr}: weder Adresse noch Koordinaten.`);
        if (!tours.has(nr)) {
          tours.set(nr, {
            nr,
            name: C.clean(sammel.replace(/^Tour\s*\d+\s*,?\s*/i, '')),
            sammelstelle: sammel || `Tour ${nr}`,
            raeumfirma, aimNetz: '', netzbezirk: '', auftragsnummer: '', auftraege: {}, fdl: [], stops: [],
          });
        }
        tours.get(nr).stops.push({
          id: `bu-${nr}-${C.buKey({ strecke, km: p.km, adresse: p.adresse }).replace(/[^\w]+/g, '-')}`,
          strecke, km: p.km, bez: p.bez, adresse: p.adresse, lat: p.lat, lon: p.lon,
          koordText: p.koordText || '', original: p.original,
        });
        count++;
      }
      if (!count) warnings.push(`Tabellenblatt „${sheet.name}“: keine BÜ-Zeilen gefunden.`);
    }
    if (!tours.size) throw new Error('Keine Touren erkannt. Erwartet wird die Spalte „BÜ (Streckenkilometer)“.');
    return { tours: Array.from(tours.values()), warnings };
  }

  window.XlsxImport = { parseTours };
})();
