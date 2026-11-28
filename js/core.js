/* Winterdienst Pro – reine Fachlogik (ohne DOM, ohne Speicher). */
(function (root) {
  'use strict';

  const pad = (n, l = 2) => String(n).padStart(l, '0');

  function isoDate(d = new Date()) {
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  }
  function hhmm(d = new Date()) {
    return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }
  function deDate(iso) {
    return iso ? iso.split('-').reverse().join('.') : '';
  }
  function deDateTime(ms) {
    if (!ms) return '';
    const d = new Date(ms);
    return `${deDate(isoDate(d))} ${hhmm(d)}`;
  }
  function uid(prefix) {
    const a = new Uint8Array(6);
    (root.crypto || require('crypto').webcrypto).getRandomValues(a);
    return prefix + '-' + Array.from(a, x => x.toString(16).padStart(2, '0')).join('');
  }

  function clean(s) {
    return String(s ?? '')
      .replace(/،/g, ',')
      .replace(/\s+/g, ' ')
      .replace(/\s+,/g, ',')
      .replace(/,(\s*,)+/g, ',')
      .trim()
      .replace(/^,\s*|\s*,$/g, '');
  }

  function kmNumber(km) {
    const n = parseFloat(String(km ?? '').replace(',', '.'));
    return Number.isFinite(n) ? n : null;
  }

  /* Eindeutiger Schlüssel eines BÜ innerhalb einer Tour. */
  function buKey(b) {
    const n = kmNumber(b.km);
    const s = clean(b.strecke);
    return n === null ? `${s}|adr:${clean(b.adresse).toLowerCase()}` : `${s}|${n.toFixed(3)}`;
  }

  function dmsToDecimal(deg, min, sec) {
    return Math.round((+deg + +min / 60 + +String(sec).replace(',', '.') / 3600) * 1e6) / 1e6;
  }

  /* Text der Spalte „BÜ (Streckenkilometer)“ zerlegen. Fehlendes bleibt leer. */
  function parseBuText(text) {
    const original = String(text ?? '').trim();
    const m = clean(original).match(/^(?:(BÜ\s*[\d.,]+)\s+)?km\s*(\d+(?:[.,]\d+)?)\s*,?\s*(.*)$/i);
    const out = { original, bez: '', km: '', adresse: '', lat: null, lon: null, ok: !!m };
    let rest = clean(original);
    if (m) {
      out.bez = m[1] || '';
      out.km = m[2].replace('.', ',');
      rest = clean(m[3]);
    }
    const c = rest.match(/Breite:\s*([NS])\s*(\d+)°\s*(\d+)\D+?([\d.,]+)\s*"?\s*Länge:\s*([EOW])\s*(\d+)°\s*(\d+)\D+?([\d.,]+)\s*"?/i);
    if (c) {
      out.lat = dmsToDecimal(c[2], c[3], c[4]) * (c[1].toUpperCase() === 'S' ? -1 : 1);
      out.lon = dmsToDecimal(c[6], c[7], c[8]) * (c[5].toUpperCase() === 'W' ? -1 : 1);
      out.koordText = clean(c[0]);
      rest = clean(rest.replace(c[0], ''));
    }
    out.adresse = rest;
    return out;
  }

  function city(adresse) {
    const m = String(adresse || '').match(/\b\d{5}\s+([^,]+)/);
    return m ? m[1].replace(/\(.*\)/, '').trim() : '';
  }

  function buLine(b) {
    const where = b.adresse || b.koordText || (b.lat != null ? `${b.lat}, ${b.lon}` : '');
    return [b.km ? `km ${b.km}` : '', where].filter(Boolean).join(' ');
  }

  function navDestination(b) {
    if (b.lat != null && b.lon != null && b.lat !== '' && b.lon !== '') return `${b.lat},${b.lon}`;
    return b.adresse ? `${b.adresse}, Deutschland` : '';
  }

  function navUrl(b, app) {
    const dest = navDestination(b);
    if (!dest) return '';
    const q = encodeURIComponent(dest);
    if (app === 'gmaps-app') return `comgooglemaps://?daddr=${q}&directionsmode=driving`;
    if (app === 'apple') return `https://maps.apple.com/?daddr=${q}&dirflg=d`;
    return `https://www.google.com/maps/dir/?api=1&destination=${q}&travelmode=driving&dir_action=navigate`;
  }

  function telHref(num) {
    let n = String(num || '').replace(/[^\d+]/g, '');
    if (n.startsWith('00')) n = '+' + n.slice(2);
    else if (n.startsWith('0')) n = '+49' + n.slice(1);
    return n ? 'tel:' + n : '';
  }

  /* Nächster offener BÜ in Fahrtrichtung, sonst null. */
  function nextOpenIndex(einsatz, from) {
    const step = einsatz.richtung === 'rueck' ? -1 : 1;
    for (let i = from + step; i >= 0 && i < einsatz.stops.length; i += step) {
      if (!einsatz.records[einsatz.stops[i].id]?.done) return i;
    }
    return null;
  }

  function counts(einsatz) {
    const done = einsatz.stops.filter(s => einsatz.records[s.id]?.done).length;
    return { done, total: einsatz.stops.length, open: einsatz.stops.length - done };
  }

  function validateRecord(r) {
    const missing = [];
    if (!r?.uhrzeit) missing.push('tatsächliche Uhrzeit');
    if (!(r?.geraeumt || r?.gestreut || r?.kontrolliert)) missing.push('Tätigkeit');
    return missing;
  }

  function safeName(s) {
    return String(s ?? '').replace(/[^A-Za-z0-9ÄÖÜäöüß_-]+/g, '-').replace(/^-+|-+$/g, '') || 'ohne';
  }

  function photoName({ test, datum, tourNr, km, kind, seq, ext }) {
    const k = km ? safeName(String(km).replace(',', '-')) : 'ohne';
    return `${test ? 'TEST_' : ''}${datum}_Tour${safeName(tourNr)}_km${k}_${kind}_${pad(seq)}.${ext}`;
  }

  /* Aufnahmezeit aus JPEG-EXIF (DateTimeOriginal), sonst null. */
  function exifDate(buffer) {
    try {
      const v = new DataView(buffer);
      if (v.getUint16(0) !== 0xffd8) return null;
      let p = 2;
      while (p + 4 < v.byteLength) {
        const marker = v.getUint16(p);
        const len = v.getUint16(p + 2);
        if (marker === 0xffe1 && v.getUint32(p + 4) === 0x45786966) {
          const t = p + 10;
          const le = v.getUint16(t) === 0x4949;
          const u16 = o => v.getUint16(t + o, le);
          const u32 = o => v.getUint32(t + o, le);
          const find = (ifd, tag) => {
            const n = u16(ifd);
            for (let i = 0; i < n; i++) {
              const e = ifd + 2 + i * 12;
              if (u16(e) === tag) return e;
            }
            return null;
          };
          const sub = find(u32(4), 0x8769);
          if (sub === null) return null;
          const dt = find(u32(sub + 8), 0x9003);
          if (dt === null) return null;
          const off = u32(dt + 8);
          let s = '';
          for (let i = 0; i < 19; i++) s += String.fromCharCode(v.getUint8(t + off + i));
          const m = s.match(/^(\d{4}):(\d\d):(\d\d) (\d\d):(\d\d):(\d\d)$/);
          return m ? new Date(+m[1], m[2] - 1, +m[3], +m[4], +m[5], +m[6]).getTime() : null;
        }
        if ((marker & 0xff00) !== 0xff00 || marker === 0xffda) break;
        p += 2 + len;
      }
    } catch (e) { /* beschädigte Metadaten ignorieren */ }
    return null;
  }

  /* Koordinaten aus JPEG-EXIF, sonst null (nichts wird geschätzt). */
  function exifGps(buffer) {
    try {
      const v = new DataView(buffer);
      if (v.getUint16(0) !== 0xffd8) return null;
      let p = 2;
      while (p + 4 < v.byteLength) {
        const marker = v.getUint16(p);
        const len = v.getUint16(p + 2);
        if (marker === 0xffe1 && v.getUint32(p + 4) === 0x45786966) {
          const t = p + 10;
          const le = v.getUint16(t) === 0x4949;
          const u16 = o => v.getUint16(t + o, le);
          const u32 = o => v.getUint32(t + o, le);
          const find = (ifd, tag) => {
            const n = u16(ifd);
            for (let i = 0; i < n; i++) if (u16(ifd + 2 + i * 12) === tag) return ifd + 2 + i * 12;
            return null;
          };
          const root = find(u32(4), 0x8825);
          if (root === null) return null;
          const ifd = u32(root + 8);
          const coord = (refTag, valTag, negative) => {
            const ref = find(ifd, refTag), val = find(ifd, valTag);
            if (ref === null || val === null) return null;
            const off = u32(val + 8);
            const [d, m, s] = [0, 8, 16].map(k => u32(off + k) / u32(off + k + 4));
            const x = d + m / 60 + s / 3600;
            return String.fromCharCode(v.getUint8(t + ref + 8)) === negative ? -x : x;
          };
          const lat = coord(1, 2, 'S'), lon = coord(3, 4, 'W');
          return Number.isFinite(lat) && Number.isFinite(lon) && (lat || lon) ? { lat, lon } : null;
        }
        if ((marker & 0xff00) !== 0xff00 || marker === 0xffda) break;
        p += 2 + len;
      }
    } catch (e) { /* beschädigte Metadaten ignorieren */ }
    return null;
  }

  /* Weitergabe genau einer Tour: nur Streckendaten und Kontakte, keine Einsatz- oder Personendaten. */
  function tourPackage(t, logo) {
    const pick = (o, keys) => Object.fromEntries(keys.filter(k => o[k] !== undefined).map(k => [k, o[k]]));
    return {
      app: 'wdpro', type: 'tour', version: 1, logo: logo || '',
      tours: [{
        ...pick(t, ['nr', 'name', 'sammelstelle', 'aimNetz', 'netzbezirk']),
        fdl: (t.fdl || []).map(f => pick(f, ['name', 'tel'])),
        stops: t.stops.map(s => pick(s, ['id', 'strecke', 'km', 'bez', 'adresse', 'lat', 'lon', 'koordText', 'geo'])),
      }],
    };
  }

  /* Importierte Touren mit vorhandenen zusammenführen, ohne Dubletten. */
  function mergeTours(existing, incoming, overwrite) {
    const tours = JSON.parse(JSON.stringify(existing));
    const report = { neueTouren: [], neueBu: 0, geaendert: [], unveraendert: 0, dubletten: 0, geoNeu: 0 };
    const G = root.Geo;
    for (const inc of incoming) {
      let t = tours.find(x => String(x.nr) === String(inc.nr));
      const isNew = !t;
      if (isNew) {
        t = { ...JSON.parse(JSON.stringify(inc)), stops: [] };
        tours.push(t);
        report.neueTouren.push(inc.nr);
      }
      const byKey = new Map(t.stops.map(s => [buKey(s), s]));
      const seen = new Set();
      for (const s of inc.stops) {
        const key = buKey(s);
        if (seen.has(key)) { report.dubletten++; continue; }
        seen.add(key);
        const old = byKey.get(key);
        if (!old) {
          const copy = { ...s, id: s.id || uid('bu') };
          if (copy.geo && G) { copy.geo = G.sanitize(copy.geo); if (copy.geo) report.geoNeu++; else delete copy.geo; }
          t.stops.push(copy);
          byKey.set(key, copy);
          report.neueBu++;
          continue;
        }
        const diff = ['adresse', 'bez', 'lat', 'lon'].filter(f =>
          s[f] != null && s[f] !== '' && String(s[f]) !== String(old[f] ?? ''));
        /* Prüfstandorte: Fehlendes ergänzen, Abweichendes nur auf Wunsch ersetzen. */
        let geo = null;
        const neuGeo = G && G.sanitize(s.geo);
        if (neuGeo) {
          if (!old.geo) { old.geo = neuGeo; report.geoNeu++; }
          else {
            const next = G.combine(old.geo, neuGeo);
            if (!G.same(next, old.geo)) geo = next;
          }
        }
        if (diff.length || geo) {
          report.geaendert.push({ tour: t.nr, km: old.km, felder: geo ? [...diff, 'Prüfstandort'] : diff, alt: old.adresse, neu: s.adresse ?? old.adresse });
          if (overwrite) {
            diff.forEach(f => { old[f] = s[f]; });
            if (geo) old.geo = geo;
          }
        } else report.unveraendert++;
      }
    }
    tours.sort((a, b) => String(a.nr).localeCompare(String(b.nr), 'de', { numeric: true }));
    return { tours, report };
  }

  /* ---------- AEP-W2: Dateinamen und Status ---------- */

  /* „87,264“ → „087-264“. Unklare Schreibweisen bleiben wie eingegeben (nichts wird umgedeutet). */
  function kmTag(km) {
    const t = String(km ?? '').trim();
    if (!t) return 'ohne';
    if (!/^\d+([.,]\d{1,3})?$/.test(t)) return safeName(t.replace(/,/g, '-'));
    const [a, b = ''] = t.replace(',', '.').split('.');
    return `${a.padStart(3, '0')}-${b.padEnd(3, '0')}`;
  }
  function auftragTag(nr) {
    const t = String(nr ?? '').trim();
    if (!t) return 'ohneAuftrag';
    const s = safeName(t);
    return /^A-?\d/.test(s) ? s : 'A' + s;
  }
  /* Gleicher Tag, gleiche Tour, gleicher Auftrag (z. B. zweite Schicht): spätere Einsätze erhalten _E2, _E3 … */
  function twinTag(e, einsaetze) {
    const same = (einsaetze || []).filter(x => x.datum === e.datum && String(x.tourNr) === String(e.tourNr)
      && auftragTag(x.auftragsnummer) === auftragTag(e.auftragsnummer))
      .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)) || String(a.id).localeCompare(String(b.id)));
    const i = same.findIndex(x => x.id === e.id);
    return i > 0 ? `_E${i + 1}` : '';
  }
  function exportBase(e, einsaetze) {
    return `${e.mode === 'test' ? 'TEST_' : ''}${e.datum}_T${safeName(e.tourNr)}_${auftragTag(e.auftragsnummer)}${twinTag(e, einsaetze)}`;
  }
  function exportName(e, p, einsaetze) {
    const i = e.stops.findIndex(s => s.id === p.buId);
    return `${exportBase(e, einsaetze)}_BU${pad(i + 1)}_km${kmTag(e.stops[i]?.km)}_${p.kind.toUpperCase()}${p.seq > 1 ? '_' + p.seq : ''}.jpg`;
  }

  const photoKey = p => `${p.id}:${p.kind}`;

  /* photos: alle Fotos dieses BÜ, auch entfernte. „Übertragen“ zählt nur nach Bestätigung durch den Benutzer
     und nur, solange sich die Fotos seither nicht geändert haben. */
  function buStatus(rec, photos) {
    const live = photos.filter(p => !p.removedAt);
    const vorher = live.filter(p => p.kind === 'Vorher').length;
    const nachher = live.filter(p => p.kind === 'Nachher').length;
    const confirmed = !!rec?.aep;
    let changed = false;
    if (confirmed) {
      changed = rec.aepPhotos
        ? live.map(photoKey).sort().join() !== [...rec.aepPhotos].sort().join()
        : photos.some(p => (!p.removedAt && p.addedAt > rec.aepAt) || p.removedAt > rec.aepAt);
    }
    const complete = vorher > 0 && nachher > 0;
    const transferred = confirmed && !changed;
    return {
      vorher, nachher, complete, changed, transferred,
      ready: complete && !confirmed,
      pending: !transferred && (complete || changed),
    };
  }

  function tourStatus(e, photos) {
    const out = { total: e.stops.length, complete: 0, missingBu: 0, missingPhotos: 0, pending: 0, transferred: 0 };
    for (const s of e.stops) {
      const st = buStatus(e.records[s.id], photos.filter(p => p.buId === s.id));
      if (st.complete) out.complete++; else out.missingBu++;
      out.missingPhotos += (st.vorher ? 0 : 1) + (st.nachher ? 0 : 1);
      if (st.pending) out.pending++;
      if (st.transferred) out.transferred++;
    }
    return out;
  }

  const Core = {
    kmTag, auftragTag, twinTag, exportBase, exportName, photoKey, buStatus, tourStatus,
    pad, isoDate, hhmm, deDate, deDateTime, uid, clean, kmNumber, buKey, parseBuText, city, buLine,
    navDestination, navUrl, telHref, nextOpenIndex, counts, validateRecord, safeName, photoName,
    exifDate, exifGps, tourPackage, mergeTours,
  };
  root.Core = Core;
  if (typeof module !== 'undefined') module.exports = Core;
})(typeof window !== 'undefined' ? window : globalThis);
