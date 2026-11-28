/* Winterdienst Pro – Oberfläche und Ablauf. */
(function () {
  'use strict';
  const C = window.Core;
  const G = window.Geo;
  const VERSION = '1.3.0';
  const $ = id => document.getElementById(id);
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const clone = o => JSON.parse(JSON.stringify(o));

  const CHECKS = [
    'Pünktlich am Einsatzort erscheinen', 'Beim Fahrdienstleiter anmelden', 'Schicht in AEP-W2 anmelden',
    'Auftragsbemerkungen prüfen', 'Sicherungsmaßnahmen gemäß Auftrag bestätigt',
    'Fertigstellung melden und verfügbar bleiben', 'Schicht ordnungsgemäß beenden',
  ];
  const LEITSTELLE = '0203 30171400';
  const SAFETY = 'Die App ersetzt keine betriebliche Anmeldung, Sicherungsmaßnahme oder Freigabe.';

  const mode = localStorage.getItem('wdpro-mode') === 'einsatz' ? 'einsatz' : 'test';
  const TEST = mode === 'test';
  const JOURNAL = 'wdpro-journal-' + mode;

  const S = {
    db: null, tours: [], defaults: {}, logo: '', settings: { navApp: 'web' }, einsaetze: [],
    activeId: null, e: null, photos: [], view: 'home', tab: 'arbeit', draft: null,
    queue: Promise.resolve(), busy: 0, urls: [], photoCtx: null, tourEdit: null,
    ex: null, stack: [], undo: [], formDirty: false, tourSnap: null, leaving: false,
  };
  let FX; /* AEP-W2 Fotoexport (js/fotoexport.js) */

  /* ---------- Meldungen und Dialoge ---------- */

  function alertBar(msg, kind = 'err', ms = 0) {
    const d = document.createElement('div');
    d.className = kind;
    d.textContent = msg;
    d.setAttribute('role', 'alert');
    d.onclick = () => d.remove();
    $('alerts').append(d);
    if (ms) setTimeout(() => d.remove(), ms);
    return d;
  }
  const toast = msg => alertBar(msg, 'ok', 3500);

  function closeModal() {
    $('modal').hidden = true;
    $('modal').replaceChildren();
    document.body.style.overflow = '';
  }
  /* backSel: Knopf, den „‹ Zurück“ oben im Dialog auslöst. */
  function openModal(html, backSel = '') {
    const m = $('modal');
    m.innerHTML = `<div class="box" role="dialog" aria-modal="true">${backSel ? '<button type="button" class="back">‹ Zurück</button>' : ''}${html}</div>`;
    m.hidden = false;
    document.body.style.overflow = 'hidden';
    const box = m.firstElementChild;
    if (backSel) box.querySelector('.back').onclick = () => box.querySelector(backSel)?.click();
    return box;
  }
  function ask(title, text, okLabel = 'Ja', cancelLabel = 'Abbrechen', okClass = 'primary') {
    return new Promise(resolve => {
      const box = openModal(`<h2>${esc(title)}</h2><p style="white-space:pre-line">${esc(text)}</p>
        <button class="${okClass} wide huge" id="mOk">${esc(okLabel)}</button>
        ${cancelLabel ? `<button class="wide" id="mNo">${esc(cancelLabel)}</button>` : ''}`);
      box.querySelector('#mOk').onclick = () => { closeModal(); resolve(true); };
      const no = box.querySelector('#mNo');
      if (no) no.onclick = () => { closeModal(); resolve(false); };
    });
  }
  const info = (title, text) => ask(title, text, 'OK', '');

  /* ---------- Speichern ---------- */

  function journalWrite(e) {
    try { localStorage.setItem(JOURNAL, JSON.stringify(e)); return true; }
    catch (err) { return false; }
  }

  /* Erst synchron ins Journal, danach in die Datenbank (Reihenfolge bleibt erhalten). */
  function persist(e = S.e) {
    e.updatedAt = Date.now();
    const journalOk = journalWrite(e);
    const snap = clone(e);
    const done = S.queue.then(() => S.db.put('einsaetze', snap)).then(() => true).catch(err => {
      console.error(err);
      alertBar('ACHTUNG: Speichern in der Datenbank fehlgeschlagen! Speicherplatz prüfen und sofort Datensicherung erstellen. ' + (err?.message || ''));
      return false;
    });
    S.queue = done;
    const i = S.einsaetze.findIndex(x => x.id === e.id);
    if (i >= 0) S.einsaetze[i] = e; else S.einsaetze.push(e);
    return { journalOk, done };
  }

  const setMeta = (key, value, db = S.db) => db.put('meta', { key, value });
  const getMeta = async (key, db = S.db) => (await db.get('meta', key))?.value;

  const log = (e, text) => e.log.push({ at: Date.now(), text });

  /* ---------- Zugriffshilfen ---------- */

  const stop = () => S.e.stops[S.e.currentIndex];
  const emptyRecord = () => ({
    uhrzeit: '', datum: '', angekommenAt: null, geraeumt: false, gestreut: false, kontrolliert: false,
    notiz: '', done: false, doneAt: null, aep: false, aepAt: null, history: [],
  });
  const record = id => (S.e.records[id] ||= emptyRecord());
  const shown = () => (S.draft && S.draft.buId === stop().id ? S.draft.rec : record(stop().id));
  const photosOf = (buId, kind, all = false) => S.photos
    .filter(p => p.buId === buId && (!kind || p.kind === kind) && (all || !p.removedAt))
    .sort((a, b) => a.addedAt - b.addedAt);
  const closed = () => S.e.status !== 'aktiv';

  /* ---------- Grundgerüst ---------- */

  function chrome() {
    const top = $('top');
    top.className = TEST ? 'test' : '';
    $('badge').textContent = TEST ? 'TESTMODUS' : 'EINSATZ';
    $('title').textContent = S.view === 'work' && S.e ? `Tour ${S.e.tourNr} · ${C.deDate(S.e.datum)}`
      : S.view === 'export' ? 'AEP-W2 Fotoexport' : 'Winterdienst Pro';
    toolbar();
  }

  function toolbar() {
    $('backBtn').disabled = S.view === 'home';
    $('undoBtn').disabled = !S.undo.length || !!S.draft;
  }

  function render(scrollTop = false) {
    S.urls.forEach(u => URL.revokeObjectURL(u));
    S.urls = [];
    chrome();
    $('dock').hidden = true;
    document.body.classList.remove('has-dock');
    const views = { home, form, work, tours, tour, backup, help, export: () => FX.render() };
    views[S.view]();
    if (scrollTop) window.scrollTo(0, 0);
  }

  /* ---------- Navigation: Zurück, Startseite, Neu laden ---------- */

  const here = () => ({
    view: S.view, tab: S.view === 'work' ? S.tab : null,
    einsatzId: S.view === 'work' ? S.e?.id : null, formEdit: S.view === 'form' && !!S.formEdit,
    ex: S.view === 'export' ? { ...S.ex } : null,
  });
  const sameScreen = (a, b) => !!a && !!b && a.view === b.view && a.tab === b.tab && a.einsatzId === b.einsatzId
    && a.formEdit === b.formEdit && a.ex?.id === b.ex?.id && a.ex?.i === b.ex?.i;

  /* Verlauf: Die Rückkehr zum vorigen Bildschirm nimmt den Eintrag zurück, statt ihn zu verdoppeln. */
  function track(from, replace) {
    const to = here();
    if (to.view === 'home') { S.stack = []; return; }
    if (sameScreen(S.stack[S.stack.length - 1], to)) S.stack.pop();
    else if (!replace && !sameScreen(from, to)) S.stack.push(from);
    if (S.stack.length > 60) S.stack.shift();
  }

  function go(view, { replace = false } = {}) {
    const from = here();
    if (from.view === 'tour' && view !== 'tour') leaveEditor();
    S.view = view;
    S.draft = null;
    S.formDirty = false;
    track(from, replace);
    closeModal();
    render(true);
  }

  async function show(state, { replace = false } = {}) {
    const from = here();
    if (from.view === 'tour') leaveEditor();
    S.view = state.view;
    S.ex = state.ex;
    S.draft = null;
    try { await FX.load(); }
    catch (err) { alertBar('Fotos konnten nicht geladen werden: ' + err.message); }
    track(from, replace);
    closeModal();
    render(true);
  }
  const openExport = (id = null, i = null) => show({ view: 'export', ex: { id, i } });

  function setTab(t) {
    const from = here();
    S.tab = t;
    S.draft = null;
    track(from);
    render(true);
  }

  const DRAFT_FIELDS = ['datum', 'uhrzeit', 'geraeumt', 'gestreut', 'kontrolliert', 'notiz'];

  function dirty() {
    if (S.view === 'form') return S.formDirty;
    if (S.view === 'tour' && S.tourEdit && $('tName')) {
      readTourFields();
      return JSON.stringify(S.tourEdit) !== S.tourSnap;
    }
    if (S.view === 'work' && S.draft) {
      const old = record(S.draft.buId);
      return DRAFT_FIELDS.some(f => old[f] !== S.draft.rec[f]);
    }
    return false;
  }

  async function mayLeave() {
    if (!dirty()) return true;
    return ask('Ungespeicherte Änderungen', 'Diese Änderungen sind noch nicht gespeichert und gehen sonst verloren.', 'Verwerfen', 'Weiter bearbeiten', 'danger');
  }
  const guarded = fn => async (el, ev) => { if (await mayLeave()) await fn(el, ev); };

  async function back() {
    if (S.view === 'home' || !await mayLeave()) return;
    const p = S.stack.pop() || { view: 'home' };
    if (S.view === 'tour') leaveEditor();
    S.draft = null;
    S.formDirty = false;
    S.formEdit = false;
    S.view = p.view;
    if (p.view === 'work') {
      const e = byId(p.einsatzId);
      if (!e) S.view = 'home';
      else {
        if (S.e?.id !== e.id) S.photos = await S.db.photos(e.id);
        S.e = e;
        S.tab = p.tab || 'arbeit';
      }
    } else if (p.view === 'export') {
      S.ex = p.ex;
      await FX.load();
    } else if (p.view === 'form') {
      S.formEdit = p.formEdit && !!S.e;
    } else if (p.view === 'tour') S.view = 'tours';
    if (S.view === 'home') S.stack = [];
    closeModal();
    render(true);
  }

  async function goHome() {
    if (!await mayLeave()) return;
    S.formEdit = false;
    go('home');
  }

  /* Liest den angezeigten Bildschirm neu aus dem Speicher des Geräts. */
  async function reloadScreen() {
    if (S.busy) return info('Bitte warten', 'Es wird noch gespeichert.');
    if (!await mayLeave()) return;
    const y = window.scrollY;
    await S.queue;
    await loadTours();
    S.einsaetze = await S.db.all('einsaetze');
    S.defaults = await getMeta('defaults') || {};
    S.logo = await getMeta('logo') || '';
    S.settings = await getMeta('settings') || S.settings;
    S.draft = null;
    S.formDirty = false;
    if (S.e) {
      const e = byId(S.e.id);
      if (e) { S.e = e; S.photos = await S.db.photos(e.id); }
      else { S.e = null; if (S.view === 'work') S.view = 'home'; }
    }
    if (S.view === 'tour') {
      leaveEditor();
      const t = S.tours.find(x => x.nr === S.tourEdit.nr);
      S.tourSnap = null;
      if (S.tourEdit.isNew) S.tourEdit = blankTour();
      else if (t) S.tourEdit = clone(t);
      else S.view = 'tours';
    }
    if (S.view === 'export') await FX.load();
    closeModal();
    render();
    window.scrollTo(0, y);
    navigator.serviceWorker?.getRegistration?.().then(r => r?.update()).catch(() => {});
    toast('Neu geladen.');
  }

  async function refresh() {
    if (S.view === 'export') await FX.load();
    render();
  }

  /* ---------- Rückgängig ---------- */
  /* Nur für diese Sitzung. Jede Rücknahme wird im Protokoll festgehalten; nichts wird endgültig gelöscht. */

  const byId = id => S.einsaetze.find(x => x.id === id);
  const buText = (e, buId) => {
    const i = e.stops.findIndex(s => s.id === buId);
    return `Tour ${e.tourNr}, BÜ ${C.pad(i + 1)}, km ${e.stops[i]?.km || '–'}`;
  };

  function pushUndo(label, run, { einsatzId = null, buId = null, kind = 'data', tag = '' } = {}) {
    S.undo.push({ label, run, einsatzId, buId, kind, tag });
    if (S.undo.length > 30) S.undo.shift();
    toolbar();
  }
  function dropUndo(test) {
    S.undo = S.undo.filter(u => !test(u));
    toolbar();
  }
  const leaveEditor = () => dropUndo(u => u.kind === 'editor');

  /* Vor einer Änderung an einem BÜ aufrufen: merkt sich die bisherigen Werte der Felder. */
  function undoRecord(e, buId, fields, label, { tag = '', kind = 'data' } = {}) {
    const top = S.undo[S.undo.length - 1];
    if (tag && top?.tag === tag) return;
    const r = e.records[buId] ||= emptyRecord();
    const old = clone(Object.fromEntries(fields.map(f => [f, r[f] ?? null])));
    const id = e.id;
    const where = buText(e, buId);
    pushUndo(`${label} (${where})`, () => {
      const now = byId(id);
      const rec = now.records[buId] ||= emptyRecord();
      Object.assign(rec, clone(old));
      const text = `${kind === 'aep' ? 'AEP-W2: ' : ''}Rückgängig: ${label}`;
      rec.history.push({ at: Date.now(), text });
      log(now, `${where}: ${text}`);
      persist(now);
    }, { einsatzId: id, buId, kind, tag });
  }

  async function setPhoto(einsatzId, photoId, patch, text) {
    const shownPhoto = S.photos.find(x => x.id === photoId);
    const p = shownPhoto || await S.db.get('photos', photoId);
    if (!p) throw new Error('Foto nicht gefunden');
    await S.db.put('photos', { ...p, ...patch });
    Object.assign(p, patch);
    const e = byId(einsatzId);
    log(e, text);
    persist(e);
  }

  async function undoLast() {
    const u = S.undo[S.undo.length - 1];
    if (!u || S.draft) return;
    if (S.busy) return info('Bitte warten', 'Es wird noch gespeichert.');
    const e = u.einsatzId && byId(u.einsatzId);
    if (u.einsatzId && !e) { S.undo.pop(); return toolbar(); }
    if (e && e.status !== 'aktiv' && u.kind !== 'aep') return info('Einsatz beendet', 'Zum Ändern zuerst unter „Abschluss“ wieder öffnen.');
    if (u.kind === 'stamm' && S.view === 'tour') return info('Tour wird bearbeitet', 'Bitte zuerst die Tourbearbeitung speichern oder verlassen.');
    if (!await ask('Rückgängig machen?', u.label, 'Rückgängig machen')) return;
    S.undo.pop();
    try { await u.run(); }
    catch (err) { return alertBar('Rückgängig nicht möglich: ' + err.message); }
    await refresh();
    toast('Rückgängig gemacht.');
  }

  const blobUrl = b => { const u = URL.createObjectURL(b); S.urls.push(u); return u; };

  /* ---------- Startseite ---------- */

  function home() {
    const active = S.einsaetze.find(x => x.id === S.activeId && x.status === 'aktiv');
    const list = [...S.einsaetze].sort((a, b) => (b.datum + b.createdAt).localeCompare(a.datum + a.createdAt));
    $('view').innerHTML = `
      <section>
        <div class="row">
          <button data-a="mode" data-m="test" class="huge ${TEST ? 'primary' : ''}">Testmodus</button>
          <button data-a="mode" data-m="einsatz" class="huge ${TEST ? '' : 'good'}">Einsatzmodus</button>
        </div>
        <p class="${TEST ? 'note' : 'ok'}">${TEST
        ? '<b>TESTMODUS:</b> nur zum Ausprobieren. Eigener Datenspeicher, PDF und ZIP sind als TEST gekennzeichnet.'
        : '<b>EINSATZMODUS:</b> echte Dokumentation. Nur tatsächliche Zeiten und Leistungen erfassen.'}</p>
      </section>
      ${!S.tours.length ? `<section><h2>Zuerst: Stammdaten laden</h2>
        <p>Datei <b>Winterdienst_Stammdaten.json</b> (empfohlen), ein Tourpaket oder die Excel-Datei auswählen.</p>
        <label class="filebtn primary wide huge">Datei auswählen<input type="file" data-c="import" accept=".json,.xlsx"></label></section>` : ''}
      <section>
        ${active ? `<button class="primary wide huge" data-a="open" data-id="${esc(active.id)}">▶ Einsatz fortsetzen: Tour ${esc(active.tourNr)} · ${C.deDate(active.datum)}</button>` : ''}
        <button class="${active ? '' : 'primary'} wide huge" data-a="new" ${S.tours.length ? '' : 'disabled'}>＋ Neuer Einsatz</button>
        <button class="wide huge" data-a="export">AEP-W2 Fotoexport</button>
        ${FX.aepLink('wide')}
      </section>
      <section><h2>${TEST ? 'Test-Einsätze' : 'Einsatzarchiv'}</h2>
        ${list.length ? list.map(x => {
          const c = C.counts(x);
          return `<button class="item" data-a="open" data-id="${esc(x.id)}"><b>${C.deDate(x.datum)} · Tour ${esc(x.tourNr)} ${esc(x.tourName)}</b><br>
            <small>${c.done}/${c.total} abgeschlossen · ${x.status === 'aktiv' ? 'offen' : 'beendet'} · ${esc(x.auftragsnummer || 'ohne Auftragsnr.')} · ${esc(x.id)}</small></button>`;
        }).join('') : '<p class="muted">Noch keine Einsätze.</p>'}
      </section>
      <section class="stack">
        ${S.tours.length ? '<label class="filebtn">Datei laden / Importieren<input type="file" data-c="import" accept=".json,.xlsx"></label>' : ''}
        <button data-a="view" data-v="tours">Touren &amp; Stammdaten (${S.tours.length})</button>
        <button data-a="view" data-v="backup">Datensicherung</button>
        <button data-a="view" data-v="help">Einstellungen &amp; Hilfe</button>
        ${TEST ? '<button class="danger" data-a="resetTest">Testdaten vollständig zurücksetzen</button>' : ''}
        <small id="offline">Offline-Status wird geprüft …</small>
      </section>
      <p class="muted" style="padding:0 6px">${SAFETY}</p>`;
    offlineStatus();
  }

  async function offlineStatus() {
    let text = 'Offline NICHT verfügbar (Aufruf über HTTPS erforderlich).';
    let ok = false;
    try {
      if ('serviceWorker' in navigator && window.isSecureContext) {
        const names = await caches.keys();
        const name = names.find(n => n === 'wdpro-' + VERSION);
        const n = name ? (await (await caches.open(name)).keys()).length : 0;
        ok = n >= 20 && !!navigator.serviceWorker.controller;
        text = ok ? '✓ Offline bereit – die App startet auch ohne Netz.'
          : 'Offline wird vorbereitet … App einmal mit Netz öffnen, schließen und erneut öffnen.';
      }
    } catch (e) { /* Status bleibt negativ */ }
    const el = $('offline');
    if (el) { el.textContent = text; el.className = ok ? 'ok' : 'note'; }
  }

  async function switchMode(m) {
    if (m === mode) return;
    if (S.busy) return info('Bitte warten', 'Es wird noch gespeichert.');
    if (m === 'einsatz' && !await ask('Einsatzmodus starten?', 'Ab jetzt werden echte Einsatzdaten erfasst. Testdaten bleiben getrennt und erscheinen dort nicht.', 'Einsatzmodus starten', 'Abbrechen', 'good')) return;
    await S.queue;
    localStorage.setItem('wdpro-mode', m);
    S.leaving = true;
    location.reload();
  }

  async function resetTest() {
    if (!TEST) return;
    if (!await ask('Testdaten löschen?', 'Alle Test-Einsätze, Test-Fotos und Test-Unterschriften werden gelöscht. Stammdaten und echte Einsätze bleiben unverändert.', 'Testdaten löschen', 'Abbrechen', 'danger')) return;
    await S.queue;
    await S.db.clear('einsaetze');
    await S.db.clear('photos');
    await S.db.del('meta', 'activeId');
    localStorage.removeItem(JOURNAL);
    S.einsaetze = []; S.e = null; S.activeId = null; S.photos = []; S.undo = []; S.stack = [];
    render(true);
    toast('Testdaten gelöscht.');
  }

  /* ---------- Einsatz anlegen / bearbeiten ---------- */

  const fdlRow = (f = {}) => `<div class="card-row fdl">
    <label>Fahrdienstleiter / Stelle<input class="fName" value="${esc(f.name)}" placeholder="z. B. Fdl …"></label>
    <label>Telefon<input class="fTel" type="tel" value="${esc(f.tel)}"></label>
    <button type="button" data-a="fdlDel">Entfernen</button></div>`;

  const readFdl = () => Array.from(document.querySelectorAll('.fdl'))
    .map(r => ({ name: r.querySelector('.fName').value.trim(), tel: r.querySelector('.fTel').value.trim() }))
    .filter(f => f.name || f.tel);

  function defaultDate() {
    const d = new Date();
    if (d.getHours() >= 18) d.setDate(d.getDate() + 1);
    return C.isoDate(d);
  }

  function form() {
    const edit = S.formEdit ? S.e : null;
    const d = S.defaults;
    const v = edit || {
      datum: defaultDate(), vorarbeiter: localStorage.getItem('wdpro-vorarbeiter') || d.vorarbeiter || '',
      mitarbeiter: '', raeumfirma: '', schicht: d.schicht || 'Frühschicht', beginn: d.beginn || '04:00', ende: d.ende || '12:00',
      leitstelle: d.leitstelle || LEITSTELLE, richtung: 'vor',
      tourNr: S.tours.some(t => t.nr === '517') ? '517' : S.tours[0]?.nr,
    };
    $('view').innerHTML = `<form id="f" autocomplete="off">
      <section><h2>${edit ? 'Einsatzangaben bearbeiten' : 'Neuer Einsatz'}</h2>
        <label>BÜ-Tour<select id="tourNr" ${edit ? 'disabled' : ''}>${edit
        ? `<option value="${esc(v.tourNr)}">Tour ${esc(v.tourNr)} ${esc(v.tourName)}</option>`
        : S.tours.map(t => `<option value="${esc(t.nr)}" ${t.nr === v.tourNr ? 'selected' : ''}>Tour ${esc(t.nr)} · ${esc(t.name)} (${t.stops.length} BÜ)</option>`).join('')}</select></label>
        <label>Name Räumfirma<input id="raeumfirma" value="${esc(v.raeumfirma || '')}"></label>
        <label>Auftragsnummer<input id="auftragsnummer" value="${esc(v.auftragsnummer || '')}"></label>
        <label>Name Vorarbeiter<input id="vorarbeiter" value="${esc(v.vorarbeiter)}" required></label>
        <label>Einsatzdatum<input type="date" id="datum" value="${esc(v.datum)}" required></label>
        <label>Schicht<select id="schicht">${['Frühschicht', 'Tagschicht', 'Spätschicht', 'Nachtschicht'].map(s => `<option ${s === v.schicht ? 'selected' : ''}>${s}</option>`).join('')}</select></label>
        ${edit ? '' : '<label>Richtung<select id="richtung"></select></label>'}
        <details><summary>Weitere Angaben (optional)</summary>
        <label>Weitere Mitarbeiter<input id="mitarbeiter" value="${esc(v.mitarbeiter || '')}"></label>
        <label>AIM Netz<input id="aimNetz" value="${esc(v.aimNetz || '')}"></label>
        <label>Netzbezirk<input id="netzbezirk" value="${esc(v.netzbezirk || '')}"></label>
        <div class="row"><label>Beginn (geplant)<input type="time" id="beginn" value="${esc(v.beginn)}"></label>
        <label>Ende (geplant)<input type="time" id="ende" value="${esc(v.ende)}"></label></div>
        </details>
      </section>
      <section><h2>Fahrdienstleiter</h2>
        <div class="note">Nummern mit dem <b>aktuellen Sicherungsplan</b> abgleichen.</div>
        <div id="fdlList">${(v.fdl || []).map(fdlRow).join('')}</div>
        <button type="button" class="wide" data-a="fdlAdd">＋ Fahrdienstleiter hinzufügen</button>
        <label class="check"><input type="checkbox" id="saveFdl">Für diese Tour in den Stammdaten merken</label>
        <label>Winterdienstleitstelle<input type="tel" id="leitstelle" value="${esc(v.leitstelle)}"></label>
      </section>
      <button class="primary wide huge" type="submit">${edit ? 'Änderungen speichern' : 'Einsatz starten'}</button>
      <button type="button" class="wide" data-a="${edit ? 'backWork' : 'view'}" data-v="home">Abbrechen</button>
    </form>`;
    S.formDirty = false;
    for (const type of ['input', 'change']) $('f').addEventListener(type, () => { S.formDirty = true; });

    let autoNr = '';
    const tourNow = () => S.tours.find(t => t.nr === $('tourNr').value);
    const fillAuftrag = () => {
      const t = tourNow();
      const next = t?.auftraege?.[$('datum').value] || t?.auftragsnummer || '';
      if (!$('auftragsnummer').value || $('auftragsnummer').value === autoNr) $('auftragsnummer').value = next;
      autoNr = next;
    };
    const fillTour = () => {
      const t = tourNow();
      if (!t) return;
      $('raeumfirma').value = t.raeumfirma || d.raeumfirma || localStorage.getItem('wdpro-raeumfirma') || '';
      $('aimNetz').value = t.aimNetz || '';
      $('netzbezirk').value = t.netzbezirk || '';
      $('fdlList').innerHTML = (t.fdl?.length ? t.fdl : [{}]).map(fdlRow).join('');
      const a = C.city(t.stops[0]?.adresse) || 'erster BÜ';
      const b = C.city(t.stops[t.stops.length - 1]?.adresse) || 'letzter BÜ';
      $('richtung').innerHTML = `<option value="vor">Vorwärts: ${esc(a)} → ${esc(b)}</option><option value="rueck">Rückwärts: ${esc(b)} → ${esc(a)}</option>`;
      fillAuftrag();
    };
    if (!edit) {
      fillTour();
      $('tourNr').onchange = fillTour;
      $('datum').onchange = fillAuftrag;
    }
    $('f').onsubmit = ev => { ev.preventDefault(); submitForm(); };
  }

  async function submitForm() {
    const val = id => $(id).value.trim();
    const data = {};
    ['datum', 'auftragsnummer', 'vorarbeiter', 'mitarbeiter', 'raeumfirma', 'aimNetz', 'netzbezirk', 'schicht', 'beginn', 'ende', 'leitstelle']
      .forEach(k => { data[k] = val(k); });
    data.fdl = readFdl();
    const saveFdl = $('saveFdl').checked;
    const tourNr = val('tourNr');
    const richtung = $('richtung')?.value;
    if (!data.datum || !data.vorarbeiter) return info('Angaben fehlen', 'Einsatzdatum und Vorarbeiter sind erforderlich.');
    const missing = [];
    if (!data.raeumfirma) missing.push('Name Räumfirma');
    if (!data.auftragsnummer) missing.push('Auftragsnummer');
    if (!data.fdl.some(f => f.tel)) missing.push('Fahrdienstleiter mit Telefonnummer');
    if (!S.formEdit && missing.length && !await ask('Angaben unvollständig', 'Noch leer:\n• ' + missing.join('\n• ') + '\n\nKann später ergänzt werden.', 'Trotzdem starten', 'Zurück')) return;

    const tourData = S.tours.find(t => t.nr === tourNr);
    if (saveFdl && tourData) {
      tourData.fdl = data.fdl;
      await S.db.put('tours', tourData);
    }
    localStorage.setItem('wdpro-vorarbeiter', data.vorarbeiter);
    if (data.raeumfirma) localStorage.setItem('wdpro-raeumfirma', data.raeumfirma);

    if (S.formEdit) {
      const changed = Object.keys(data).filter(k => JSON.stringify(data[k]) !== JSON.stringify(S.e[k] ?? (k === 'fdl' ? [] : '')));
      if (changed.length) {
        log(S.e, 'Einsatzangaben geändert: ' + changed.map(k => k === 'fdl' ? 'Fahrdienstleiter' : `${k}: „${S.e[k] || ''}“ → „${data[k]}“`).join('; '));
        Object.assign(S.e, data);
        persist();
      }
      S.formEdit = false;
      return go('work');
    }

    const twin = S.einsaetze.find(x => x.tourNr === tourNr && x.datum === data.datum);
    if (twin && !await ask('Einsatz existiert bereits', `Für Tour ${tourNr} am ${C.deDate(data.datum)} gibt es schon einen Einsatz.`, 'Zusätzlichen Einsatz anlegen', 'Vorhandenen öffnen', 'warnbtn')) {
      return openEinsatz(twin.id, { replace: true });
    }
    if (!tourData || !tourData.stops.length) return info('Keine BÜ', 'Diese Tour enthält keine Bahnübergänge.');
    const stops = clone(tourData.stops);
    const e = {
      id: `${TEST ? 'TEST' : 'E'}-${data.datum.replace(/-/g, '')}-${tourNr}-${C.uid('x').slice(2, 8)}`,
      mode, createdAt: new Date().toISOString(), updatedAt: Date.now(), status: 'aktiv',
      tourNr, tourName: tourData.name, sammelstelle: tourData.sammelstelle, ...data, richtung,
      stops, records: {}, currentIndex: richtung === 'rueck' ? stops.length - 1 : 0,
      checks: {}, signature: '', signedAt: null, log: [],
    };
    log(e, 'Einsatz angelegt');
    const { done } = persist(e);
    if (!await done) return;
    navigator.storage?.persist?.().catch(() => {});
    await openEinsatz(e.id, { replace: true });
  }

  async function openEinsatz(id, { replace = false } = {}) {
    const e = S.einsaetze.find(x => x.id === id);
    if (!e) return;
    const from = here();
    let photos;
    try { photos = await S.db.photos(id); }
    catch (err) { photos = []; alertBar('Fotos konnten nicht geladen werden: ' + err.message); }
    S.e = e;
    S.photos = photos;
    S.draft = null;
    S.view = 'work';
    S.tab = 'arbeit';
    S.formDirty = false;
    track(from, replace);
    if (e.status === 'aktiv') {
      S.activeId = id;
      await setMeta('activeId', id).catch(() => {});
    }
    closeModal();
    render(true);
  }

  /* ---------- Arbeitsansicht ---------- */

  function work() {
    const e = S.e;
    const c = C.counts(e);
    const tabs = [['arbeit', 'Arbeit'], ['liste', 'BÜ-Liste'], ['kontakte', 'Kontakte'], ['abschluss', 'Abschluss']];
    $('view').innerHTML = `
      <nav class="tabs">${tabs.map(([k, l]) => `<button data-a="tab" data-t="${k}" class="${S.tab === k ? 'on' : ''}">${l}</button>`).join('')}</nav>
      ${closed() ? '<div class="note"><b>Einsatz beendet.</b> Zum Korrigieren unter „Abschluss“ wieder öffnen.</div>' : ''}
      <div id="progressText"><small><b>${c.done} / ${c.total}</b> abgeschlossen${TEST ? ' · TEST' : ''} · ${e.richtung === 'rueck' ? 'Rückwärts' : 'Vorwärts'}</small>
      <progress max="${c.total}" value="${c.done}"></progress></div>
      <button class="wide exline" data-a="exTourHere">${(t => `📤 Fotos komplett ${t.complete}/${t.total} · mit Lücken ${t.missingBu} · Übertragung offen ${t.pending}`)(C.tourStatus(e, S.photos))}</button>
      <div id="tabBody"></div>`;
    ({ arbeit: tabWork, liste: tabList, kontakte: tabContacts, abschluss: tabFinish })[S.tab]();
  }

  /* Ein laufender Einsatz nutzt den aktuellen Prüfstand der Stammdaten (nur Anzeige, nichts wird
     in den Einsatz geschrieben). Beendete Einsätze behalten ihren Stand. */
  function withGeo(s, e = S.e) {
    if (!s || !e || e.status !== 'aktiv') return s;
    const m = S.tours.find(t => String(t.nr) === String(e.tourNr))?.stops.find(x => C.buKey(x) === C.buKey(s));
    return m ? { ...s, geo: m.geo } : s;
  }
  const planFor = s => G.navPlan(withGeo(s));

  function targetUrl(s) {
    if (!s) return '';
    const plan = planFor(s);
    if (plan.kind === 'alt') return C.navUrl(s, S.settings.navApp);
    return plan.kind === 'navi' ? C.navUrl(plan.ziel, S.settings.navApp) : '';
  }

  const extern = url => url.startsWith('https:') ? 'target="_blank" rel="noopener noreferrer"' : '';

  function navLink(s, cls, label, attrs = '') {
    const url = targetUrl(s);
    if (url) return `<a class="btn ${cls}" href="${esc(url)}" ${extern(url)} ${attrs}>${label}</a>`;
    return `<button class="btn ${cls}" ${attrs || 'disabled'}>${label}</button>`;
  }

  /* Beschriftung der Navigationsknöpfe: gesperrte BÜ nie als Navigation ankündigen. */
  const isLocked = s => !!s && planFor(s).kind === 'gesperrt';
  const ownNavLabel = (s, label) => isLocked(s) ? '⛔ Navigation gesperrt' : label;
  const completeLabel = (next, nextI, prefix = '') => nextI === null ? (prefix ? 'Trotzdem abschließen' : 'BÜ abschließen')
    : isLocked(next) ? (prefix ? 'Trotzdem speichern (ohne Navigation)' : 'Speichern (ohne Navigation)')
      : (prefix ? 'Trotzdem speichern &amp; Navigation' : 'Speichern &amp; Navigation');

  /* Hinweis zum NÄCHSTEN BÜ, bevor „Speichern & Navigation“ die Karten-App öffnet. */
  function nextWarn(next) {
    if (!next) return '';
    const plan = planFor(next);
    if (!plan.warnungen.length) return '';
    const head = plan.kind === 'gesperrt' ? 'Navigation gesperrt – ' : '';
    return `<div class="note nextwarn"><b>Nächster BÜ (km ${esc(next.km)}):</b> ${head}${plan.warnungen.map(esc).join(' ')}</div>`;
  }

  function altLink(s, cls) {
    const alt = planFor(s).alternative;
    if (!alt) return '';
    const url = C.navUrl(alt, S.settings.navApp);
    const where = alt.walkM >= 30 ? `ca. ${alt.walkM} m vor dem BÜ` : `ca. ${alt.dist} m neben dem BÜ`;
    return url ? `<a class="btn ${cls}" data-alt href="${esc(url)}" ${extern(url)}>➤ Alternative Zufahrt (${where})</a>
      <small>${alt.status === 'vorort' ? '✓ Zufahrt vor Ort bestätigt.' : 'Zufahrt am Schreibtisch geprüft (Karte/Luftbild), <b>nicht vor Ort bestätigt</b>. Haltemöglichkeit nicht geprüft.'}</small>` : '';
  }

  const coord = p => `${p.lat.toFixed(6)}, ${p.lon.toFixed(6)}`;

  function geoInfo(s) {
    const plan = planFor(s);
    const g = plan.geo;
    if (!g) return '';
    const out = [];
    if (plan.kind === 'gesperrt') out.push(`<div class="err">⛔ Navigation gesperrt. ${plan.warnungen.map(esc).join(' ')}</div>`);
    else if (plan.warnungen.length) out.push(`<div class="err">${plan.warnungen.map(w => '⚠ ' + esc(w)).join('<br>')}</div>`);
    if (plan.hinweise.length) out.push(`<div class="note">${plan.hinweise.map(esc).join('<br>')}</div>`);
    out.push(g.bue ? `<div class="bue">BÜ-Standort: <b>${coord(g.bue)}</b><br><small>${g.bue.status === 'bestaetigt' ? '✓ bestätigt' : '<b>unbestätigt</b>'}${g.bue.source ? ' · ' + esc(g.bue.source) : ''}</small></div>`
      : '<div class="bue">BÜ-Standort: <b>nicht bekannt</b></div>');
    return out.join('');
  }

  /* Navigationsblock eines BÜ: Hauptziel, ggf. Alternative, Klarstellung. */
  function navBlock(s) {
    const plan = planFor(s);
    const main = navLink(s, 'primary wide huge', ownNavLabel(s, '➤ Navigation starten'));
    const note = plan.kind === 'navi'
      ? `<small>${plan.zielIstBue ? 'Navigationsziel ist der BÜ-Standort.' : 'Navigationsziel ist die Zufahrt.'} Die Navigation ist <b>keine Zufahrtserlaubnis</b>.</small>`
      : plan.kind === 'gesperrt' ? ''
        : `<small>${s.lat != null ? 'Koordinaten aus den Stammdaten.' : 'Adresse ist kein bestätigter BÜ-GPS-Punkt.'} Vor Ort abgleichen.</small>`;
    return `${geoInfo(s)}${main}${note}${altLink(s, 'wide')}`;
  }

  /* Prüft nur und zeigt an: Fotos bleiben unverändert, nichts wird gesperrt. */
  function gpsSummary(kind, s) {
    const g = withGeo(s);
    if (!g.geo) return '';
    const live = photosOf(s.id, kind);
    if (!live.length) return '';
    const results = live.map(p => G.photoCheck(p.gps, g));
    const far = results.filter(r => r.state === 'weit');
    if (far.length) return `<div class="err">⚠ ${live.length === 1 ? 'Das Foto ist' : `${far.length} von ${live.length} Fotos ${far.length === 1 ? 'ist' : 'sind'}`} weit vom BÜ entfernt (bis ${Math.max(...far.map(r => r.dist))} m). Richtiger BÜ gewählt?</div>`;
    if (results.every(r => r.state === 'ok')) return `<div class="ok">GPS-Prüfung: ${live.length === 1 ? 'Foto passt' : `alle ${live.length} Fotos passen`} zum BÜ.</div>`;
    const first = results.find(r => r.state !== 'ok');
    return `<div class="note">GPS-Prüfung: ${esc(first.text)}</div>`;
  }

  function photoBlock(kind, s, locked) {
    const items = photosOf(s.id, kind, true);
    const live = items.filter(p => !p.removedAt);
    const checked = withGeo(s);
    const flag = p => !p.removedAt && checked.geo && G.photoCheck(p.gps, checked).state === 'weit' ? '⚠ ' : '';
    return `<div class="cat ${live.length ? '' : 'missing'}"><h3 style="margin-top:0">${kind}-Fotos (${live.length})</h3>
      <div class="photos">${items.map(p => `<button data-a="photo" data-id="${esc(p.id)}" class="${p.removedAt ? 'removed' : ''}">
        <img alt="${kind}" src="${blobUrl(p.blob)}"><span>${flag(p)}${p.removedAt ? 'entfernt' : p.takenAt ? C.hhmm(new Date(p.takenAt)) : '–'}</span></button>`).join('')}</div>
      <div id="gps-${kind}">${gpsSummary(kind, s)}</div>
      <div class="row"><button class="primary" data-a="camera" data-k="${kind}" ${locked ? 'disabled' : ''}>📷 Kamera</button>
      <button data-a="library" data-k="${kind}" ${locked ? 'disabled' : ''}>Auswählen</button></div></div>`;
  }

  function tabWork() {
    const e = S.e;
    const s = stop();
    const r = shown();
    const saved = record(s.id);
    const correcting = !!S.draft;
    const readOnly = closed() || (saved.done && !correcting);
    const nextI = C.nextOpenIndex(e, e.currentIndex);
    const dis = readOnly ? 'disabled' : '';
    const check = (f, label) => `<label class="check ${r[f] ? 'on' : ''}"><input type="checkbox" data-c="act" data-f="${f}" ${r[f] ? 'checked' : ''} ${dis}>${label}</label>`;
    const anyPhoto = photosOf(s.id).length;

    $('tabBody').innerHTML = `
      <section>
        <div class="kmline">BÜ ${e.currentIndex + 1} von ${e.stops.length} · Strecke ${esc(s.strecke || '–')} · km ${esc(s.km || '–')}${s.bez ? ' · ' + esc(s.bez) : ''}</div>
        <div class="address">${esc(s.adresse || s.koordText || 'Keine Adresse hinterlegt')}</div>
        ${saved.done ? `<div class="ok">✓ Abgeschlossen · ${C.deDate(saved.datum || e.datum)} ${esc(saved.uhrzeit)}</div>` : ''}
        ${correcting ? '<div class="note"><b>Korrektur läuft.</b> Erst „Korrektur speichern“ übernimmt die Änderungen.</div>' : ''}
        ${navBlock(s)}
      </section>
      <section>
        <button class="primary wide huge" data-a="arrive" ${dis}>Jetzt angekommen</button>
        <div class="row"><label>Datum<input type="date" id="rDatum" data-c="when" value="${esc(r.datum || (r.uhrzeit ? e.datum : ''))}" ${dis}></label>
        <label>Ankunftszeit<input type="time" id="rZeit" data-c="when" value="${esc(r.uhrzeit)}" ${dis}></label></div>
        ${!closed() && navigator.geolocation && !localStorage.getItem('wdpro-gps') ? `<div class="note">GPS-Koordinaten in die Fotobeschriftung aufnehmen? (einmalige Auswahl)
          <div class="row"><button data-a="gpsOn">Standort freigeben</button><button data-a="gpsOff">Ohne GPS</button></div></div>` : ''}
        ${photoBlock('Vorher', s, closed())}
        <div class="note">Winterdienst nur nach den geltenden Sicherheitsvorgaben. ${SAFETY} Nur an sicherem Standort fotografieren.</div>
        ${photoBlock('Nachher', s, closed())}
        <h3>Tätigkeit</h3>
        ${check('geraeumt', 'Geräumt')}${check('gestreut', 'Gestreut')}${check('kontrolliert', 'Nur kontrolliert (keine Maßnahme)')}
        <label>Notiz (optional)<textarea id="rNotiz" data-c="note" rows="2" ${dis}>${esc(r.notiz)}</textarea></label>
        <label class="check ${saved.aep ? 'on' : ''}"><input type="checkbox" data-c="aep" ${saved.aep ? 'checked' : ''} ${closed() ? 'disabled' : ''}>Fotos in AEP-W2 übermittelt</label>
        <small>Nur ankreuzen, wenn wirklich übermittelt. Die App überträgt nichts an DB-Systeme.${saved.aepAt ? ' Bestätigt: ' + C.deDateTime(saved.aepAt) : ''}</small>
        ${C.buStatus(saved, photosOf(s.id, null, true)).changed ? '<div class="note">Fotos wurden nach der Bestätigung geändert – Übertragung erneut prüfen.</div>' : ''}
        <button class="primary wide huge" data-a="exHere">AEP-W2 Fotoexport – dieser BÜ</button>
        ${anyPhoto ? '<button class="wide" data-a="sharePhotos">Originalfotos dieses BÜ teilen / sichern</button>' : ''}
        ${correcting ? '' : '<button class="wide" data-a="save">Speichern</button>'}
        ${correcting ? `<button class="good wide huge" data-a="saveCorrection">Korrektur speichern</button>
          <button class="wide" data-a="cancelCorrection">Abbrechen</button>
          ${saved.done ? '<button class="danger wide" data-a="reopenStop">Als offen markieren</button>' : ''}`
        : saved.done ? `<button class="warnbtn wide huge" data-a="correct" ${closed() ? 'disabled' : ''}>Korrigieren</button>`
          : closed() ? '' : nextWarn(e.stops[nextI]) + navLink(e.stops[nextI], 'good wide huge', completeLabel(e.stops[nextI], nextI), 'data-a="complete"')}
        <div class="row"><button data-a="step" data-d="-1">‹ Vorheriger BÜ</button><button data-a="step" data-d="1">Weiter ohne Abschluss ›</button></div>
        ${saved.history.length ? `<details><summary>Änderungsverlauf (${saved.history.length})</summary>${saved.history.map(h =>
          `<p><small><b>${C.deDateTime(h.at)}</b> · ${esc(h.text)}</small></p>`).join('')}</details>` : ''}
      </section>`;

    if (!correcting && !closed()) {
      $('dock').innerHTML = `<div class="inner"><div class="where">${planFor(s).warnungen.length || (!saved.done && nextI !== null && planFor(e.stops[nextI]).warnungen.length) ? '⚠ ' : ''}${TEST ? 'TEST · ' : ''}BÜ ${e.currentIndex + 1} · km ${esc(s.km)} · ${esc(s.adresse || s.koordText)}</div>
        <div class="row">${navLink(s, '', ownNavLabel(s, 'Navigation'))}
        ${saved.done
          ? (nextI === null ? '<button class="btn good" data-a="tab" data-t="abschluss">Zum Abschluss</button>' : '<button class="btn good" data-a="nextOpen">Nächster offener BÜ</button>')
          : navLink(e.stops[nextI], 'good', completeLabel(e.stops[nextI], nextI), 'data-a="complete"')}</div></div>`;
      $('dock').hidden = false;
      document.body.classList.add('has-dock');
    }
  }

  function tabList() {
    const e = S.e;
    $('tabBody').innerHTML = `<section>${e.stops.map((s, i) => {
      const r = e.records[s.id] || {};
      const v = photosOf(s.id, 'Vorher').length, n = photosOf(s.id, 'Nachher').length;
      const what = [r.geraeumt && 'geräumt', r.gestreut && 'gestreut', r.kontrolliert && 'kontrolliert'].filter(Boolean).join(', ');
      return `<button class="item ${i === e.currentIndex ? 'current' : ''} ${r.done ? 'done' : ''}" data-a="jump" data-i="${i}">
        <b>${i + 1}. km ${esc(s.km)}</b> · ${r.done ? `✓ ${esc(r.uhrzeit)} ${what}` : 'offen'}<br>${esc(s.adresse || s.koordText)}<br>
        <small>Fotos: ${v} vorher / ${n} nachher${(st => st.transferred ? ' · AEP-W2 ✓' : st.changed ? ' · AEP-W2 prüfen' : '')(C.buStatus(r, photosOf(s.id, null, true)))}${G.statusLabel(withGeo(s)) ? '<br>' + G.statusLabel(withGeo(s)) : ''}</small></button>`;
    }).join('')}</section>`;
  }

  const telButton = (name, num) => C.telHref(num)
    ? `<a class="btn tel wide" href="${esc(C.telHref(num))}"><span>${esc(name)}</span><b>${esc(num)}</b></a>`
    : `<div class="card-row">${esc(name)}: keine Nummer</div>`;

  const checkList = ids => ids.map(i => `<label class="check ${S.e.checks[i] ? 'on' : ''}"><input type="checkbox" data-c="check" data-i="${i}" ${S.e.checks[i] ? 'checked' : ''} ${closed() ? 'disabled' : ''}>${CHECKS[i]}</label>`).join('');

  function tabContacts() {
    const e = S.e;
    $('tabBody').innerHTML = `<section><h2>Fahrdienstleiter &amp; Leitstelle</h2>
      ${e.fdl.length ? e.fdl.map(f => telButton(f.name || 'Fahrdienstleiter', f.tel)).join('') : '<div class="note">Kein Fahrdienstleiter eingetragen – unter „Abschluss → Einsatzangaben bearbeiten“ ergänzen.</div>'}
      ${C.telHref(e.leitstelle) && C.telHref(e.leitstelle) !== C.telHref(LEITSTELLE) ? telButton('Winterdienstleitstelle (eingetragen)', e.leitstelle) : ''}
      ${telButton('Winterdienstleitstelle', LEITSTELLE)}
      <div class="note">Zuständigen Fdl und Sicherungsmaßnahmen laut aktuellem Sicherungsplan bestätigen. Keine Arbeitsfreigabe durch diese App.</div></section>
      <section><h2>Vor dem Einsatz</h2>${checkList([0, 1, 2, 3, 4])}</section>
      <section><h2>Einsatzdaten</h2><p>${[
        ['Einsatz-ID', e.id], ['Datum', C.deDate(e.datum)], ['Auftragsnummer', e.auftragsnummer], ['Schicht', `${e.schicht} ${e.beginn}–${e.ende}`],
        ['Vorarbeiter', e.vorarbeiter], ['Mitarbeiter', e.mitarbeiter], ['Räumfirma', e.raeumfirma], ['AIM Netz', e.aimNetz],
        ['Netzbezirk', e.netzbezirk], ['Tour', `${e.tourNr} ${e.tourName}`],
      ].filter(([k, v]) => v || !['AIM Netz', 'Netzbezirk', 'Mitarbeiter'].includes(k)).map(([k, v]) => `<b>${k}:</b> ${esc(v || '–')}`).join('<br>')}</p></section>`;
  }

  function tabFinish() {
    const e = S.e;
    const open = e.stops.map((s, i) => ({ s, i })).filter(x => !e.records[x.s.id]?.done);
    const noPhoto = e.stops.map((s, i) => ({ s, i, m: ['Vorher', 'Nachher'].filter(k => !photosOf(s.id, k).length) }))
      .filter(x => e.records[x.s.id]?.done && x.m.length);
    const noAep = e.stops.filter(s => e.records[s.id]?.done && !e.records[s.id].aep).length;
    const changedAfterSign = e.signature && Object.values(e.records).some(r =>
      (r.doneAt || 0) > e.signedAt || (r.history || []).some(h => h.at > e.signedAt && !h.text.startsWith('AEP')));
    const jump = x => `<button class="item" data-a="jump" data-i="${x.i}">${x.i + 1}. km ${esc(x.s.km)} · ${esc(x.s.adresse || x.s.koordText)}${x.m ? ` · <b>fehlt: ${x.m.join(', ')}</b>` : ''}</button>`;
    $('tabBody').innerHTML = `
      <section><h2>Prüfung</h2>
        ${open.length ? `<details><summary>⚠ ${open.length} BÜ noch offen</summary>${open.map(jump).join('')}</details>` : '<div class="ok">Alle BÜ abgeschlossen.</div>'}
        ${noPhoto.length ? `<details><summary>⚠ Fotos fehlen bei ${noPhoto.length} abgeschlossenen BÜ</summary>${noPhoto.map(jump).join('')}</details>` : ''}
        ${noAep ? `<div class="note">${noAep} abgeschlossene BÜ ohne bestätigte AEP-W2-Übermittlung.</div>` : ''}
        ${checkList([5, 6])}
      </section>
      <section><h2>Unterschrift</h2>
        ${changedAfterSign ? '<div class="note">Daten wurden nach der Unterschrift geändert – bitte prüfen und ggf. neu unterschreiben.</div>' : ''}
        <canvas id="sig" width="600" height="180"></canvas>
        <small id="sigState">${e.signature ? 'Unterschrift gespeichert ' + C.deDateTime(e.signedAt) : 'Mit dem Finger unterschreiben.'}</small>
        <button class="wide" data-a="sigClear" ${closed() ? 'disabled' : ''}>Unterschrift löschen</button>
      </section>
      <section><h2>Nachweise</h2>
        <button class="primary wide huge" data-a="pdf">Arbeitsnachweis (A4-PDF)</button>
        <button class="primary wide huge" data-a="photoPdf">Fotodokumentation (PDF)</button>
        <button class="wide huge" data-a="zip">Fotos &amp; Protokoll als ZIP</button>
        <button class="primary wide huge" data-a="exTourHere">AEP-W2 Fotoexport (einzelne JPEGs)</button>
        ${FX.aepLink()}
        <small>${S.photos.filter(p => !p.removedAt).length} Fotos nur auf diesem Gerät. Nach der Schicht ZIP exportieren und in „Dateien“ sichern.${e.zipExportedAt ? ' Letzter ZIP-Export: ' + C.deDateTime(e.zipExportedAt) : ''}</small>
        <p><small>Die Liste ist bei Verfügbarkeit der AEP-W2 über diese zu erfassen/übermitteln.</small></p>
      </section>
      <section class="stack">
        <button data-a="editEinsatz" ${closed() ? 'disabled' : ''}>Einsatzangaben bearbeiten</button>
        ${closed() ? '<button class="warnbtn" data-a="reopen">Einsatz wieder öffnen</button>' : '<button class="good huge" data-a="finish">Einsatz beenden</button>'}
        ${e.log.length ? `<details><summary>Protokoll (${e.log.length})</summary>${[...e.log].reverse().map(h => `<p><small><b>${C.deDateTime(h.at)}</b> · ${esc(h.text)}</small></p>`).join('')}</details>` : ''}
      </section>`;
    signaturePad();
  }

  function signaturePad() {
    const c = $('sig');
    const g = c.getContext('2d');
    if (S.e.signature) {
      const im = new Image();
      im.onload = () => g.drawImage(im, 0, 0);
      im.src = S.e.signature;
    }
    if (closed()) return;
    let drawing = false, moved = false;
    const pos = ev => {
      const b = c.getBoundingClientRect();
      return [(ev.clientX - b.left) * c.width / b.width, (ev.clientY - b.top) * c.height / b.height];
    };
    c.onpointerdown = ev => {
      ev.preventDefault();
      drawing = true;
      moved = false;
      c.setPointerCapture(ev.pointerId);
      g.lineWidth = 3.5; g.lineCap = 'round'; g.lineJoin = 'round'; g.strokeStyle = '#0b1f4d';
      g.beginPath();
      g.moveTo(...pos(ev));
    };
    c.onpointermove = ev => {
      if (!drawing) return;
      ev.preventDefault();
      g.lineTo(...pos(ev));
      g.stroke();
      moved = true;
    };
    c.onpointerup = c.onpointercancel = () => {
      if (!drawing) return;
      drawing = false;
      if (!moved) return;
      /* Nach der Unterschrift nimmt „Rückgängig“ keine früheren Änderungen mehr zurück. */
      dropUndo(u => u.einsatzId === S.e.id && u.kind !== 'aep');
      S.e.signature = c.toDataURL('image/png');
      S.e.signedAt = Date.now();
      persist();
      $('sigState').textContent = 'Unterschrift gespeichert ' + C.deDateTime(S.e.signedAt);
    };
  }

  /* ---------- Aktionen am BÜ ---------- */

  function changed() { if (!S.draft) persist(); }

  async function arrive() {
    const r = shown();
    if (r.uhrzeit && !await ask('Uhrzeit ersetzen?', `Vorhandene Zeit ${r.uhrzeit} durch die aktuelle Uhrzeit ersetzen?`, 'Ersetzen')) return;
    const now = new Date();
    const diff = Math.abs(new Date(C.isoDate(now)) - new Date(S.e.datum)) / 864e5;
    if (!TEST && diff > 1 && !await ask('Datum prüfen', `Der Einsatz ist für den ${C.deDate(S.e.datum)} angelegt, heute ist der ${C.deDate(C.isoDate(now))}. Richtiger Einsatz?`, 'Ja, Zeit erfassen')) return;
    const old = r.uhrzeit;
    if (!S.draft) undoRecord(S.e, stop().id, ['uhrzeit', 'datum', 'angekommenAt'], 'Ankunftszeit erfasst');
    r.uhrzeit = C.hhmm(now);
    r.datum = C.isoDate(now);
    r.angekommenAt = now.getTime();
    if (!S.draft) log(S.e, `Ankunft BÜ km ${stop().km}: ${r.uhrzeit}${old ? ' (vorher ' + old + ')' : ''}`);
    changed();
    render();
  }

  let completing = false;
  /* Läuft synchron im Klick, damit iOS die Navigation nicht blockiert. */
  function complete(ev, confirmed) {
    const e = S.e;
    const i = confirmed ? confirmed.index : e.currentIndex;
    if (completing || i !== e.currentIndex || closed()) return ev.preventDefault();
    const s = e.stops[i];
    const r = record(s.id);
    if (S.busy) { ev.preventDefault(); return info('Bitte warten', 'Ein Foto wird noch gespeichert.'); }
    if (!confirmed) {
      r.uhrzeit = $('rZeit').value;
      r.datum = $('rDatum').value || (r.uhrzeit ? e.datum : '');
      r.notiz = $('rNotiz').value;
    }
    const missing = C.validateRecord(r);
    if (missing.length) { ev.preventDefault(); persist(); return info('Noch nicht vollständig', 'Bitte erfassen: ' + missing.join(' und ') + '.'); }
    const nextI = C.nextOpenIndex(e, i);
    const noPhoto = ['Vorher', 'Nachher'].filter(k => !photosOf(s.id, k).length);
    if (!confirmed && !r.aep) {
      ev.preventDefault();
      persist();
      const text = noPhoto.length ? `Foto fehlt: ${noPhoto.join(' und ')}.` : 'Fotos sind lokal gespeichert, die AEP-W2-Übermittlung ist noch nicht bestätigt.';
      const box = openModal(`<h2>${noPhoto.length ? '⚠ Foto fehlt' : 'AEP-W2 offen'}</h2><p>${text}</p>
        ${nextWarn(e.stops[nextI])}${navLink(e.stops[nextI], 'good wide huge', completeLabel(e.stops[nextI], nextI, 'trotzdem'), 'id="mGo"')}
        <button class="wide" id="mNo">Abbrechen</button>`, '#mNo');
      box.querySelector('#mGo').onclick = event => complete(event, { index: i });
      box.querySelector('#mNo').onclick = closeModal;
      return;
    }
    completing = true;
    const einsatzId = e.id, buId = s.id, where = buText(e, s.id);
    pushUndo(`BÜ abgeschlossen (${where})`, () => {
      const now = byId(einsatzId);
      const rec = now.records[buId];
      rec.done = false;
      rec.doneAt = null;
      now.currentIndex = i;
      rec.history.push({ at: Date.now(), text: 'Rückgängig: Abschluss zurückgenommen' });
      log(now, `${where}: Rückgängig: Abschluss zurückgenommen`);
      persist(now);
    }, { einsatzId, buId });
    r.done = true;
    r.doneAt = Date.now();
    log(e, `BÜ km ${s.km} abgeschlossen (${r.uhrzeit})${noPhoto.length ? ' – ohne Foto: ' + noPhoto.join(', ') : ''}`);
    if (nextI !== null) e.currentIndex = nextI;
    const { journalOk, done } = persist();
    /* Ohne Journal keine Navigation, bevor sicher gespeichert ist. */
    if (!journalOk) ev.preventDefault();
    /* Kurz warten: der Link darf während des Klicks nicht ersetzt werden.
       Nicht auf die Datenbank warten – Fehler meldet persist() selbst, das Journal ist schon geschrieben. */
    setTimeout(() => {
      completing = false;
      closeModal();
      if (nextI === null) S.tab = 'abschluss';
      render(true);
      if (nextI === null) {
        const c = C.counts(e);
        info('Ende der Reihenfolge', c.open ? `Noch ${c.open} BÜ offen – bitte prüfen.` : 'Alle BÜ sind abgeschlossen. Jetzt unterschreiben, PDF und ZIP erstellen.');
      } else if (isLocked(e.stops[nextI])) {
        info('Navigation gesperrt', planFor(e.stops[nextI]).warnungen.join(' '));
      } else if (!journalOk) {
        done.then(ok => ok && toast('Gespeichert. Bitte „Navigation starten“ antippen.'));
      }
    }, 150);
  }

  function reason(title) {
    return new Promise(resolve => {
      const box = openModal(`<h2>${esc(title)}</h2><label>Grund der Korrektur<textarea id="mText" rows="3"></textarea></label>
        <button class="primary wide huge" id="mOk">Speichern</button><button class="wide" id="mNo">Abbrechen</button>`, '#mNo');
      box.querySelector('#mOk').onclick = () => {
        const t = box.querySelector('#mText').value.trim();
        if (!t) return box.querySelector('#mText').focus();
        closeModal();
        resolve(t);
      };
      box.querySelector('#mNo').onclick = () => { closeModal(); resolve(null); };
    });
  }

  async function saveCorrection() {
    const s = stop();
    const old = record(s.id);
    const neu = S.draft.rec;
    const labels = { datum: 'Datum', uhrzeit: 'Uhrzeit', geraeumt: 'Geräumt', gestreut: 'Gestreut', kontrolliert: 'Kontrolliert', notiz: 'Notiz' };
    const show = v => v === true ? 'ja' : v === false ? 'nein' : v || '–';
    const diff = Object.keys(labels).filter(f => old[f] !== neu[f]).map(f => `${labels[f]}: ${show(old[f])} → ${show(neu[f])}`);
    if (!diff.length) { S.draft = null; return render(); }
    const missing = C.validateRecord(neu);
    if (missing.length) return info('Noch nicht vollständig', 'Bitte erfassen: ' + missing.join(' und ') + '.');
    const why = await reason('Korrektur speichern');
    if (!why) return;
    Object.keys(labels).forEach(f => { old[f] = neu[f]; });
    old.angekommenAt = neu.angekommenAt;
    const text = `Korrektur (${why}): ${diff.join('; ')}`;
    old.history.push({ at: Date.now(), text });
    log(S.e, `BÜ km ${s.km} – ${text}`);
    S.draft = null;
    /* Eine begründete Korrektur wird nicht still zurückgenommen. */
    dropUndo(u => u.einsatzId === S.e.id && u.buId === s.id && u.kind === 'data');
    persist();
    render();
    toast('Korrektur gespeichert.');
  }

  async function reopenStop() {
    const s = stop();
    const why = await reason('BÜ als offen markieren');
    if (!why) return;
    const r = record(s.id);
    r.done = false;
    r.history.push({ at: Date.now(), text: 'Wieder geöffnet: ' + why });
    log(S.e, `BÜ km ${s.km} wieder geöffnet: ${why}`);
    S.draft = null;
    dropUndo(u => u.einsatzId === S.e.id && u.buId === s.id && u.kind === 'data');
    persist();
    render();
  }

  function setStop(i) {
    if (i < 0 || i >= S.e.stops.length) return toast('Ende der Liste.');
    S.draft = null;
    S.e.currentIndex = i;
    S.tab = 'arbeit';
    persist();
    render(true);
  }

  /* ---------- Fotos ---------- */

  function pickPhoto(kind, camera, einsatz = S.e, bu = stop()) {
    S.photoCtx = { einsatzId: einsatz.id, buId: bu.id, kind, camera };
    const input = $(camera ? 'cameraInput' : 'libraryInput');
    input.value = '';
    S.picking = true;
    input.click();
  }

  const EXT = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/heic': 'heic', 'image/heif': 'heif', 'image/webp': 'webp' };

  function nameFor(p, e) {
    const s = e.stops.find(x => x.id === p.buId);
    return C.photoName({ test: TEST, datum: e.datum, tourNr: e.tourNr, km: s?.km, kind: p.kind, seq: p.seq, ext: p.ext });
  }
  const nextSeq = (buId, kind) => Math.max(0, ...photosOf(buId, kind, true).map(p => p.seq)) + 1;

  async function sha(buffer) {
    if (!window.crypto?.subtle) return '';
    const h = await crypto.subtle.digest('SHA-256', buffer);
    return Array.from(new Uint8Array(h), x => x.toString(16).padStart(2, '0')).join('');
  }

  /* Passt das Foto zu diesem BÜ? Nur Hinweise – gespeichert bleibt es in jedem Fall. */
  function photoWarnings(e, p, all = S.photos) {
    const i = e.stops.findIndex(s => s.id === p.buId);
    if (i < 0) return [];
    const stops = e.stops.map(s => withGeo(s, e));
    const out = [];
    const check = G.photoCheck(p.gps, G.refStop(stops[i]));
    if (check.state === 'weit') out.push('GPS: ' + check.text);
    const best = G.nearestStop(p.gps, stops);
    if (best && best.index !== i && best.dist <= G.FAR_M && !(p.gps.acc > G.ACC_MAX_M) && ['weit', 'ohneBue'].includes(check.state)) {
      out.push(`Der Standort passt eher zu BÜ ${C.pad(best.index + 1)} (km ${stops[best.index].km}, ${best.dist} m).`);
    }
    if (p.takenAt && !/Dateizeitstempel|unbekannt/.test(p.takenSource || '')) {
      const day = C.isoDate(new Date(p.takenAt));
      if (Math.abs(new Date(day) - new Date(e.datum)) / 864e5 > 1) out.push(`Aufnahmedatum ${C.deDate(day)} passt nicht zum Einsatzdatum ${C.deDate(e.datum)}.`);
    }
    if (p.hash) {
      const twin = all.find(x => x.id !== p.id && !x.removedAt && x.hash === p.hash && (x.einsatzId !== p.einsatzId || x.buId !== p.buId));
      const other = twin && byId(twin.einsatzId);
      if (other) out.push(`Dieselbe Bilddatei ist auch gespeichert bei: ${buText(other, twin.buId)} (${C.deDate(other.datum)}).`);
    }
    return out;
  }

  /* Nach dem Speichern einer ausgewählten oder aufgenommenen Datei auf Verwechslungen prüfen. */
  async function checkAdded(e, added) {
    const all = await S.db.all('photos');
    const sizes = new Set(added.map(p => p.size));
    for (const x of all) {
      if (!x.hash && sizes.has(x.size)) x.hash = await sha(await x.blob.arrayBuffer());
    }
    const flagged = added.map(p => ({ p, w: photoWarnings(e, p, all) })).filter(x => x.w.length);
    if (!flagged.length) return;
    const s = e.stops.find(x => x.id === added[0].buId);
    const text = flagged.map(x => x.w.join('\n')).join('\n');
    if (await ask('⚠ Richtiger Bahnübergang?', `Gespeichert bei ${buText(e, s.id)}.\n\n${text}`, 'Foto behalten', 'Foto nicht verwenden', 'warnbtn')) return;
    for (const { p } of flagged) await setPhoto(e.id, p.id, { removedAt: Date.now() }, 'Foto entfernt (Warnung zum Bahnübergang): ' + p.name);
    await refresh();
    toast('Foto aus der Dokumentation genommen. Es bleibt gespeichert.');
  }

  async function addPhotos(files) {
    const ctx = S.photoCtx;
    if (!ctx || !files.length) return;
    const e = S.einsaetze.find(x => x.id === ctx.einsatzId);
    if (!e) return;
    S.busy++;
    const wait = alertBar('Foto wird gespeichert …', 'note');
    const added = [];
    try {
      for (const f of files) {
        const buffer = await f.arrayBuffer();
        if (!buffer.byteLength) throw new Error('Leere Datei');
        const type = f.type || 'image/jpeg';
        const exif = C.exifDate(buffer);
        /* Als Kameraaufnahme zählt nur eine gerade entstandene Datei
           (am Rechner öffnet „Kamera“ eine Dateiauswahl). */
        const recent = t => Math.abs(Date.now() - t) < 15 * 60000;
        const fresh = ctx.camera && (exif ? recent(exif) : !f.lastModified || recent(f.lastModified));
        const p = {
          id: C.uid('foto'), einsatzId: ctx.einsatzId, buId: ctx.buId, kind: ctx.kind,
          type, ext: EXT[type] || (f.name.split('.').pop() || 'jpg').replace(/\W/g, '').toLowerCase(),
          size: buffer.byteLength, blob: new Blob([buffer], { type }), hash: await sha(buffer),
          takenAt: exif || (fresh ? Date.now() : f.lastModified || null),
          takenSource: exif ? 'Aufnahmezeit laut Foto (EXIF)' : fresh ? 'Zeitpunkt der Kameraaufnahme in der App' : f.lastModified ? 'Dateizeitstempel (nicht gesichert)' : 'unbekannt',
          addedAt: Date.now(), origin: fresh ? 'Kamera' : 'Auswahl', removedAt: null, gps: null,
        };
        const found = C.exifGps(buffer);
        if (found) p.gps = { ...found, source: 'Foto' };
        const same = S.e && S.e.id === ctx.einsatzId;
        const existing = same ? S.photos : await S.db.photos(ctx.einsatzId);
        p.seq = Math.max(0, ...existing.filter(x => x.buId === p.buId && x.kind === p.kind).map(x => x.seq)) + 1;
        p.name = nameFor(p, e);
        await S.db.put('photos', p);
        if (same) S.photos.push(p);
        added.push(p);
        if (fresh && !p.gps) locate(p.id);
        /* Beschriftetes JPEG gleich im Hintergrund erzeugen. */
        FotoDoc.cached(e, p).catch(err => console.warn('JPEG noch nicht erzeugt', err));
      }
      toast(added.length === 1 ? `${ctx.kind}-Foto gespeichert.` : `${added.length} Fotos gespeichert.`);
    } catch (err) {
      console.error(err);
      alertBar(`Foto NICHT gespeichert (${added.length} von ${files.length} gespeichert). Bitte mit der Kamera-App fotografieren und erneut versuchen. ${err?.message || ''}`);
    } finally {
      S.busy--;
      wait.remove();
    }
    if (!added.length) return;
    const where = buText(e, ctx.buId);
    const rec = e.records[ctx.buId];
    if (rec?.done) {
      const text = `${ctx.kind}-Foto nach Abschluss hinzugefügt (${added.length})`;
      rec.history.push({ at: Date.now(), text });
      log(e, `${where}: ${text}`);
      persist(e);
    }
    const ids = added.map(p => p.id);
    pushUndo(`${added.length === 1 ? `${ctx.kind}-Foto` : added.length + ' Fotos'} hinzugefügt (${where})`, async () => {
      for (const id of ids) await setPhoto(e.id, id, { removedAt: Date.now() }, 'Rückgängig: Foto aus der Dokumentation genommen');
    }, { einsatzId: e.id, buId: ctx.buId });
    if (S.view === 'work' || S.view === 'export') await refresh();
    await checkAdded(e, added).catch(err => console.warn('Prüfung nicht möglich', err));
  }

  /* Läuft nach dem Speichern im Hintergrund; ohne Freigabe oder Ortung bleibt GPS leer. */
  function locate(id) {
    if (localStorage.getItem('wdpro-gps') !== '1' || !navigator.geolocation) return;
    const asked = Date.now();
    navigator.geolocation.getCurrentPosition(async pos => {
      if (Math.abs(pos.timestamp - asked) > 120000) return;
      const gps = { lat: pos.coords.latitude, lon: pos.coords.longitude, acc: pos.coords.accuracy, at: pos.timestamp, source: 'Gerät' };
      try {
        const p = S.photos.find(x => x.id === id) || await S.db.get('photos', id);
        if (!p) return;
        p.gps = gps;
        await S.db.put('photos', p);
        const e = byId(p.einsatzId);
        if (e) {
          const w = photoWarnings(e, p).filter(x => /GPS|Standort/.test(x));
          if (w.length) alertBar(`⚠ Foto bei ${buText(e, p.buId)}: ${w.join(' ')} Richtiger BÜ?`);
          FotoDoc.cached(e, p).catch(() => {});
        }
        /* Nur die Prüfzeile erneuern, damit Eingaben nicht unterbrochen werden. */
        if (S.view === 'work' && S.tab === 'arbeit' && stop().id === p.buId && $('gps-' + p.kind)) {
          $('gps-' + p.kind).innerHTML = gpsSummary(p.kind, stop());
        } else if (S.view === 'export' && S.ex?.id === p.einsatzId && $('modal').hidden) await refresh();
      } catch (err) { console.warn('GPS nicht gespeichert', err); }
    }, () => {}, { enableHighAccuracy: true, maximumAge: 15000, timeout: 30000 });
  }

  function gpsEnable() {
    localStorage.setItem('wdpro-gps', '1');
    render();
    navigator.geolocation.getCurrentPosition(() => toast('GPS freigegeben.'), err => {
      if (err.code !== 1) return;
      localStorage.setItem('wdpro-gps', '0');
      info('Standort nicht freigegeben', 'Fotos werden ohne GPS gespeichert. Freigabe in den iPhone-Einstellungen erlauben und unter „Einstellungen & Hilfe“ wieder einschalten.');
    }, { timeout: 30000 });
  }

  /* Erst erzeugen, dann teilen – das Teilen startet direkt aus dem Klick (iOS-Vorgabe). */
  async function shareLabelled(list) {
    const wait = alertBar('Beschriftete Kopien werden erstellt …', 'note');
    try {
      const files = [];
      for (const p of list) {
        const l = await FotoDoc.cached(S.e, p);
        files.push(new File([l.blob], C.exportName(S.e, p, S.einsaetze), { type: 'image/jpeg' }));
      }
      const url = URL.createObjectURL(files[0]);
      const box = openModal(`<h2>Beschriftete Kopien (${files.length})</h2><img class="big" id="lImg" src="${url}" alt="Beschriftete Kopie">
        <button class="primary wide huge" id="lShare">Teilen / sichern</button><button class="wide" id="lClose">Schließen</button>`, '#lClose');
      box.querySelector('#lShare').onclick = () => shareFiles(files);
      box.querySelector('#lClose').onclick = () => { URL.revokeObjectURL(url); closeModal(); };
    } catch (err) { alertBar('Beschriftung fehlgeschlagen: ' + err.message); }
    finally { wait.remove(); }
  }

  async function makePhotoPdf() {
    const wait = alertBar('Fotodokumentation wird erstellt …', 'note');
    try {
      await S.queue;
      const photos = (await S.db.photos(S.e.id)).filter(p => !p.removedAt);
      if (!photos.length) return info('Keine Fotos', 'Für diesen Einsatz sind noch keine Fotos gespeichert.');
      const pdf = await FotoDoc.pdf(S.e, photos);
      fileDialog('Fotodokumentation', new File([pdf.blob], pdf.name, { type: 'application/pdf' }), `<p>${photos.length} Fotos.</p>`);
    } catch (err) {
      console.error(err);
      alertBar('Fotodokumentation fehlgeschlagen: ' + err.message + ' – ZIP-Export verwenden.');
    } finally { wait.remove(); }
  }

  function shareTour() {
    const t = S.tours.find(x => x.nr === S.tourEdit.nr);
    const file = new File([JSON.stringify(C.tourPackage(t, S.logo), null, 1)], `Winterdienst_Tour${C.safeName(t.nr)}.json`, { type: 'application/json' });
    fileDialog(`Tour ${t.nr} weitergeben`, file, `<div class="note">Enthält nur diese Tour (${t.stops.length} BÜ, Adressen, Prüfstandorte, Fdl-Kontakte, Formular-Logo) – keine Einsätze, Fotos, Unterschriften oder Auftragsnummern. Nur an berechtigte Kollegen senden.</div>
      <p><small>Empfänger: Datei in „Dateien“ sichern → App öffnen → Touren &amp; Stammdaten → Importieren.</small></p>`);
  }

  async function updatePhoto(p, patch, text) {
    const next = { ...p, ...patch };
    const old = Object.fromEntries(Object.keys(patch).map(k => [k, p[k]]));
    try { await S.db.put('photos', next); }
    catch (err) { return alertBar('Änderung am Foto nicht gespeichert: ' + err.message); }
    Object.assign(p, patch);
    const einsatzId = p.einsatzId, id = p.id;
    pushUndo(text, () => setPhoto(einsatzId, id, old, 'Rückgängig: ' + text), { einsatzId, buId: p.buId });
    log(S.e, text);
    persist();
    render();
  }

  function showPhoto(id) {
    const p = S.photos.find(x => x.id === id);
    if (!p) return;
    const other = p.kind === 'Vorher' ? 'Nachher' : 'Vorher';
    const url = URL.createObjectURL(p.blob);
    const at = S.e.stops.find(x => x.id === p.buId);
    const check = at && withGeo(at).geo ? G.photoCheck(p.gps, withGeo(at)) : null;
    const box = openModal(`<img class="big" src="${url}" alt="${esc(p.kind)}">
      <p><b>${esc(p.name)}</b><br><small>${p.takenAt ? C.deDateTime(p.takenAt) : 'Zeit unbekannt'} · ${esc(p.takenSource)}<br>
      Hinzugefügt ${C.deDateTime(p.addedAt)} · ${(p.size / 1048576).toFixed(1)} MB${p.removedAt ? '<br>ENTFERNT ' + C.deDateTime(p.removedAt) : ''}</small></p>
      ${check ? `<div class="${check.state === 'ok' ? 'ok' : check.state === 'weit' ? 'err' : 'note'}">${esc(check.text)}</div>` : ''}
      <button class="primary wide" id="pShare">Teilen / in „Fotos“ sichern</button>
      ${p.removedAt ? '' : '<button class="wide" id="pLabel">Beschriftete Kopie</button>'}
      ${closed() ? '' : `${p.removedAt ? '<button class="wide" id="pRestore">Wiederherstellen</button>'
        : `<button class="wide" id="pMove">Ist ein ${other}-Foto</button><button class="danger wide" id="pDel">Entfernen</button>`}`}
      <button class="wide" id="pClose">Schließen</button>`, '#pClose');
    const done = () => { URL.revokeObjectURL(url); closeModal(); };
    box.querySelector('#pClose').onclick = done;
    box.querySelector('#pShare').onclick = () => shareFiles([new File([p.blob], p.name, { type: p.type })]);
    box.querySelector('#pLabel')?.addEventListener('click', () => { done(); shareLabelled([p]); });
    box.querySelector('#pMove')?.addEventListener('click', () => {
      done();
      const seq = nextSeq(p.buId, other);
      const name = nameFor({ ...p, kind: other, seq }, S.e);
      updatePhoto(p, { kind: other, seq, name }, `Foto ${p.name} → ${name}`);
    });
    box.querySelector('#pDel')?.addEventListener('click', async () => {
      done();
      if (!await ask('Foto entfernen?', 'Das Foto wird aus der Dokumentation genommen, bleibt aber gespeichert und kann wiederhergestellt werden.', 'Entfernen', 'Abbrechen', 'danger')) return;
      updatePhoto(p, { removedAt: Date.now() }, 'Foto entfernt: ' + p.name);
    });
    box.querySelector('#pRestore')?.addEventListener('click', () => {
      done();
      updatePhoto(p, { removedAt: null }, 'Foto wiederhergestellt: ' + p.name);
    });
  }

  /* ---------- Teilen, PDF, ZIP ---------- */

  const canShare = files => { try { return !!navigator.canShare?.({ files }); } catch (e) { return false; } };

  function download(file) {
    const url = URL.createObjectURL(file);
    const a = document.createElement('a');
    a.href = url;
    a.download = file.name;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  }

  async function shareFiles(files) {
    if (!canShare(files)) return files.forEach(download);
    try { await navigator.share({ files }); }
    catch (err) { if (err.name !== 'AbortError') alertBar('Teilen fehlgeschlagen: ' + err.message); }
  }

  /* Datei ist fertig erzeugt, Teilen startet direkt aus dem Klick (iOS-Vorgabe). */
  function fileDialog(title, file, body = '') {
    const share = canShare([file]);
    const box = openModal(`<h2>${esc(title)}</h2><p><b>${esc(file.name)}</b><br><small>${(file.size / 1048576).toFixed(2)} MB</small></p>
      ${share ? '<button class="primary wide huge" id="fShare">Teilen / In Dateien sichern</button>' : ''}
      <button class="${share ? '' : 'primary huge'} wide" id="fLoad">Herunterladen</button>
      ${body}<button class="wide" id="fClose">Schließen</button>`, '#fClose');
    box.querySelector('#fShare')?.addEventListener('click', () => shareFiles([file]));
    box.querySelector('#fLoad').onclick = () => download(file);
    box.querySelector('#fClose').onclick = closeModal;
    return box;
  }

  async function makePdf() {
    const c = C.counts(S.e);
    if (c.open && !await ask('Offene BÜ', `${c.open} BÜ sind noch offen. Unvollständigen Nachweis erstellen? Offene Zeilen bleiben leer.`, 'Erstellen')) return;
    try {
      await S.queue;
      const pdf = await Pdf.build(S.e, S.logo);
      const box = fileDialog('A4-Vorschau', new File([pdf.blob], pdf.name, { type: 'application/pdf' }), '<div id="pages"></div>');
      pdf.preview().forEach(canvas => { canvas.className = 'page'; box.querySelector('#pages').append(canvas); });
    } catch (err) {
      console.error(err);
      alertBar('PDF konnte nicht erstellt werden: ' + err.message);
    }
  }

  const folderFor = (e, buId) => {
    const i = e.stops.findIndex(s => s.id === buId);
    const s = e.stops[i] || {};
    return `BU_${C.pad(i + 1)}_Str${C.safeName(s.strecke)}_km${C.safeName(String(s.km).replace(',', '-'))}`;
  };

  async function makeZip() {
    const e = S.e;
    const wait = alertBar('ZIP wird erstellt …', 'note');
    try {
      await S.queue;
      const photos = await S.db.photos(e.id);
      const csv = [['Datei', 'BÜ', 'Strecke', 'km', 'Adresse', 'Kategorie', 'Aufnahme', 'Zeitquelle', 'Hinzugefügt', 'Status', 'Auftragsnummer', 'Einsatz-ID', 'Tour', 'Vorarbeiter', 'GPS Breite', 'GPS Länge', 'GPS Genauigkeit m', 'Abstand BÜ m', 'GPS-Prüfung']];
      const labelled = new Map();
      let unlabelled = 0;
      const entries = [];
      for (const p of photos.sort((a, b) => a.name.localeCompare(b.name))) {
        const i = e.stops.findIndex(s => s.id === p.buId);
        const s = e.stops[i] || {};
        const path = `${p.removedAt ? 'Entfernt' : 'Fotos'}/${folderFor(e, p.buId)}/${p.name}`;
        entries.push({ name: path, blob: p.blob });
        if (!p.removedAt) {
          try {
            const l = await FotoDoc.label(e, p, { strict: true, name: C.exportName(e, p, S.einsaetze) });
            labelled.set(p.id, l);
            entries.push({ name: `Beschriftet/${folderFor(e, p.buId)}/${l.name}`, blob: l.blob });
          } catch (err) { console.error(err); unlabelled++; }
        }
        const geo = withGeo(s).geo ? G.photoCheck(p.gps, withGeo(s)) : null;
        csv.push([path, i + 1, s.strecke, s.km, s.adresse || s.koordText, p.kind, C.deDateTime(p.takenAt), p.takenSource, C.deDateTime(p.addedAt), p.removedAt ? 'entfernt' : 'aktiv', e.auftragsnummer, e.id, e.tourNr, e.vorarbeiter, p.gps?.lat, p.gps?.lon, p.gps?.acc == null ? '' : Math.round(p.gps.acc), geo?.dist, geo?.text]);
      }
      const csvText = '﻿' + csv.map(r => r.map(v => {
        let t = String(v ?? '');
        if (/^[=+\-@]/.test(t)) t = "'" + t;
        return `"${t.replace(/"/g, '""')}"`;
      }).join(';')).join('\r\n');
      entries.push({ name: (TEST ? 'TEST_' : '') + 'Fotoliste.csv', blob: new Blob([csvText]) });
      entries.push({ name: (TEST ? 'TEST_' : '') + 'Protokoll.json', blob: new Blob([JSON.stringify(e, null, 2)]) });
      const pdf = await Pdf.build(e, S.logo);
      entries.push({ name: pdf.name, blob: pdf.blob });
      let photoPdf = false;
      if (labelled.size) {
        try {
          const doc = await FotoDoc.pdf(e, photos, labelled);
          entries.push({ name: doc.name, blob: doc.blob });
          photoPdf = true;
        } catch (err) { console.error(err); }
      }
      const blob = await Zip.make(entries);
      e.zipExportedAt = Date.now();
      persist();
      render();
      fileDialog('ZIP fertig', new File([blob], `${TEST ? 'TEST_' : ''}${e.datum}_Tour${C.safeName(e.tourNr)}_Fotos.zip`, { type: 'application/zip' }),
        `<p>${photos.length} Fotos (Originale), beschriftete Kopien, Arbeitsnachweis${photoPdf ? ', Fotodokumentation' : ''} und Protokoll enthalten.</p>${unlabelled || (labelled.size && !photoPdf) ? '<div class="note">Beschriftung unvollständig – Originale sind vollständig enthalten.</div>' : ''}`);
    } catch (err) {
      console.error(err);
      alertBar('ZIP fehlgeschlagen: ' + err.message + ' – Einzelfotos über das Vorschaubild teilen.');
    } finally { wait.remove(); }
  }

  async function finish() {
    const c = C.counts(S.e);
    if (!await ask('Einsatz beenden?', `${c.done} von ${c.total} BÜ abgeschlossen.${S.e.signature ? '' : '\nNoch keine Unterschrift.'}\nDer Einsatz bleibt im Archiv.`, 'Einsatz beenden', 'Abbrechen', 'good')) return;
    S.e.status = 'beendet';
    dropUndo(u => u.einsatzId === S.e.id && u.kind !== 'aep');
    log(S.e, `Einsatz beendet (${c.done}/${c.total})`);
    persist();
    S.activeId = null;
    await S.db.del('meta', 'activeId').catch(() => {});
    render(true);
  }

  async function reopen() {
    if (!await ask('Einsatz wieder öffnen?', 'Der Vorgang wird protokolliert.', 'Wieder öffnen')) return;
    S.e.status = 'aktiv';
    log(S.e, 'Einsatz wieder geöffnet');
    persist();
    S.activeId = S.e.id;
    await setMeta('activeId', S.e.id).catch(() => {});
    render();
  }

  /* ---------- Touren & Stammdaten ---------- */

  function tours() {
    $('view').innerHTML = `<section><h2>Touren &amp; Stammdaten</h2>
      <p class="muted">${TEST ? 'Stammdaten des Testmodus.' : 'Stammdaten des Einsatzmodus.'} Laufende und alte Einsätze werden durch Änderungen nicht verändert.</p>
      <label class="filebtn primary wide huge">Datei laden / Importieren<input type="file" data-c="import" accept=".json,.xlsx"></label>
      <small>Excel, Stammdaten, Tourpaket oder Koordinatendatei.</small>
      <div class="row"><button data-a="tourNew">＋ Neue Tour</button><button data-a="exportMaster" ${S.tours.length ? '' : 'disabled'}>Stammdaten exportieren</button></div>
      ${S.tours.map(t => `<button class="item" data-a="tourEdit" data-nr="${esc(t.nr)}"><b>Tour ${esc(t.nr)}</b> · ${esc(t.name)}<br><small>${t.stops.length} BÜ · Strecke ${esc([...new Set(t.stops.map(s => s.strecke))].join(', '))}</small></button>`).join('')}
    </section>`;
  }

  function tour() {
    const t = S.tourEdit;
    const field = (id, label, value, extra = '') => `<label>${label}<input id="${id}" value="${esc(value)}" ${extra}></label>`;
    $('view').innerHTML = `<section><h2>${t.isNew ? 'Neue Tour' : 'Tour ' + esc(t.nr)}</h2>
      <button class="primary wide" data-a="tourSave">Speichern</button>
      ${t.isNew ? '' : '<button class="wide" data-a="shareTour">Tour teilen / exportieren</button>'}
      ${field('tNr', 'Tournummer', t.nr, t.isNew ? 'inputmode="numeric"' : 'disabled')}
      ${field('tName', 'Name / Ort', t.name)}
      ${field('tSammel', 'Sammelstelle / BÜ-Tour (Beauftragung)', t.sammelstelle)}
      ${field('tFirma', 'Räumfirma', t.raeumfirma)}
      ${field('tAim', 'AIM Netz', t.aimNetz)}
      ${field('tBezirk', 'Netzbezirk', t.netzbezirk)}
      ${field('tAuftrag', 'Standard-Auftragsnummer', t.auftragsnummer)}
      <h3>Fahrdienstleiter</h3><div id="fdlList">${(t.fdl || []).map(fdlRow).join('')}</div>
      <button class="wide" data-a="fdlAdd">＋ Fahrdienstleiter</button>
    </section>
    <section><h2>Bahnübergänge (${t.stops.length})</h2>
      ${t.stops.map((s, i) => `<div class="card-row"><b>${i + 1}. Str. ${esc(s.strecke)} · km ${esc(s.km)}</b><br>${esc(s.adresse || s.koordText || '–')}
        ${G.statusLabel(s) ? `<br><small>${G.statusLabel(s)}</small>` : ''}
        <div class="row"><button data-a="buEdit" data-i="${i}">Bearbeiten</button><button class="fix" data-a="buUp" data-i="${i}" aria-label="nach oben">↑</button><button class="fix" data-a="buDown" data-i="${i}" aria-label="nach unten">↓</button></div></div>`).join('')}
      <button class="wide" data-a="buEdit" data-i="-1">＋ Bahnübergang</button>
    </section>
    <section><h2>DB-Abgleich (Strecke + km)</h2>
      <p class="muted" id="dbState">Prüfe vorhandene DB-Daten …</p>
      <label class="filebtn wide">DB-InfraGO-Datei wählen (.csv / .zip)<input type="file" data-c="dbfile" accept=".csv,.zip"></label>
      <button class="wide" data-a="dbMatch">Diese Tour abgleichen</button>
      <small>Treffer sind Vorschläge für die BÜ-Koordinate. Sie gelten erst als bestätigt, wenn Sie das selbst ankreuzen. Übernommene Koordinaten werden zum Navigationsziel, unbestätigte mit Warnhinweis. Eine Zufahrt wird nicht erzeugt.</small>
    </section>
    <button class="primary wide huge" data-a="tourSave">Tour speichern</button>
    <button class="wide" data-a="view" data-v="tours">Abbrechen</button>
    ${t.isNew ? '' : '<button class="danger wide" data-a="tourDelete">Tour löschen</button>'}`;
    readTourFields();
    if (S.tourSnap === null) S.tourSnap = JSON.stringify(t);
    showDbState();
  }

  /* ---------- DB-InfraGO-Abgleich ---------- */

  async function showDbState() {
    const db = await getMeta('dbbue').catch(() => null);
    const el = $('dbState');
    if (el) el.textContent = db ? `DB-Daten geladen am ${C.deDateTime(db.loadedAt)}: ${db.rows.length} Einträge für Strecke ${db.strecken.join(', ')}.`
      : 'Noch keine DB-Daten auf diesem Gerät. Quelle: DB InfraGO Open Data, Datei „Infrastrukturdaten.csv.zip“ (CC BY 4.0).';
  }

  function decodeCsv(buffer) {
    try { return new TextDecoder('utf-8', { fatal: true }).decode(buffer); }
    catch (e) { return new TextDecoder('windows-1252').decode(buffer); }
  }

  async function loadDbFile(file) {
    readTourFields();
    const strecken = [...new Set([...S.tours, S.tourEdit].flatMap(t => t.stops.map(s => String(s.strecke || '').trim())).filter(Boolean))];
    if (!strecken.length) return info('Keine Strecken', 'Zuerst Touren mit Streckennummern laden.');
    const wait = alertBar('DB-Datei wird gelesen …', 'note');
    try {
      let blob = file;
      if (/\.zip$/i.test(file.name)) {
        const files = await Zip.read(file);
        /* nicht „Eisenbahnbrücken“ erwischen: das ZIP enthält mehrere ähnlich benannte Dateien */
        const name = [...files.keys()].find(n => /Bahn[^/]{0,3}berg[^/]*\.csv$/i.test(n));
        if (!name) throw new Error('In der ZIP-Datei fehlt „M1 Bahnübergänge.csv“.');
        blob = await files.get(name)('text/csv');
      }
      const rows = G.parseDbCsv(decodeCsv(await blob.arrayBuffer()), strecken);
      if (!rows.length) throw new Error('Keine Einträge für Ihre Strecken gefunden.');
      await setMeta('dbbue', { loadedAt: Date.now(), strecken, rows });
      toast(`${rows.length} DB-Einträge geladen.`);
    } catch (err) { alertBar('DB-Datei nicht gelesen: ' + err.message); }
    finally { wait.remove(); showDbState(); }
  }

  async function dbMatch() {
    readTourFields();
    const t = S.tourEdit;
    const db = await getMeta('dbbue').catch(() => null);
    if (!db) return info('Keine DB-Daten', 'Zuerst die DB-InfraGO-Datei wählen.');
    const mapUrl = p => `https://www.google.com/maps/search/?api=1&query=${p.lat},${p.lon}`;
    let offen = 0;
    const rows = t.stops.map((s, i) => {
      const m = G.matchDb(s, db.rows);
      const head = `<b>km ${esc(s.km)}</b> · ${esc(s.adresse || s.koordText || '')}`;
      if (m.state === 'keiner') return `<div class="card-row">${head}<br><small>Kein DB-Eintrag${db.strecken.includes(String(s.strecke)) ? '' : ' (Strecke nicht geladen)'}.</small></div>`;
      if (m.state === 'mehrdeutig') return `<div class="card-row">${head}<br><small>Mehrdeutig (${m.hits.length} Orte) – nicht übernommen. ${m.hits.map((h, k) => `<a href="${esc(mapUrl(h))}" target="_blank" rel="noopener noreferrer">Ort ${k + 1}</a>`).join(' · ')}</small></div>`;
      const hit = m.hits[0];
      const link = `<a href="${esc(mapUrl(hit))}" target="_blank" rel="noopener noreferrer">auf Karte ansehen</a>`;
      const have = G.sanitize(s.geo)?.bue;
      if (have) return `<div class="card-row">${head}<br><small>BÜ-Koordinate vorhanden · Abweichung zum DB-Eintrag ${Math.round(G.distanceM(have, hit))} m · ${link}</small></div>`;
      offen++;
      return `<div class="card-row">${head}<br><small>DB: ${esc(hit.name || 'ohne Name')} · ${link}</small>
        <label class="check"><input type="checkbox" class="mPick" data-i="${i}" checked>Als Vorschlag übernehmen</label></div>`;
    }).join('');
    const box = openModal(`<h2>DB-Abgleich Tour ${esc(t.nr)}</h2>${rows}
      ${offen ? `<label class="check"><input type="checkbox" id="mSure"><span>Ich habe die ausgewählten Orte auf der Karte geprüft – als <b>bestätigt</b> speichern</span></label>
        <button class="primary wide huge" id="mOk">Ausgewählte übernehmen</button>` : '<div class="note">Keine neuen Vorschläge.</div>'}
      <button class="wide" id="mNo">Schließen</button>`, '#mNo');
    box.querySelector('#mNo').onclick = closeModal;
    box.querySelector('#mOk')?.addEventListener('click', () => {
      editorUndo('DB-Koordinaten übernommen');
      const sure = box.querySelector('#mSure').checked;
      let n = 0;
      box.querySelectorAll('.mPick:checked').forEach(el => {
        const s = t.stops[+el.dataset.i];
        const hit = G.matchDb(s, db.rows).hits[0];
        s.geo = G.sanitize({ ...s.geo, bue: { lat: hit.lat, lon: hit.lon, status: sure ? 'bestaetigt' : 'unbestaetigt', source: 'DB InfraGO (CC BY 4.0)', checkedOn: C.isoDate() } });
        n++;
      });
      closeModal();
      render();
      toast(`${n} BÜ-Koordinaten übernommen – bitte „Tour speichern“.`);
    });
  }

  function readTourFields() {
    const t = S.tourEdit;
    if (t.isNew) t.nr = $('tNr').value.trim();
    Object.entries({ name: 'tName', sammelstelle: 'tSammel', raeumfirma: 'tFirma', aimNetz: 'tAim', netzbezirk: 'tBezirk', auftragsnummer: 'tAuftrag' })
      .forEach(([k, id]) => { t[k] = $(id).value.trim(); });
    t.fdl = readFdl();
  }

  function buDialog(i) {
    readTourFields();
    const t = S.tourEdit;
    const s = i >= 0 ? t.stops[i] : { strecke: '', km: '', bez: '', adresse: '', lat: null, lon: null };
    const field = (id, label, v, mode = 'text') => `<label>${label}<input id="${id}" inputmode="${mode}" value="${esc(v ?? '')}"></label>`;
    const g = G.sanitize(s.geo) || {};
    const check = (id, label, on) => `<label class="check"><input type="checkbox" id="${id}" ${on ? 'checked' : ''}>${label}</label>`;
    const box = openModal(`<h2>${i >= 0 ? 'BÜ bearbeiten' : 'Neuer BÜ'}</h2>
      ${field('bStr', 'Streckennummer', s.strecke, 'numeric')}${field('bKm', 'Streckenkilometer', s.km, 'decimal')}
      ${field('bBez', 'Bezeichnung (optional)', s.bez)}${field('bAdr', 'Adresse', s.adresse)}
      ${field('bLat', 'Breitengrad (optional, z. B. 51.9801)', s.lat)}${field('bLon', 'Längengrad (optional, z. B. 7.2951)', s.lon)}
      <details><summary>Geprüfte Standorte${G.statusLabel(s) ? ' · ' + G.statusLabel(s) : ''}</summary>
        ${g.warnung ? `<div class="err">${esc(g.warnung)}</div>${check('gWarnOff', 'Warnhinweis ist geklärt – entfernen', false)}` : ''}
        <h3>BÜ-Koordinate (Navigationsziel und Foto-Prüfung)</h3>
        ${field('gBueLat', 'Breitengrad', g.bue?.lat)}${field('gBueLon', 'Längengrad', g.bue?.lon)}
        ${check('gBueOk', 'BÜ-Koordinate bestätigt', g.bue?.status === 'bestaetigt')}
        <h3>Alternative Zufahrt (nur angeboten, wenn bestätigt oder geprüft)</h3>
        ${g.zufahrt?.hinweise.length ? `<div class="note">${g.zufahrt.hinweise.map(esc).join('<br>')}</div>` : ''}
        ${field('gZuLat', 'Breitengrad', g.zufahrt?.lat)}${field('gZuLon', 'Längengrad', g.zufahrt?.lon)}
        ${check('gZuOk', 'Zufahrt vor Ort bestätigt (selbst angefahren)', g.zufahrt?.status === 'vorort')}
        ${check('gRecht', 'Hinweis „Zufahrtsberechtigung vor Ort prüfen.“ anzeigen', g.berechtigung)}
        ${g.sperre ? '<div class="note">Navigation ist gesperrt, bis eine BÜ-Koordinate bestätigt oder eine Zufahrt vor Ort bestätigt ist.</div>' : ''}
      </details>
      <button class="primary wide huge" id="bOk">Übernehmen</button><button class="wide" id="bNo">Abbrechen</button>
      ${i >= 0 ? '<button class="danger wide" id="bDel">BÜ aus der Tour löschen</button>' : ''}`, '#bNo');
    const values = () => JSON.stringify(Array.from(box.querySelectorAll('input'), el => el.type === 'checkbox' ? el.checked : el.value));
    const before = values();
    box.querySelector('#bNo').onclick = () => {
      if (values() !== before && !confirm('Ungespeicherte Änderungen an diesem BÜ verwerfen?')) return;
      closeModal();
    };
    box.querySelector('#bOk').onclick = () => {
      const get = id => box.querySelector('#' + id).value.trim();
      const num = v => v === '' ? null : Number(v.replace(',', '.'));
      const neu = { ...s, strecke: get('bStr'), km: get('bKm').replace('.', ','), bez: get('bBez'), adresse: get('bAdr'), lat: num(get('bLat')), lon: num(get('bLon')) };
      if (!neu.km && !neu.adresse) return alert('Bitte Streckenkilometer oder Adresse angeben.');
      if ((neu.lat === null) !== (neu.lon === null) || Number.isNaN(neu.lat) || Number.isNaN(neu.lon)) return alert('Koordinaten bitte vollständig als Dezimalzahlen angeben.');
      if (neu.lat === null) neu.koordText = '';
      const geo = readGeo(box, g, num);
      if (geo === false) return alert('Prüfstandorte bitte vollständig als Dezimalzahlen angeben.');
      if (i >= 0 && s.geo && C.buKey(neu) !== C.buKey(s)) {
        if (s.geo.sperre) neu.geo = { sperre: true };   /* Sperre bleibt, bis ein Standort bestätigt ist */
        else delete neu.geo;
        alert('Strecke oder km geändert: Die bisherigen Prüfstandorte wurden entfernt.');
      } else if (geo) neu.geo = geo;
      else delete neu.geo;
      if (t.stops.some((x, j) => j !== i && C.buKey(x) === C.buKey(neu))) return alert('Dieser Bahnübergang (Strecke + km) ist in der Tour schon vorhanden.');
      editorUndo(i >= 0 ? 'BÜ geändert' : 'BÜ hinzugefügt');
      if (i >= 0) S.tourEdit.stops[i] = neu; else t.stops.push({ ...neu, id: C.uid('bu') });
      closeModal();
      render();
    };
    box.querySelector('#bDel')?.addEventListener('click', () => {
      if (!confirm('Bahnübergang aus den Stammdaten löschen?')) return;
      editorUndo('BÜ aus der Tour entfernt');
      S.tourEdit.stops.splice(i, 1);
      closeModal();
      render();
    });
  }

  /* Eingaben der Prüfstandorte übernehmen. false = ungültig, null = keine Angaben. */
  function readGeo(box, old, num) {
    const val = id => box.querySelector('#' + id)?.value.trim() ?? '';
    const on = id => !!box.querySelector('#' + id)?.checked;
    const read = (latId, lonId) => {
      if (!val(latId) && !val(lonId)) return null;
      return G.point({ lat: num(val(latId)), lon: num(val(lonId)) }) || false;
    };
    const bue = read('gBueLat', 'gBueLon');
    const zu = read('gZuLat', 'gZuLon');
    if (bue === false || zu === false) return false;
    const moved = (a, b) => !a || a.lat !== b.lat || a.lon !== b.lon;
    const today = C.isoDate();
    const geo = {};
    if (bue) {
      const status = on('gBueOk') ? 'bestaetigt' : 'unbestaetigt';
      geo.bue = moved(old.bue, bue) ? { ...bue, status, source: 'Manuell eingegeben', checkedOn: today }
        : { ...old.bue, status, checkedOn: status === old.bue.status ? old.bue.checkedOn : today };
    }
    if (zu) {
      if (moved(old.zufahrt, zu)) {
        geo.zufahrt = { ...zu, status: on('gZuOk') ? 'vorort' : 'pruefen', source: 'Manuell eingegeben', checkedOn: today, walkM: 0, hinweise: [] };
      } else {
        const before = old.zufahrt.status;
        const status = on('gZuOk') ? 'vorort' : before === 'vorort' ? 'pruefen' : before;
        geo.zufahrt = { ...old.zufahrt, status, checkedOn: status === before ? old.zufahrt.checkedOn : today };
      }
    }
    if (on('gRecht')) geo.berechtigung = true;
    const bestimmt = geo.bue?.status === 'bestaetigt' || geo.zufahrt?.status === 'vorort';
    if (old.sperre && !bestimmt) geo.sperre = true;
    if (old.warnung && !on('gWarnOff') && !(old.sperre && bestimmt)) geo.warnung = old.warnung;
    return G.sanitize(geo);
  }

  async function tourSave() {
    readTourFields();
    const t = S.tourEdit;
    if (!t.nr) return info('Tournummer fehlt', 'Bitte eine Tournummer angeben.');
    if (t.isNew && S.tours.some(x => x.nr === t.nr)) return info('Schon vorhanden', `Tour ${t.nr} existiert bereits.`);
    const { isNew, ...data } = clone(t);
    data.sammelstelle ||= `Tour ${t.nr}${t.name ? ', ' + t.name : ''}`;
    const before = await S.db.get('tours', data.nr);
    try { await S.db.put('tours', data); }
    catch (err) { return alertBar('Tour nicht gespeichert: ' + err.message); }
    await loadTours();
    S.tourSnap = JSON.stringify(S.tourEdit);
    go('tours');
    undoTour(data.nr, before, `Tour ${data.nr} gespeichert`);
    toast('Tour gespeichert.');
  }

  async function loadTours() {
    S.tours = (await S.db.all('tours')).sort((a, b) => a.nr.localeCompare(b.nr, 'de', { numeric: true }));
  }

  async function importFile(file) {
    let incoming, warnings = [], defaults = null, logo = '', isPackage = false;
    try {
      if (/\.json$/i.test(file.name)) {
        const data = JSON.parse(await file.text());
        if (data.app === 'wdpro' && data.type === 'koordinaten') return importCoords(G.readPackage(data), data.quelle);
        if (data.app !== 'wdpro' || !['stammdaten', 'tour'].includes(data.type) || !Array.isArray(data.tours)
          || data.tours.some(t => !t.nr || !Array.isArray(t.stops))) throw new Error('Keine Winterdienst-Stammdatendatei.');
        incoming = data.tours.map(t => ({ ...t, nr: String(t.nr), fdl: t.fdl || [], auftraege: t.auftraege || {} }));
        defaults = data.type === 'tour' ? null : data.defaults || null;
        isPackage = data.type === 'tour';
        if (/^data:image\/png;base64,/.test(data.logo || '')) logo = data.logo;
      } else {
        const parsed = XlsxImport.parseTours(await file.arrayBuffer());
        incoming = parsed.tours;
        warnings = parsed.warnings;
      }
    } catch (err) { return info('Import nicht möglich', err.message); }

    /* Prüfstandorte aus fremden Dateien immer prüfen: Unbekanntes gilt als unbestätigt. */
    incoming.forEach(t => t.stops.forEach(s => {
      if (!s.geo) return;
      const geo = G.sanitize(s.geo);
      if (geo) s.geo = geo; else delete s.geo;
    }));
    const preview = C.mergeTours(S.tours, incoming, false).report;
    const total = incoming.reduce((n, t) => n + t.stops.length, 0);
    const box = openModal(`<h2>Import prüfen</h2>
      <p>In der Datei: <b>${incoming.length} Touren, ${total} BÜ</b><br>
      Neue Touren: <b>${preview.neueTouren.length}</b> · neue BÜ: <b>${preview.neueBu}</b><br>
      Unverändert: ${preview.unveraendert} · geändert: ${preview.geaendert.length} · Dubletten übersprungen: ${preview.dubletten}${preview.geoNeu ? `<br>Prüfstandorte neu: <b>${preview.geoNeu}</b>` : ''}</p>
      ${preview.geaendert.length ? `<details><summary>Abweichungen anzeigen</summary>${preview.geaendert.slice(0, 80).map(g => `<p><small>Tour ${esc(g.tour)} km ${esc(g.km)}: ${esc(g.felder.join(', '))} · „${esc(g.alt)}“ → „${esc(g.neu)}“</small></p>`).join('')}</details>
        <label class="check"><input type="checkbox" id="iOver">Geänderte Angaben aus der Datei übernehmen</label>` : ''}
      ${warnings.length ? `<details><summary>Hinweise (${warnings.length})</summary>${warnings.map(w => `<p><small>${esc(w)}</small></p>`).join('')}</details>` : ''}
      <label class="check"><input type="checkbox" id="iBoth" checked>Stammdaten in Test- und Einsatzmodus laden</label>
      <button class="primary wide huge" id="iOk">Importieren</button><button class="wide" id="iNo">Abbrechen</button>`, '#iNo');
    box.querySelector('#iNo').onclick = closeModal;
    box.querySelector('#iOk').onclick = async () => {
      const over = !!box.querySelector('#iOver')?.checked;
      const both = box.querySelector('#iBoth').checked;
      const button = box.querySelector('#iOk');
      button.disabled = true;
      button.textContent = 'Wird importiert …';
      try {
        const targets = [S.db];
        if (both) targets.push(await DB.open(TEST ? 'einsatz' : 'test'));
        const snapshots = [];
        for (const db of targets) {
          const previous = await db.all('tours');
          snapshots.push([db, previous]);
          const merged = C.mergeTours(previous, incoming, over).tours;
          /* Leere Felder vorhandener Touren aus der Datei ergänzen. */
          for (const t of merged) {
            const src = incoming.find(x => x.nr === t.nr);
            if (!src) continue;
            ['name', 'sammelstelle', 'raeumfirma', 'aimNetz', 'netzbezirk', 'auftragsnummer'].forEach(k => { t[k] ||= src[k] || ''; });
            if (!t.fdl?.length) t.fdl = src.fdl || [];
            t.auftraege = { ...(src.auftraege || {}), ...(t.auftraege || {}) };
          }
          await db.replaceTours(merged);
          if (defaults) await setMeta('defaults', defaults, db);
          if (logo && !(isPackage && await getMeta('logo', db))) await setMeta('logo', logo, db);
        }
        if (defaults) S.defaults = defaults;
        if (logo && !(isPackage && S.logo)) S.logo = logo;
        await loadTours();
        closeModal();
        undoImport(snapshots, `Import von ${incoming.length} Tour(en)`);
        render(true);
        toast(`Import abgeschlossen: ${S.tours.length} Touren vorhanden.`);
      } catch (err) { closeModal(); alertBar('Import fehlgeschlagen: ' + err.message); }
    };
  }

  /* Nur Koordinaten: ergänzt das Feld „geo“ vorhandener BÜ, alles andere bleibt unberührt. */
  function importCoords(incoming, quelle) {
    const preview = G.applyPackage(S.tours, incoming, false).report;
    const total = incoming.reduce((n, t) => n + t.stops.length, 0);
    const box = openModal(`<h2>Koordinaten prüfen</h2>
      <p>Touren in der Datei: <b>${esc(incoming.map(t => t.nr).join(', '))}</b> · ${total} BÜ<br>
      Neu: <b>${preview.neu}</b> · abweichend: ${preview.abweichend} · gleich: ${preview.gleich}${preview.geschuetzt ? ` · vor Ort bestätigt und geschützt: ${preview.geschuetzt}` : ''}</p>
      ${quelle ? `<p><small>Quelle: ${esc(quelle)}</small></p>` : ''}
      ${preview.fehlend.length ? `<div class="note">Nicht in den Stammdaten dieses Modus (${preview.fehlend.length}): ${esc(preview.fehlend.slice(0, 30).join(' · '))}</div>` : ''}
      ${preview.abweichend ? '<label class="check"><input type="checkbox" id="iOver">Abweichende Koordinaten aus der Datei übernehmen</label>' : ''}
      <label class="check"><input type="checkbox" id="iBoth" checked>In Test- und Einsatzmodus laden</label>
      <button class="primary wide huge" id="iOk">Koordinaten übernehmen</button><button class="wide" id="iNo">Abbrechen</button>`, '#iNo');
    box.querySelector('#iNo').onclick = closeModal;
    box.querySelector('#iOk').onclick = async () => {
      const over = !!box.querySelector('#iOver')?.checked;
      const both = box.querySelector('#iBoth').checked;
      box.querySelector('#iOk').disabled = true;
      try {
        const targets = [S.db];
        if (both) targets.push(await DB.open(TEST ? 'einsatz' : 'test'));
        const done = [];
        const snapshots = [];
        for (const db of targets) {
          const previous = await db.all('tours');
          snapshots.push([db, previous]);
          const res = G.applyPackage(clone(previous), incoming, over);
          for (const nr of res.report.touren) await db.put('tours', res.tours.find(t => String(t.nr) === nr));
          done.push(res.report);
        }
        await loadTours();
        closeModal();
        if (done.some(x => x.touren.length)) undoImport(snapshots, 'Import der Koordinaten');
        render(true);
        const r = done[0];
        info('Koordinaten übernommen', `${r.neu} neu, ${over ? r.abweichend : 0} ersetzt, ${r.fehlend.length} ohne passenden BÜ.`
          + (r.neu + r.gleich + r.abweichend ? '' : '\n\nDie Tour ist in diesem Modus noch nicht geladen. Zuerst die Stammdaten importieren.'));
      } catch (err) { closeModal(); alertBar('Import fehlgeschlagen: ' + err.message); }
    };
  }

  function exportMaster() {
    const data = { app: 'wdpro', type: 'stammdaten', version: 1, defaults: S.defaults, logo: S.logo, tours: S.tours };
    fileDialog('Stammdaten', new File([JSON.stringify(data, null, 1)], 'Winterdienst_Stammdaten.json', { type: 'application/json' }),
      '<div class="note">Enthält betriebliche Daten – nur intern weitergeben.</div>');
  }

  /* ---------- Datensicherung ---------- */

  function backup() {
    $('view').innerHTML = `<section><h2>Datensicherung (${TEST ? 'Test' : 'Einsatz'})</h2>
      <p>Sichert Stammdaten, alle Einsätze, Unterschriften und Fotos dieses Modus in eine ZIP-Datei.</p>
      <button class="primary wide huge" data-a="makeBackup">Sicherung erstellen</button>
      <h3>Wiederherstellen</h3>
      <p class="muted">Vorhandene Daten werden nicht gelöscht. Fehlendes wird ergänzt; bei gleichen Einsätzen gewinnt der neuere Stand.</p>
      <label class="filebtn wide">Datei laden / Importieren (Sicherung)<input type="file" data-c="restore" accept=".zip"></label></section>
      <button class="wide" data-a="back">‹ Zurück</button>`;
  }

  async function makeBackup() {
    const wait = alertBar('Sicherung wird erstellt …', 'note');
    try {
      await S.queue;
      const photos = await S.db.all('photos');
      const data = {
        app: 'wdpro', type: 'sicherung', version: 1, mode, exportedAt: new Date().toISOString(),
        defaults: S.defaults, logo: S.logo, tours: S.tours, einsaetze: await S.db.all('einsaetze'),
        photos: photos.map(({ blob, ...p }) => ({ ...p, path: `photos/${p.id}.${p.ext}` })),
      };
      const blob = await Zip.make([
        { name: 'sicherung.json', blob: new Blob([JSON.stringify(data)]) },
        ...photos.map(p => ({ name: `photos/${p.id}.${p.ext}`, blob: p.blob })),
      ]);
      fileDialog('Sicherung fertig', new File([blob], `${TEST ? 'TEST_' : ''}Winterdienst_Sicherung_${C.isoDate()}_${C.hhmm().replace(':', '')}.zip`, { type: 'application/zip' }),
        `<p>${data.einsaetze.length} Einsätze, ${photos.length} Fotos.</p>`);
    } catch (err) { alertBar('Sicherung fehlgeschlagen: ' + err.message); }
    finally { wait.remove(); }
  }

  async function restore(file) {
    try {
      const files = await Zip.read(file);
      if (!files.has('sicherung.json')) throw new Error('Keine Winterdienst-Sicherung.');
      const data = JSON.parse(await (await files.get('sicherung.json')('application/json')).text());
      if (data.app !== 'wdpro' || data.type !== 'sicherung' || !Array.isArray(data.einsaetze)) throw new Error('Keine Winterdienst-Sicherung.');
      if (data.mode !== mode) throw new Error(`Diese Sicherung stammt aus dem ${data.mode === 'test' ? 'Testmodus' : 'Einsatzmodus'}. Bitte zuerst dorthin wechseln.`);
      if (!await ask('Wiederherstellen?', `Sicherung vom ${C.deDateTime(Date.parse(data.exportedAt))}: ${data.einsaetze.length} Einsätze, ${data.photos.length} Fotos.`, 'Wiederherstellen')) return;
      await S.queue;
      let ne = 0, np = 0;
      const havePhotos = new Set((await S.db.all('photos')).map(p => p.id));
      for (const p of data.photos) {
        if (havePhotos.has(p.id)) continue;
        const get = files.get(p.path);
        if (!get) throw new Error('Foto fehlt in der Sicherung: ' + p.path);
        const { path, ...meta } = p;
        await S.db.put('photos', { ...meta, blob: await get(p.type) });
        np++;
      }
      for (const e of data.einsaetze) {
        if (e.mode !== mode || !e.id || !Array.isArray(e.stops)) continue;
        const old = await S.db.get('einsaetze', e.id);
        if (!old || e.updatedAt > old.updatedAt) { await S.db.put('einsaetze', e); ne++; }
      }
      const merged = C.mergeTours(S.tours, data.tours || [], false).tours;
      await S.db.replaceTours(merged);
      if (!S.logo && data.logo) { S.logo = data.logo; await setMeta('logo', data.logo); }
      if (!Object.keys(S.defaults).length && data.defaults) { S.defaults = data.defaults; await setMeta('defaults', data.defaults); }
      localStorage.removeItem(JOURNAL);
      S.undo = [];
      await loadTours();
      S.einsaetze = await S.db.all('einsaetze');
      go('home');
      info('Wiederhergestellt', `${ne} Einsätze und ${np} Fotos übernommen.`);
    } catch (err) { info('Wiederherstellung nicht möglich', err.message); }
  }

  /* ---------- Hilfe ---------- */

  async function help() {
    const opt = (v, l) => `<option value="${v}" ${S.settings.navApp === v ? 'selected' : ''}>${l}</option>`;
    $('view').innerHTML = `<section><h2>Einstellungen</h2>
      <label>Navigation öffnen mit<select data-c="navApp">${opt('web', 'Google Maps (Standard-Link)')}${opt('gmaps-app', 'Google Maps App (direkt, muss installiert sein)')}${opt('apple', 'Apple Karten')}</select></label>
      <label>GPS in Fotobeschriftung<select data-c="gps"><option value="0">Aus</option><option value="1" ${localStorage.getItem('wdpro-gps') === '1' ? 'selected' : ''}>Ein (Standortfreigabe nötig)</option></select></label>
      <p id="storageInfo" class="muted"></p></section>
      <section><h2>Auf dem iPhone installieren</h2>
        <p>1. Adresse in <b>Safari</b> öffnen.<br>2. Teilen-Symbol → <b>„Zum Home-Bildschirm“</b>.<br>3. App über das neue Symbol starten.<br>4. <b>Erst dort</b> Stammdaten laden – Safari und App haben getrennte Speicher.<br>5. Einmal im Flugmodus starten und prüfen.</p></section>
      <section><h2>Standortprüfung</h2>
        <p>Die Navigation führt zum <b>BÜ-Standort</b>. Eine geprüfte <b>alternative Zufahrt</b> wird zusätzlich angeboten. Unbestätigte Standorte sind mit ⚠ gekennzeichnet; ist ein Standort unbekannt, ist die Navigation gesperrt.</p>
        <p><b>Die Navigation ist keine Zufahrtserlaubnis.</b> Verkehrszeichen und betriebliche Vorgaben gelten immer.</p>
        <p>Foto-Prüfung gegen die BÜ-Koordinate: auffällig ab ${G.FAR_M} m; bei GPS ungenauer als ${G.ACC_MAX_M} m keine Aussage.</p>
        <p class="muted">„Am Schreibtisch geprüft“ heißt: Karten- und Luftbildprüfung, keine Zusage über Zufahrts- oder Halterechte. Daten: DB InfraGO (CC BY 4.0), © OpenStreetMap-Mitwirkende (ODbL), Geobasis NRW.</p></section>
      <section><h2>Wichtig</h2><p>Fotos aus der App-Kamera liegen <b>nur in dieser App</b>, nicht in „Fotos“. Nach jeder Schicht ZIP exportieren. Die App nicht vom Home-Bildschirm löschen, solange Daten darin sind.</p>
        <p>${SAFETY}</p><p class="muted">Version ${VERSION}. Keine Übertragung an Server oder DB-Systeme. „AEP-W2 öffnen“ ruft nur die DB-Seite auf; Zugangsdaten bleiben dort. Google Maps/Apple Karten erhalten beim Öffnen nur das Fahrziel.</p></section>
      <button class="primary wide" data-a="saveSettings">Speichern</button>
      <button class="wide" data-a="back">‹ Zurück</button>`;
    try {
      const est = await navigator.storage.estimate();
      const kept = await navigator.storage.persisted();
      const el = $('storageInfo');
      if (el) el.textContent = `Speicher belegt: ${(est.usage / 1048576).toFixed(1)} MB von ca. ${(est.quota / 1048576).toFixed(0)} MB · dauerhaft: ${kept ? 'ja' : 'nicht zugesichert'}`;
    } catch (e) { /* Anzeige optional */ }
  }

  /* ---------- Ereignisse ---------- */

  const blankTour = () => ({ isNew: true, nr: '', name: '', sammelstelle: '', raeumfirma: S.defaults.raeumfirma || '', aimNetz: '', netzbezirk: '', auftragsnummer: '', auftraege: {}, fdl: [], stops: [] });

  /* Rückgängig in der Tourbearbeitung betrifft nur die BÜ-Liste; Eingabefelder bleiben stehen. */
  function editorUndo(label) {
    readTourFields();
    const stops = clone(S.tourEdit.stops);
    pushUndo(`${label} (Tour ${S.tourEdit.nr || 'neu'})`, () => { readTourFields(); S.tourEdit.stops = stops; }, { kind: 'editor' });
  }
  function undoTour(nr, before, label) {
    pushUndo(label, async () => {
      if (before) await S.db.put('tours', before);
      else await S.db.del('tours', nr);
      await loadTours();
    }, { kind: 'stamm' });
  }
  function undoImport(snapshots, label) {
    pushUndo(label + ' (Stammdaten wie vorher)', async () => {
      for (const [db, previous] of snapshots) await db.replaceTours(previous);
      await loadTours();
    }, { kind: 'stamm' });
  }

  async function confirmAep(e, s, on, photos) {
    const live = photos.filter(p => p.buId === s.id && !p.removedAt);
    const missing = ['Vorher', 'Nachher'].filter(k => !live.some(p => p.kind === k));
    const ok = on
      ? await ask('Übertragung bestätigen?', `${buText(e, s.id)}\nSind die Fotos wirklich in AEP-W2 angekommen? Die App kann das nicht prüfen.${missing.length ? `\n\nAchtung: In dieser App fehlt: ${missing.join(' und ')}.` : ''}${e.status === 'aktiv' ? '' : '\n\nDer Einsatz ist beendet – die Bestätigung wird protokolliert.'}`, 'Ja, wirklich übertragen', 'Abbrechen', 'good')
      : await ask('Bestätigung zurücknehmen?', `${buText(e, s.id)}\nDie AEP-W2-Bestätigung wird zurückgenommen und protokolliert.`, 'Zurücknehmen');
    if (!ok) return false;
    undoRecord(e, s.id, ['aep', 'aepAt', 'aepPhotos'], on ? 'AEP-W2-Übertragung bestätigt' : 'AEP-W2-Bestätigung zurückgenommen', { kind: 'aep' });
    const r = e.records[s.id] ||= emptyRecord();
    r.aep = on;
    r.aepAt = on ? Date.now() : null;
    r.aepPhotos = on ? live.map(C.photoKey) : null;
    if (S.draft && S.draft.buId === s.id) Object.assign(S.draft.rec, { aep: r.aep, aepAt: r.aepAt, aepPhotos: r.aepPhotos });
    const text = `AEP-W2-Übermittlung ${on ? 'manuell bestätigt' : 'Bestätigung zurückgenommen'}`;
    r.history.push({ at: Date.now(), text });
    log(e, `BÜ km ${s.km}: ${text}`);
    persist(e);
    return true;
  }

  async function saveNow() {
    if ($('rZeit') && !$('rZeit').disabled) onChange($('rZeit'));
    const { done } = persist();
    if (await done) toast('Gespeichert.');
  }

  const actions = {
    mode: guarded(el => switchMode(el.dataset.m)),
    resetTest,
    view: guarded(el => go(el.dataset.v)),
    back,
    new: () => { S.formEdit = false; go('form'); },
    editEinsatz: () => { S.formEdit = true; go('form'); },
    backWork: guarded(() => { S.formEdit = false; go('work'); }),
    open: el => openEinsatz(el.dataset.id),
    export: () => openExport(),
    exHere: guarded(() => openExport(S.e.id, S.e.currentIndex)),
    exTourHere: guarded(() => openExport(S.e.id)),
    save: saveNow,
    saveSettings: async () => {
      await setMeta('settings', S.settings).then(() => toast('Einstellungen gespeichert.'), err => alertBar('Nicht gespeichert: ' + err.message));
    },
    fdlAdd: () => { $('fdlList').insertAdjacentHTML('beforeend', fdlRow()); S.formDirty = true; },
    fdlDel: el => { el.closest('.fdl').remove(); S.formDirty = true; },
    tab: guarded(el => setTab(el.dataset.t)),
    jump: guarded(el => setStop(+el.dataset.i)),
    step: guarded(el => setStop(S.e.currentIndex + +el.dataset.d * (S.e.richtung === 'rueck' ? -1 : 1))),
    nextOpen: guarded(() => { const i = C.nextOpenIndex(S.e, S.e.currentIndex); if (i !== null) setStop(i); }),
    arrive,
    complete: (el, ev) => complete(ev),
    correct: () => { S.draft = { buId: stop().id, rec: clone(record(stop().id)) }; render(); },
    cancelCorrection: () => { S.draft = null; render(); },
    saveCorrection,
    reopenStop,
    camera: el => pickPhoto(el.dataset.k, true),
    library: el => pickPhoto(el.dataset.k, false),
    photo: el => showPhoto(el.dataset.id),
    sharePhotos: () => shareFiles(photosOf(stop().id).map(p => new File([p.blob], p.name, { type: p.type }))),
    sigClear: async () => {
      if (!S.e.signature || !await ask('Unterschrift löschen?', 'Die gespeicherte Unterschrift wird entfernt.', 'Löschen', 'Abbrechen', 'danger')) return;
      const id = S.e.id, signature = S.e.signature, signedAt = S.e.signedAt;
      pushUndo('Unterschrift gelöscht', () => {
        const e = byId(id);
        Object.assign(e, { signature, signedAt });
        log(e, 'Rückgängig: Unterschrift wiederhergestellt');
        persist(e);
      }, { einsatzId: id });
      S.e.signature = ''; S.e.signedAt = null; log(S.e, 'Unterschrift gelöscht'); persist(); render();
    },
    pdf: makePdf,
    photoPdf: makePhotoPdf,
    shareTour,
    gpsOn: gpsEnable,
    gpsOff: () => { localStorage.setItem('wdpro-gps', '0'); render(); },
    zip: makeZip,
    finish,
    reopen,
    tourNew: () => { S.tourEdit = blankTour(); S.tourSnap = null; go('tour'); },
    tourEdit: el => { S.tourEdit = clone(S.tours.find(t => t.nr === el.dataset.nr)); S.tourSnap = null; go('tour'); },
    buEdit: el => buDialog(+el.dataset.i),
    buUp: el => moveBu(+el.dataset.i, -1),
    buDown: el => moveBu(+el.dataset.i, 1),
    tourSave,
    tourDelete: async () => {
      if (!await ask('Tour löschen?', `Tour ${S.tourEdit.nr} aus den Stammdaten entfernen? Vorhandene Einsätze bleiben erhalten.`, 'Tour löschen', 'Abbrechen', 'danger')) return;
      const nr = S.tourEdit.nr, before = await S.db.get('tours', nr);
      await S.db.del('tours', nr); await loadTours(); go('tours');
      undoTour(nr, before, `Tour ${nr} gelöscht`);
    },
    exportMaster,
    makeBackup,
    dbMatch,
  };

  function moveBu(i, d) {
    if (i + d < 0 || i + d >= S.tourEdit.stops.length) return;
    editorUndo('BÜ verschoben');
    const a = S.tourEdit.stops;
    [a[i], a[i + d]] = [a[i + d], a[i]];
    render();
  }

  function onChange(el) {
    const c = el.dataset.c;
    if (c === 'dbfile') {
      const f = el.files[0];
      el.value = '';
      if (f) loadDbFile(f);
    } else if (c === 'import' || c === 'restore') {
      const f = el.files[0];
      el.value = '';
      if (f) (c === 'import' ? importFile : restore)(f);
    } else if (c === 'act') {
      const r = shown();
      const f = el.dataset.f;
      if (!S.draft) undoRecord(S.e, stop().id, ['geraeumt', 'gestreut', 'kontrolliert'], 'Tätigkeit geändert');
      r[f] = el.checked;
      if (el.checked) {
        if (f === 'kontrolliert') r.geraeumt = r.gestreut = false;
        else r.kontrolliert = false;
      }
      changed();
      render();
    } else if (c === 'when' || c === 'note') {
      const r = shown();
      const uhrzeit = $('rZeit').value;
      const datum = $('rDatum').value || (uhrzeit ? S.e.datum : '');
      const notiz = $('rNotiz').value;
      if (uhrzeit === r.uhrzeit && datum === r.datum && notiz === r.notiz) return;
      if (!S.draft) undoRecord(S.e, stop().id, ['uhrzeit', 'datum', 'notiz'], 'Eingabe geändert', { tag: `text:${S.e.id}:${stop().id}` });
      Object.assign(r, { uhrzeit, datum, notiz });
      changed();
      toolbar();
    } else if (c === 'aep') {
      confirmAep(S.e, stop(), el.checked, S.photos).then(() => render());
    } else if (c === 'check') {
      const id = S.e.id, i = el.dataset.i, previous = !!S.e.checks[i];
      pushUndo(`Prüfpunkt „${CHECKS[i]}“`, () => {
        const e = byId(id);
        e.checks[i] = previous;
        log(e, `Rückgängig: Prüfpunkt „${CHECKS[i]}“`);
        persist(e);
      }, { einsatzId: id });
      S.e.checks[el.dataset.i] = el.checked;
      el.parentElement.classList.toggle('on', el.checked);
      persist();
    } else if (c === 'gps') {
      if (el.value === '1' && navigator.geolocation) gpsEnable();
      else localStorage.setItem('wdpro-gps', '0');
    } else if (c === 'navApp') {
      S.settings.navApp = el.value;
      setMeta('settings', S.settings).catch(() => alertBar('Einstellung nicht gespeichert.'));
    }
  }

  function bind() {
    for (const root of [$('view'), $('dock')]) {
      root.addEventListener('click', ev => {
        const el = ev.target.closest('[data-a]');
        if (el && !el.disabled) actions[el.dataset.a]?.(el, ev);
      });
    }
    $('view').addEventListener('change', ev => { if (ev.target.dataset.c) onChange(ev.target); });
    $('view').addEventListener('input', ev => { if (['when', 'note'].includes(ev.target.dataset.c)) onChange(ev.target); });
    for (const id of ['cameraInput', 'libraryInput']) {
      $(id).addEventListener('change', ev => addPhotos(Array.from(ev.target.files)));
    }
    $('homeBtn').onclick = goHome;
    $('backBtn').onclick = back;
    $('undoBtn').onclick = undoLast;
    $('reloadBtn').onclick = reloadScreen;
    window.addEventListener('beforeunload', ev => {
      if (S.leaving || !dirty()) return;
      ev.preventDefault();
      ev.returnValue = '';
    });
    /* Rückkehr aus der Navigation: aktiven BÜ oben zeigen. */
    const atTop = () => { if (!document.hidden && S.view === 'work' && S.tab === 'arbeit' && $('modal').hidden && !S.busy) window.scrollTo(0, 0); };
    let away = false;
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) away = $('modal').hidden && S.view === 'work';
      else if (away) { away = false; if (!S.picking) atTop(); S.picking = false; }
    });
  }

  function serviceWorker() {
    if (!('serviceWorker' in navigator) || !window.isSecureContext) return;
    let reloading = false;
    const had = !!navigator.serviceWorker.controller;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (had && !reloading) { reloading = true; location.reload(); }
      else offlineStatus();
    });
    navigator.serviceWorker.register('sw.js').then(reg => {
      const offer = () => {
        if (!reg.waiting || !navigator.serviceWorker.controller || document.querySelector('[data-update]')) return;
        const bar = alertBar('Neue Version verfügbar – hier tippen zum Aktualisieren.', 'note');
        bar.dataset.update = '1';
        bar.onclick = async ev => {
          ev.stopImmediatePropagation();
          if (!await mayLeave()) return;
          await S.queue;
          S.leaving = true;
          reg.waiting.postMessage('update');
        };
      };
      offer();
      reg.installing?.addEventListener('statechange', offer);
      reg.addEventListener('updatefound', () => reg.installing.addEventListener('statechange', offer));
      navigator.serviceWorker.ready.then(() => setTimeout(offlineStatus, 500));
    }).catch(err => alertBar('Offline-Funktion konnte nicht aktiviert werden: ' + err.message));
  }

  async function start() {
    chrome();
    try {
      S.db = await DB.open(mode);
      await loadTours();
      S.einsaetze = await S.db.all('einsaetze');
      S.defaults = await getMeta('defaults') || {};
      S.logo = await getMeta('logo') || '';
      S.settings = await getMeta('settings') || S.settings;
      S.activeId = await getMeta('activeId') || null;
    } catch (err) {
      console.error(err);
      $('view').innerHTML = `<div class="err">Lokaler Speicher nicht verfügbar: ${esc(err.message)}<br>Nicht im privaten Modus öffnen. Bis zur Behebung die Papierliste verwenden.</div>`;
      return;
    }
    /* Journal wiederherstellen, falls die App vor dem Datenbank-Schreiben beendet wurde. */
    try {
      const j = JSON.parse(localStorage.getItem(JOURNAL) || 'null');
      if (j && j.mode === mode) {
        const i = S.einsaetze.findIndex(x => x.id === j.id);
        if (i < 0 || j.updatedAt > S.einsaetze[i].updatedAt) {
          /* Zuerst anzeigen, auch wenn das Zurückschreiben scheitern sollte. */
          if (i < 0) S.einsaetze.push(j); else S.einsaetze[i] = j;
          await S.db.put('einsaetze', j);
        }
      }
    } catch (err) { alertBar('Zwischenspeicher konnte nicht in die Datenbank übernommen werden. Bitte Datensicherung erstellen.'); }
    FX = window.FotoExport({
      S, $, esc, TEST, openModal, closeModal, fileDialog, toast, alertBar, canShare, download, blobUrl,
      show, photoWarnings, confirmAep, refresh,
      pick: (e, s, kind, camera) => pickPhoto(kind, camera, e, s),
    });
    for (const [name, fn] of Object.entries(FX.actions)) actions[name] = fn;
    bind();
    const active = S.einsaetze.find(x => x.id === S.activeId && x.status === 'aktiv');
    if (active) await openEinsatz(active.id);
    else render();
    serviceWorker();
  }

  start();
})();
