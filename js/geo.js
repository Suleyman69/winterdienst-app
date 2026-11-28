/* Koordinaten je BÜ: BÜ-Punkt für Navigation und Foto-Prüfung, geprüfte Zufahrt als
   Alternative, Abgleich mit den DB-InfraGO-Daten. Reine Fachlogik (ohne DOM, ohne Speicher).

   stop.geo = {
     bue:     { lat, lon, status: 'bestaetigt' | 'unbestaetigt', source, checkedOn },
     zufahrt: { lat, lon, status: 'vorort' | 'geprueft' | 'pruefen', source, checkedOn, walkM, hinweise: [] },
     berechtigung: true,  // Hinweis „Zufahrtsberechtigung vor Ort prüfen.“
     sperre: true,        // keine Navigation, bis der Standort bestimmt ist
     warnung: 'Text'
   }
   Ein BÜ ohne „geo“ verhält sich wie bisher. Navigation ist nie eine Zufahrtserlaubnis. */
(function (root) {
  'use strict';

  const FAR_M = 100;       /* Foto weiter weg als das = auffällig */
  const ACC_MAX_M = 50;    /* ungenauer als das = keine Aussage */
  const KM_TOL = 0.015;    /* Toleranz beim DB-Abgleich in km */
  const ALT_MIN_M = 10;    /* näher am BÜ = keine eigene Alternative */
  const HINT_RECHT = 'Zufahrtsberechtigung vor Ort prüfen.';
  const HINT_STANDORT = 'BÜ-Standort nicht bestätigt – vor Ort prüfen.';

  const text = (v, max = 300) => String(v ?? '').trim().slice(0, max);

  function point(p) {
    if (!p || typeof p !== 'object') return null;
    if (p.lat === null || p.lat === '' || p.lon === null || p.lon === '') return null;
    const lat = Number(p.lat), lon = Number(p.lon);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
    if (Math.abs(lat) > 90 || Math.abs(lon) > 180 || (!lat && !lon)) return null;
    return { lat, lon };
  }

  /* Fremde Daten prüfen. Unbekannter Status gilt immer als NICHT bestätigt. */
  function sanitize(geo) {
    if (!geo || typeof geo !== 'object') return null;
    const out = {};
    const bue = point(geo.bue);
    if (bue) {
      out.bue = {
        ...bue,
        status: geo.bue.status === 'bestaetigt' ? 'bestaetigt' : 'unbestaetigt',
        source: text(geo.bue.source), checkedOn: text(geo.bue.checkedOn, 10),
      };
    }
    const z = point(geo.zufahrt);
    if (z) {
      const walk = Number(geo.zufahrt.walkM);
      out.zufahrt = {
        ...z,
        status: ['vorort', 'geprueft'].includes(geo.zufahrt.status) ? geo.zufahrt.status : 'pruefen',
        source: text(geo.zufahrt.source), checkedOn: text(geo.zufahrt.checkedOn, 10),
        walkM: Number.isFinite(walk) && walk > 0 ? Math.round(walk) : 0,
        hinweise: (Array.isArray(geo.zufahrt.hinweise) ? geo.zufahrt.hinweise : []).map(h => text(h)).filter(Boolean).slice(0, 8),
      };
    }
    if (geo.berechtigung === true) out.berechtigung = true;
    if (geo.sperre === true) out.sperre = true;
    const warnung = text(geo.warnung, 600);
    if (warnung) out.warnung = warnung;
    return Object.keys(out).length ? out : null;
  }

  const same = (a, b) => JSON.stringify(sanitize(a)) === JSON.stringify(sanitize(b));

  /* Standort bestimmt: BÜ bestätigt oder Zufahrt selbst angefahren. */
  const bestimmt = g => g?.bue?.status === 'bestaetigt' || g?.zufahrt?.status === 'vorort';

  /* Neue Angaben einsetzen, ohne eine vor Ort bestätigte Zufahrt oder eine fehlende Angabe zu verlieren. */
  function combine(old, neu) {
    const a = sanitize(old), b = sanitize(neu);
    if (!a) return b;
    if (!b) return a;
    const out = { ...a, ...b };
    if (a.zufahrt?.status === 'vorort' && b.zufahrt?.status !== 'vorort') out.zufahrt = a.zufahrt;
    if (a.bue?.status === 'bestaetigt' && b.bue && b.bue.status !== 'bestaetigt') out.bue = a.bue;
    /* Neu bestimmter Standort ersetzt eine alte Sperre oder Warnung. */
    if (bestimmt(b) && !b.sperre) delete out.sperre;
    if (a.sperre && bestimmt(b) && !b.warnung) delete out.warnung;
    return out;
  }

  /* Wohin führt die Navigation?
     'alt'      – keine Koordinate hinterlegt: Verhalten wie bisher
     'navi'     – Ziel ist der BÜ (ersatzweise die Zufahrt), Hinweise werden angezeigt
     'gesperrt' – Standort unbekannt: keine Navigation */
  function navPlan(stop) {
    const g = sanitize(stop?.geo);
    if (!g) return { kind: 'alt', warnungen: [] };
    const hinweise = g.zufahrt?.hinweise || [];
    if (g.sperre && !bestimmt(g)) {
      return { kind: 'gesperrt', geo: g, ziel: null, alternative: null, hinweise,
        warnungen: [g.warnung || 'Standort unbekannt.'] };
    }
    const warnungen = g.berechtigung ? [HINT_RECHT] : [];
    if (g.bue && g.bue.status !== 'bestaetigt') warnungen.push(HINT_STANDORT);
    if (g.warnung) warnungen.push(g.warnung);
    const z = g.zufahrt;
    const geprueft = !!z && z.status !== 'pruefen';
    if (!g.bue && !z) return { kind: 'alt', geo: g, warnungen, hinweise };
    if (!g.bue) {
      warnungen.push('Keine BÜ-Koordinate hinterlegt – Ziel ist die Zufahrt.');
      if (!geprueft) warnungen.push('Die Zufahrt ist nicht bestätigt.');
    }
    const ziel = g.bue || z;
    let alternative = null;
    if (g.bue && geprueft) {
      const dist = Math.round(distanceM(g.bue, z));
      if (dist >= ALT_MIN_M) alternative = { lat: z.lat, lon: z.lon, status: z.status, dist, walkM: z.walkM };
    }
    return { kind: 'navi', geo: g, ziel: { lat: ziel.lat, lon: ziel.lon }, zielIstBue: !!g.bue, alternative, hinweise, warnungen };
  }

  function statusLabel(stop) {
    const p = navPlan(stop);
    if (!p.geo) return '';
    if (p.kind === 'gesperrt') return '⛔ Navigation gesperrt – Standort unbekannt';
    const g = p.geo;
    const out = [];
    if (g.berechtigung) out.push('⚠ Zufahrtsberechtigung prüfen');
    if (g.warnung || (g.bue && g.bue.status !== 'bestaetigt')) out.push('⚠ Standort prüfen');
    if (!out.length && g.bue) out.push('✓ BÜ-Koordinate bestätigt');
    if (g.zufahrt?.status === 'vorort') out.push('✓ Zufahrt vor Ort bestätigt');
    return out.join(' · ');
  }

  function distanceM(a, b) {
    const r = x => x * Math.PI / 180;
    const h = Math.sin(r(b.lat - a.lat) / 2) ** 2
      + Math.cos(r(a.lat)) * Math.cos(r(b.lat)) * Math.sin(r(b.lon - a.lon) / 2) ** 2;
    return 2 * 6371000 * Math.asin(Math.sqrt(h));
  }

  /* Foto-Standort gegen die BÜ-Koordinate prüfen. Blockiert nichts und ändert kein Foto.
     state: 'ok' | 'unklar' | 'weit' | 'ungenau' | 'ohneGps' | 'ohneBue' */
  function photoCheck(gps, stop) {
    const ref = sanitize(stop?.geo)?.bue;
    if (!ref) return { state: 'ohneBue', text: 'Keine BÜ-Koordinate – GPS-Prüfung nicht möglich.' };
    const p = point(gps);
    if (!p) return { state: 'ohneGps', text: 'Foto ohne GPS – nicht geprüft.' };
    const dist = Math.round(distanceM(p, ref));
    const acc = Number.isFinite(gps.acc) ? Math.round(gps.acc) : null;
    const sicher = ref.status === 'bestaetigt';
    const where = `${dist} m vom BÜ${sicher ? '' : ' (BÜ-Koordinate unbestätigt)'}`;
    const genau = acc === null ? 'Genauigkeit unbekannt' : `GPS-Genauigkeit ± ${acc} m`;
    const out = (state, t) => ({ state, dist, acc, text: t });
    if (acc !== null && acc > ACC_MAX_M) return out('ungenau', `GPS zu ungenau (± ${acc} m) – ${where}.`);
    if (dist - (acc || 0) > FAR_M) return out('weit', `Weit entfernt: ${where}, ${genau}.`);
    if (acc === null || !sicher || dist + acc > FAR_M) return out('unklar', `${where}, ${genau}.`);
    return out('ok', `Standort passt: ${where}, ${genau}.`);
  }

  /* Vergleichsort eines BÜ: geprüfte BÜ-Koordinate, sonst die (unbestätigte) Koordinate der Stammdaten. */
  function refStop(s) {
    if (sanitize(s?.geo)?.bue) return s;
    const p = point(s);
    return p ? { ...s, geo: { bue: { ...p, status: 'unbestaetigt', source: 'Stammdaten' } } } : { ...s, geo: undefined };
  }
  function nearestStop(gps, stops) {
    const p = point(gps);
    if (!p) return null;
    let best = null;
    stops.forEach((s, index) => {
      const ref = sanitize(refStop(s).geo)?.bue;
      if (!ref) return;
      const dist = Math.round(distanceM(p, ref));
      if (!best || dist < best.dist) best = { index, dist };
    });
    return best;
  }

  /* ---------- Abgleich mit DB InfraGO „M1 Bahnübergänge.csv“ ---------- */

  function csvLine(line) {
    if (!line.includes('"')) return line.split(';');
    const out = [];
    let cur = '', quoted = false;
    for (let i = 0; i < line.length; i++) {
      const c = line[i];
      if (quoted) {
        if (c !== '"') cur += c;
        else if (line[i + 1] === '"') { cur += '"'; i++; }
        else quoted = false;
      } else if (c === '"') quoted = true;
      else if (c === ';') { out.push(cur); cur = ''; }
      else cur += c;
    }
    out.push(cur);
    return out;
  }

  const num = s => {
    const t = String(s ?? '').trim().replace(',', '.');
    return t === '' ? NaN : Number(t);
  };

  /* „80,3 + 21,003“ → 80,321003 km (Kilometrierung plus Meter). */
  function dbKm(s) {
    const m = String(s ?? '').replace(/\s+/g, '').match(/^(-?\d+(?:,\d+)?)(?:\+(-?\d+(?:,\d+)?))?$/);
    if (!m) return NaN;
    return num(m[1]) + (m[2] ? num(m[2]) / 1000 : 0);
  }

  /* Liefert nur die Zeilen der gewünschten Strecken. */
  function parseDbCsv(content, strecken) {
    const lines = String(content).replace(/^﻿/, '').split(/\r?\n/);
    const head = csvLine(lines.shift() || '').map(h => h.trim());
    const col = test => head.findIndex(test);
    const c = {
      strecke: col(h => h === 'Streckennummer'),
      von: col(h => h === 'km_von_l'),
      bis: col(h => h === 'km_bis_l'),
      name: col(h => h === 'Bezeichnung'),
      lon: col(h => /^Geographische Länge/i.test(h)),
      lat: col(h => /^Geographische Breite/i.test(h)),
    };
    if ([c.strecke, c.von, c.lon, c.lat].some(i => i < 0)) {
      throw new Error('Keine DB-InfraGO-Bahnübergangsdatei (Spalten Streckennummer, km_von_l, Länge, Breite erwartet). Umlaute prüfen.');
    }
    const want = new Set([...strecken].map(String));
    const rows = [];
    for (const line of lines) {
      if (!line) continue;
      const f = csvLine(line);
      const strecke = (f[c.strecke] || '').trim();
      if (!want.has(strecke)) continue;
      const von = dbKm(f[c.von]);
      let bis = c.bis >= 0 ? dbKm(f[c.bis]) : NaN;
      if (!Number.isFinite(bis)) bis = von;
      const p = point({ lat: num(f[c.lat]), lon: num(f[c.lon]) });
      if (!Number.isFinite(von) || !p) continue;
      rows.push({ strecke, von: Math.min(von, bis), bis: Math.max(von, bis), name: c.name >= 0 ? text(f[c.name], 80) : '', ...p });
    }
    return rows;
  }

  /* Treffer nur bei gleicher Strecke und passendem km. Mehrere Orte = mehrdeutig. */
  function matchDb(stop, rows) {
    const km = num(stop?.km);
    const strecke = String(stop?.strecke ?? '').trim();
    if (!Number.isFinite(km) || !strecke) return { state: 'keiner', hits: [] };
    const seen = new Set();
    const hits = rows.filter(r => r.strecke === strecke && km >= r.von - KM_TOL - 1e-9 && km <= r.bis + KM_TOL + 1e-9)
      .filter(r => {
        const k = `${r.lat.toFixed(4)}|${r.lon.toFixed(4)}`;
        if (seen.has(k)) return false;
        seen.add(k);
        return true;
      });
    return { state: hits.length === 1 ? 'treffer' : hits.length ? 'mehrdeutig' : 'keiner', hits };
  }

  /* ---------- Koordinatendatei (nur Koordinaten, keine Stammdaten) ---------- */

  const keyOf = s => root.Core.buKey(s);

  function readPackage(data) {
    if (!data || data.app !== 'wdpro' || data.type !== 'koordinaten' || !Array.isArray(data.tours)
      || data.tours.some(t => !t.nr || !Array.isArray(t.stops))) throw new Error('Keine Winterdienst-Koordinatendatei.');
    return data.tours.map(t => ({
      nr: String(t.nr),
      stops: t.stops.map(s => ({ strecke: String(s.strecke ?? ''), km: String(s.km ?? ''), geo: sanitize(s.geo) }))
        /* ohne Streckenkilometer keine sichere Zuordnung */
        .filter(s => s.geo && root.Core.kmNumber(s.km) !== null),
    }));
  }

  /* Ändert ausschließlich das Feld „geo“ passender BÜ (gleiche Tour, Strecke und km). */
  function applyPackage(tours, incoming, overwrite) {
    const out = JSON.parse(JSON.stringify(tours));
    const report = { neu: 0, abweichend: 0, gleich: 0, geschuetzt: 0, fehlend: [], touren: [] };
    for (const inc of incoming) {
      const t = out.find(x => String(x.nr) === inc.nr);
      if (!t) { report.fehlend.push(...inc.stops.map(s => `Tour ${inc.nr} km ${s.km}`)); continue; }
      let touched = false;
      for (const s of inc.stops) {
        const old = t.stops.find(x => keyOf(x) === keyOf(s));
        if (!old) { report.fehlend.push(`Tour ${inc.nr} km ${s.km}`); continue; }
        if (!old.geo) { old.geo = s.geo; report.neu++; touched = true; continue; }
        if (same(old.geo, s.geo)) { report.gleich++; continue; }
        const next = combine(old.geo, s.geo);
        if (same(next, old.geo)) { report.geschuetzt++; continue; }
        report.abweichend++;
        if (overwrite) { old.geo = next; touched = true; }
      }
      if (touched) report.touren.push(inc.nr);
    }
    return { tours: out, report };
  }

  const Geo = {
    FAR_M, ACC_MAX_M, KM_TOL, ALT_MIN_M, HINT_RECHT, HINT_STANDORT, point, sanitize, same, combine, navPlan, statusLabel, distanceM, photoCheck, refStop, nearestStop,
    dbKm, parseDbCsv, matchDb, readPackage, applyPackage,
  };
  root.Geo = Geo;
  if (typeof module !== 'undefined') module.exports = Geo;
})(typeof window !== 'undefined' ? window : globalThis);
