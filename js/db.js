/* IndexedDB – je Modus eine vollständig eigene Datenbank. */
(function () {
  'use strict';

  const dbName = mode => `winterdienst-pro-${mode}`;

  function openRaw(mode) {
    return new Promise((resolve, reject) => {
      if (!window.indexedDB) return reject(new Error('IndexedDB nicht verfügbar'));
      const q = indexedDB.open(dbName(mode), 1);
      const timer = setTimeout(() => reject(new Error('Datenbank antwortet nicht')), 6000);
      q.onupgradeneeded = () => {
        const db = q.result;
        db.createObjectStore('tours', { keyPath: 'nr' });
        db.createObjectStore('einsaetze', { keyPath: 'id' });
        db.createObjectStore('photos', { keyPath: 'id' }).createIndex('einsatzId', 'einsatzId');
        db.createObjectStore('meta', { keyPath: 'key' });
      };
      q.onsuccess = () => {
        clearTimeout(timer);
        q.result.onversionchange = () => q.result.close();
        resolve(q.result);
      };
      q.onerror = () => { clearTimeout(timer); reject(q.error); };
    });
  }

  async function open(mode) {
    let first;
    try { first = await openRaw(mode); }
    catch (e) { first = await openRaw(mode); }
    return wrap(mode, first);
  }

  function wrap(mode, db) {
    const attempt = (stores, rw, work) => new Promise((resolve, reject) => {
      let result;
      let tx;
      try { tx = db.transaction(stores, rw ? 'readwrite' : 'readonly'); }
      catch (e) { return reject(e); }
      tx.oncomplete = () => resolve(result);
      tx.onabort = tx.onerror = () => reject(tx.error || new Error('Speichern abgebrochen'));
      try {
        const req = work(tx);
        if (req) req.onsuccess = () => { result = req.result; };
      } catch (e) { reject(e); }
    });
    /* iOS trennt die Verbindung gelegentlich im Hintergrund (z. B. während der Navigation):
       einmal neu verbinden und wiederholen. Voller Speicher wird sofort gemeldet. */
    const run = async (stores, rw, work) => {
      try { return await attempt(stores, rw, work); }
      catch (e) {
        if (e && e.name === 'QuotaExceededError') throw e;
        try { db.close(); } catch (x) { /* bereits geschlossen */ }
        db = await openRaw(mode);
        return attempt(stores, rw, work);
      }
    };
    return {
      get: (store, key) => run(store, false, tx => tx.objectStore(store).get(key)),
      all: store => run(store, false, tx => tx.objectStore(store).getAll()),
      put: (store, value) => run(store, true, tx => tx.objectStore(store).put(value)),
      del: (store, key) => run(store, true, tx => tx.objectStore(store).delete(key)),
      photos: einsatzId => run('photos', false, tx => tx.objectStore('photos').index('einsatzId').getAll(einsatzId)),
      replaceTours: tours => run('tours', true, tx => {
        const s = tx.objectStore('tours');
        s.clear();
        tours.forEach(t => s.put(t));
      }),
      clear: store => run(store, true, tx => { tx.objectStore(store).clear(); }),
      disconnect: () => db.close(),
    };
  }

  window.DB = { open, dbName };
})();
