(async () => {
  'use strict';
  const $ = (id) => document.getElementById(id);
  document.head.insertAdjacentHTML('beforeend', '<link rel="manifest" href="manifest.webmanifest"><link rel="apple-touch-icon" href="icon-192.png">');
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(console.error);
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist();

  const db = await new Promise((ok, no) => {
    const r = indexedDB.open('stemplayer', 1);
    r.onupgradeneeded = () => ['songs', 'stems', 'model'].forEach((s) => r.result.createObjectStore(s));
    r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error);
  });
  const op = (store, mode, fn) => new Promise((ok, no) => {
    const t = db.transaction(store, mode), q = fn(t.objectStore(store));
    t.oncomplete = () => ok(q && q.result);
    t.onerror = t.onabort = () => no(t.error);
  });
  const full = () => alert('Phone storage pothala. Save aagala.');
  const feed = (input, files) => {
    const dt = new DataTransfer();
    files.forEach((f) => dt.items.add(f));
    input.files = dt.files;
    const e = new Event('change', { bubbles: true });
    e.replay = true;
    input.dispatchEvent(e);
  };
  const savedSongs = () => op('songs', 'readonly', (s) => s.getAll());

  // ---- songs and model: save when picked ----
  document.addEventListener('change', async (e) => {
    const el = e.target;
    if (e.replay) return;
    if (el.id === 'nFile' && el.files[0]) {
      const f = el.files[0];
      op('model', 'readwrite', (s) => s.put(f, 'file')).catch(full);
      return;
    }
    if (el.id !== 'audioFileInput' && el.id !== 'folderInput') return;
    e.stopImmediatePropagation();
    const picked = Array.from(el.files).filter((f) => /\.(mp3|wav|ogg|oga|m4a|aac|flac|opus|webm)$/i.test(f.name) || f.type.startsWith('audio/'));
    try {
      for (const f of picked) await op('songs', 'readwrite', (s) => s.put(f, f.name + '|' + f.size));
      feed(el, await savedSongs());
    } catch (err) { full(); feed(el, picked); }
  }, true);

  // ---- Clear = delete saved songs and stems ----
  document.addEventListener('click', (e) => {
    if (e.target.closest('#clearPlaylistBtn')) {
      if (!confirm('Save panna ella songs-um analysis-um delete pannava?')) { e.stopPropagation(); return; }
      op('songs', 'readwrite', (s) => s.clear());
      op('stems', 'readwrite', (s) => s.clear());
      cached.clear();
      const b = $('restoreBtn'); if (b) b.remove();
    }
    if (e.target.closest('#nLoadBtn')) op('model', 'readwrite', (s) => s.put($('nUrl').value.trim(), 'url'));
  }, true);

  // ---- analysed stems: compute once, reuse ----
  const App = window.StemApp;
  const cached = new Set(await op('stems', 'readonly', (s) => s.getAllKeys()));
  const fp = () => {
    const b = App.buffer();
    if (!b) return '';
    const d = b.getChannelData(0);
    let sum = 0;
    for (let i = 0; i < 256; i++) sum += Math.abs(d[Math.floor(i * d.length / 256)]);
    return b.length + '|' + b.sampleRate + '|' + sum.toFixed(5);
  };
  const pack = (b) => [0, 1].map((c) => Int16Array.from(b.getChannelData(c), (v) => Math.max(-1, Math.min(1, v)) * 32767));
  const unpack = (chs) => {
    const b = App.ctx().createBuffer(2, chs[0].length, 44100);
    chs.forEach((a, c) => { const d = b.getChannelData(c); for (let i = 0; i < a.length; i++) d[i] = a[i] / 32767; });
    return b;
  };
  const ready = App.neuralReady, run = App.neuralRun, finish = App.finish;
  App.finish = (st, share) => {
    const key = fp();
    finish(st, share);
    op('stems', 'readwrite', (s) => s.put({ v: pack(st.vocals), m: pack(st.music), share }, key))
      .then(() => cached.add(key)).catch(full);
  };
  App.neuralReady = () => ready() || cached.has(fp());
  let busy = false;
  App.neuralRun = async () => {
    const buf = App.buffer(), key = fp();
    if (cached.has(key)) {
      const r = await op('stems', 'readonly', (s) => s.get(key));
      if (App.buffer() === buf) finish({ vocals: unpack(r.v), music: unpack(r.m) }, r.share);
      return;
    }
    if (busy) { App.progress(1); return; }
    busy = true;
    try { await run(); } finally { busy = false; }
    if (App.buffer() !== buf && App.neuralReady()) App.neuralRun();
  };

  // ---- on open: reload model and offer saved songs ----
  const file = await op('model', 'readonly', (s) => s.get('file'));
  const url = await op('model', 'readonly', (s) => s.get('url'));
  if (file) feed($('nFile'), [file]);
  else if (url) { $('nUrl').value = url; $('nLoadBtn').click(); }

  const songs = await savedSongs();
  if (songs.length) {
    const b = document.createElement('button');
    b.id = 'restoreBtn';
    b.className = 'w-full mb-3 py-3 rounded-2xl bg-sky-500 text-slate-950 text-sm font-bold';
    b.textContent = 'Saved songs open pannu (' + songs.length + ')';
    b.onclick = () => { b.remove(); feed($('audioFileInput'), songs); };
    $('dropZone').before(b);
  }
})();

// ---- background play, notification and lock screen controls ----
(() => {
  const label = document.getElementById('playPauseText');
  const rate = 8000, n = rate * 10, v = new DataView(new ArrayBuffer(44 + n * 2));
  const str = (o, s) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  str(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); str(8, 'WAVEfmt ');
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  str(36, 'data'); v.setUint32(40, n * 2, true);
  for (let i = 0; i < n; i++) v.setInt16(44 + i * 2, i % 2, true); // inaudible

  const keeper = new Audio(URL.createObjectURL(new Blob([v.buffer], { type: 'audio/wav' })));
  keeper.loop = true;
  if (navigator.audioSession) navigator.audioSession.type = 'playback';
  let timer;
  const sync = () => {
    clearTimeout(timer);
    if (label.textContent === 'Pause') keeper.play().catch(() => {});
    else timer = setTimeout(() => keeper.pause(), 3000); // gap between songs
  };
  new MutationObserver(sync).observe(label, { childList: true, characterData: true, subtree: true });
  // mobile browsers need one tap before audio can start
  document.addEventListener('click', () => {
    keeper.play().then(() => { if (label.textContent !== 'Pause') keeper.pause(); }).catch(() => {});
  }, { once: true, capture: true });
})();
