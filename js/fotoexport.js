/* AEP-W2 Fotoexport: Datum → Auftrag → Tour → BÜ → Vorher/Nachher.
   Die App überträgt nichts selbst. Sie erzeugt JPEG-Dateien, übergibt sie an das Gerät
   (Teilen/Herunterladen) und merkt sich, was der Benutzer als übertragen bestätigt hat. */
window.FotoExport = function (app) {
  'use strict';
  const C = window.Core;
  const { S, $, esc } = app;
  const AEP_URL = 'https://aepw2.noncd.db.de';
  const BATCH = 10; /* mehr Dateien auf einmal lehnen manche Browser beim Teilen ab */
  const KINDS = ['Vorher', 'Nachher'];

  const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const probe = () => new File([new Uint8Array(1)], 'a.jpg', { type: 'image/jpeg' });
  const shareable = () => app.canShare([probe()]);

  const aepLink = (cls = 'wide') =>
    `<a class="btn aep ${cls}" href="${AEP_URL}" target="_blank" rel="noopener noreferrer">AEP-W2 öffnen ↗</a>`;

  const deviceHint = () => !shareable()
    ? 'Dieser Browser kann keine Dateien teilen. „In Dateien speichern“ lädt die JPEGs herunter.'
    : isIOS
      ? 'iPhone/iPad: Im Teilen-Menü „Bild sichern“ (Fotos) oder „In Dateien sichern“ wählen. Die App kann nicht selbst in „Fotos“ oder in einen Ordner speichern.'
      : '„Teilen“ öffnet das Menü des Geräts; die Ziele hängen vom Gerät ab. „In Dateien speichern“ lädt die JPEGs in den Download-Ordner.';

  /* ---------- Daten ---------- */

  const einsatz = () => S.einsaetze.find(x => x.id === S.ex?.id);
  let photos = [];   /* Fotos des angezeigten Einsatzes bzw. aller Einsätze (Übersicht) */
  let ready = null;  /* vorbereitete Dateien des angezeigten BÜ */
  let token = 0;

  async function load() {
    await S.queue;
    photos = S.ex?.id ? await S.db.photos(S.ex.id) : await S.db.all('photos');
  }

  const ofBu = (e, s) => photos.filter(p => p.einsatzId === e.id && p.buId === s.id);
  const live = (e, s, kind) => ofBu(e, s).filter(p => !p.removedAt && p.kind === kind).sort((a, b) => a.seq - b.seq);
  const status = (e, s) => C.buStatus(e.records[s.id], ofBu(e, s));
  const fileName = (e, p) => C.exportName(e, p, S.einsaetze);

  async function jpeg(e, p) {
    const l = await FotoDoc.cached(e, p);
    return new File([l.blob], fileName(e, p), { type: 'image/jpeg' });
  }

  const chip = (text, cls = '') => `<span class="chip ${cls}">${esc(text)}</span>`;
  function chips(st) {
    const out = [chip(st.vorher ? 'Vorher-Foto vorhanden' : 'Vorher fehlt', st.vorher ? 'ok' : 'warn'),
      chip(st.nachher ? 'Nachher-Foto vorhanden' : 'Nachher fehlt', st.nachher ? 'ok' : 'warn')];
    if (st.transferred) out.push(chip('In AEP-W2 übertragen', 'done'));
    else if (st.changed) out.push(chip('Nach Bestätigung geändert', 'warn'));
    else if (st.ready) out.push(chip('Bereit für AEP-W2', 'ready'));
    else if (!st.vorher && !st.nachher) out.push(chip('Fotos fehlen', 'warn'));
    return out.join(' ');
  }

  const stats = t => `<div class="stats">
    <div><b>${t.total}</b><small>BÜ gesamt</small></div>
    <div><b>${t.complete}</b><small>Fotos komplett</small></div>
    <div><b>${t.missingBu}</b><small>BÜ mit fehlenden Fotos (${t.missingPhotos})</small></div>
    <div><b>${t.pending}</b><small>Übertragung offen</small></div>
    <div><b>${t.transferred}</b><small>übertragen</small></div></div>`;

  /* ---------- Übersicht ---------- */

  function list() {
    const items = [...S.einsaetze].sort((a, b) => b.datum.localeCompare(a.datum)
      || C.auftragTag(a.auftragsnummer).localeCompare(C.auftragTag(b.auftragsnummer))
      || String(a.tourNr).localeCompare(String(b.tourNr), 'de', { numeric: true })
      || String(a.createdAt).localeCompare(String(b.createdAt)));
    let datum = null, auftrag = null, html = '';
    for (const e of items) {
      const a = e.auftragsnummer || 'ohne Auftragsnummer';
      if (e.datum !== datum) { datum = e.datum; auftrag = null; html += `<h3>${C.deDate(datum)}</h3>`; }
      if (a !== auftrag) { auftrag = a; html += `<div class="kmline">Auftrag ${esc(a)}</div>`; }
      const t = C.tourStatus(e, photos.filter(p => p.einsatzId === e.id));
      html += `<button class="item" data-a="exTour" data-id="${esc(e.id)}"><b>Tour ${esc(e.tourNr)} – ${esc(e.tourName)}</b> · ${esc(e.schicht || '')}${C.twinTag(e, S.einsaetze) ? ' ' + esc(C.twinTag(e, S.einsaetze).slice(1)) : ''}<br>
        <small>Fotos komplett ${t.complete}/${t.total} · Übertragung offen ${t.pending} · übertragen ${t.transferred}${e.status === 'aktiv' ? '' : ' · beendet'}</small></button>`;
    }
    $('view').innerHTML = `<section><h2>AEP-W2 Fotoexport</h2>
      <p class="muted">Datum → Auftrag → Tour → BÜ → Vorher/Nachher${app.TEST ? ' · TESTMODUS' : ''}</p>
      ${aepLink()}
      <small>Öffnet die DB-Seite in einem eigenen Fenster (Netz nötig). Anmeldung nur dort – diese App speichert keine Zugangsdaten und lädt nichts hoch.</small>
      ${html || '<div class="note">Noch keine Einsätze. Zuerst auf der Startseite einen Einsatz anlegen und Fotos aufnehmen.</div>'}</section>`;
  }

  /* ---------- Tour ---------- */

  function tourView(e) {
    const t = C.tourStatus(e, photos);
    const count = photos.filter(p => !p.removedAt).length;
    $('view').innerHTML = `<section><h2>Tour ${esc(e.tourNr)} – ${esc(e.tourName)}</h2>
        <p class="muted">${C.deDate(e.datum)} · Auftrag ${esc(e.auftragsnummer || '–')} · ${esc(e.schicht || '–')} · ${esc(e.vorarbeiter || '–')}</p>
        ${stats(t)}
        ${e.stops.map((s, i) => `<button class="item" data-a="exBue" data-i="${i}"><b>BÜ ${C.pad(i + 1)}</b> · km ${esc(s.km || '–')} · ${esc(s.adresse || s.koordText || '')}<br>${chips(status(e, s))}</button>`).join('')}
      </section>
      <section><h2>Ganze Tour</h2>
        <button class="primary wide huge" data-a="exAll" ${count ? '' : 'disabled'}>Alle JPEGs vorbereiten (${count})</button>
        <small>Optional. Einzelne Fotos exportieren Sie direkt beim jeweiligen BÜ.</small>
        ${aepLink()}</section>`;
  }

  /* ---------- Ein BÜ ---------- */

  function bueView(e, i) {
    const s = e.stops[i];
    const st = status(e, s);
    const open = e.status === 'aktiv';
    const state = (label, on) => `<div class="state ${on ? 'on' : ''}">${on ? '✓' : '–'} ${label}</div>`;
    const missing = KINDS.filter(k => !live(e, s, k).length);
    const warnings = ofBu(e, s).filter(p => !p.removedAt).flatMap(p => app.photoWarnings(e, p, photos).map(w => `${p.kind} ${p.seq}: ${w}`));
    const block = kind => `<div class="cat ${live(e, s, kind).length ? '' : 'missing'}"><h3 style="margin-top:0">${kind} (${live(e, s, kind).length})</h3>
      <div class="exlist">${live(e, s, kind).map(p => `<button class="exthumb" data-a="exShow" data-id="${esc(p.id)}"><span class="wait" id="th-${esc(p.id)}">JPEG wird erstellt …</span><small>${esc(fileName(e, p))}</small></button>`).join('')}</div>
      ${open ? `<div class="row"><button data-a="exCamera" data-k="${kind}">📷 Kamera</button><button data-a="exImport" data-k="${kind}">Datei laden / Importieren</button></div>` : ''}</div>`;
    const n = KINDS.reduce((sum, k) => sum + live(e, s, k).length, 0);

    $('view').innerHTML = `<section>
        <div class="kmline">Tour ${esc(e.tourNr)} · ${C.deDate(e.datum)} · Auftrag ${esc(e.auftragsnummer || '–')}</div>
        <div class="address">BÜ ${C.pad(i + 1)} von ${e.stops.length} · km ${esc(s.km || '–')}</div>
        <p>Strecke ${esc(s.strecke || '–')} · ${esc(s.adresse || s.koordText || 'Keine Adresse hinterlegt')}</p>
        <div class="row"><button data-a="exStep" data-d="-1" ${i > 0 ? '' : 'disabled'}>‹ Vorheriger BÜ</button><button data-a="exStep" data-d="1" ${i < e.stops.length - 1 ? '' : 'disabled'}>Nächster BÜ ›</button></div>
        <div class="states">
          ${missing.length ? `<div class="err">${n ? 'Fotos fehlen: ' + missing.join(' und ') : 'Fotos fehlen'}</div>` : ''}
          ${state('Vorher-Foto vorhanden', st.vorher)}${state('Nachher-Foto vorhanden', st.nachher)}
          ${state('Fotodokumentation vollständig', st.complete)}${state('Bereit für AEP-W2', st.ready)}
          ${state('In AEP-W2 übertragen', st.transferred)}
        </div>
        ${st.changed ? '<div class="note">Fotos wurden nach Ihrer Bestätigung geändert – Übertragung erneut prüfen.</div>' : ''}
        ${warnings.length ? `<div class="err">⚠ Bitte prüfen:<br>${warnings.map(esc).join('<br>')}</div>` : ''}
        ${block('Vorher')}${block('Nachher')}
        ${open ? '' : '<small>Einsatz beendet – zum Ergänzen von Fotos unter „Abschluss“ wieder öffnen.</small>'}
      </section>
      <section><h2>Exportieren</h2>
        <button class="primary wide huge" data-a="exOne" data-k="Vorher" disabled>Vorher-Foto exportieren</button>
        <button class="primary wide huge" data-a="exOne" data-k="Nachher" disabled>Nachher-Foto exportieren</button>
        <button class="wide huge" data-a="exOne" data-k="" disabled>Beide JPEGs exportieren</button>
        <button class="wide" data-a="exShare" disabled>In Fotos speichern / Teilen</button>
        <button class="wide" data-a="exFiles" disabled>In Dateien speichern</button>
        <small id="exHint">${esc(deviceHint())}</small>
        ${aepLink('wide huge')}
      </section>
      <section><h2>Übertragung</h2>
        <button class="${st.transferred ? '' : 'good'} wide huge" data-a="exAep" ${n || st.transferred || st.changed ? '' : 'disabled'}>${st.transferred ? 'Bestätigung zurücknehmen' : st.changed ? 'Erneute Übertragung bestätigen' : 'Übertragung in AEP-W2 bestätigen'}</button>
        <small>Erst bestätigen, wenn die Fotos wirklich in AEP-W2 angekommen sind. Die App kann das nicht prüfen.${st.transferred || st.changed ? ' Bestätigt: ' + C.deDateTime(e.records[s.id].aepAt) : ''}</small>
      </section>`;
    prepare(e, s);
  }

  /* Dateien vorab erzeugen, damit das Teilen direkt aus dem Klick starten kann (iOS-Vorgabe). */
  async function prepare(e, s) {
    const mine = ++token;
    ready = null;
    const out = { Vorher: [], Nachher: [], failed: [] };
    for (const kind of KINDS) {
      for (const p of live(e, s, kind)) {
        try {
          const file = await jpeg(e, p);
          if (mine !== token) return;
          out[kind].push(file);
          const slot = $('th-' + p.id);
          if (slot) {
            const img = document.createElement('img');
            img.src = app.blobUrl(file);
            img.alt = file.name;
            slot.replaceWith(img);
          }
        } catch (err) {
          if (mine !== token) return;
          out.failed.push(p.id);
          const slot = $('th-' + p.id);
          if (slot) slot.textContent = '⚠ JPEG nicht möglich: ' + err.message;
        }
      }
    }
    ready = out;
    const all = [...out.Vorher, ...out.Nachher];
    const enable = (selector, on) => document.querySelectorAll(selector).forEach(b => { b.disabled = !on; });
    enable('[data-a="exOne"][data-k="Vorher"]', out.Vorher.length);
    enable('[data-a="exOne"][data-k="Nachher"]', out.Nachher.length);
    enable('[data-a="exOne"][data-k=""]', out.Vorher.length && out.Nachher.length);
    enable('[data-a="exShare"]', all.length && shareable());
    enable('[data-a="exFiles"]', all.length);
  }

  const readyFiles = kind => ready ? (kind ? ready[kind] : [...ready.Vorher, ...ready.Nachher]) : [];

  async function share(files) {
    if (!app.canShare(files)) return app.alertBar('Dieses Gerät kann diese Dateien nicht teilen – bitte „In Dateien speichern“ verwenden.', 'note', 6000);
    try { await navigator.share({ files }); }
    catch (err) { if (err.name !== 'AbortError') app.alertBar('Teilen fehlgeschlagen: ' + err.message + ' – bitte erneut tippen.'); }
  }

  function toFiles(files) {
    /* iOS kennt keinen direkten Ordnerzugriff: „In Dateien sichern“ steht im Teilen-Menü. */
    if (isIOS && app.canShare(files)) {
      app.toast('Im Menü „In Dateien sichern“ wählen.');
      return share(files);
    }
    files.forEach((f, n) => setTimeout(() => app.download(f), n * 300));
    app.toast(`${files.length} JPEG zum Herunterladen übergeben – im Download-Ordner prüfen.`);
  }

  function exportDialog(files) {
    const urls = files.map(f => URL.createObjectURL(f));
    const box = app.openModal(`<h2>${files.length === 1 ? 'JPEG exportieren' : files.length + ' JPEGs exportieren'}</h2>
      ${files.map((f, n) => `<img class="big" src="${urls[n]}" alt="${esc(f.name)}"><p><small>${esc(f.name)} · ${(f.size / 1024).toFixed(0)} KB</small></p>`).join('')}
      <button class="primary wide huge" id="xShare" ${app.canShare(files) ? '' : 'disabled'}>In Fotos speichern / Teilen</button>
      <button class="wide huge" id="xFiles">In Dateien speichern</button>
      <small>${esc(deviceHint())}</small>
      ${aepLink()}<button class="wide" id="xClose">Schließen</button>`, '#xClose');
    box.querySelector('#xShare').onclick = () => share(files);
    box.querySelector('#xFiles').onclick = () => toFiles(files);
    box.querySelector('#xClose').onclick = () => { urls.forEach(u => URL.revokeObjectURL(u)); app.closeModal(); };
  }

  /* ---------- Ganze Tour ---------- */

  async function exportAll() {
    const e = einsatz();
    if (!e) return;
    const order = p => e.stops.findIndex(s => s.id === p.buId);
    const todo = photos.filter(p => !p.removedAt && order(p) >= 0)
      .sort((a, b) => order(a) - order(b) || KINDS.indexOf(a.kind) - KINDS.indexOf(b.kind) || a.seq - b.seq);
    let cancelled = false;
    const wait = app.openModal(`<h2>JPEGs werden erstellt</h2><p id="xProgress">0 / ${todo.length}</p><button class="wide" id="xCancel">Abbrechen</button>`);
    wait.querySelector('#xCancel').onclick = () => { cancelled = true; app.closeModal(); };
    const files = [], failed = [], entries = [];
    for (const p of todo) {
      try {
        const file = await jpeg(e, p);
        files.push(file);
        entries.push({ name: `${e.datum}/${C.auftragTag(e.auftragsnummer)}/T${C.safeName(e.tourNr)}/BU${C.pad(order(p) + 1)}/${p.kind}/${file.name}`, blob: file });
      } catch (err) { console.error(err); failed.push(p.name); }
      if (cancelled) return;
      const el = $('xProgress');
      if (el) el.textContent = `${files.length + failed.length} / ${todo.length}`;
    }
    const zip = new File([await Zip.make(entries)], `${C.exportBase(e, S.einsaetze)}_JPEGs.zip`, { type: 'application/zip' });
    if (cancelled) return;
    const parts = [];
    for (let k = 0; k < files.length; k += BATCH) parts.push(files.slice(k, k + BATCH));
    const box = app.openModal(`<h2>${files.length} JPEGs bereit</h2>
      ${failed.length ? `<div class="err">${failed.length} Foto(s) konnten nicht als JPEG erzeugt werden:<br>${failed.map(esc).join('<br>')}</div>` : ''}
      ${shareable() ? parts.map((part, n) => `<button class="primary wide" data-part="${n}">Teilen: Teil ${n + 1} von ${parts.length} (${part.length} JPEG)</button>`).join('') : ''}
      <button class="wide" id="xZip">Alle als ZIP mit Ordnern speichern (${(zip.size / 1048576).toFixed(1)} MB)</button>
      <small>${esc(deviceHint())} Im ZIP: Datum / Auftrag / Tour / BÜ / Vorher|Nachher.</small>
      ${aepLink()}<button class="wide" id="xClose">Schließen</button>`, '#xClose');
    box.querySelectorAll('[data-part]').forEach(b => {
      b.onclick = async () => { await share(parts[+b.dataset.part]); b.classList.remove('primary'); };
    });
    box.querySelector('#xZip').onclick = () => app.fileDialog('JPEG-Paket', zip);
    box.querySelector('#xClose').onclick = app.closeModal;
  }

  /* ---------- Anzeige und Aktionen ---------- */

  function render() {
    token++;
    const e = einsatz();
    if (!e) return list();
    if (S.ex.i == null || !e.stops[S.ex.i]) return tourView(e);
    bueView(e, S.ex.i);
  }

  const actions = {
    exTour: el => app.show({ view: 'export', ex: { id: el.dataset.id, i: null } }),
    exBue: el => app.show({ view: 'export', ex: { id: S.ex.id, i: +el.dataset.i } }),
    exStep: el => {
      const i = S.ex.i + +el.dataset.d;
      if (einsatz()?.stops[i]) app.show({ view: 'export', ex: { id: S.ex.id, i } }, { replace: true });
    },
    exOne: el => exportDialog(readyFiles(el.dataset.k)),
    exShare: () => share(readyFiles('')),
    exFiles: () => toFiles(readyFiles('')),
    exShow: el => {
      const p = photos.find(x => x.id === el.dataset.id);
      const file = ready && [...ready.Vorher, ...ready.Nachher].find(f => f.name === fileName(einsatz(), p));
      if (file) exportDialog([file]);
    },
    exCamera: el => app.pick(einsatz(), einsatz().stops[S.ex.i], el.dataset.k, true),
    exImport: el => app.pick(einsatz(), einsatz().stops[S.ex.i], el.dataset.k, false),
    exAep: async () => {
      const e = einsatz(), s = e.stops[S.ex.i];
      const st = status(e, s);
      if (await app.confirmAep(e, s, !st.transferred, ofBu(e, s))) app.refresh();
    },
    exAll: exportAll,
  };

  return { load, render, actions, aepLink };
};
