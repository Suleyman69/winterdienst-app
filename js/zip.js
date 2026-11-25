/* ZIP ohne Kompression; Fotos bleiben byte-genau im Original. */
(function () {
  'use strict';

  const TABLE = new Uint32Array(256).map((_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  function crc32(a) {
    let c = 0xffffffff;
    for (let i = 0; i < a.length; i++) c = TABLE[(c ^ a[i]) & 255] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  }

  async function make(entries) {
    const enc = new TextEncoder();
    const parts = [], central = [];
    let offset = 0, centralSize = 0;
    const d = new Date();
    const time = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1);
    const date = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
    for (const e of entries) {
      const name = enc.encode(e.name);
      const bytes = new Uint8Array(await e.blob.arrayBuffer());
      const crc = crc32(bytes);
      const h = new Uint8Array(30 + name.length);
      const v = new DataView(h.buffer);
      v.setUint32(0, 0x04034b50, true); v.setUint16(4, 20, true); v.setUint16(6, 0x800, true);
      v.setUint16(10, time, true); v.setUint16(12, date, true); v.setUint32(14, crc, true);
      v.setUint32(18, bytes.length, true); v.setUint32(22, bytes.length, true);
      v.setUint16(26, name.length, true); h.set(name, 30);
      const c = new Uint8Array(46 + name.length);
      const w = new DataView(c.buffer);
      w.setUint32(0, 0x02014b50, true); w.setUint16(4, 20, true); w.setUint16(6, 20, true);
      w.setUint16(8, 0x800, true); w.setUint16(12, time, true); w.setUint16(14, date, true);
      w.setUint32(16, crc, true); w.setUint32(20, bytes.length, true); w.setUint32(24, bytes.length, true);
      w.setUint16(28, name.length, true); w.setUint32(42, offset, true); c.set(name, 46);
      parts.push(h, e.blob);
      central.push(c);
      offset += h.length + bytes.length;
      centralSize += c.length;
    }
    const end = new Uint8Array(22);
    const v = new DataView(end.buffer);
    v.setUint32(0, 0x06054b50, true);
    v.setUint16(8, entries.length, true); v.setUint16(10, entries.length, true);
    v.setUint32(12, centralSize, true); v.setUint32(16, offset, true);
    return new Blob([...parts, ...central, end], { type: 'application/zip' });
  }

  async function read(blob) {
    const tailStart = Math.max(0, blob.size - 65558);
    const tail = new DataView(await blob.slice(tailStart).arrayBuffer());
    let p = tail.byteLength - 22;
    while (p >= 0 && tail.getUint32(p, true) !== 0x06054b50) p--;
    if (p < 0) throw new Error('Keine gültige ZIP-Datei');
    const count = tail.getUint16(p + 10, true);
    const size = tail.getUint32(p + 12, true);
    const start = tail.getUint32(p + 16, true);
    const cd = new DataView(await blob.slice(start, start + size).arrayBuffer());
    const out = new Map();
    let o = 0;
    for (let i = 0; i < count; i++) {
      const method = cd.getUint16(o + 10, true);
      const csize = cd.getUint32(o + 20, true);
      const nlen = cd.getUint16(o + 28, true);
      const skip = cd.getUint16(o + 30, true) + cd.getUint16(o + 32, true);
      const local = cd.getUint32(o + 42, true);
      const name = new TextDecoder().decode(new Uint8Array(cd.buffer, o + 46, nlen));
      const lh = new DataView(await blob.slice(local, local + 30).arrayBuffer());
      const dataStart = local + 30 + lh.getUint16(26, true) + lh.getUint16(28, true);
      const data = blob.slice(dataStart, dataStart + csize);
      out.set(name, async type => {
        if (method === 0) return new Blob([await data.arrayBuffer()], { type });
        if (method === 8) return new Blob([fflate.inflateSync(new Uint8Array(await data.arrayBuffer()))], { type });
        throw new Error('Nicht unterstützte ZIP-Kompression');
      });
      o += 46 + nlen + skip;
    }
    return out;
  }

  window.Zip = { make, read };
})();
